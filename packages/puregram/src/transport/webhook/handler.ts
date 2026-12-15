import type { IncomingDispatch } from '../../core'
import { WebhookTimeout } from '../../errors'

import type { ResolvedWebhookOptions } from './options'
import { ReplySlot, replyAls } from './reply'

export interface ParsedRequest {
  method: string
  headers: Record<string, string | undefined>
  body: Record<string, unknown> | undefined
}

export interface WebhookResponse {
  status: number
  body: string
  contentType: string
}

export interface WebhookHandlerDeps {
  /** dispatches a raw update through the configured chain */
  dispatch: (raw: Record<string, unknown>) => IncomingDispatch
  /** registers an in-flight promise so `shutdown()` can drain it */
  trackInFlight: (p: Promise<void>) => void
  /** ensures `tg.start()` has resolved before dispatch */
  ensureStarted: () => Promise<void>
  /** routes uncaught dispatch errors through the configured funnel */
  reportError: (err: Error, raw: Record<string, unknown>) => void
  /** identity of the owning client — only its own api calls may claim the reply slot */
  owner?: object
  /** true while `shutdown()` runs — new deliveries get a 503 so telegram redelivers them later */
  isShuttingDown?: () => boolean
}

export type WebhookHandler = (req: ParsedRequest) => Promise<WebhookResponse>

const EMPTY: WebhookResponse = { status: 200, body: '', contentType: 'text/plain' }

type RaceOutcome = 'settled' | 'claimed' | 'timeout'

export function createHandler (
  options: ResolvedWebhookOptions,
  deps: WebhookHandlerDeps
) {
  const handler: WebhookHandler = async (req) => {
    if (req.method !== 'POST') {
      return { status: 405, body: '', contentType: 'text/plain' }
    }

    if (deps.isShuttingDown?.() === true) {
      return { status: 503, body: '', contentType: 'text/plain' }
    }

    if (options.secretToken !== undefined) {
      const got = req.headers['x-telegram-bot-api-secret-token']

      if (typeof got !== 'string' || !constantTimeEqual(got, options.secretToken)) {
        return { status: 401, body: '', contentType: 'text/plain' }
      }
    }

    if (!req.body || typeof req.body !== 'object') {
      return { status: 400, body: '', contentType: 'text/plain' }
    }

    const raw = req.body

    await deps.ensureStarted()

    if (!options.webhookReply) {
      const { done, released } = deps.dispatch(raw)

      done.catch((error: unknown) => {
        deps.reportError(error as Error, raw)
      })
      deps.trackInFlight(released)

      return EMPTY
    }

    return runWithReplySlot(raw, options, deps)
  }

  return handler
}

function constantTimeEqual (a: string, b: string) {
  let diff = a.length ^ b.length

  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  }

  return diff === 0
}

async function runWithReplySlot (
  raw: Record<string, unknown>,
  options: ResolvedWebhookOptions,
  deps: WebhookHandlerDeps
) {
  const slot = new ReplySlot(deps.owner)
  // ALS propagation lets `runRequest` claim `slot` from inside any handler-driven api call
  const { done, released } = replyAls.run(slot, () => deps.dispatch(raw))

  done.catch((error: unknown) => {
    deps.reportError(error as Error, raw)
  })
  deps.trackInFlight(released)

  const racers: Promise<RaceOutcome>[] = [
    released.then(() => 'settled' as const),
    slot.claimed.then(() => 'claimed' as const)
  ]
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined

  if (options.timeoutMilliseconds > 0) {
    racers.push(new Promise<RaceOutcome>((resolve) => {
      timeoutHandle = setTimeout(() => {
        resolve('timeout')
      }, options.timeoutMilliseconds)
    }))
  }

  let outcome: RaceOutcome

  try {
    outcome = await Promise.race(racers)
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle)
    }
  }

  slot.consumed = true

  if (slot.payload) {
    return {
      status: 200,
      body: JSON.stringify({ method: slot.payload.method, ...slot.payload.params }),
      contentType: 'application/json'
    }
  }

  return outcome === 'timeout' ? answerTimeout(raw, options, deps) : EMPTY
}

function answerTimeout (
  raw: Record<string, unknown>,
  options: ResolvedWebhookOptions,
  deps: WebhookHandlerDeps
) {
  const policy = options.onTimeout

  if (policy === 'throw') {
    deps.reportError(new WebhookTimeout(options.timeoutMilliseconds), raw)

    return { status: 500, body: '', contentType: 'text/plain' }
  }

  if (policy !== 'continue') {
    try {
      policy(raw)
    } catch (error) {
      deps.reportError(error as Error, raw)
    }
  }

  return EMPTY
}
