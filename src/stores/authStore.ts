import { create } from 'zustand'
import {
  completeRedirectSignIn,
  discardCurrentUser,
  observeAuth,
  sendPasswordReset,
  setRememberMe,
  signInWithEmail,
  signInWithGoogle,
  signOut as firebaseSignOut,
  signUpWithEmail,
  type AuthUser,
} from '@/lib/firebase'
import {
  providerFromId,
  SeatsFullError,
  SeatsMissingError,
  UsernameTakenError,
  usernameRepository,
  userRepository,
} from '@/lib/repositories'
import { provisionUser } from '@/lib/seed'
import { authErrorMessage } from '@/lib/utils/authErrors'
import { looksLikeEmail, normalizeUsername, usernameError } from '@/lib/utils/username'
import type { SeatCounter, UserProfile } from '@/types'

const SEATS_FULL_MESSAGE = 'All seats are full. Please wait for next round.'
const SEATS_MISSING_MESSAGE = 'Sign-ups are not open yet. Please try again later.'
const BAD_LOGIN_MESSAGE = 'Email, username or password is incorrect.'

/**
 * The username picked on the sign-up form. It can only be taken once the
 * profile exists, so init() claims it after provisioning.
 */
let pendingUsername: string | undefined

/** The sign-in field takes an email or a username; returns the email to use. */
async function resolveEmail(identifier: string): Promise<string | undefined> {
  if (looksLikeEmail(identifier)) return identifier.trim()
  const name = normalizeUsername(identifier)
  if (usernameError(name)) return undefined
  try {
    return await usernameRepository.lookupEmail(name)
  } catch (e) {
    // The usernames rule is not published yet (rules are pasted by hand).
    if ((e as { code?: string })?.code === 'permission-denied') {
      throw new Error('Username sign-in is not available yet. Use your email.')
    }
    throw e
  }
}

function isBadLogin(e: unknown) {
  const code = (e as { code?: string })?.code
  return code === 'auth/invalid-credential' || code === 'auth/wrong-password'
    || code === 'auth/user-not-found' || code === 'auth/invalid-email'
}

type AuthState = {
  user?: AuthUser
  profile?: UserProfile
  /** meta/seats, for the seats-remaining line on the sign-in screen. */
  seats?: SeatCounter
  /** False until the first auth state callback has landed — gates the app shell. */
  initialized: boolean
  loading: boolean
  error?: string | null
  notice?: string | null
  init: () => () => void
  loadSeats: () => Promise<void>
  signUp: (email: string, password: string, displayName?: string, username?: string) => Promise<void>
  /** `identifier` is an email or a username. */
  signIn: (identifier: string, password: string, remember?: boolean) => Promise<void>
  signInWithGoogle: (remember?: boolean) => Promise<void>
  signOut: () => Promise<void>
  resetPassword: (email: string) => Promise<void>
  /** Sets, changes or (with an empty name) removes the signed-in user's username. */
  setUsername: (name: string) => Promise<void>
  clearFeedback: () => void
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: undefined,
  profile: undefined,
  seats: undefined,
  initialized: false,
  loading: false,
  error: null,
  notice: null,

  /**
   * Single funnel for sign-in side effects. Sign-up / sign-in / Google all
   * resolve here, so the seat claim and provisioning run exactly once.
   */
  init: () => {
    completeRedirectSignIn().catch((e) => set({ error: authErrorMessage(e) }))

    return observeAuth(async (user) => {
      if (!user) {
        set({ user: undefined, profile: undefined, loading: false, initialized: true })
        return
      }

      set({ loading: true })
      try {
        const existing = await userRepository.getProfile(user.uid)

        // Creates the profile and takes a seat for a new user; a returning
        // user keeps the seat they already hold.
        await userRepository.claimSeat(user.uid, {
          email: user.email ?? undefined,
          displayName: user.displayName ?? undefined,
          photoURL: user.photoURL ?? undefined,
          provider: providerFromId(user.providerData[0]?.providerId),
          lastLoginAt: new Date().toISOString(),
        })

        await provisionUser(user.uid)
        if (!existing?.provisionedAt) await userRepository.markProvisioned(user.uid)

        // A username that was free when the form checked it can still be
        // taken by the time the account exists. The account is fine either
        // way, so this is a notice, not a failed sign-up.
        let notice: string | null = null
        const wanted = pendingUsername
        pendingUsername = undefined
        if (wanted && user.email) {
          try {
            await usernameRepository.claim(user.uid, user.email, wanted)
          } catch (e) {
            notice = e instanceof UsernameTakenError
              ? `@${wanted} was taken just now. Pick another username in Settings.`
              : `Your account is ready, but the username could not be saved. Set it in Settings.`
          }
        }

        const profile = await userRepository.getProfile(user.uid)
        set({ user, profile, loading: false, initialized: true, error: null, notice })
      } catch (e) {
        const message =
          e instanceof SeatsFullError ? SEATS_FULL_MESSAGE
          : e instanceof SeatsMissingError ? SEATS_MISSING_MESSAGE
          : authErrorMessage(e)
        await discardCurrentUser()
        set({
          user: undefined,
          profile: undefined,
          loading: false,
          initialized: true,
          error: message,
        })
      }
    })
  },

  /**
   * Reads the seat counter for the sign-in screen. Signed out, so meta/seats
   * has to be publicly readable; when it is not, the line just stays on its
   * static fallback rather than showing an error for something cosmetic.
   */
  loadSeats: async () => {
    try {
      const seats = await userRepository.getSeats()
      if (seats) set({ seats })
    } catch {
      // Leave `seats` undefined; the screen falls back to the static line.
    }
  },

  signUp: async (email: string, password: string, displayName?: string, username?: string) => {
    set({ loading: true, error: null, notice: null })
    try {
      const name = username ? normalizeUsername(username) : ''
      if (name) {
        const invalid = usernameError(name)
        if (invalid) throw new Error(invalid)
        if (!(await usernameRepository.isAvailable(name))) throw new UsernameTakenError()
      }
      pendingUsername = name || undefined
      await signUpWithEmail(email, password, displayName)
      // init()'s observer takes it from here.
    } catch (e) {
      pendingUsername = undefined
      set({
        loading: false,
        error: e instanceof UsernameTakenError ? 'That username is taken. Try another.' : authErrorMessage(e),
      })
    }
  },

  signIn: async (identifier: string, password: string, remember = true) => {
    set({ loading: true, error: null, notice: null })
    try {
      const email = await resolveEmail(identifier)
      if (!email) {
        set({ loading: false, error: BAD_LOGIN_MESSAGE })
        return
      }
      await setRememberMe(remember)
      await signInWithEmail(email, password)
    } catch (e) {
      set({ loading: false, error: isBadLogin(e) ? BAD_LOGIN_MESSAGE : authErrorMessage(e) })
    }
  },

  signInWithGoogle: async (remember = true) => {
    set({ loading: true, error: null, notice: null })
    try {
      await setRememberMe(remember)
      await signInWithGoogle()
    } catch (e) {
      set({ loading: false, error: authErrorMessage(e) })
    }
  },

  signOut: async () => {
    set({ loading: true, error: null, notice: null })
    try {
      await firebaseSignOut()
      // Hard reload so no previous user's data survives in any store.
      window.location.replace('/')
    } catch (e) {
      set({ loading: false, error: authErrorMessage(e) })
    }
  },

  resetPassword: async (email: string) => {
    set({ loading: true, error: null, notice: null })
    try {
      await sendPasswordReset(email)
      set({ loading: false, notice: `Password reset link sent to ${email.trim()}.` })
    } catch (e) {
      set({ loading: false, error: authErrorMessage(e) })
    }
  },

  setUsername: async (raw: string) => {
    const { user } = get()
    if (!user) throw new Error('Not signed in')
    const name = normalizeUsername(raw)
    if (name) {
      const invalid = usernameError(name)
      if (invalid) throw new Error(invalid)
      if (!user.email) throw new Error('This account has no email to sign in with.')
      await usernameRepository.claim(user.uid, user.email, name)
    } else {
      await usernameRepository.release(user.uid)
    }
    set({ profile: await userRepository.getProfile(user.uid) })
  },

  clearFeedback: () => {
    if (get().error || get().notice) set({ error: null, notice: null })
  },
}))
