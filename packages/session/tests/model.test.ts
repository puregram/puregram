/* eslint-disable @typescript-eslint/require-await -- KVStorage contract is async */
import type { KVStorage } from '@puregram/storage'
import { Telegram } from 'puregram'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { session } from '../src/session'
import { ttl } from '../src/ttl'

const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6D2B79F5) | 0

  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)

  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t

  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

class JsonStorage implements KVStorage<unknown> {
  readonly data = new Map<string, string>()

  async get (key: string) {
    const raw = this.data.get(key)

    return raw === undefined ? undefined : JSON.parse(raw) as unknown
  }

  async set (key: string, value: unknown) {
    this.data.set(key, JSON.stringify(value))
  }

  async delete (key: string) {
    this.data.delete(key)
  }

  async has (key: string) {
    return this.data.has(key)
  }
}

type Op =
  | { op: 'set', k: string, v: number }
  | { op: 'ttl', k: string, v: number, t: number }
  | { op: 'del', k: string }
  | { op: 'nest', x: string, v: number }
  | { op: 'read', k: string }
  | { op: 'advance', ms: number }
  | { op: 'force' }

interface Field {
  v: number
  t?: number
  at?: number
}

interface Model {
  fields: Map<string, Field>
  nested: Record<string, number> | undefined
}

const FIELDS = ['a', 'b', 'c', 'd']
const NESTED = ['x', 'y']

const clone = (model: Model) => ({
  fields: new Map([...model.fields].map(([k, f]) => [k, { ...f }])),
  nested: model.nested === undefined ? undefined : { ...model.nested }
})

const alive = (field: Field, now: number) => field.t === undefined || now - field.at! < field.t

const purgeAll = (model: Model, now: number) => {
  for (const [k, field] of model.fields) {
    if (!alive(field, now)) {
      model.fields.delete(k)
    }
  }
}

const isEmpty = (model: Model) => model.fields.size === 0 && model.nested === undefined

const visible = (model: Model) => {
  const out: Record<string, unknown> = {}

  for (const [k, field] of model.fields) {
    out[k] = field.v
  }

  if (model.nested !== undefined) {
    out.o = model.nested
  }

  return out
}

const decode = (stored: unknown) => {
  if (!Array.isArray(stored)) {
    return stored
  }

  const value = { ...(stored[2] as Record<string, unknown>) }

  for (const [path, { t, at }] of stored[3] as [string, { t: number, at: number }][]) {
    if (Date.now() - at >= t) {
      delete value[(JSON.parse(path) as string[])[0]!]
    }
  }

  return value
}

const script = (rand: () => number, size: number) => {
  const pick = <T>(items: T[]) => items[Math.floor(rand() * items.length)]!
  const ops: Op[] = []

  for (let i = 0; i < size; i++) {
    const roll = rand()

    if (roll < 0.22) {
      ops.push({ op: 'set', k: pick(FIELDS), v: Math.floor(rand() * 100) })
    } else if (roll < 0.42) {
      ops.push({ op: 'ttl', k: pick(FIELDS), v: Math.floor(rand() * 100), t: pick([0, 50, 100, 400]) })
    } else if (roll < 0.52) {
      ops.push({ op: 'del', k: pick(FIELDS) })
    } else if (roll < 0.62) {
      ops.push({ op: 'nest', x: pick(NESTED), v: Math.floor(rand() * 100) })
    } else if (roll < 0.78) {
      ops.push({ op: 'read', k: pick(FIELDS) })
    } else if (roll < 0.92) {
      ops.push({ op: 'advance', ms: pick([1, 49, 50, 99, 100, 399, 400, 1000]) })
    } else {
      ops.push({ op: 'force' })
    }
  }

  return ops
}

describe('seeded model check against a serializing backend', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(5_000_000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const seeds = Array.from({ length: 40 }, (_, i) => i + 1)

  it.each(seeds)('seed %i', async (seed) => {
    const rand = mulberry32(seed)
    const storage = new JsonStorage()
    const tg = new Telegram({ token: 'TEST', bot: { id: 1, is_bot: true, first_name: 'b', username: 'b' }, swallowDispatchErrors: true } as any)
      .extend(session({ storage }))

    await tg.start()
    tg.defineUpdate('model')

    let persisted: Model = { fields: new Map(), nested: undefined }
    let model: Model = persisted
    const failures: string[] = []

    const fail = (message: string) => failures.push(`seed ${seed}: ${message}`)

    ;(tg as any).on('model', async (update: { ops: Op[], boom: boolean }) => {
      const s = await (update as any).session as Record<string, any>

      model = clone(persisted)
      purgeAll(model, Date.now())

      for (const step of update.ops) {
        const now = Date.now()

        if (step.op === 'set') {
          const field = model.fields.get(step.k)

          if (field?.t !== undefined) {
            field.at = now
            field.v = step.v
          } else {
            model.fields.set(step.k, { v: step.v })
          }

          s[step.k] = step.v
        } else if (step.op === 'ttl') {
          model.fields.set(step.k, step.t === 0 ? { v: step.v } : { v: step.v, t: step.t, at: now })
          s[step.k] = ttl(step.v, step.t)
        } else if (step.op === 'del') {
          model.fields.delete(step.k)
          delete s[step.k]
        } else if (step.op === 'nest') {
          model.nested ??= {}
          model.nested[step.x] = step.v
          s.o ??= {}
          s.o[step.x] = step.v
        } else if (step.op === 'read') {
          const field = model.fields.get(step.k)

          if (field !== undefined && !alive(field, now)) {
            model.fields.delete(step.k)
          }

          const expected = model.fields.get(step.k)?.v
          const actual = s[step.k]

          if (actual !== expected) {
            fail(`read ${step.k} = ${String(actual)}, expected ${String(expected)}`)
          }
        } else if (step.op === 'advance') {
          vi.setSystemTime(now + step.ms)
        } else {
          await s.$forceUpdate()
          purgeAll(model, Date.now())
          persisted = clone(model)

          if (!isEmpty(persisted)) {
            const stored = decode(await storage.get('user:1'))

            if (JSON.stringify(sortKeys(stored)) !== JSON.stringify(sortKeys(visible(persisted)))) {
              fail(`after force stored ${JSON.stringify(stored)}, expected ${JSON.stringify(visible(persisted))}`)
            }
          }
        }
      }

      if (update.boom) {
        throw new Error('boom')
      }
    })

    for (let round = 0; round < 12; round++) {
      const boom = rand() < 0.2

      await (tg as any).emit('model', { from: { id: 1 }, ops: script(rand, 1 + Math.floor(rand() * 8)), boom })

      if (!boom) {
        purgeAll(model, Date.now())
        persisted = clone(model)
      }

      const stored = await storage.get('user:1')

      purgeAll(persisted, Date.now())

      if (isEmpty(persisted)) {
        if (stored !== undefined && Object.keys(decode(stored) as object).length !== 0) {
          fail(`round ${round}: expected no record, stored ${JSON.stringify(stored)}`)
        }
      } else if (JSON.stringify(sortKeys(decode(stored))) !== JSON.stringify(sortKeys(visible(persisted)))) {
        fail(`round ${round}: stored ${JSON.stringify(decode(stored))}, expected ${JSON.stringify(visible(persisted))}`)
      }

      vi.setSystemTime(Date.now() + Math.floor(rand() * 120))
    }

    await tg.shutdown()

    expect(failures, `replay with seed ${seed}`).toEqual([])
  })
})

function sortKeys (value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys)
  }

  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sortKeys(v)]))
  }

  return value
}
