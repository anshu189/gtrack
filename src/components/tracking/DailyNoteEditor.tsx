import { useCallback, useEffect, useRef, useState } from 'react'
import { TextArea } from '@/components/ds'
import type { DailyNote } from '@/types'

interface DailyNoteEditorProps {
  date: string
  note?: DailyNote
  /** False until this date's note has loaded. Typing before then could overwrite it. */
  ready: boolean
  onSave: (note: DailyNote) => Promise<void> | void
}

const AUTOSAVE_MS = 600

/** Marks a failed save, so the text never matches it and the next chance retries. */
const FAILED = '\u0000failed'

type Status = 'idle' | 'saving' | 'saved' | 'error'

/**
 * Auto-saving note for one day.
 *
 * What is on screen is the truth while you type. Saving runs AUTOSAVE_MS after
 * the last keystroke, and immediately when you leave: switching tab, putting
 * the app in the background, or changing day. The stored note only replaces
 * the text when there are no unsaved edits, so a save finishing mid-sentence
 * can never wipe what you typed after it.
 */
export const DailyNoteEditor = ({ date, note, ready, onSave }: DailyNoteEditorProps) => {
  const [content, setContent] = useState(note?.content ?? '')
  const [status, setStatus] = useState<Status>('idle')

  const contentRef = useRef(content)
  /** What the database holds, or is being sent: the text has unsaved edits when it differs. */
  const savedRef = useRef(note?.content ?? '')
  const noteRef = useRef(note)
  const readyRef = useRef(ready)
  const onSaveRef = useRef(onSave)

  useEffect(() => {
    noteRef.current = note
    readyRef.current = ready
    onSaveRef.current = onSave
  }, [note, ready, onSave])

  // Take the stored note when it arrives, unless you have unsaved edits.
  useEffect(() => {
    const incoming = note?.content ?? ''
    if (contentRef.current === savedRef.current) {
      contentRef.current = incoming
      setContent(incoming)
    }
    savedRef.current = incoming
  }, [note?.content])

  const save = useCallback((text: string) => {
    const current = noteRef.current
    const now = new Date().toISOString()
    savedRef.current = text
    setStatus('saving')
    Promise.resolve(
      onSaveRef.current({
        id: current?.id ?? `note:${date}`,
        date,
        content: text,
        createdAt: current?.createdAt ?? now,
        updatedAt: now,
      }),
    )
      .then(() => {
        if (savedRef.current === text) setStatus('saved')
      })
      .catch(() => {
        if (savedRef.current !== text) return
        savedRef.current = FAILED
        setStatus('error')
      })
  }, [date])

  // Autosave after a pause in typing.
  useEffect(() => {
    if (!ready || content === savedRef.current) return
    const t = window.setTimeout(() => save(content), AUTOSAVE_MS)
    return () => window.clearTimeout(t)
  }, [content, ready, save])

  // Save at once when leaving: unmount (tab or day change), or the app going to the background.
  useEffect(() => {
    const flush = () => {
      if (readyRef.current && contentRef.current !== savedRef.current) save(contentRef.current)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', flush)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [save])

  const hint = !ready
    ? 'Loading…'
    : status === 'saving' ? 'Saving…'
    : status === 'saved' && content === savedRef.current ? 'Saved'
    : undefined

  return (
    <TextArea
      label="Daily note"
      isLabelHidden
      value={content}
      disabled={!ready}
      onChange={(e) => {
        contentRef.current = e.target.value
        setContent(e.target.value)
      }}
      placeholder="Nothing noted yet. Write what mattered today."
      rows={4}
      hint={hint}
      error={status === 'error' ? "Couldn't save. It will try again when you edit or leave." : undefined}
    />
  )
}

export default DailyNoteEditor
