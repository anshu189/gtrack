import { useEffect, useState } from 'react'
import { useDebounce } from './useDebounce'
import { usernameRepository } from '@/lib/repositories'
import { normalizeUsername, usernameError } from '@/lib/utils/username'

/**
 * empty: nothing typed. invalid: breaks the format rules (see `error`).
 * checking: waiting on the lookup. free / taken: the lookup's answer.
 * yours: the name the user already has. unknown: the lookup failed, so the
 * claim itself will decide.
 */
export type UsernameStatus = 'empty' | 'invalid' | 'checking' | 'free' | 'taken' | 'yours' | 'unknown'

/** Live format and availability check for a username field. */
export function useUsernameCheck(raw: string, uid?: string, current?: string) {
  const name = normalizeUsername(raw)
  const error = name ? usernameError(name) : undefined
  const debounced = useDebounce(name, 400)
  const [result, setResult] = useState<{ name: string; status: 'free' | 'taken' | 'unknown' } | null>(null)

  useEffect(() => {
    if (!debounced || usernameError(debounced) || debounced === current) return
    let live = true
    usernameRepository
      .isAvailable(debounced, uid)
      .then((free) => { if (live) setResult({ name: debounced, status: free ? 'free' : 'taken' }) })
      .catch(() => { if (live) setResult({ name: debounced, status: 'unknown' }) })
    return () => { live = false }
  }, [debounced, uid, current])

  let status: UsernameStatus
  if (!name) status = 'empty'
  else if (error) status = 'invalid'
  else if (name === current) status = 'yours'
  else if (result?.name === name) status = result.status
  else status = 'checking'

  return { name, status, error }
}
