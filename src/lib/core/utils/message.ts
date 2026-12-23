/** Text for a request that got no answer. */
export const NO_ANSWER = 'Cannot reach the server. Try again.'

/** Makes the first letter of a server text a capital. A first word with other characters, such as a name, stays. */
export function sentence(text: string): string {
  return /^[a-z]+(?=[\s,.:;]|$)/.test(text) ? text[0].toUpperCase() + text.slice(1) : text
}

/** The text of a failed request for the user. */
export function errorText(e: unknown, fallback: string): string {
  if (e instanceof TypeError) return NO_ANSWER
  return sentence((e instanceof Error && e.message) || fallback)
}
