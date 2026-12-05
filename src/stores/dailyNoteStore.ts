import { create } from 'zustand'
import type { DailyNote } from '@/types'
import { dailyNoteRepository } from '@/lib/repositories/dailyNoteRepository'

type DailyNoteState = {
  note?: DailyNote
  /** The date `note` belongs to, once that date has loaded. Until then `note` may be another day's. */
  loadedDate?: string
  loading: boolean
  error?: string | null
  loadByDate: (dateIso: string) => Promise<void>
  save: (note: DailyNote) => Promise<void>
  delete: (id: string) => Promise<void>
}

/**
 * Ordering guard. Every load and save takes a ticket; a load that finishes
 * after a newer load, or after a save for its own date, is stale and dropped.
 * Without this, coming back to Home right after typing could show the note as
 * it was before the last save.
 */
let ticket = 0
let latestLoad = 0
const lastSaveTicket = new Map<string, number>()

export const useDailyNoteStore = create<DailyNoteState>((set, get) => ({
  loading: false,
  error: null,

  loadByDate: async (dateIso: string) => {
    const mine = ++ticket
    latestLoad = mine
    set({ loading: true, error: null })
    try {
      const note = await dailyNoteRepository.getByDate(dateIso)
      if (mine !== latestLoad) return
      if ((lastSaveTicket.get(dateIso) ?? 0) > mine && get().loadedDate === dateIso) {
        set({ loading: false })
        return
      }
      set({ note, loadedDate: dateIso, loading: false })
    } catch (e: unknown) {
      if (mine !== latestLoad) return
      const message = e instanceof Error ? e.message : String(e)
      set({ loading: false, error: message })
    }
  },

  /**
   * Shows the note straight away, then writes it by id — no lookup first, so
   * the write starts immediately. Throws when the write fails, so the editor
   * can say so.
   */
  save: async (note: DailyNote) => {
    lastSaveTicket.set(note.date, ++ticket)
    if (get().loadedDate === note.date) set({ note })
    await dailyNoteRepository.add(note)
  },

  delete: async (id: string) => {
    await dailyNoteRepository.delete(id)
    set({ note: undefined })
  },
}))
