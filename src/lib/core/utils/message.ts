/** Text for a request that got no answer. */
export const NO_ANSWER = 'Cannot reach the server. Try again.'

// The server ends some texts with a hint for callers of the API.
const API_HINT = /[;,]? retry with force=true[^.]*\.?$/

/** Makes the first letter of a server text a capital and removes the API hint. A first word with other characters, such as a name, stays. */
export function sentence(text: string): string {
  const s = text.replace(API_HINT, '')
  return /^[a-z]+('s)?(?=[\s,.:;]|$)/.test(s) ? s[0].toUpperCase() + s.slice(1) : s
}

/** A server text with a full stop, for a place where another sentence comes after it. */
export function fullSentence(text: string): string {
  const s = sentence(text)
  return /[.!?]$/.test(s) ? s : `${s}.`
}

/** The text of a failed request for the user. */
export function errorText(e: unknown, fallback: string): string {
  if (e instanceof TypeError) return NO_ANSWER
  return sentence((e instanceof Error && e.message) || fallback)
}
