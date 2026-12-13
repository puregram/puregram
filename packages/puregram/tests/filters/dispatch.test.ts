import { describe, expect, it } from 'vitest'

import { Dispatcher } from '../../src/dispatch/on'

describe('dispatcher kinds-metadata fast-path', () => {
  it('skips predicate eval for kinds outside the metadata hint', async () => {
    const d = new Dispatcher()

    let calls = 0

    const predicate = (_u: unknown) => {
      calls++

      return false
    }

    Object.defineProperty(predicate, 'kinds', { value: ['message'] })

    d.add({ type: 'predicate', predicate, handler: () => undefined, priority: 'normal' })

    await d.runUserHandlers({ kind: 'callback_query' } as any)
    expect(calls).toBe(0)

    await d.runUserHandlers({ kind: 'message' } as any)
    expect(calls).toBe(1)
  })

  it('always evaluates bare predicates without kinds metadata', async () => {
    const d = new Dispatcher()

    let calls = 0

    const predicate = (_u: unknown) => {
      calls++

      return false
    }

    d.add({ type: 'predicate', predicate, handler: () => undefined, priority: 'normal' })

    await d.runUserHandlers({ kind: 'callback_query' } as any)
    await d.runUserHandlers({ kind: 'message' } as any)

    expect(calls).toBe(2)
  })
})

describe('dispatcher lazy predicate evaluation', () => {
  it('does not evaluate predicates the chain never reaches', async () => {
    const d = new Dispatcher()
    const calls: string[] = []

    d.add({
      type: 'predicate',
      predicate: () => true,
      handler: () => {
        calls.push('first')
      },
      priority: 'normal'
    })
    d.add({
      type: 'predicate',
      predicate: () => {
        calls.push('second-predicate')

        return true
      },
      handler: () => {
        calls.push('second')
      },
      priority: 'normal'
    })

    await d.runUserHandlers({ kind: 'message' } as any)

    expect(calls).toEqual(['first'])
  })

  it('evaluates the next predicate after the previous handler ran', async () => {
    const d = new Dispatcher()
    const state = { ran: false }
    let seen: boolean | undefined

    d.add({
      type: 'predicate',
      predicate: () => true,
      handler: async (_u, next) => {
        state.ran = true; await next()
      },
      priority: 'normal'
    })
    d.add({
      type: 'predicate',
      predicate: () => {
        seen = state.ran

        return true
      },
      handler: () => undefined,
      priority: 'normal'
    })

    await d.runUserHandlers({ kind: 'message' } as any)

    expect(seen).toBe(true)
  })

  it('keeps each handler on its own update.match', async () => {
    const d = new Dispatcher()
    const seen: unknown[] = []
    const update: any = { kind: 'message' }
    const matcher = (value: string) => (u: any) => {
      u.match = value

      return true
    }

    d.add({
      type: 'predicate',
      predicate: matcher('a'),
      handler: async (u: any, next) => {
        seen.push(u.match); await next()
      },
      priority: 'normal'
    })
    d.add({
      type: 'predicate',
      predicate: matcher('b'),
      handler: (u: any) => {
        seen.push(u.match)
      },
      priority: 'normal'
    })

    await d.runUserHandlers(update)

    expect(seen).toEqual(['a', 'b'])
  })

  it('skips failing predicates and still reaches later handlers', async () => {
    const d = new Dispatcher()
    const calls: string[] = []

    d.add({
      type: 'predicate',
      predicate: () => false,
      handler: () => {
        calls.push('no')
      },
      priority: 'normal'
    })
    d.add({
      type: 'predicate',
      predicate: () => Promise.resolve(true),
      handler: () => {
        calls.push('yes')
      },
      priority: 'low'
    })

    await d.runUserHandlers({ kind: 'message' } as any)

    expect(calls).toEqual(['yes'])
  })
})
