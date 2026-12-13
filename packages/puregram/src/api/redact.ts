const MASK = '<token>'

function scrub (error: Error, key: 'message' | 'stack', token: string) {
  let value: unknown

  try {
    value = error[key]
  } catch {
    return
  }

  if (typeof value !== 'string' || !value.includes(token)) {
    return
  }

  const clean = value.split(token).join(MASK)

  try {
    error[key] = clean
  } catch {
    try {
      Object.defineProperty(error, key, { value: clean, configurable: true, writable: true })
    } catch { /* frozen — nothing more can be done */ }
  }
}

/** replace the bot token with `<token>` in an error's message, stack, causes and aggregate members */
export function redactToken (error: unknown, token: string, depth = 0) {
  if (!token || !(error instanceof Error) || depth > 5) {
    return
  }

  scrub(error, 'message', token)
  scrub(error, 'stack', token)

  redactToken(error.cause, token, depth + 1)

  if (error instanceof AggregateError && Array.isArray(error.errors)) {
    for (const inner of error.errors as unknown[]) {
      redactToken(inner, token, depth + 1)
    }
  }
}

/** replace the bot token with `<token>` in a string */
export function redactString (value: string, token: string) {
  return token ? value.split(token).join(MASK) : value
}
