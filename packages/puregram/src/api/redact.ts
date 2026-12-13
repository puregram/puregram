const MASK = '<token>'

const SECRET_PARAMS = ['secret_token', 'provider_token']

function variants (token: string) {
  const encoded = encodeURIComponent(token)

  if (encoded === token) {
    return [token]
  }

  const lowerHex = encoded.replace(/%[0-9A-F]{2}/g, escape => escape.toLowerCase())

  return lowerHex === encoded ? [token, encoded] : [token, encoded, lowerHex]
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
export function redactToken (error: unknown, token: string) {
  if (!token) {
    return
  }

  const tokens = variants(token)
  const seen = new Set<Error>()
  const pending: unknown[] = [error]

  while (pending.length > 0) {
    const current = pending.pop()

    if (!(current instanceof Error) || seen.has(current)) {
      continue
    }

    seen.add(current)
    scrub(current, 'message', tokens)
    scrub(current, 'stack', tokens)

    for (const key of Object.keys(current)) {
      scrub(current, key, tokens)
    }

    pending.push(current.cause)

    if (current instanceof AggregateError && Array.isArray(current.errors)) {
      pending.push(...(current.errors as unknown[]))
    }
  }
}

/** replace the bot token with `<token>` in a string */
export function redactString (value: string, token: string) {
  return token ? mask(value, variants(token)) : value
}

/** copy of request params with secret values (webhook secret, payment provider token) masked, for logging */
export function maskSecretParams (params: Record<string, unknown>) {
  if (!SECRET_PARAMS.some(key => key in params)) {
    return params
  }

  const masked = { ...params }

  for (const key of SECRET_PARAMS) {
    if (key in masked) {
      masked[key] = '<secret>'
    }
  }

  return masked
}

/** redact the bot token from anything thrown: strings are masked, errors are scrubbed in place */
export function redactThrown<T> (thrown: T, token: string) {
  if (typeof thrown === 'string') {
    return redactString(thrown, token) as T
  }

  redactToken(thrown, token)

  return thrown
}
