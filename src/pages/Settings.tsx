import { useState, useEffect, useRef } from 'react'
import type { Gender, GoalId, TretinoinScheduleMode, UserSettings } from '@/types'
import { useSettingsStore } from '@/stores/settingsStore'
import { firestore } from '@/lib/firebase'
import { getDocs, writeBatch } from 'firebase/firestore'
import { userColl } from '@/lib/paths'
import { useAuthStore } from '@/stores/authStore'
import {
  BACKUP_SCOPES, BackupFormatError, buildExport, exportFileName, importBackup, parseBackup,
  type BackupScope,
} from '@/lib/backup'
import { Button, Card, Icon, SegmentedControl, SelectField, SettingRow, TextField, WeekStrip } from '@/components/ds'
import { WEEKDAYS } from '@/lib/utils/tretinoin'
import { cn } from '@/lib/utils/cn'
import {
  AGE_RANGE,
  GENDER_OPTIONS,
  GOAL_OPTIONS,
  HEIGHT_RANGE_CM,
  WEIGHT_RANGE_KG,
} from '@/lib/utils/profile'

const DEFAULT_SETTINGS: UserSettings = {
  id: 'settings:default',
  unitSystem: 'metric',
  theme: 'light',
  nutritionTargets: { calories: 3300, protein: 120, carbs: 420, fat: 95, fiber: 35 },
  waterGoalMl: 2000,
}

/** Typed-confirmation phrase for the destructive reset, in place of a shared password. */
const RESET_CONFIRM_PHRASE = 'delete my data'

/**
 * Collections wiped by Reset. Reference data (foods, categories, presets,
 * sources, and your supplement list) is spared; the supplements you logged are
 * meals and go with them.
 */
const RESET_COLLECTIONS = [
  'meals', 'history', 'favorites', 'workouts', 'waterLogs', 'weights',
  'dailyNotes', 'tretinoinLogs', 'settings', 'deletedMeals',
] as const

/** How far the floating Save button sits above the tab bar: 18 inset + 64 pill + 12 gap. */
const SAVE_BAR_BOTTOM = 94

/**
 * Everything the Save button writes, in one comparable shape. Built from the
 * saved settings and from the fields alike, so "is there anything to save?"
 * is a plain comparison rather than a flag every input has to remember to set.
 */
function formFromSettings(s: UserSettings) {
  const t = s.nutritionTargets
  const d = DEFAULT_SETTINGS.nutritionTargets!
  return {
    calories: t?.calories ?? d.calories!,
    protein: t?.protein ?? d.protein!,
    carbs: t?.carbs ?? d.carbs!,
    fat: t?.fat ?? d.fat!,
    fiber: t?.fiber ?? d.fiber!,
    waterGoal: s.waterGoalMl ?? DEFAULT_SETTINGS.waterGoalMl!,
    gender: s.profile?.gender,
    age: s.profile?.age,
    heightCm: s.profile?.heightCm,
    weightKg: s.profile?.weightKg,
    goal: (s.profile?.goal ?? '') as GoalId | '',
    tretinoinMode: s.tretinoinSchedule?.mode ?? ('auto' as TretinoinScheduleMode),
    tretinoinDays: [...(s.tretinoinSchedule?.weekdays ?? [])].sort((a, b) => a - b),
    showSupplements: s.showSupplements !== false,
  }
}

type SettingsForm = ReturnType<typeof formFromSettings>

const sameForm = (a: SettingsForm, b: SettingsForm) => JSON.stringify(a) === JSON.stringify(b)

export default function Settings() {
  const settingsStore = useSettingsStore()
  const authUser = useAuthStore((s) => s.user)
  const authLoading = useAuthStore((s) => s.loading)
  const handleSignOut = useAuthStore((s) => s.signOut)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [calories, setCalories] = useState(3300)
  const [protein, setProtein] = useState(120)
  const [carbs, setCarbs] = useState(420)
  const [fat, setFat] = useState(95)
  const [fiber, setFiber] = useState(35)
  const [waterGoal, setWaterGoal] = useState(2000)
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>('light')
  const [gender, setGender] = useState<Gender | undefined>(undefined)
  const [age, setAge] = useState<number | undefined>(undefined)
  const [heightCm, setHeightCm] = useState<number | undefined>(undefined)
  const [weightKg, setWeightKg] = useState<number | undefined>(undefined)
  const [goal, setGoal] = useState<GoalId | ''>('')
  const [tretinoinMode, setTretinoinMode] = useState<TretinoinScheduleMode>('auto')
  const [tretinoinDays, setTretinoinDays] = useState<number[]>([])
  const [showSupplements, setShowSupplements] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const [resetConfirmText, setResetConfirmText] = useState('')
  const [resetting, setResetting] = useState(false)
  const [resetError, setResetError] = useState<string | null>(null)
  const resetPhraseMatches = resetConfirmText.trim() === RESET_CONFIRM_PHRASE
  const selectedDayNames = WEEKDAYS.filter((d) => tretinoinDays.includes(d.value))
    .map((d) => d.name)
    .join(', ')
  const [importStatus, setImportStatus] = useState<string | null>(null)
  const [exportStatus, setExportStatus] = useState<string | null>(null)
  const [exportScope, setExportScope] = useState<BackupScope>('all')
  const [importScope, setImportScope] = useState<BackupScope>('all')
  const [exporting, setExporting] = useState(false)
  const [importing, setImporting] = useState(false)

  useEffect(() => {
    settingsStore.load()
  }, [])

  useEffect(() => {
    if (settingsStore.settings) {
      const s = settingsStore.settings
      const f = formFromSettings(s)
      setCalories(f.calories)
      setProtein(f.protein)
      setCarbs(f.carbs)
      setFat(f.fat)
      setFiber(f.fiber)
      setWaterGoal(f.waterGoal)
      setTheme(s.theme ?? 'light')
      setGender(f.gender)
      setAge(f.age)
      setHeightCm(f.heightCm)
      setWeightKg(f.weightKg)
      setGoal(f.goal)
      setTretinoinMode(f.tretinoinMode)
      setTretinoinDays(f.tretinoinDays)
      setShowSupplements(f.showSupplements)
    }
  }, [settingsStore.settings])

  const currentForm: SettingsForm = {
    calories, protein, carbs, fat, fiber, waterGoal,
    gender, age, heightCm, weightKg, goal,
    tretinoinMode,
    tretinoinDays: [...tretinoinDays].sort((a, b) => a - b),
    showSupplements,
  }
  // Nothing to save until the stored settings have loaded to compare against.
  const isDirty = !!settingsStore.settings && !sameForm(currentForm, formFromSettings(settingsStore.settings))
  const showSaveBar = isDirty || saving || saved

  /**
   * Keeps a number field empty rather than forcing a 0 into it. An empty
   * profile value means 'not answered', which is not the same as zero.
   */
  const numberOrUndefined = (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed) return undefined
    const n = Number(trimmed)
    return Number.isFinite(n) ? n : undefined
  }

  const clamp = (n: number | undefined, range: { min: number; max: number }) =>
    n === undefined ? undefined : Math.min(range.max, Math.max(range.min, n))


  const handleSave = async () => {
    setSaving(true)
    const settings: UserSettings = {
      ...(settingsStore.settings ?? DEFAULT_SETTINGS),
      nutritionTargets: {
        calories: Math.max(0, calories),
        protein: Math.max(0, protein),
        carbs: Math.max(0, carbs),
        fat: Math.max(0, fat),
        fiber: Math.max(0, fiber),
      },
      waterGoalMl: Math.max(0, waterGoal),
      theme,
      profile: {
        // completedAt is preserved so saving here can never re-trigger the
        // first-run questions.
        ...settingsStore.settings?.profile,
        gender,
        age: clamp(age, AGE_RANGE),
        heightCm: clamp(heightCm, HEIGHT_RANGE_CM),
        weightKg: clamp(weightKg, WEIGHT_RANGE_KG),
        goal: goal || undefined,
      },
      tretinoinSchedule: {
        mode: tretinoinMode,
        // The chosen days are kept even while another mode is active, so
        // switching back does not make you pick them again.
        weekdays: [...tretinoinDays].sort((a, b) => a - b),
      },
      showSupplements,
    }
    setSaveFailed(false)
    await settingsStore.save(settings)
    setSaving(false)
    // The store keeps the error rather than throwing it.
    if (useSettingsStore.getState().error) {
      setSaveFailed(true)
      return
    }
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  const handleExport = async () => {
    setExportStatus(null)
    setExporting(true)
    try {
      const data = await buildExport(exportScope)
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = exportFileName(exportScope)
      a.click()
      URL.revokeObjectURL(url)
      setExportStatus(`Exported ${Math.max(1, Math.round(blob.size / 1024))} KB`)
    } catch {
      setExportStatus('Export failed')
    } finally {
      setExporting(false)
    }
    setTimeout(() => setExportStatus(null), 4000)
  }

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setImportStatus(null)
    const file = e.target.files?.[0]
    if (!file) return
    setImporting(true)
    try {
      const data = parseBackup(await file.text())
      const result = await importBackup(data, importScope)
      const total = Object.values(result.written).reduce((s, n) => s + n, 0)
      const notes = [
        result.existingSkipped > 0 && `${result.existingSkipped} meals already here were kept`,
        result.unmatchedItems > 0 && `${result.unmatchedItems} items had no matching food and carry no macros`,
      ].filter(Boolean)
      setImportStatus(`Imported ${total} records${notes.length ? `. ${notes.join('; ')}.` : '.'}`)
      settingsStore.load()
    } catch (err) {
      setImportStatus(err instanceof BackupFormatError ? `Import failed: ${err.message}` : 'Import failed')
    } finally {
      setImporting(false)
    }
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleReset = async () => {
    if (!resetPhraseMatches) return

    setResetting(true)
    setResetError(null)
    try {
      for (const name of RESET_COLLECTIONS) {
        const snap = await getDocs(userColl(name))
        if (snap.empty) continue
        let batch = writeBatch(firestore)
        let count = 0
        for (const d of snap.docs) {
          batch.delete(d.ref)
          count++
          if (count >= 490) {
            await batch.commit()
            batch = writeBatch(firestore)
            count = 0
          }
        }
        if (count > 0) await batch.commit()
      }

      setCalories(DEFAULT_SETTINGS.nutritionTargets!.calories!)
      setProtein(DEFAULT_SETTINGS.nutritionTargets!.protein!)
      setCarbs(DEFAULT_SETTINGS.nutritionTargets!.carbs!)
      setFat(DEFAULT_SETTINGS.nutritionTargets!.fat!)
      setFiber(DEFAULT_SETTINGS.nutritionTargets!.fiber!)
      setWaterGoal(DEFAULT_SETTINGS.waterGoalMl!)
      setTheme('light')
      setGender(undefined)
      setAge(undefined)
      setHeightCm(undefined)
      setWeightKg(undefined)
      setGoal('')
      setTretinoinMode('auto')
      setTretinoinDays([])
      setShowSupplements(true)

      /**
       * Reset wipes the settings collection, which takes the profile with it.
       * A fresh defaults document goes straight back, still marked as
       * completed — otherwise the next page load would drop the user into the
       * first-run questions, which is not what"reset my logs" asks for. The
       * answers themselves are gone; they are re-enterable above.
       */
      await settingsStore.save({
        ...DEFAULT_SETTINGS,
        profile: { completedAt: new Date().toISOString(), skipped: true },
        tretinoinSchedule: { mode: 'auto', weekdays: [] },
      })

      setConfirmReset(false)
      setResetConfirmText('')
    } catch (e: any) {
      setResetError(e?.message ?? 'Reset failed. Please try again.')
    } finally {
      setResetting(false)
    }
  }

  const cancelReset = () => {
    setConfirmReset(false)
    setResetConfirmText('')
    setResetError(null)
  }

  return (
    <>
      <div className="mb-5">
        <h1 className="title-1 text-black">Settings</h1>
      </div>

      <div className="space-y-6">
        <Card title="Account">
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <span className="grid size-11 shrink-0 place-items-center rounded-pill bg-surface-2 text-black">
                <Icon name="user" size={20} />
              </span>
              <div className="flex min-w-0 flex-col">
                {authUser?.displayName && (
                  <p className="truncate headline text-black">{authUser.displayName}</p>
                )}
                <p className="truncate subhead text-ink-2">{authUser?.email ?? '—'}</p>
              </div>
            </div>
            <div>
              <Button
                variant="secondary"
                size="sm"
                className="h-11"
                icon={<Icon name="logout" size={16} />}
                onClick={handleSignOut}
                disabled={authLoading}
              >
                Sign out
              </Button>
            </div>
          </div>
        </Card>

        <Card
          title="Your profile"
          description="Collected when you signed up. Edit it here at any time."
        >
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <p className="footnote text-ink-2">Gender</p>
              <SegmentedControl
                label="Gender"
                value={gender}
                onChange={setGender}
                options={GENDER_OPTIONS}
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <TextField
                label="Age"
                type="number"
                inputMode="numeric"
                min={AGE_RANGE.min}
                max={AGE_RANGE.max}
                value={age === undefined ? '' : String(age)}
                onChange={(e) => setAge(numberOrUndefined(e.target.value))}
                placeholder="--"
              />
              <TextField
                label="Height (cm)"
                type="number"
                inputMode="numeric"
                min={HEIGHT_RANGE_CM.min}
                max={HEIGHT_RANGE_CM.max}
                value={heightCm === undefined ? '' : String(heightCm)}
                onChange={(e) => setHeightCm(numberOrUndefined(e.target.value))}
                placeholder="--"
              />
              <TextField
                label="Weight (kg)"
                type="number"
                inputMode="decimal"
                step={0.1}
                min={WEIGHT_RANGE_KG.min}
                max={WEIGHT_RANGE_KG.max}
                value={weightKg === undefined ? '' : String(weightKg)}
                onChange={(e) => setWeightKg(numberOrUndefined(e.target.value))}
                placeholder="--"
                hint="Starting weight, not today's log"
              />
            </div>

            <SelectField
              label="Primary goal"
              value={goal}
              onChange={(e) => setGoal(e.target.value as GoalId | '')}
            >
              <option value="">Not set</option>
              {GOAL_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </SelectField>
          </div>
        </Card>

        <Card title="Nutrition targets">
          <div className="grid grid-cols-2 gap-4">
            <TextField
              label="Calories (kcal)"
              type="number"
              inputMode="numeric"
              min={0}
              step={50}
              value={String(calories)}
              onChange={(e) => setCalories(Number(e.target.value) || 0)}
            />
            <TextField
              label="Protein (g)"
              type="number"
              inputMode="numeric"
              min={0}
              step={5}
              value={String(protein)}
              onChange={(e) => setProtein(Number(e.target.value) || 0)}
            />
            <TextField
              label="Carbs (g)"
              type="number"
              inputMode="numeric"
              min={0}
              step={5}
              value={String(carbs)}
              onChange={(e) => setCarbs(Number(e.target.value) || 0)}
            />
            <TextField
              label="Fat (g)"
              type="number"
              inputMode="numeric"
              min={0}
              step={5}
              value={String(fat)}
              onChange={(e) => setFat(Number(e.target.value) || 0)}
            />
            <TextField
              label="Fiber (g)"
              type="number"
              inputMode="numeric"
              min={0}
              step={1}
              value={String(fiber)}
              onChange={(e) => setFiber(Number(e.target.value) || 0)}
            />
            <TextField
              label="Water (ml)"
              type="number"
              inputMode="numeric"
              min={0}
              step={100}
              value={String(waterGoal)}
              onChange={(e) => setWaterGoal(Number(e.target.value) || 0)}
            />
          </div>
        </Card>

        <Card
          title="Supplements"
          description="The Supplements row under your meals, and its chart on Analytics."
        >
          <SettingRow
            label="Show the Supplements row"
            description={
              showSupplements
                ? 'Shown on Home and Meals.'
                : 'Hidden. Anything already logged still counts in your totals.'
            }
            checked={showSupplements}
            onChange={setShowSupplements}
            className="-mx-4"
          />
        </Card>

        <Card
          title="Tretinoin schedule"
          description="When the tretinoin switch appears on your Dashboard and in History."
        >
          <div className="flex flex-col gap-4">
            <SegmentedControl
              label="Tretinoin schedule"
              value={tretinoinMode}
              onChange={setTretinoinMode}
              options={[
                { value: 'auto', label: 'Auto' },
                { value: 'weekdays', label: 'Chosen days' },
                { value: 'daily', label: 'Daily' },
              ]}
            />

            {tretinoinMode === 'auto' && (
              <p className="footnote text-ink-2">
                Every third night, counted from the last time you applied it. This is how
                GTrak has always worked.
              </p>
            )}

            {tretinoinMode === 'daily' && (
              <p className="footnote text-ink-2">The switch appears every day.</p>
            )}

            {tretinoinMode === 'weekdays' && (
              <div className="flex flex-col gap-2">
                <WeekStrip
                  multi
                  label="Days the tretinoin switch appears"
                  days={WEEKDAYS.map((d) => ({ value: d.value, letter: d.letter, name: d.name }))}
                  selected={tretinoinDays}
                  onSelect={(value) =>
                    setTretinoinDays((prev) =>
                      prev.includes(value) ? prev.filter((d) => d !== value) : [...prev, value],
                    )
                  }
                />
                <p className="footnote text-ink-2">
                  {tretinoinDays.length === 0
                    ? 'Pick at least one day, or the switch stays hidden.'
                    : `Appears on ${selectedDayNames}. Logs already saved are kept either way.`}
                </p>
              </div>
            )}
          </div>
        </Card>


        <Card title="Export data" description="Download a JSON file, read fresh from your account.">
          <div className="flex flex-col gap-3">
            <SelectField
              label="What to export"
              value={exportScope}
              onChange={(e) => setExportScope(e.target.value as BackupScope)}
              hint={BACKUP_SCOPES.find((o) => o.value === exportScope)?.exports}
              disabled={exporting}
            >
              {BACKUP_SCOPES.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </SelectField>
            <div className="flex items-center gap-3">
              <Button
                variant="secondary"
                size="sm"
                className="h-11"
                icon={<Icon name="download" size={16} />}
                onClick={handleExport}
                disabled={exporting}
                isLoading={exporting}
              >
                {exporting ? 'Exporting…' : 'Export'}
              </Button>
              {exportStatus && <span className="footnote text-ink-2">{exportStatus}</span>}
            </div>
          </div>
        </Card>

        <Card title="Import data" description="Upload a GTrak export. Only the part you pick is imported.">
          <div className="flex flex-col gap-3">
            <SelectField
              label="What to import"
              value={importScope}
              onChange={(e) => setImportScope(e.target.value as BackupScope)}
              hint={BACKUP_SCOPES.find((o) => o.value === importScope)?.imports}
              disabled={importing}
            >
              {BACKUP_SCOPES.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </SelectField>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              aria-label="Choose a GTrak export file"
              disabled={importing}
              className="w-full min-w-0 cursor-pointer footnote text-ink-2 file:mr-3 file:cursor-pointer file:rounded-pill file:border-0 file:bg-surface-2 file:px-4 file:py-2 file:btn-label file:text-black hover:file:bg-fill-strong"
              onChange={handleImport}
            />
            {importing && <span className="footnote text-ink-2">Importing…</span>}
            {importStatus && <span className="footnote text-ink-2">{importStatus}</span>}
          </div>
        </Card>

        <Card title="Reset app data" description="Clear all your user data (meals, history, settings, and tracking). Built-in foods remain.">
          {!confirmReset ? (
            <Button
              variant="secondary"
              size="sm"
              className="h-11 text-protein hover:text-protein"
              icon={<Icon name="trash" size={16} />}
              onClick={() => setConfirmReset(true)}
            >
              Reset All Data
            </Button>
          ) : (
            <div className="space-y-3">
              <p className="subhead text-ink-2">
                This permanently deletes your meals, history, tracking and settings. Your foods,
                categories and presets are kept. This cannot be undone.
              </p>
              <p className="subhead text-black">
                To confirm, type <span className="font-semibold">{RESET_CONFIRM_PHRASE}</span> below.
              </p>
              <TextField
                label={`Type"${RESET_CONFIRM_PHRASE}" to confirm`}
                isLabelHidden
                value={resetConfirmText}
                onChange={(e) => {
                  setResetConfirmText(e.target.value)
                  setResetError(null)
                }}
                placeholder={RESET_CONFIRM_PHRASE}
                disabled={resetting}
              />
              {resetError && <p className="footnote text-protein">{resetError}</p>}
              <div className="flex items-center gap-3">
                <Button variant="secondary" size="sm" className="h-11" onClick={cancelReset} disabled={resetting}>
                  Cancel
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  className="h-11 text-protein hover:text-protein"
                  onClick={handleReset}
                  disabled={!resetPhraseMatches || resetting}
                  isLoading={resetting}
                >
                  {resetting ? 'Deleting…' : 'Delete my data'}
                </Button>
              </div>
            </div>
          )}
        </Card>

        {/* Room to scroll the last card clear of the floating Save button. */}
        {showSaveBar && <div aria-hidden="true" className="h-14" />}
      </div>

      {/*
        Floating Save: appears as soon as anything differs from what is saved,
        centred over the tab bar, so it is never a scroll away from the field
        you just changed. Above the tab bar's z-40 so its scrim cannot cover it.
      */}
      <div
        className={cn(
          'pointer-events-none fixed inset-x-0 z-50 flex flex-col items-center gap-2 transition-all duration-200 ease-out',
          showSaveBar ? 'translate-y-0 opacity-100' : 'translate-y-4 opacity-0',
        )}
        style={{ bottom: SAVE_BAR_BOTTOM }}
        aria-live="polite"
      >
        {saveFailed && isDirty && !saving && (
          <p className="footnote rounded-pill bg-surface px-3 py-1 text-protein shadow-card">
            Couldn't save. Try again.
          </p>
        )}
        <Button
          size="md"
          className={cn('shadow-float', showSaveBar && 'pointer-events-auto')}
          onClick={handleSave}
          disabled={saving || !isDirty}
          isLoading={saving}
          tabIndex={showSaveBar ? 0 : -1}
          aria-hidden={!showSaveBar}
          icon={saved && !saving && !isDirty ? <Icon name="check" size={16} /> : undefined}
        >
          {saving ? 'Saving…' : saved && !isDirty ? 'Saved' : 'Save settings'}
        </Button>
      </div>
    </>
  )
}
