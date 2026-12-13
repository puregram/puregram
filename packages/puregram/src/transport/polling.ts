import type { TelegramUpdate } from '@puregram/api'

import { abortSignalKey } from '../api/lifecycle'
import type { IncomingDispatch } from '../core'
import { createDebug } from '../debug'
import { ApiError } from '../errors'
import type { Telegram } from '../telegram'

const debug = createDebug('puregram:polling')

export interface StartPollingOptions {
  offset?: number
  timeout?: number
  dropPendingUpdates?: boolean | string[]
  allowedUpdates?: string[] | 'auto'
  /**
   * cap the number of update dispatches that run in parallel. when the cap is
   * reached, the next update waits for a slot. defaults to `Infinity`
   * (unbounded — preserves existing behavior)
   */
  concurrency?: number
  /**
   * backpressure — stop pulling new updates while this many dispatches are in
   * flight (running + queued). fetching resumes as dispatches settle. telegram
   * holds the unfetched updates server-side until the offset advances again, so
   * the in-memory queue stays bounded instead of growing without limit under
   * sustained overload. defaults to `Infinity` (no backpressure — preserves
   * existing behavior). compose with `concurrency` to bound both the running and
   * the queued set
   */
  maxInFlight?: number
  /**
   * return a key for a given raw update to serialize dispatch per-key. updates
   * sharing a key run in FIFO order; updates with different keys still run in
   * parallel (subject to `concurrency`). `undefined`/empty key opts out
   *
   * @example
   * ```ts
   * sequentializeBy: (raw) =>
   *   String(raw.message?.chat.id ?? raw.callback_query?.message?.chat.id ?? '')
   * ```
   */
  sequentializeBy?: (raw: TelegramUpdate) => string | undefined
}

export interface PollingDeps {
  tg: Telegram
  buildAndDispatch: (rawUpdate: Record<string, unknown>) => IncomingDispatch
  trackInFlight: (p: Promise<void>) => void
  onError: (error: Error, rawUpdate: Record<string, unknown>) => void
}

interface KeyQueue {
  /** tail of the per-key dispatch chain — next dispatch awaits this before running */
  tail: Promise<void>
  /** number of in-flight + pending dispatches sharing the key; queue is dropped at 0 */
  pending: number
}

function sleep (ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }

    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export class PollingTransport {
  private offset = 0
  private retries = 0
  private isStarted = false
  private generation = 0
  private controller = new AbortController()
  private fetchChain: Promise<unknown> = Promise.resolve()

  private cap = Infinity
  private holding = 0
  private readonly waiters: (() => void)[] = []
  private readonly keyQueues = new Map<string, KeyQueue>()

  private inFlight = 0
  private readonly capacityWaiters: (() => void)[] = []

  constructor (private readonly deps: PollingDeps) {}

  async start (options: StartPollingOptions = {}) {
    if (this.isStarted) {
      throw new Error('polling already started')
    }

    if (!this.deps.tg.options.token) {
      throw new TypeError('token not set')
    }

    this.isStarted = true

    const generation = this.generation

    if (options.dropPendingUpdates) {
      try {
        await this.drop(options.dropPendingUpdates)
      } catch (error) {
        if (generation === this.generation) {
          this.isStarted = false
        }

        throw error
      }
    }

    if (generation !== this.generation) {
      return
    }

    if (options.offset !== undefined) {
      this.offset = options.offset
    }

    // run the loop in the background — startPolling resolves once polling has started so
    // callers can keep going (the loop's own try/catch handles retries + fatal stops)
    this.loop(options, generation, this.controller.signal).catch((error) => {
      debug('loop crashed: %O', error)
    })
  }

  stop () {
    this.isStarted = false
    this.generation += 1
    this.retries = 0
    this.controller.abort()
    this.controller = new AbortController()

    // release any tick parked on backpressure so the loop can observe the stop
    while (this.capacityWaiters.length > 0) {
      const next = this.capacityWaiters.shift()

      next?.()
    }
  }

  async drop (value: boolean | string[] = true) {
    if (value === false) {
      return 0
    }

    const allowed = Array.isArray(value) ? value : []

    return this.exclusive(async () => {
      let offset = this.offset
      let count = 0

      while (true) {
        const updates = await this.deps.tg.api.getUpdates({ offset, allowed_updates: allowed })

        if (!updates || updates.length === 0) {
          break
        }

        count += updates.length
        const last = updates[updates.length - 1]

        if (last) {
          offset = last.update_id + 1
          this.offset = Math.max(this.offset, offset)
        }
      }

      return count
    })
  }

  private exclusive<T> (fn: () => Promise<T>) {
    const run = this.fetchChain.then(fn)

    this.fetchChain = run.catch(() => {})

    return run
  }

  private async loop (options: StartPollingOptions, generation: number, signal: AbortSignal) {
    while (generation === this.generation) {
      try {
        await this.tick(options, generation, signal)
      } catch (error) {
        if (generation !== this.generation) {
          return
        }

        if (error instanceof ApiError && error.code === 409) {
          if (this.deps.tg.options.apiRetryLimit !== -1) {
            debug('409 — another bot is using getUpdates; stopping')
            this.stop()

            return
          }
        }

        if (this.deps.tg.options.apiRetryLimit !== -1 && this.retries >= this.deps.tg.options.apiRetryLimit) {
          debug('exhausted retries')
          this.stop()

          return
        }

        this.retries += 1
        debug('retry %d: %s', this.retries, error instanceof Error ? error.message : error)
        await sleep(this.deps.tg.options.apiWait, signal)
      }
    }
  }

  private async tick (options: StartPollingOptions, generation: number, signal: AbortSignal) {
    const maxInFlight = options.maxInFlight ?? Infinity

    // backpressure — park while saturated; telegram holds the rest until the offset advances
    await this.waitForCapacity(maxInFlight)

    const updates = await this.exclusive(async () => {
      if (generation !== this.generation) {
        return undefined
      }

      const params: Record<string, unknown> = {
        timeout: options.timeout ?? 15,
        allowed_updates: this.deps.tg.resolveAllowedUpdates(
          options.allowedUpdates ?? this.deps.tg.options.allowedUpdates
        )
      }

      if (maxInFlight !== Infinity) {
        // fetch only what we can admit so a batch can't overshoot the cap
        params.limit = Math.max(1, maxInFlight - this.inFlight)
      }

      if (this.offset) {
        params.offset = this.offset
      }

      ;(params as { [abortSignalKey]?: AbortSignal })[abortSignalKey] = signal

      return this.deps.tg.api.getUpdates(params)
    })

    if (generation !== this.generation) {
      return
    }

    this.retries = 0
    this.syncCap(options.concurrency ?? Infinity)

    if (!updates || updates.length === 0) {
      return
    }

    // dispatch each update without awaiting — keeping this serial deadlocks any handler that
    // awaits a future update (e.g. tg.flow.waitFor / prompt called mid-handler). middleware onion
    // semantics still hold per-dispatch; only the cross-update ordering is relaxed
    for (const update of updates) {
      this.offset = Math.max(this.offset, update.update_id + 1)

      const raw = update as unknown as Record<string, unknown>
      const key = options.sequentializeBy?.(update)
      const promise = this.scheduleDispatch(raw, key)

      this.inFlight += 1

      this.deps.trackInFlight(promise.finally(() => {
        this.onSettled(maxInFlight)
      }))
    }
  }

  private syncCap (cap: number) {
    this.cap = cap
    this.wakeWaiters()
  }

  private scheduleDispatch (
    raw: Record<string, unknown>,
    key: string | undefined
  ) {
    if (key !== undefined && key !== '') {
      const queue = this.keyQueues.get(key)
      const previous = queue?.tail ?? Promise.resolve()
      const pendingBefore = queue?.pending ?? 0

      const chained = previous.then(() => this.runDispatch(raw))
      const next: KeyQueue = { tail: chained, pending: pendingBefore + 1 }

      this.keyQueues.set(key, next)

      const cleanup = chained.finally(() => {
        const current = this.keyQueues.get(key)

        if (current === undefined) {
          return
        }

        current.pending -= 1

        if (current.pending <= 0) {
          this.keyQueues.delete(key)
        }
      })

      // swallow on cleanup chain — actual error reporting happens inside runDispatch
      return cleanup.catch(() => {})
    }

    return this.runDispatch(raw)
  }

  private async runDispatch (raw: Record<string, unknown>) {
    await this.acquireSlot()

    try {
      const { done, released } = this.deps.buildAndDispatch(raw)

      done.catch((error: unknown) => {
        debug('handler threw: %O', error)
        this.deps.onError(error as Error, raw)
      })

      await released
    } finally {
      this.releaseSlot()
    }
  }

  private acquireSlot () {
    if (this.holding < this.cap) {
      this.holding += 1

      return Promise.resolve()
    }

    return new Promise<void>((resolve) => {
      this.waiters.push(resolve)
    })
  }

  private releaseSlot () {
    this.holding -= 1
    this.wakeWaiters()
  }

  private wakeWaiters () {
    while (this.holding < this.cap && this.waiters.length > 0) {
      this.holding += 1
      this.waiters.shift()?.()
    }
  }

  private waitForCapacity (max: number) {
    if (max === Infinity || this.inFlight < max) {
      return Promise.resolve()
    }

    return new Promise<void>((resolve) => {
      this.capacityWaiters.push(resolve)
    })
  }

  private onSettled (max: number) {
    this.inFlight -= 1

    if (this.inFlight < max) {
      const next = this.capacityWaiters.shift()

      next?.()
    }
  }
}
