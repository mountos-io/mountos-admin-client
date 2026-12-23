// Tells the login page why the user is there. A flag of this tab, so the address stays clean.
const KEY = 'mountos_session_ended'

let signingOut = false

/** While the user signs out, a refused request is not a session that ended somewhere else. */
export function setSigningOut(on: boolean) { signingOut = on }

export function markSessionEnded() {
  if (!signingOut) sessionStorage.setItem(KEY, '1')
}

/** Returns true one time after markSessionEnded. */
export function takeSessionEnded(): boolean {
  const ended = sessionStorage.getItem(KEY) !== null
  sessionStorage.removeItem(KEY)
  return ended
}
