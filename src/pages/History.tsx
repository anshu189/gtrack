import { useState, useEffect } from 'react'
import type { Meal, WaterLog, WeightEntry, DailyNote, WorkoutType } from '@/types'
import { mealRepository } from '@/lib/repositories/mealRepository'
import { workoutRepository } from '@/lib/repositories/workoutRepository'
import { waterRepository } from '@/lib/repositories/waterRepository'
import { weightRepository } from '@/lib/repositories/weightRepository'
import { dailyNoteRepository } from '@/lib/repositories/dailyNoteRepository'
import { tretinoinRepository } from '@/lib/repositories/tretinoinRepository'
import { foodRepository } from '@/lib/repositories/foodRepository'
import { nutritionCalculationService } from '@/lib/services/nutritionCalculation'
import { useMealsNutritionProgress } from '@/hooks/useNutrition'
import { useSettingsStore } from '@/stores/settingsStore'
import { useMealStore } from '@/stores/mealStore'
import { useSupplementStore } from '@/stores/supplementStore'
import { NutritionSummary } from '@/components/nutrition'
import { WorkoutLogging } from '@/components/tracking'
import { WaterLogging, WaterProgress } from '@/components/tracking'
import { WeightLogging } from '@/components/tracking'
import { TretinoinTracker } from '@/components/tracking'
import { SupplementList, UndoBanner } from '@/components/meal'
import { Button, Card, Chip, DatePicker, FOCUS, Icon, IconButton, MacroInline, MacroTiles } from '@/components/ds'
import { cn } from '@/lib/utils/cn'
import { formatNum } from '@/lib/utils/format'
import { mealItemGrams, mealTotals } from '@/lib/utils/nutrition'
import { getLastAppliedDate, showsTretinoin } from '@/lib/utils/tretinoin'
import {
  buildSupplementItems, isSupplementLog, quantitiesFrom, regularMeals, supplementLogId,
} from '@/lib/utils/supplements'
import type { TretinoinLog } from '@/types'

const DEFAULT_WATER_GOAL_ML = 2000

function getTodayIso() {
  return new Date().toISOString().split('T')[0]
}

export default function History() {
  const [selectedDate, setSelectedDate] = useState(getTodayIso())
  const [meals, setMeals] = useState<Meal[]>([])
  const [workout, setWorkout] = useState<WorkoutType | null>(null)
  const [waterLogs, setWaterLogs] = useState<WaterLog[]>([])
  const [waterTotal, setWaterTotal] = useState(0)
  const [weightEntry, setWeightEntry] = useState<WeightEntry | undefined>()
  const [dailyNote, setDailyNote] = useState<DailyNote | undefined>()
  const [tretinoinLogs, setTretinoinLogs] = useState<TretinoinLog[]>([])
  /** Every log, not just this day's — the auto schedule counts from the last one. */
  const [allTretinoinLogs, setAllTretinoinLogs] = useState<TretinoinLog[]>([])
  const [loading, setLoading] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const [editing, setEditing] = useState(false)
  const [hasChanges, setHasChanges] = useState(false)
  const [editWorkout, setEditWorkout] = useState<WorkoutType | null>(null)
  const [editWeight, setEditWeight] = useState(0)
  const [editWeightUnit, setEditWeightUnit] = useState<WeightEntry['unit']>('kg')
  const [editWeightNotes, setEditWeightNotes] = useState('')
  const [editNoteContent, setEditNoteContent] = useState('')
  const [waterChanged, setWaterChanged] = useState(false)
  /** Tretinoin as edited, written only on Save like every other field. */
  const [editTretApplied, setEditTretApplied] = useState(false)
  const [expandedMeals, setExpandedMeals] = useState<Set<string>>(new Set())
  const [resolvedFoodNames, setResolvedFoodNames] = useState<Record<string, string>>({})
  const [editSupplements, setEditSupplements] = useState<Record<string, number>>({})

  const settingsStore = useSettingsStore()
  const mealStore = useMealStore()
  const supplements = useSupplementStore((s) => s.supplements)
  const supplementsLoaded = useSupplementStore((s) => s.loaded)
  const loadSupplements = useSupplementStore((s) => s.load)

  /** The day's supplements live in `meals` too; the list shows them apart. */
  const dayMeals = regularMeals(meals)
  const supplementLog = meals.find(isSupplementLog)
  const loggedSupplements = quantitiesFrom(supplementLog)
  const knownSupplements = new Set(supplements.map((s) => s.id))
  const supplementOrphans = (supplementLog?.items ?? []).filter((it) => !knownSupplements.has(it.foodId))
  const showSupplements = settingsStore.settings?.showSupplements !== false || !!supplementLog
  const supplementsChanged = (() => {
    const ids = new Set([...Object.keys(editSupplements), ...Object.keys(loggedSupplements)])
    for (const id of ids) {
      if ((editSupplements[id] ?? 0) !== (loggedSupplements[id] ?? 0)) return true
    }
    return false
  })()

  useEffect(() => {
    if (!supplementsLoaded) loadSupplements()
  }, [supplementsLoaded, loadSupplements])
  const waterGoal = settingsStore.settings?.waterGoalMl ?? DEFAULT_WATER_GOAL_ML
  const [dismissedUndoIds, setDismissedUndoIds] = useState<Set<string>>(new Set())

  // From the meals on screen, so a saved edit shows in the totals at once.
  const { status: dailyStatus } = useMealsNutritionProgress(meals)

  useEffect(() => {
    settingsStore.load()
  }, [])

  useEffect(() => {
    loadDateData(selectedDate)
  }, [selectedDate])

  async function loadDateData(dateIso: string) {
    setLoading(true)
    try {
      const dayStart = dateIso.split('T')[0]
      const dayEnd = `${dayStart}T23:59:59.999Z`

      const [loadedMeals, loadedWorkout, loadedWaterLogs, loadedTotal, loadedWeight, loadedNote, loadedTretinoin, loadedAllTretinoin] = await Promise.all([
        mealRepository.listByDateRange(dayStart, dayEnd),
        workoutRepository.getByDate(dayStart),
        waterRepository.listByDate(dayStart),
        waterRepository.getTotalForDate(dayStart),
        weightRepository.getByDate(dayStart),
        dailyNoteRepository.getByDate(dayStart),
        tretinoinRepository.listByDate(dayStart),
        tretinoinRepository.listAll(),
      ])

      setMeals(loadedMeals)
      setWorkout(loadedWorkout?.type ?? null)
      setWaterLogs(loadedWaterLogs)
      setWaterTotal(loadedTotal)
      setWeightEntry(loadedWeight)
      setDailyNote(loadedNote)
      setTretinoinLogs(loadedTretinoin)
      setAllTretinoinLogs(loadedAllTretinoin)

      mealStore.loadDeleted()
    } finally {
      setLoading(false)
    }
  }

  const handlePreviousDay = () => {
    const prev = new Date(selectedDate)
    prev.setDate(prev.getDate() - 1)
    setSelectedDate(prev.toISOString().split('T')[0])
    setEditing(false)
    setHasChanges(false)
  }

  const handleNextDay = () => {
    const next = new Date(selectedDate)
    next.setDate(next.getDate() + 1)
    setSelectedDate(next.toISOString().split('T')[0])
    setEditing(false)
    setHasChanges(false)
  }

  const handleToday = () => {
    setSelectedDate(getTodayIso())
    setEditing(false)
    setHasChanges(false)
  }

  const handleAddWater = async (log: Partial<WaterLog>) => {
    const now = new Date().toISOString()
    const entry: WaterLog = {
      id: `water:${Date.now()}`,
      date: selectedDate,
      amount: log.amount ?? 250,
      unit: log.unit ?? 'ml',
      timestamp: now,
      createdAt: now,
    }
    await waterRepository.add(entry)
    setWaterLogs((prev) => [...prev, entry])
    setWaterTotal((prev) => prev + (log.amount ?? 0))
    if (editing) setWaterChanged(true)
  }

  const savedTretApplied = tretinoinLogs[0]?.applied ?? false

  const saveTretinoin = async (applied: boolean) => {
    const now = new Date().toISOString()
    const entry: TretinoinLog = {
      id: `tret:${selectedDate}`,
      date: selectedDate,
      applied,
      timestamp: now,
      createdAt: tretinoinLogs[0]?.createdAt ?? now,
      updatedAt: now,
    }
    await tretinoinRepository.add(entry)
    setTretinoinLogs([entry])
  }

  const handleDeleteWaterLog = async (id: string) => {
    const log = waterLogs.find((w) => w.id === id)
    if (!log) return
    await waterRepository.delete(id)
    setWaterLogs((prev) => prev.filter((w) => w.id !== id))
    setWaterTotal((prev) => prev - log.amount)
    if (editing) setWaterChanged(true)
  }

  const handleSaveWeight = async (entry: WeightEntry) => {
    const saved = await weightRepository.upsert(entry)
    setWeightEntry(saved)
  }

  const handleDeleteMeal = async (mealId: string) => {
    await mealStore.removeWithUndo(mealId)
    setMeals((prev) => prev.filter((m) => m.id !== mealId))
  }

  const handleUndo = (deleteId: string) => {
    mealStore.restoreDeleted(deleteId)
    const entry = mealStore.deletedMeals.find((d) => d.id === deleteId)
    if (entry) setMeals((prev) => [...prev, entry.meal])
  }

  const handleDismissUndo = (deleteId: string) => {
    setDismissedUndoIds((prev) => new Set(prev).add(deleteId))
  }

  const handleDeleteDay = async () => {
    const dayStart = selectedDate.split('T')[0]

    await Promise.all([
      ...meals.map((m) => mealRepository.delete(m.id)),
      workout ? workoutRepository.delete(`workout:${dayStart}`) : Promise.resolve(),
      ...waterLogs.map((w) => waterRepository.delete(w.id)),
      weightEntry ? weightRepository.delete(weightEntry.id) : Promise.resolve(),
      dailyNote ? dailyNoteRepository.delete(dailyNote.id) : Promise.resolve(),
    ])

    setMeals([])
    setWorkout(null)
    setWaterLogs([])
    setWaterTotal(0)
    setWeightEntry(undefined)
    setDailyNote(undefined)
    setConfirmDelete(false)
    setEditing(false)
    setHasChanges(false)
  }

  const handleEditLog = () => {
    setEditWorkout(workout)
    setEditWeight(weightEntry?.weight ?? 0)
    setEditWeightUnit(weightEntry?.unit ?? 'kg')
    setEditWeightNotes(weightEntry?.notes ?? '')
    setEditNoteContent(dailyNote?.content ?? '')
    setEditSupplements(loggedSupplements)
    setEditTretApplied(savedTretApplied)
    setWaterChanged(false)
    setEditing(true)
    setHasChanges(false)
  }

  useEffect(() => {
    if (!editing) return
    const weightChanged = editWeight !== (weightEntry?.weight ?? 0) ||
      editWeightUnit !== (weightEntry?.unit ?? 'kg') ||
      editWeightNotes !== (weightEntry?.notes ?? '')
    const workoutChanged = editWorkout !== workout
    const noteChanged = editNoteContent !== (dailyNote?.content ?? '')
    const tretChanged = editTretApplied !== savedTretApplied
    setHasChanges(weightChanged || workoutChanged || noteChanged || waterChanged || supplementsChanged || tretChanged)
  }, [editing, editWorkout, editWeight, editWeightUnit, editWeightNotes, editNoteContent, workout, weightEntry, dailyNote, waterChanged, supplementsChanged, editTretApplied, savedTretApplied])

  const toggleMealExpand = (mealId: string) => {
    setExpandedMeals((prev) => {
      const next = new Set(prev)
      if (next.has(mealId)) next.delete(mealId)
      else next.add(mealId)
      return next
    })
  }

  useEffect(() => {
    const allItems = meals.flatMap((m) => m.items ?? [])
    const unresolved = allItems.filter((it) => !it.name)
    if (unresolved.length === 0) return
    let cancelled = false
    const resolve = async () => {
      const names: Record<string, string> = {}
      for (const it of unresolved) {
        if (resolvedFoodNames[it.foodId]) continue
        try {
          const food = await foodRepository.getById(it.foodId)
          if (food) names[it.foodId] = food.name
        } catch { /* skip */ }
      }
      if (!cancelled && Object.keys(names).length > 0) {
        setResolvedFoodNames((prev) => ({ ...prev, ...names }))
      }
    }
    resolve()
    return () => { cancelled = true }
  }, [meals])

  const handleUpdateLog = async () => {
    const now = new Date().toISOString()

    if (editWorkout !== workout && editWorkout) {
      const entry = {
        id: `workout:${selectedDate}`,
        date: selectedDate,
        type: editWorkout,
        createdAt: now,
        updatedAt: now,
      }
      await workoutRepository.upsert(entry)
      setWorkout(editWorkout)
    }

    if (editWeight > 0 && (editWeight !== (weightEntry?.weight ?? 0) ||
      editWeightUnit !== (weightEntry?.unit ?? 'kg') ||
      editWeightNotes !== (weightEntry?.notes ?? ''))) {
      const saved = await weightRepository.upsert({
        id: weightEntry?.id ?? `weight:${selectedDate}`,
        date: selectedDate,
        weight: editWeight,
        unit: editWeightUnit,
        notes: editWeightNotes.trim() || undefined,
        createdAt: weightEntry?.createdAt ?? now,
        updatedAt: now,
      })
      setWeightEntry(saved)
    }

    if (editNoteContent !== (dailyNote?.content ?? '')) {
      await dailyNoteRepository.upsert({
        id: dailyNote?.id ?? `note:${selectedDate}`,
        date: selectedDate,
        content: editNoteContent,
        createdAt: dailyNote?.createdAt ?? now,
        updatedAt: now,
      })
      setDailyNote((prev) => ({
        id: prev?.id ?? `note:${selectedDate}`,
        date: selectedDate,
        content: editNoteContent,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      }))
    }

    if (editTretApplied !== savedTretApplied) {
      await saveTretinoin(editTretApplied)
    }

    if (supplementsChanged) {
      // Same rule as the Supplements row: the day's document is rebuilt whole,
      // and removed when nothing is left in it.
      const id = supplementLogId(selectedDate)
      const items = buildSupplementItems(supplements, editSupplements, supplementLog?.items)
      if (items.length === 0) {
        if (supplementLog) await mealRepository.delete(id)
        setMeals((prev) => prev.filter((m) => m.id !== id))
      } else {
        const meal: Meal = {
          id,
          kind: 'supplements',
          name: 'Supplements',
          loggedAt: `${selectedDate}T12:00:00Z`,
          items,
          createdAt: supplementLog?.createdAt ?? now,
          updatedAt: now,
        }
        await mealRepository.add(meal)
        setMeals((prev) => [...prev.filter((m) => m.id !== id), meal])
      }
    }

    setEditing(false)
    setHasChanges(false)
    setWaterChanged(false)
  }

  const handleCancelEdit = async () => {
    setEditing(false)
    setHasChanges(false)
    setWaterChanged(false)
    await loadDateData(selectedDate)
  }

  const isToday = selectedDate === getTodayIso()

  function renderWorkout() {
    if (!workout) return <p className="footnote text-ink-2">No workout logged</p>
    const labels: Record<string, string> = { push: 'Push', pull: 'Pull', legs: 'Legs', rest: 'Rest' }
    return <p className="body-text text-black">{labels[workout] ?? workout}</p>
  }

  function renderWaterLogs() {
    if (waterLogs.length === 0) return <p className="footnote text-ink-2">No water logged</p>
    return (
      <div className="flex flex-wrap gap-1.5">
        {waterLogs.map((log) => (
          <Chip key={log.id} variant="water">
            {log.amount} {log.unit}
          </Chip>
        ))}
      </div>
    )
  }

  function renderWeight() {
    if (!weightEntry || !weightEntry.weight) return <p className="footnote text-ink-2">No weight logged</p>
    return (
      <div>
        <p className="body-text text-black">{weightEntry.weight} {weightEntry.unit}</p>
        {weightEntry.notes && (
          <p className="mt-1 footnote text-ink-2">{weightEntry.notes}</p>
        )}
      </div>
    )
  }

  function renderNote() {
    if (!dailyNote?.content) return <p className="text-base text-ink-2">No notes</p>
    return <p className="text-base whitespace-pre-wrap text-black">{dailyNote.content}</p>
  }

  return (
    <>
      <div className="mb-5 flex items-center justify-between gap-4">
        <h1 className="title-1 text-black">History</h1>
        {!isToday && (
          <Button size="sm" variant="ghost" onClick={handleToday}>
            Back to today
          </Button>
        )}
      </div>

      <div className="mb-6 flex items-center gap-2">
        <IconButton
          label="Previous day"
          icon={<Icon name="chevron-left" size={20} />}
          onClick={handlePreviousDay}
        />
        <DatePicker
          label="Select date"
          value={selectedDate}
          onChange={(next) => {
            setSelectedDate(next)
            setEditing(false)
            setHasChanges(false)
            setWaterChanged(false)
          }}
          max={getTodayIso()}
          fullWidth
          className="flex-1"
        />
        <IconButton
          label="Next day"
          icon={<Icon name="chevron-right" size={20} />}
          onClick={handleNextDay}
          disabled={isToday}
          className="disabled:bg-surface-2 disabled:opacity-40"
        />
      </div>

      {loading ? (
        <p className="py-12 text-center text-sm text-ink-2">Loading...</p>
      ) : (
        <div className="space-y-6">
          <UndoBanner
            entries={mealStore.deletedMeals}
            dismissedIds={dismissedUndoIds}
            onDismiss={handleDismissUndo}
            onUndo={handleUndo}
          />

          {dailyStatus && (
            <Card title="Nutrition">
              <NutritionSummary status={dailyStatus} />
            </Card>
          )}

          <Card title={`Meals (${dayMeals.length})`}>
            {dayMeals.length === 0 ? (
              <p className="footnote text-ink-2">No meals logged for this day.</p>
            ) : (
              <div className="space-y-2">
                {dayMeals.map((meal) => {
                  const mealNutrition = nutritionCalculationService.calculateMealNutrition(meal)
                  const totals = mealTotals(meal.items)
                  const expanded = expandedMeals.has(meal.id)
                  return (
                    <div key={meal.id} className="overflow-hidden rounded-md bg-surface-2">
                      <div className="flex items-center gap-2 p-3">
                        <button
                          type="button"
                          onClick={() => toggleMealExpand(meal.id)}
                          aria-expanded={expanded}
                          className={cn('flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-sm text-left', FOCUS)}
                        >
                          <span className="min-w-0 truncate footnote capitalize text-black">{meal.name ?? 'Meal'}</span>
                          <span className="flex shrink-0 items-center gap-2 text-ink-2">
                            <span className="inline-flex items-center gap-1 caption">
                              <Icon name="flame" size={13} />
                              {formatNum(mealNutrition.calories)} kcal
                            </span>
                            <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={16} />
                          </span>
                        </button>
                        {editing && (
                          <IconButton
                            variant="ghost"
                            size={32}
                            label={`Delete ${meal.name ?? 'meal'}`}
                            icon={<Icon name="trash" size={15} />}
                            className="hover:text-protein"
                            onClick={() => handleDeleteMeal(meal.id)}
                          />
                        )}
                      </div>
                      {expanded && meal.items && meal.items.length > 0 && (
                        <div className="border-t border-line px-3 pb-3 pt-3">
                          <MacroTiles
                            protein={`${formatNum(totals.protein)}g`}
                            carbs={`${formatNum(totals.carbs)}g`}
                            fat={`${formatNum(totals.fat)}g`}
                            className="mb-3"
                          />
                          <div className="flex flex-col gap-2">
                            {meal.items.map((it) => {
                              const displayName = it.name ?? resolvedFoodNames[it.foodId] ?? it.foodId.split(':').pop()
                              const multiplier = mealItemGrams(it) / 100
                              const n = it.nutrition
                              return (
                                <div key={it.id} className="flex flex-col gap-1 rounded-sm bg-surface px-3 py-2">
                                  <div className="flex items-baseline justify-between gap-2">
                                    <span className="min-w-0 truncate caption text-black">{displayName}</span>
                                    <span className="shrink-0 caption text-ink-2">
                                      {it.quantity}{it.unit} · {n ? formatNum(n.calories * multiplier) : '0'} kcal
                                    </span>
                                  </div>
                                  <MacroInline
                                    protein={`${n ? formatNum(n.protein * multiplier) : '0'}g`}
                                    carbs={`${n ? formatNum(n.carbs * multiplier) : '0'}g`}
                                    fat={`${n ? formatNum(n.fat * multiplier) : '0'}g`}
                                  />
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            {/* Same place as on Home: pinned under the meals. Read-only until
                Edit, then counters that save with the rest of the day. */}
            {showSupplements && (
              <div className="mt-4 flex flex-col gap-2 rounded-md bg-surface-2 p-3">
                <p className="footnote text-black">Supplements</p>
                {editing ? (
                  <SupplementList
                    supplements={supplements}
                    quantities={editSupplements}
                    orphans={supplementOrphans}
                    onChange={(s, q) => setEditSupplements((prev) => ({ ...prev, [s.id]: q }))}
                  />
                ) : (
                  <SupplementList
                    supplements={supplements}
                    quantities={loggedSupplements}
                    orphans={supplementOrphans}
                  />
                )}
              </div>
            )}
          </Card>

          <Card title="Workout">
            {editing ? (
              <WorkoutLogging selectedType={editWorkout ?? undefined} onSelect={setEditWorkout} />
            ) : (
              renderWorkout()
            )}
          </Card>

          <Card title="Water Intake">
            {editing ? (
              <>
                <WaterLogging onAdd={(log) => {
                  handleAddWater(log)
                }} />
                <div className="mt-4">
                  <WaterProgress current={waterTotal} goal={waterGoal} unit="ml" />
                </div>
                {waterLogs.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1">
                    {waterLogs.map((log) => (
                      <Chip
                        key={log.id}
                        variant="water"
                        onRemove={() => handleDeleteWaterLog(log.id)}
                        removeLabel={`Remove ${log.amount} ${log.unit}`}
                      >
                        {log.amount} {log.unit}
                      </Chip>
                    ))}
                  </div>
                )}
              </>
            ) : (
              renderWaterLogs()
            )}
          </Card>

          {(tretinoinLogs.length > 0 ||
            showsTretinoin(
              selectedDate,
              settingsStore.settings?.tretinoinSchedule,
              getLastAppliedDate(allTretinoinLogs),
            )) && (
            <Card title="Tretinoin">
              <TretinoinTracker
                todayLog={editing ? { applied: editTretApplied } : tretinoinLogs[0] ?? null}
                onToggle={editing ? setEditTretApplied : () => {}}
              />
            </Card>
          )}

          <Card title="Weight">
            {editing ? (
              <WeightLogging
                todayEntry={weightEntry}
                date={selectedDate}
                onSave={handleSaveWeight}
                showButton={false}
                weight={editWeight}
                unit={editWeightUnit}
                notes={editWeightNotes}
                onWeightChange={setEditWeight}
                onUnitChange={setEditWeightUnit}
                onNotesChange={setEditWeightNotes}
              />
            ) : (
              renderWeight()
            )}
          </Card>

          <Card title="Daily Notes">
            {editing ? (
              <textarea
                className="w-full resize-none border border-line px-3 py-2 text-sm"
                placeholder="No notes for this day."
                value={editNoteContent}
                onChange={(e) => setEditNoteContent(e.target.value)}
                rows={4}
                aria-label="Daily note"
              />
            ) : (
              renderNote()
            )}
          </Card>

          <div className="flex flex-col gap-3 pt-2">
            {editing ? (
              <div className="flex items-center gap-3">
                <Button variant="secondary" className="flex-1" onClick={handleCancelEdit}>
                  Cancel
                </Button>
                <Button
                  className="flex-1"
                  onClick={handleUpdateLog}
                  disabled={!hasChanges}
                >
                  {hasChanges ? 'Save changes' : 'No changes'}
                </Button>
              </div>
            ) : (
              <Button variant="secondary" block icon={<Icon name="pencil" size={16} />} onClick={handleEditLog}>
                Edit Log
              </Button>
            )}

            {!confirmDelete ? (
              <Button
                variant="secondary"
                block
                className="text-protein hover:text-protein"
                icon={<Icon name="trash" size={16} />}
                onClick={() => setConfirmDelete(true)}
              >
                Delete Entire Day
              </Button>
            ) : (
              <div className="flex items-center gap-3">
                <Button variant="secondary" className="flex-1" onClick={() => setConfirmDelete(false)}>
                  Cancel
                </Button>
                <Button
                  variant="secondary"
                  className="flex-1 text-protein hover:text-protein"
                  onClick={handleDeleteDay}
                >
                  Confirm Delete
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}