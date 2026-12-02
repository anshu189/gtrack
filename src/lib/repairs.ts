import { getDoc, getDocs, writeBatch } from 'firebase/firestore'
import { firestore } from '@/lib/firebase'
import { collFor, docFor, profileDoc } from '@/lib/paths'
import { cleanForFirestore } from '@/lib/utils/firestore'
import { DEFAULT_GRAMS_PER_UNIT } from '@/lib/utils/nutrition'
import type { Food, FoodMeasure, Meal, MealItem, Nutrition } from '@/types'

const BATCH_LIMIT = 490

/**
 * Real weight of one piece, for foods whose piece used to fall back to the
 * 50 g default. Medium sizes, edible part (USDA): banana 118 g, apple 182 g.
 */
const PIECE_GRAMS: Record<string, number> = {
  'food:banana': 118,
  'food:apple': 182,
}

/** The weight a piece used to get when the food had no piece measure. */
const FALLBACK_PIECE_GRAMS = DEFAULT_GRAMS_PER_UNIT.piece

function scale(n: Nutrition, factor: number): Nutrition {
  return {
    calories: n.calories * factor,
    protein: n.protein * factor,
    carbs: n.carbs * factor,
    fat: n.fat * factor,
    fiber: n.fiber === undefined ? undefined : n.fiber * factor,
  }
}

/**
 * The corrected food, or null when it needs no change.
 *
 * - No piece measure: add the real one. Nutrition is untouched, it is still
 *   the per-100 g reference value.
 * - A piece measure of exactly 50 g: that is the old fallback, saved by Edit
 *   Foods when it was given "1 piece". Whatever was typed in was what ONE piece
 *   should give, so per-100 g nutrition is rescaled to keep one piece the same.
 * - Any other piece weight was set on purpose and is left alone.
 */
function fixFood(food: Food, grams: number): { food: Food; rescaled: boolean } | null {
  const measures = food.measures ?? []
  const idx = measures.findIndex((m) => m.unit === 'piece')
  const measure: FoodMeasure = { label: `1 medium (${grams}g)`, quantity: 1, unit: 'piece', grams }

  if (idx < 0) {
    return { food: { ...food, measures: [...measures, measure] }, rescaled: false }
  }

  const current = measures[idx]
  const perPiece = current.quantity > 0 && current.grams ? current.grams / current.quantity : undefined
  if (perPiece !== FALLBACK_PIECE_GRAMS) return null

  const next = [...measures]
  next[idx] = measure
  return {
    food: { ...food, measures: next, nutrition: scale(food.nutrition, FALLBACK_PIECE_GRAMS / grams) },
    rescaled: true,
  }
}

/**
 * Past meal items of a corrected food. Pieces get the real weight (this also
 * repairs the items saved at 1 g per piece before the October fix). When the
 * food's per-100 g values were rescaled, every item takes the corrected values,
 * so items logged in grams stop using the inflated number.
 */
function fixItem(item: MealItem, grams: number, food: Food, rescaled: boolean): MealItem | null {
  const isPiece = item.unit === 'piece'
  const needsGrams = isPiece && item.gramsPerUnit !== grams
  if (!needsGrams && !rescaled) return null
  return {
    ...item,
    ...(isPiece ? { gramsPerUnit: grams } : {}),
    ...(rescaled ? { nutrition: food.nutrition } : {}),
  }
}

/**
 * One-time repair of banana and apple piece weights, for accounts created
 * before the seed had them. Stamped on the profile so it runs once.
 *
 * It never throws: a failed repair must not block sign-in. Without the stamp
 * it simply tries again on the next sign-in.
 */
export async function repairPieceWeights(uid: string) {
  try {
    const profile = await getDoc(profileDoc(uid))
    if (profile.data()?.pieceWeightsFixedAt) return

    const fixed = new Map<string, { food: Food; rescaled: boolean; grams: number }>()
    for (const [id, grams] of Object.entries(PIECE_GRAMS)) {
      const snap = await getDoc(docFor(uid, 'foods', id))
      if (!snap.exists()) continue
      const result = fixFood({ ...(snap.data() as Food), id }, grams)
      if (result) fixed.set(id, { ...result, grams })
    }

    type Write = { ref: ReturnType<typeof docFor>; data: Record<string, unknown> }
    const now = new Date().toISOString()

    // Items are repaired for every food in PIECE_GRAMS, even one whose food
    // document was already right, so that old 1 g items still get fixed.
    const mealWrites: Write[] = []
    const meals = await getDocs(collFor(uid, 'meals'))
    for (const d of meals.docs) {
      const meal = d.data() as Meal
      if (meal.kind === 'supplements' || !Array.isArray(meal.items)) continue
      let changed = false
      const items = meal.items.map((item) => {
        const grams = PIECE_GRAMS[item?.foodId]
        if (!grams) return item
        const f = fixed.get(item.foodId)
        const next = fixItem(item, grams, f?.food ?? ({} as Food), f?.rescaled ?? false)
        if (!next) return item
        changed = true
        return next
      })
      if (changed) mealWrites.push({ ref: d.ref as ReturnType<typeof docFor>, data: cleanForFirestore({ items }) })
    }

    /**
     * Meals first, foods and the stamp last in one batch. If anything fails
     * part way, the foods still hold their old values, so the retry rescales
     * from the same starting point and rewrites the same items: running it
     * twice can never scale anything twice.
     */
    for (let i = 0; i < mealWrites.length; i += BATCH_LIMIT) {
      const batch = writeBatch(firestore)
      for (const w of mealWrites.slice(i, i + BATCH_LIMIT)) batch.update(w.ref, w.data)
      await batch.commit()
    }

    const last = writeBatch(firestore)
    for (const [id, { food }] of fixed) {
      last.update(
        docFor(uid, 'foods', id),
        cleanForFirestore({ measures: food.measures, nutrition: food.nutrition, updatedAt: now }),
      )
    }
    last.update(profileDoc(uid), { pieceWeightsFixedAt: now, updatedAt: now })
    await last.commit()
  } catch (e) {
    console.error('Piece weight repair failed; will retry on next sign-in', e)
  }
}
