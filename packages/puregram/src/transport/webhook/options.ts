/** what a webhook does when an update outlives `timeoutMilliseconds` */
export type WebhookTimeoutPolicy = 'continue' | 'throw' | ((update: Record<string, unknown>) => void)

export interface WebhookOptions {
  /** shared secret echoed in `x-telegram-bot-api-secret-token`. mismatched/missing requests get 401 when set */
  secretToken?: string

  /**
   * webhook-reply optimization (default on) — api calls returning `true` (chat
   * actions, reactions, deletions, …) ride the 200 body, saving a round-trip.
   * data-returning methods (sendMessage, getChat, …) still round-trip. invisible
   * to userland: `await tg.api.X(...)` resolves the same either way.
   * disable only when proxies/firewalls strip non-empty 200 bodies
   */
  webhookReply?: boolean

  /**
   * max wait between request arrival and the 200 response. dispatch keeps
   * running after — awaited by `tg.shutdown()`. default 25_000ms sits under
   * telegram's ~60s retry threshold. only active with `webhookReply`
   */
  timeoutMilliseconds?: number

  /**
   * what happens when `timeoutMilliseconds` runs out. `'continue'` (default) answers 200 and lets
   * dispatch run on. `'throw'` answers 500 so telegram redelivers the update and reports a
   * `WebhookTimeout` to the error funnel. dispatch still runs on, so the redelivery is handled
   * a second time unless `dedupeUpdates` is on. a function is called with the raw update, then 200
   * goes out. only active with `webhookReply`
   */
  onTimeout?: WebhookTimeoutPolicy

  /**
   * `nodeAdapter` body-size cap; requests over the limit return 413. default
   * 1MB (telegram updates are typically <100KB). other adapters use their
   * framework's own limits
   */
  maxBodyBytes?: number
}

export interface ResolvedWebhookOptions {
  secretToken: string | undefined
  webhookReply: boolean
  timeoutMilliseconds: number
  onTimeout: WebhookTimeoutPolicy
  maxBodyBytes: number
}

export const DEFAULT_MAX_BODY_BYTES = 1_048_576
export const DEFAULT_TIMEOUT_MS = 25_000

const SECRET_TOKEN = /^[A-Za-z0-9_-]{1,256}$/

/** telegram accepts 1-256 characters from `A-Z a-z 0-9 _ -` as a webhook secret */
export function assertSecretToken (secretToken: string | undefined) {
  if (secretToken !== undefined && !SECRET_TOKEN.test(secretToken)) {
    throw new TypeError('secretToken must be 1-256 characters of A-Z, a-z, 0-9, _ and -')
  }
}

export function resolveWebhookOptions (input?: WebhookOptions) {
  assertSecretToken(input?.secretToken)

  const onTimeout = input?.onTimeout ?? 'continue'

  if (onTimeout !== 'continue' && onTimeout !== 'throw' && typeof onTimeout !== 'function') {
    throw new TypeError('onTimeout must be \'continue\', \'throw\' or a function')
  }

  return {
    secretToken: input?.secretToken,
    webhookReply: input?.webhookReply ?? true,
    timeoutMilliseconds: input?.timeoutMilliseconds ?? DEFAULT_TIMEOUT_MS,
    onTimeout,
    maxBodyBytes: input?.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  }
}
