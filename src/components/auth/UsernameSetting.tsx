import { useState } from 'react'
import { TextField, TextLink } from '@/components/ds'
import { useUsernameCheck } from '@/hooks/useUsernameCheck'
import { UsernameChangeLimitError, UsernameTakenError } from '@/lib/repositories'
import { USERNAME_CHANGE_LIMIT, usernameChangesLeft } from '@/lib/utils/username'
import { useAuthStore } from '@/stores/authStore'

// Dev note, deliberately not shown in the UI: usernames/{name} is readable
// without signing in (the sign-in screen needs it), so someone technical who
// knows a username can read the email behind it straight from Firestore.
// The app itself never displays it.

/** "@" in the field's icon slot, so the name reads as a handle. */
export const AtSign = () => <span className="subhead leading-none">@</span>

/**
 * Account → Username. Saves on its own (not through the Settings save bar):
 * a username is an account change that takes effect at once, like signing out.
 * Only for accounts with a password — a Google-only account has no password to
 * pair a username with.
 */
export function UsernameSetting() {
  const user = useAuthStore((s) => s.user)
  const current = useAuthStore((s) => s.profile?.username)
  const changes = useAuthStore((s) => s.profile?.usernameChanges)
  const signupNotice = useAuthStore((s) => s.notice)
  const setUsername = useAuthStore((s) => s.setUsername)

  const [draft, setDraft] = useState(current ?? '')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)

  const check = useUsernameCheck(draft, user?.uid, current)

  const hasPassword = user?.providerData.some((p) => p.providerId === 'password') ?? false
  if (!hasPassword) {
    return (
      <p className="footnote text-ink-2">
        Username sign-in works with email and password accounts. This one signs in with Google.
      </p>
    )
  }

  const save = async (name: string) => {
    setSaving(true)
    setSaveError(null)
    setSaved(null)
    try {
      await setUsername(name)
      setDraft(name)
      setSaved(name ? `Saved. You can sign in with @${name}.` : 'Username removed. Sign in with your email.')
    } catch (e) {
      setSaveError(
        e instanceof UsernameTakenError ? 'That username is taken. Try another.'
        : e instanceof UsernameChangeLimitError ? 'You have used all your username changes.'
        : 'Couldn\'t save. Try again.',
      )
    } finally {
      setSaving(false)
    }
  }

  const firstPick = !current && changes === undefined
  const left = usernameChangesLeft(user?.uid, changes)
  const locked = !firstPick && left <= 0
  const canSave = !saving && !locked && (check.status === 'free' || check.status === 'unknown')

  // Changes are limited, so say what is left before anyone spends one.
  const allowance =
    left === Infinity ? null
    : firstPick ? `After you pick one, you can change it ${USERNAME_CHANGE_LIMIT} times.`
    : locked ? 'You have used all your username changes.'
    : `${left} ${left === 1 ? 'change' : 'changes'} left.`

  const error =
    saveError
    ?? check.error
    ?? (check.status === 'taken' ? 'That username is taken. Try another.' : undefined)

  const hint =
    saving ? 'Saving…'
    : check.status === 'checking' ? 'Checking…'
    : check.status === 'free' ? `@${check.name} is free.`
    : saved ?? (signupNotice && !current ? signupNotice : undefined)

  return (
    <div className="flex flex-col gap-2">
      <TextField
        label="Username"
        icon={<AtSign />}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value)
          setSaveError(null)
          setSaved(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && canSave) save(check.name)
        }}
        placeholder={current ? undefined : 'Pick a username to sign in with'}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        autoComplete="username"
        maxLength={21}
        readOnly={locked}
        hint={hint}
        error={error}
        action={locked ? undefined : { label: 'Save', onClick: () => save(check.name), disabled: !canSave }}
      />
      {(allowance || (current && !locked)) && (
        <p className="flex flex-wrap items-center gap-x-1.5 footnote text-ink-2">
          {allowance && <span>{allowance}</span>}
          {current && !locked && (
            <>
              {allowance && <span aria-hidden="true">·</span>}
              <TextLink onClick={() => save('')} disabled={saving}>
                {left === Infinity ? 'Remove username' : 'Remove username (uses a change)'}
              </TextLink>
            </>
          )}
        </p>
      )}
    </div>
  )
}
