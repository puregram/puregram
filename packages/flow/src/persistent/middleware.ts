import type { UpdateKindMap } from '@puregram/api'
import { isTtlStorage, type KVStorage } from '@puregram/storage'
import type { Telegram } from 'puregram'
import type { Middleware } from 'puregram/runtime'

import { scopeOf, type ExtractedScope } from '../augment/extractors'
import { FlowHandlerMissing } from '../errors'

import { persistentPrompt, persistentWaitFor } from './dispatch'
import type { HandlerRegistry } from './handlers'
import { KeyLock } from './key-lock'
import { bumpAttempts, deleteRecord, isExpired, readRecord } from './persist'
import { buildKey, parseKey, routingParams, type RoutingScope } from './storage-keys'
import type { FlowHandleConfig, FlowHandleContext, PersistedFlow } from './types'

interface KindLike {
  kind: string
}

// eslint-disable-next-line local-rules/no-redundant-return-type -- type predicate is needed for narrowing
function hasKind (value: unknown): value is KindLike {
  return typeof value === 'object' && value !== null && typeof (value as KindLike).kind === 'string'
}

export interface MiddlewareDeps {
  storage: KVStorage<PersistedFlow>
  handlers: HandlerRegistry
  tg: Telegram
  defaultTtl: number | undefined
  /** time source — overridable for tests */
  now?: () => number
}

// eslint-disable-next-line local-rules/no-redundant-return-type -- Middleware<unknown> documents the contract
type Claim =
  | { action: 'pass' }
  | { action: 'consumed' }
  | { action: 'feedback', text: string }
  | { action: 'timeout', record: PersistedFlow, recordFromId: number | undefined, cfg: FlowHandleConfig<keyof UpdateKindMap, unknown> | undefined }
  | { action: 'answer', record: PersistedFlow, recordFromId: number | undefined, cfg: FlowHandleConfig<keyof UpdateKindMap, unknown>, value: unknown }

// eslint-disable-next-line local-rules/no-redundant-return-type -- Middleware<unknown> documents the contract
export function createPersistentMiddleware (deps: MiddlewareDeps): Middleware<unknown> {
  const now = deps.now ?? (() => Date.now())
  const lock = new KeyLock()
  const reportedMissing = new Set<string>()

  return async (update, next) => {
    if (!hasKind(update)) {
      await next()

      return
    }

    const kind = update.kind as keyof UpdateKindMap
    const scope = scopeOf(update)
    const chatRaw = scope.chat

    if (typeof chatRaw !== 'number') {
      await next()

      return
    }

    const typedUpdate = update as UpdateKindMap[typeof kind]

    if (await findRecord(deps.storage, chatRaw, kind, scope) === undefined) {
      await next()

      return
    }

    // eslint-disable-next-line local-rules/no-redundant-return-type -- Claim union documents the contract
    const claim = await lock.run(`${chatRaw}:${kind}`, async (): Promise<Claim> => {
      const found = await findRecord(deps.storage, chatRaw, kind, scope)

      if (found === undefined) {
        return { action: 'pass' }
      }

      const { record, recordFromId, recordRouting } = found
      const cfg = deps.handlers.get(record.id)

      if (isExpired(record, now())) {
        await deleteRecord(deps.storage, chatRaw, recordFromId, kind, recordRouting)

        return { action: 'timeout', record, recordFromId, cfg }
      }

      if (cfg === undefined) {
        if (reportedMissing.has(record.id)) {
          return { action: 'pass' }
        }

        reportedMissing.add(record.id)

        throw new FlowHandlerMissing(record.id)
      }

      let value: unknown

      try {
        if (cfg.filter !== undefined && !cfg.filter(typedUpdate)) {
          return { action: 'pass' }
        }

        if (cfg.validate !== undefined) {
          const result = cfg.validate(typedUpdate)

          if (result !== true) {
            await bumpAttempts(deps.storage, record)

            if (isTtlStorage(deps.storage)) {
              await deps.storage.touch(buildKey(chatRaw, recordFromId, kind, recordRouting))
            }

            return typeof result === 'string' ? { action: 'feedback', text: result } : { action: 'consumed' }
          }
        }

        value = cfg.transform !== undefined ? cfg.transform(typedUpdate) : typedUpdate
      } catch (error) {
        await deleteRecord(deps.storage, chatRaw, recordFromId, kind, recordRouting)

        throw error
      }

      await deleteRecord(deps.storage, chatRaw, recordFromId, kind, recordRouting)

      return { action: 'answer', record, recordFromId, cfg, value }
    })

    switch (claim.action) {
      case 'pass':
        await next()

        return
      case 'consumed':
        return
      case 'feedback':
        await sendFeedback(deps.tg, chatRaw, claim.text, scope)

        return
      case 'timeout':
        if (claim.cfg?.onTimeout !== undefined) {
          await claim.cfg.onTimeout(makeContext(deps, claim.record, claim.recordFromId, typedUpdate))
        }

        await next()

        return
      case 'answer':
        await claim.cfg.onAnswer(claim.value, makeContext(deps, claim.record, claim.recordFromId, typedUpdate))
    }
  }
}

async function findRecord (
  storage: KVStorage<PersistedFlow>,
  chatId: number,
  kind: keyof UpdateKindMap,
  scope: ExtractedScope
) {
  const lookups = (scope.from === undefined ? [undefined] : [scope.from, undefined]).flatMap(fromId =>
    routingCandidates(scope).map(routing => ({
      fromId,
      routing,
      read: readRecord(storage, chatId, fromId, kind, routing)
        .then(record => ({ record }), (error: unknown) => ({ error }))
    }))
  )

  for (const { fromId, routing, read } of lookups) {
    const result = await read

    if ('error' in result) {
      throw result.error
    }

    if (result.record !== undefined) {
      return { record: result.record, recordFromId: fromId, recordRouting: routing }
    }
  }

  if (scope.threadUnknown === true && storage.keys !== undefined) {
    return findPinnedToAnyTopic(storage, storage.keys(), chatId, kind, scope)
  }

  return undefined
}

async function findPinnedToAnyTopic (
  storage: KVStorage<PersistedFlow>,
  keys: AsyncIterable<string>,
  chatId: number,
  kind: keyof UpdateKindMap,
  scope: ExtractedScope
) {
  for await (const key of keys) {
    const parsed = parseKey(key)

    if (
      parsed === undefined ||
      parsed.chatId !== chatId ||
      parsed.kind !== kind ||
      parsed.threadId === undefined ||
      (parsed.fromId !== undefined && parsed.fromId !== scope.from) ||
      (parsed.businessConnectionId !== undefined && parsed.businessConnectionId !== scope.businessConnectionId)
    ) {
      continue
    }

    const recordRouting: RoutingScope = { threadId: parsed.threadId }

    if (parsed.businessConnectionId !== undefined) {
      recordRouting.businessConnectionId = parsed.businessConnectionId
    }

    const record = await readRecord(storage, chatId, parsed.fromId, kind, recordRouting)

    if (record !== undefined) {
      return { record, recordFromId: parsed.fromId, recordRouting }
    }
  }

  return undefined
}

function routingCandidates (scope: ExtractedScope) {
  const candidates: RoutingScope[] = []

  if (scope.thread !== undefined && scope.businessConnectionId !== undefined) {
    candidates.push({ threadId: scope.thread, businessConnectionId: scope.businessConnectionId })
  }

  if (scope.thread !== undefined) {
    candidates.push({ threadId: scope.thread })
  }

  if (scope.businessConnectionId !== undefined) {
    candidates.push({ businessConnectionId: scope.businessConnectionId })
  }

  candidates.push({})

  return candidates
}

async function sendFeedback (tg: Telegram, chatId: number, text: string, scope: ExtractedScope) {
  const params = routingParams({ threadId: scope.thread, businessConnectionId: scope.businessConnectionId })

  if (Object.keys(params).length > 0) {
    await tg.send(chatId, text, params)
  } else {
    await tg.send(chatId, text)
  }
}

function makeContext (
  deps: MiddlewareDeps,
  record: PersistedFlow,
  recordFromId: number | undefined,
  update: UpdateKindMap[keyof UpdateKindMap]
) {
  const ctx: FlowHandleContext = {
    id: record.id,
    chatId: record.chatId,
    fromId: recordFromId,
    threadId: record.threadId,
    businessConnectionId: record.businessConnectionId,
    payload: record.payload,
    update,
    open: async (id, openOptions = {}) => {
      const ttl = openOptions.ttl ?? openOptions.timeout
      const persistDeps = {
        storage: deps.storage,
        handlers: deps.handlers,
        defaultTtl: deps.defaultTtl
      }

      if (openOptions.text !== undefined) {
        const promptOpts: Parameters<typeof persistentPrompt>[4] = { id }

        if (openOptions.payload !== undefined) {
          promptOpts.payload = openOptions.payload
        }

        if (ttl !== undefined) {
          promptOpts.ttl = ttl
        }

        if (openOptions.kind !== undefined) {
          promptOpts.kind = openOptions.kind
        }

        if (recordFromId !== undefined) {
          promptOpts.from = recordFromId
        }

        if (record.threadId !== undefined) {
          promptOpts.threadId = record.threadId
        }

        if (record.businessConnectionId !== undefined) {
          promptOpts.businessConnectionId = record.businessConnectionId
        }

        if (openOptions.reply_markup !== undefined) {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
          promptOpts.reply_markup = openOptions.reply_markup
        }

        await persistentPrompt(deps.tg, persistDeps, record.chatId, openOptions.text, promptOpts)

        return
      }

      const waitForOpts: Parameters<typeof persistentWaitFor>[2] = { id }

      if (openOptions.payload !== undefined) {
        waitForOpts.payload = openOptions.payload
      }

      if (ttl !== undefined) {
        waitForOpts.ttl = ttl
      }

      waitForOpts.chatId = record.chatId

      if (recordFromId !== undefined) {
        waitForOpts.fromId = recordFromId
      }

      if (record.threadId !== undefined) {
        waitForOpts.threadId = record.threadId
      }

      if (record.businessConnectionId !== undefined) {
        waitForOpts.businessConnectionId = record.businessConnectionId
      }

      await persistentWaitFor(persistDeps, openOptions.kind ?? 'message', waitForOpts)
    },
    close: async () => {
      await deleteRecord(deps.storage, record.chatId, recordFromId, record.kind, record)
    },
    send: deps.tg.send.bind(deps.tg)
  }

  return ctx
}
