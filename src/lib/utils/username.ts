/**
 * Usernames are an optional second way to sign in. They are stored lowercase,
 * 3–20 characters of a–z, 0–9, dot and underscore, starting with a letter or
 * a number. They never contain "@", which is how the sign-in field tells a
 * username from an email.
 *
 * Keep the pattern in step with the usernames rule in firestore.rules.
 */
export const USERNAME_MIN = 3
export const USERNAME_MAX = 20

/** "  @Anshu " -> "anshu" */
export function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@/, '').toLowerCase()
}

/** Why a normalized username is not allowed, or undefined when it is. */
export function usernameError(name: string): string | undefined {
  if (!name) return 'Enter a username.'
  if (name.length < USERNAME_MIN) return `Use at least ${USERNAME_MIN} characters.`
  if (name.length > USERNAME_MAX) return `Use ${USERNAME_MAX} characters or fewer.`
  if (!/^[a-z0-9_.]+$/.test(name)) return 'Use only letters, numbers, dots and underscores.'
  if (!/^[a-z0-9]/.test(name)) return 'Start with a letter or a number.'
  return undefined
}

/** True for "me@x.com", false for "anshu" and "@anshu". */
export function looksLikeEmail(identifier: string): boolean {
  return identifier.trim().indexOf('@') > 0
}

/**
 * Picking a first username is free; after that a user may change or remove it
 * this many times. Counted in profile.usernameChanges and enforced by
 * firestore.rules, which must use the same number.
 */
export const USERNAME_CHANGE_LIMIT = 2

/**
 * Accounts with no change limit (the founder). UIDs, not emails: this file and
 * firestore.rules are public in the repo. Keep in step with isFounder() there.
 */
export const UNLIMITED_USERNAME_UIDS: readonly string[] = ['7rmNkvfzwacX6kAUCU5u3hhpZcm1']

export function hasUnlimitedUsernameChanges(uid?: string): boolean {
  return !!uid && UNLIMITED_USERNAME_UIDS.includes(uid)
}

/**
 * How many more times the user can change or remove their username, or
 * Infinity. `changes` is profile.usernameChanges: absent until a first
 * username is set, then 0, then +1 per change or removal.
 */
export function usernameChangesLeft(uid: string | undefined, changes: number | undefined): number {
  if (hasUnlimitedUsernameChanges(uid)) return Infinity
  if (changes === undefined) return USERNAME_CHANGE_LIMIT
  return Math.max(0, USERNAME_CHANGE_LIMIT - changes)
}
