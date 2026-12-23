export const MAX_PASSKEYS = 4
export const MAX_PASSKEY_LABEL = 64

/** Runs a passkey dialog of the browser. A failure gives a short text of our own, and the cause has the text of the browser. */
export async function passkeyDialog<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : ''
    const message = name === 'NotAllowedError' || name === 'AbortError' ? 'The passkey dialog was cancelled or timed out. Try again.'
      : name === 'InvalidStateError' ? 'This device already has a passkey for your account.'
      : 'This browser or device cannot use the passkey.'
    console.warn('Passkey dialog failed:', cause)
    throw new Error(message, { cause })
  }
}
