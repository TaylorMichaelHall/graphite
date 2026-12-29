import { useEffect, useState } from 'react'

export const MIN_PASSWORD = 8

/** Warns about a new password that's easy to guess. It can still be used. */
export function WeakPassword({ password }: { password: string }) {
  const [warning, setWarning] = useState<string | null>(null)
  useEffect(() => {
    // Shorter ones are refused anyway.
    if (password.length < MIN_PASSWORD) return setWarning(null)
    let current = true
    void import('../shared/strength.ts').then(({ weakness }) => current && setWarning(weakness(password)))
    return () => {
      current = false
    }
  }, [password])
  return (
    warning && (
      <p className="caution weak" role="status">
        {warning}
      </p>
    )
  )
}
