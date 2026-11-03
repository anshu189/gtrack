import { getDocs, writeBatch, type DocumentData } from 'firebase/firestore'
import { firestore } from '@/lib/firebase'
import { userColl, userDoc } from '@/lib/paths'
import { cleanForFirestore } from '@/lib/utils/firestore'
import { nutritionCalculationService } from '@/lib/services/nutritionCalculation'
import { mealItemGrams } from '@/lib/utils/nutrition'
import { isSupplementLog, supplementItem } from '@/lib/utils/supplements'
import { addDays, startOfWeek, tretinoinAdherence, tretinoinStreak } from '@/lib/utils/tretinoin'
import type {
  Food, Meal, MealItem, Nutrition, Supplement, TretinoinLog, UserSettings,
  WaterLog, WeightEntry, Workout, WorkoutType,
} from '@/types'

/**
 * Settings → Export / Import.
 *
 * Every figure is read from Firestore at the moment of export, never from a
 * store. Only the subcollections under users/{uid} are read. The account document
 * at users/{uid} (email, display name, sign-in provider) is never touched,
 * and nothing from the auth session or the Firebase config is written out.
 *
 * Anything derived (grams, macro amounts, daily totals, averages) lives under
 * a `computed` key or in a section import skips, so a file can be edited by
 * hand without changing what restores.
 */

export type BackupScope =
  | 'all'
  | 'settings'
  | 'meals'
  | 'meals-macros'
  | 'meals-macros-analytics-workouts'
  | 'analytics'

type Section = 'settings' | 'meals' | 'macros' | 'analytics' | 'workouts' | 'library' | 'notes' | 'legacy'

const SCOPE_SECTIONS: Record<BackupScope, Section[]> = {
  all: ['settings', 'meals', 'macros', 'analytics', 'workouts', 'library', 'notes', 'legacy'],
  settings: ['settings'],
  meals: ['meals'],
  'meals-macros': ['meals', 'macros'],
  'meals-macros-analytics-workouts': ['meals', 'macros', 'analytics', 'workouts'],
  analytics: ['analytics'],
}

export const BACKUP_SCOPES: { value: BackupScope; label: string; exports: string; imports: string }[] = [
  {
    value: 'all',
    label: 'Everything',
    exports: 'Settings, meals with macros, water, supplements, tretinoin, analytics, workouts, foods, categories, presets and notes.',
    imports: 'Restores every section the file holds. Computed totals are skipped; they rebuild from the meals.',
  },
  {
    value: 'settings',
    label: 'Settings only',
    exports: 'Your profile, nutrition targets, water goal, tretinoin schedule and display options.',
    imports: 'Replaces your settings with the file’s.',
  },
  {
    value: 'meals',
    label: 'Meals',
    exports: 'Meals, supplements, water and tretinoin logs: what you had, how much and when. No macros.',
    imports: 'Adds meals you don’t already have, with macros taken from your food list. Existing meals are left alone.',
  },
  {
    value: 'meals-macros',
    label: 'Meals + macros',
    exports: 'Meals, supplements, water and tretinoin, with macros per item, meal and day, plus your food and supplement lists.',
    imports: 'Restores meals, logs, foods and supplements exactly as exported.',
  },
  {
    value: 'meals-macros-analytics-workouts',
    label: 'Meals + macros + analytics + workouts',
    exports: 'Everything in Meals + macros, plus daily analytics, weights and workouts.',
    imports: 'Restores meals, logs, foods, supplements, weights and workouts.',
  },
  {
    value: 'analytics',
    label: 'Analytics',
    exports: 'Daily calories, macros, water, weight, tretinoin and supplements, plus 7, 30 and 90 day summaries, as the Analytics tab computes them.',
    imports: 'Restores your weight entries. The daily figures are computed, so they rebuild from your logs.',
  },
]

export const BACKUP_APP = 'gtrak'
export const BACKUP_VERSION = 2

type Doc = Record<string, any> & { id: string }

/**
 * A collection as stored. The document id is authoritative: some documents
 * carry a stale `id` field (seen in dailyNotes), so it goes last.
 */
async function readAll(name: string): Promise<Doc[]> {
  const snap = await getDocs(userColl(name))
  return snap.docs.map((d) => ({ ...(d.data() as DocumentData), id: d.id }))
}

const byField = (field: string) => (a: Doc, b: Doc) =>
  String(a[field] ?? '').localeCompare(String(b[field] ?? ''))

const round2 = (n: number) => Math.round(n * 100) / 100

/** The app's day rule for a meal: the date part of loggedAt, as Analytics uses. */
const mealDay = (meal: Meal) => meal.loggedAt.split('T')[0]

/** Same window as the Analytics tab: the `days` days ending today. */
function analyticsRange(days: number) {
  const end = new Date()
  const start = new Date()
  start.setDate(start.getDate() - (days - 1))
  return { start: start.toISOString().split('T')[0], end: end.toISOString().split('T')[0] }
}

function roundNutrition(n: Nutrition) {
  return {
    calories: round2(n.calories),
    protein: round2(n.protein),
    carbs: round2(n.carbs),
    fat: round2(n.fat),
    fiber: round2(n.fiber ?? 0),
  }
}

function itemMacros(item: MealItem) {
  const grams = mealItemGrams(item)
  const n = item.nutrition
  const factor = grams / 100
  return {
    grams: round2(grams),
    calories: round2((n?.calories ?? 0) * factor),
    protein: round2((n?.protein ?? 0) * factor),
    carbs: round2((n?.carbs ?? 0) * factor),
    fat: round2((n?.fat ?? 0) * factor),
    fiber: round2((n?.fiber ?? 0) * factor),
  }
}

/** A meal without any macro figure: the stored snapshot and totals are dropped. */
function mealWithoutMacros(meal: Meal) {
  const { totals: _totals, ...rest } = meal
  return {
    ...rest,
    items: (meal.items ?? []).map(({ nutrition: _n, ...item }) => ({
      ...item,
      computed: { grams: round2(mealItemGrams(item)) },
    })),
  }
}

function mealWithMacros(meal: Meal) {
  return {
    ...meal,
    items: (meal.items ?? []).map((item) => ({ ...item, computed: itemMacros(item) })),
    computed: roundNutrition(nutritionCalculationService.calculateMealNutrition(meal)),
  }
}

function dailyTotals(meals: Meal[]) {
  const days = new Map<string, Meal[]>()
  for (const meal of meals) {
    const day = mealDay(meal)
    days.set(day, [...(days.get(day) ?? []), meal])
  }
  return [...days.keys()].sort().map((date) => {
    const dayMeals = days.get(date)!
    return {
      date,
      ...roundNutrition(nutritionCalculationService.calculateMealsNutrition(dayMeals)),
      meals: dayMeals.filter((m) => !isSupplementLog(m)).length,
    }
  })
}

function analyticsSection(
  meals: Meal[], water: WaterLog[], weights: WeightEntry[], tretinoin: TretinoinLog[], settings: UserSettings | null,
) {
  const schedule = settings?.tretinoinSchedule
  const today = new Date().toISOString().split('T')[0]

  const dates = new Set<string>([
    ...meals.map(mealDay),
    ...water.map((w) => w.date),
    ...weights.map((w) => w.date),
    ...tretinoin.map((t) => t.date),
  ])

  const days = [...dates].sort().map((date) => {
    const dayMeals = meals.filter((m) => mealDay(m) === date)
    const n = nutritionCalculationService.calculateMealsNutrition(dayMeals)
    const dayWater = water.filter((w) => w.date === date)
    const weight = weights.find((w) => w.date === date)
    const tret = tretinoin.filter((t) => t.date === date)
    const supplements = new Map<string, { id: string; name: string; quantity: number; unit: string }>()
    for (const log of dayMeals.filter(isSupplementLog)) {
      for (const item of log.items ?? []) {
        const prev = supplements.get(item.foodId)
        supplements.set(item.foodId, {
          id: item.foodId,
          name: item.name ?? item.foodId,
          quantity: (prev?.quantity ?? 0) + (item.quantity ?? 0),
          unit: item.unit ?? '',
        })
      }
    }
    return {
      date,
      ...roundNutrition(n),
      waterMl: dayWater.reduce((sum, w) => sum + w.amount, 0),
      weightKg: weight ? weight.weight : null,
      tretinoinApplied: tret.length ? tret.some((t) => t.applied) : null,
      supplements: [...supplements.values()],
    }
  })

  const ranges = Object.fromEntries(
    ([7, 30, 90] as const).map((count) => {
      const { start, end } = analyticsRange(count)
      const inRange = days.filter((d) => d.date >= start && d.date <= end)
      // Averages divide by every day in the range, logged or not, as the tab does.
      const avg = (key: 'calories' | 'protein' | 'carbs' | 'fat') =>
        round2(inRange.reduce((s, d) => s + d[key], 0) / count)
      const tretStart = count === 7 ? startOfWeek(today) : addDays(today, -(count - 1))
      const adherence = tretinoinAdherence(tretinoin, schedule, tretStart, today, today)
      return [`${count}d`, {
        start,
        end,
        averageCalories: avg('calories'),
        averageProtein: avg('protein'),
        averageCarbs: avg('carbs'),
        averageFat: avg('fat'),
        tretinoin: { from: tretStart, to: today, ...adherence },
      }]
    }),
  )

  return {
    targets: settings?.nutritionTargets ?? null,
    waterGoalMl: settings?.waterGoalMl ?? null,
    tretinoinStreak: tretinoinStreak(tretinoin, schedule, today),
    days,
    ranges,
    weights,
  }
}

function workoutsSection(workouts: Workout[]) {
  const ranges = Object.fromEntries(
    ([7, 30, 90] as const).map((count) => {
      const { start, end } = analyticsRange(count)
      const inRange = workouts.filter((w) => w.date >= start && w.date <= end)
      const countOf = (type: WorkoutType) => inRange.filter((w) => w.type === type).length
      return [`${count}d`, {
        start,
        end,
        push: countOf('push'),
        pull: countOf('pull'),
        legs: countOf('legs'),
        rest: countOf('rest'),
        trainingDays: inRange.filter((w) => w.type !== 'rest').length,
      }]
    }),
  )
  return { entries: workouts, ranges }
}

/** Builds the export file for a scope, reading only what that scope needs. */
export async function buildExport(scope: BackupScope) {
  const sections = new Set(SCOPE_SECTIONS[scope])
  const needs = (...s: Section[]) => s.some((x) => sections.has(x))
  const read = async (name: string, when: boolean, sortBy: string) =>
    when ? (await readAll(name)).sort(byField(sortBy)) : []

  const [settingsDocs, meals, water, tretinoin, weights, workouts] = await Promise.all([
    read('settings', needs('settings', 'analytics'), 'id'),
    read('meals', needs('meals', 'macros', 'analytics'), 'loggedAt'),
    read('waterLogs', needs('meals', 'analytics'), 'timestamp'),
    read('tretinoinLogs', needs('meals', 'analytics'), 'date'),
    read('weights', needs('analytics'), 'date'),
    read('workouts', needs('workouts'), 'date'),
  ])
  // The repository reads the first settings document by id; so does this.
  const settings = (settingsDocs[0] as UserSettings | undefined) ?? null
  const allMeals = meals as Meal[]

  const file: Record<string, any> = {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    scope,
    exportedAt: new Date().toISOString(),
  }
  const counts: Record<string, number> = {}
  file.counts = counts

  if (sections.has('settings')) {
    file.settings = settings
    counts.settings = settings ? 1 : 0
  }

  if (sections.has('meals')) {
    const withMacros = sections.has('macros')
    const shape = withMacros ? mealWithMacros : mealWithoutMacros
    file.meals = {
      includesMacros: withMacros,
      meals: allMeals.filter((m) => !isSupplementLog(m)).map(shape),
      supplements: allMeals.filter(isSupplementLog).map(shape),
      water,
      tretinoin,
    }
    counts.meals = file.meals.meals.length
    counts.supplementLogs = file.meals.supplements.length
    counts.water = water.length
    counts.tretinoin = tretinoin.length
  }

  if (sections.has('macros')) {
    const [foods, supplementList] = await Promise.all([
      read('foods', true, 'name'),
      read('supplements', true, 'order'),
    ])
    file.macros = { foods, supplementList, dailyTotals: dailyTotals(allMeals) }
    counts.foods = foods.length
    counts.supplementList = supplementList.length
  }

  if (sections.has('analytics')) {
    file.analytics = analyticsSection(
      allMeals, water as WaterLog[], weights as WeightEntry[], tretinoin as TretinoinLog[], settings,
    )
    counts.analyticsDays = file.analytics.days.length
    counts.weights = weights.length
  }

  if (sections.has('workouts')) {
    file.workouts = workoutsSection(workouts as Workout[])
    counts.workouts = workouts.length
  }

  if (sections.has('library')) {
    const [categories, quantityPresets, nutritionSources, favorites] = await Promise.all([
      read('categories', true, 'name'),
      read('quantityPresets', true, 'label'),
      read('nutritionSources', true, 'name'),
      read('favorites', true, 'createdAt'),
    ])
    file.library = { categories, quantityPresets, nutritionSources, favorites }
    counts.categories = categories.length
    counts.quantityPresets = quantityPresets.length
    counts.nutritionSources = nutritionSources.length
    counts.favorites = favorites.length
  }

  if (sections.has('notes')) {
    file.notes = await read('dailyNotes', true, 'date')
    counts.notes = file.notes.length
  }

  if (sections.has('legacy')) {
    // Collections the app no longer reads or writes, kept so "Everything" is everything.
    const [history, respectLogs] = await Promise.all([
      read('history', true, 'loggedAt'),
      read('respectLogs', true, 'date'),
    ])
    file.legacy = { history, respectLogs }
    counts.history = history.length
    counts.respectLogs = respectLogs.length
  }

  return file
}

export function exportFileName(scope: BackupScope) {
  return `gtrak-${scope}-${new Date().toISOString().split('T')[0]}.json`
}

// ---------------------------------------------------------------- import

export class BackupFormatError extends Error {}

/** The collections each section restores into. Nothing outside this list is ever written. */
type Plan = { collection: string; docs: Doc[] }[]

function isDoc(x: unknown): x is Doc {
  return (
    !!x && typeof x === 'object' && !Array.isArray(x) &&
    typeof (x as any).id === 'string' && (x as any).id.length > 0 && !(x as any).id.includes('/')
  )
}

/** Valid documents with every derived field removed. */
function docs(list: unknown): Doc[] {
  if (!Array.isArray(list)) return []
  return list.filter(isDoc).map((d) => {
    const { computed: _c, ...rest } = d
    if (Array.isArray(rest.items)) {
      rest.items = rest.items.map((i: any) => {
        if (!i || typeof i !== 'object') return i
        const { computed: _ic, ...item } = i
        return item
      })
    }
    return rest as Doc
  })
}

/**
 * The first export format: every collection at the top level, settings beside
 * them. Read as a full backup with macros.
 */
function fromV1(data: any) {
  return {
    scope: 'all' as BackupScope,
    settings: data.settings && typeof data.settings === 'object' ? data.settings : null,
    meals: {
      includesMacros: true,
      meals: data.meals,
      supplements: [],
      water: data.waterLogs,
      tretinoin: data.tretinoinLogs,
    },
    macros: { foods: data.foods, supplementList: data.supplements },
    analytics: { weights: data.weights },
    workouts: { entries: data.workouts },
    library: {
      categories: data.categories,
      quantityPresets: data.quantityPresets,
      nutritionSources: data.nutritionSources,
      favorites: data.favorites,
    },
    notes: data.dailyNotes,
    legacy: { history: data.history },
  }
}

export function parseBackup(text: string) {
  let data: any
  try {
    data = JSON.parse(text)
  } catch {
    throw new BackupFormatError('Not a JSON file.')
  }
  if (data?.app === BACKUP_APP && data.version === BACKUP_VERSION) return data
  if (data && typeof data.version === 'string' && Array.isArray(data.meals)) return fromV1(data)
  throw new BackupFormatError('Not a GTrak export.')
}

export interface ImportResult {
  /** Documents written, by collection. */
  written: Record<string, number>
  /** Meals already in your account, left as they are (macro-less imports only). */
  existingSkipped: number
  /** Items whose food or supplement is not in your lists, imported without macros. */
  unmatchedItems: number
}

/**
 * Macro-less meals. A meal already in the account is never overwritten, so
 * its stored macros survive. A new one takes each item's macros from the food
 * list exactly as the meal builder does (the food's per-100g nutrition), and
 * supplements from the supplement list.
 */
async function refillMeals(incoming: Doc[], result: ImportResult): Promise<Doc[]> {
  const [existing, foods, supplements] = await Promise.all([
    readAll('meals'), readAll('foods'), readAll('supplements'),
  ])
  const have = new Set(existing.map((m) => m.id))
  const foodById = new Map(foods.map((f) => [f.id, f as unknown as Food]))
  const suppById = new Map(supplements.map((s) => [s.id, s as unknown as Supplement]))

  const out: Doc[] = []
  for (const meal of incoming) {
    if (have.has(meal.id)) {
      result.existingSkipped++
      continue
    }
    const supplementLog = meal.kind === 'supplements'
    const items = (Array.isArray(meal.items) ? meal.items : []).map((item: MealItem) => {
      if (supplementLog) {
        const s = suppById.get(item.foodId)
        if (s) return supplementItem(s, item.quantity)
      } else {
        const f = foodById.get(item.foodId)
        if (f) return { ...item, nutrition: f.nutrition }
      }
      result.unmatchedItems++
      return item
    })
    out.push({ ...meal, items })
  }
  return out
}

/**
 * One weight and one workout per day is how the app reads them (getByDate).
 * An imported entry for a day you already logged updates that day's document
 * instead of adding a second one beside it.
 */
async function onePerDay(collection: string, incoming: Doc[]): Promise<Doc[]> {
  const existing = await readAll(collection)
  const idByDate = new Map(existing.map((d) => [d.date, d.id]))
  return incoming.map((d) => {
    const id = idByDate.get(d.date)
    return id && id !== d.id ? { ...d, id } : d
  })
}

/**
 * Settings replace the stored document, written to the id the app already
 * reads. The first-run stamp is kept if the file lacks one, so importing never
 * sends you back through the sign-up questions.
 */
async function settingsDoc(incoming: Record<string, any>): Promise<Doc> {
  const current = (await readAll('settings')).sort(byField('id'))[0]
  const completedAt = incoming.profile?.completedAt ?? current?.profile?.completedAt
  return {
    ...incoming,
    id: current?.id ?? (typeof incoming.id === 'string' ? incoming.id : 'settings:default'),
    ...(completedAt ? { profile: { ...incoming.profile, completedAt } } : {}),
    updatedAt: new Date().toISOString(),
  }
}

async function writeAll(collection: string, list: Doc[]) {
  let batch = writeBatch(firestore)
  let count = 0
  for (const d of list) {
    batch.set(userDoc(collection, d.id), cleanForFirestore(d))
    count++
    if (count >= 490) {
      await batch.commit()
      batch = writeBatch(firestore)
      count = 0
    }
  }
  if (count > 0) await batch.commit()
}

/** Restores the sections of `file` that `scope` covers. */
export async function importBackup(file: any, scope: BackupScope): Promise<ImportResult> {
  const sections = new Set(SCOPE_SECTIONS[scope])
  const result: ImportResult = { written: {}, existingSkipped: 0, unmatchedItems: 0 }
  const plan: Plan = []

  if (sections.has('settings') && file.settings && typeof file.settings === 'object') {
    plan.push({ collection: 'settings', docs: [await settingsDoc(file.settings)] })
  }

  if (sections.has('meals') && file.meals) {
    const meals = [...docs(file.meals.meals), ...docs(file.meals.supplements)]
    plan.push({
      collection: 'meals',
      docs: file.meals.includesMacros === false ? await refillMeals(meals, result) : meals,
    })
    plan.push({ collection: 'waterLogs', docs: docs(file.meals.water) })
    plan.push({ collection: 'tretinoinLogs', docs: docs(file.meals.tretinoin) })
  }

  if (sections.has('macros') && file.macros) {
    plan.push({ collection: 'foods', docs: docs(file.macros.foods) })
    plan.push({ collection: 'supplements', docs: docs(file.macros.supplementList) })
  }

  if (sections.has('analytics') && file.analytics) {
    plan.push({ collection: 'weights', docs: await onePerDay('weights', docs(file.analytics.weights)) })
  }

  if (sections.has('workouts') && file.workouts) {
    plan.push({ collection: 'workouts', docs: await onePerDay('workouts', docs(file.workouts.entries)) })
  }

  if (sections.has('library') && file.library) {
    plan.push({ collection: 'categories', docs: docs(file.library.categories) })
    plan.push({ collection: 'quantityPresets', docs: docs(file.library.quantityPresets) })
    plan.push({ collection: 'nutritionSources', docs: docs(file.library.nutritionSources) })
    plan.push({ collection: 'favorites', docs: docs(file.library.favorites) })
  }

  if (sections.has('notes')) {
    plan.push({ collection: 'dailyNotes', docs: docs(file.notes) })
  }

  if (sections.has('legacy') && file.legacy) {
    plan.push({ collection: 'history', docs: docs(file.legacy.history) })
    plan.push({ collection: 'respectLogs', docs: docs(file.legacy.respectLogs) })
  }

  const work = plan.filter((p) => p.docs.length > 0)
  if (work.length === 0 && result.existingSkipped === 0) {
    throw new BackupFormatError('This file has nothing for the option you picked.')
  }

  for (const { collection, docs: list } of work) {
    await writeAll(collection, list)
    result.written[collection] = (result.written[collection] ?? 0) + list.length
  }
  return result
}
