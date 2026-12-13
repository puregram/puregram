const MASK = '<token>'

function variants (token: string) {
  const encoded = encodeURIComponent(token)

  return encoded === token ? [token] : [token, encoded]
}

function mask (value: string, tokens: string[]) {
  return tokens.reduce((text, token) => text.split(token).join(MASK), value)
}

function scrub (error: Error, key: string, tokens: string[]) {
  const bag = error as unknown as Record<string, unknown>
  let value: unknown

  try {
    value = bag[key]
  } catch {
    return
  }

  if (typeof value !== 'string' || !tokens.some(token => (value as string).includes(token))) {
    return
  }

  const clean = mask(value, tokens)

  try {
    bag[key] = clean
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

  const tokens = variants(token)

  scrub(error, 'message', tokens)
  scrub(error, 'stack', tokens)

  for (const key of Object.keys(error)) {
    scrub(error, key, tokens)
  }

  redactToken(error.cause, token, depth + 1)

  if (error instanceof AggregateError && Array.isArray(error.errors)) {
    for (const inner of error.errors as unknown[]) {
      redactToken(inner, token, depth + 1)
    }
  }
}

/** replace the bot token with `<token>` in a string */
export function redactString (value: string, token: string) {
  return token ? mask(value, variants(token)) : value
}

/** redact the bot token from anything thrown: strings are masked, errors are scrubbed in place */
export function redactThrown<T> (thrown: T, token: string) {
  if (typeof thrown === 'string') {
    return redactString(thrown, token) as T
  }

  redactToken(thrown, token)

  return thrown
}
