import { expect, it } from 'vitest'
import { render, screen } from '@testing-library/svelte'
import TotpSetupFlow from './TotpSetupFlow.svelte'

it.each([
  [true, 'Two-factor authentication is required for this account. Scan this in your authenticator app'],
  [false, 'Scan this in your authenticator app'],
])('the text of the setup with required %s', (required, text) => {
  render(TotpSetupFlow, { secretBase32: 'A', otpauthUri: 'otpauth://totp/a?secret=A', required, onVerify: async () => ({ backupCodes: [] }), onComplete: () => {} })
  expect(screen.getByText(/Scan this in your/).textContent!.replace(/\s+/g, ' ').trim().startsWith(text)).toBe(true)
})
