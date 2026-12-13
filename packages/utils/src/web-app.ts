import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

import { ByteBuffer, decodeFormComponent } from './form-component'

const WEB_APP_DATA = ByteBuffer.from('WebAppData', 'utf8')

export interface WebAppValidateParams {
  /** `initData` (not `initDataUnsafe`) received from `Telegram.WebApp.initData` */
  initData: string
  /** secret key generated via {@link WebApp.generateSecretKey}. mutually exclusive with `token` */
  key?: Uint8Array
  /** bot token; used to derive the secret key when `key` is not supplied */
  token?: string
  /** if `true`, throws on invalid initData instead of returning `false` (default `false`) */
  throwError?: boolean
  /**
   * maximum age of `auth_date` in seconds. when set, older initData (or one without a valid `auth_date`)
   * is invalid. a future `auth_date` is accepted. throws a `RangeError` for negative or non-finite values
   */
  expiresIn?: number
}

function invalid (reason: string, throwError: boolean) {
  if (throwError) {
    throw new Error(`WebApp.validate: ${reason}`)
  }

  return false
}

function parseInitDataEntries (initData: string) {
  const query = initData.startsWith('?') ? initData.slice(1) : initData
  const entries: [string, string][] = []

  for (const field of query.split('&')) {
    if (field.length === 0) {
      continue
    }

    const separator = field.indexOf('=')
    const name = separator === -1 ? field : field.slice(0, separator)
    const value = separator === -1 ? '' : field.slice(separator + 1)

    entries.push([decodeFormComponent(name), decodeFormComponent(value)])
  }

  return entries
}

/**
 * telegram web app initData validation helpers
 * — see https://core.telegram.org/bots/webapps#validating-data-received-via-the-web-app
 *
 * @example
 * ```ts
 * const key = WebApp.generateSecretKey(BOT_TOKEN)
 * const valid = WebApp.validate({ initData, key })
 * ```
 */
export class WebApp {
  /** derives the HMAC SHA256 secret key from a bot token. cache the result; do not regenerate per request */
  static generateSecretKey (token: string) {
    const key = ByteBuffer.alloc(sha256.outputLen)

    hmac.create(sha256, WEB_APP_DATA).update(ByteBuffer.from(token, 'utf8')).digestInto(key)

    return key
  }

  static parseInitData (initData: string) {
    return Object.fromEntries(parseInitDataEntries(initData))
  }

  /** computes the HMAC SHA256 hex digest of an `initData` against the given secret key */
  static generateInitDataHash (initData: string, key: Uint8Array) {
    const data = WebApp.parseInitData(initData)
    const dataCheckString = Object.keys(data)
      .filter(k => k !== 'hash')
      .sort()
      .map(k => `${k}=${data[k] ?? ''}`)
      .join('\n')

    return bytesToHex(hmac(sha256, key, ByteBuffer.from(dataCheckString, 'utf8')))
  }

  /** validates `initData` against the bot's secret key (or token). returns `true` when the hash matches */
  static validate (params: WebAppValidateParams) {
    const { initData, throwError = false } = params

    if (params.key === undefined && params.token === undefined) {
      throw new TypeError('WebApp.validate: either `key` or `token` must be provided')
    }

    const entries = parseInitDataEntries(initData)
    const data = Object.fromEntries(entries)
    const hash = data.hash

    if (hash === undefined) {
      throw new TypeError('WebApp.validate: initData has no `hash` field')
    }

    if (new Set(entries.map(([name]) => name)).size !== entries.length) {
      return invalid('initData has duplicate fields', throwError)
    }

    const key = params.key ?? WebApp.generateSecretKey(params.token as string)
    const expected = WebApp.generateInitDataHash(initData, key)
    let mismatch = hash.length === expected.length ? 0 : 1

    for (let i = 0; i < expected.length; i++) {
      mismatch |= expected.charCodeAt(i) ^ hash.charCodeAt(i)
    }

    if (mismatch !== 0) {
      return invalid('initData hash mismatch', throwError)
    }

    if (params.expiresIn !== undefined) {
      if (!Number.isFinite(params.expiresIn) || params.expiresIn < 0) {
        throw new RangeError('WebApp.validate: `expiresIn` must be a non-negative finite number')
      }

      const authDate = data.auth_date

      if (authDate === undefined || !/^\d+$/.test(authDate)) {
        return invalid('initData has no valid `auth_date` field', throwError)
      }

      if (!(Date.now() / 1000 - Number(authDate) <= params.expiresIn)) {
        return invalid('initData has expired', throwError)
      }
    }

    return true
  }
}
