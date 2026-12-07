import { deleteField, doc, getDoc, runTransaction } from 'firebase/firestore'
import { firestore } from '@/lib/firebase'
import { profileDoc } from '@/lib/paths'
import { usernameChangesLeft } from '@/lib/utils/username'

/**
 * usernames/{name} -> { uid, email }. The one public lookup that lets someone
 * sign in with a username: the sign-in screen reads it before anyone is
 * signed in, to find the email to sign in with. The rules allow reading one
 * name at a time but never listing them, and only let an account hold one name
 * and a name belong to one account.
 */
export const USERNAMES = 'usernames'

export class UsernameTakenError extends Error {
  constructor() {
    super('That username is taken')
    this.name = 'UsernameTakenError'
  }
}

export class UsernameChangeLimitError extends Error {
  constructor() {
    super('No username changes left')
    this.name = 'UsernameChangeLimitError'
  }
}

export interface UsernameRecord {
  uid: string
  email: string
  createdAt: string
}

function usernameDoc(name: string) {
  return doc(firestore, USERNAMES, name)
}

/**
 * The profile's usernameChanges after this write: 0 for a first-ever username,
 * otherwise one more than before. Throws when no changes are left.
 */
function nextChangeCount(uid: string, current: string | undefined, changes: number | undefined): number {
  if (!current && changes === undefined) return 0
  if (usernameChangesLeft(uid, changes) <= 0) throw new UsernameChangeLimitError()
  return (changes ?? 0) + 1
}

export interface UsernameRepository {
  lookupEmail(name: string): Promise<string | undefined>
  isAvailable(name: string, uid?: string): Promise<boolean>
  claim(uid: string, email: string, name: string): Promise<void>
  release(uid: string): Promise<void>
}

export class FirestoreUsernameRepository implements UsernameRepository {
  async lookupEmail(name: string) {
    const snap = await getDoc(usernameDoc(name))
    return snap.exists() ? (snap.data() as UsernameRecord).email : undefined
  }

  /** Free, or already held by `uid`. */
  async isAvailable(name: string, uid?: string) {
    const snap = await getDoc(usernameDoc(name))
    return !snap.exists() || (!!uid && (snap.data() as UsernameRecord).uid === uid)
  }

  /**
   * Gives `name` to the user, releasing the name they held before, in one
   * commit with the profile's `username` field so the two never disagree.
   * Throws UsernameTakenError when someone else holds it.
   */
  async claim(uid: string, email: string, name: string) {
    const now = new Date().toISOString()
    await runTransaction(firestore, async (tx) => {
      const profileRef = profileDoc(uid)
      const nameRef = usernameDoc(name)
      const profileSnap = await tx.get(profileRef)
      const nameSnap = await tx.get(nameRef)

      const current = profileSnap.data()?.username as string | undefined
      const changes = profileSnap.data()?.usernameChanges as number | undefined
      if (current === name) return
      const usernameChanges = nextChangeCount(uid, current, changes)
      if (nameSnap.exists()) throw new UsernameTakenError()

      const record: UsernameRecord = { uid, email, createdAt: now }
      tx.set(nameRef, record)
      if (current) tx.delete(usernameDoc(current))
      tx.update(profileRef, { username: name, usernameChanges, updatedAt: now })
    })
  }

  /** Removes the user's username, so they sign in by email only. */
  async release(uid: string) {
    const now = new Date().toISOString()
    await runTransaction(firestore, async (tx) => {
      const profileRef = profileDoc(uid)
      const profileSnap = await tx.get(profileRef)
      const current = profileSnap.data()?.username as string | undefined
      const changes = profileSnap.data()?.usernameChanges as number | undefined
      if (!current) return
      const usernameChanges = nextChangeCount(uid, current, changes)
      tx.delete(usernameDoc(current))
      tx.update(profileRef, { username: deleteField(), usernameChanges, updatedAt: now })
    })
  }
}

export const usernameRepository = new FirestoreUsernameRepository()
