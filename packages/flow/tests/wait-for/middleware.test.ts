import type { Telegram } from 'puregram'
import { describe, expect, it, vi } from 'vitest'

import { createWaitForMiddleware } from '../../src/wait-for/middleware'
import { WaiterRegistry } from '../../src/wait-for/registry'
import { Waiter } from '../../src/wait-for/waiter'

describe('createWaitForMiddleware', () => {
  it('matches a pending waiter and consumes (does not call next)', async () => {
    const reg = new WaiterRegistry()
    const waiter = new Waiter<'message'>('message', {})

    reg.register(waiter)

    const mw = createWaitForMiddleware(reg)
    const next = vi.fn(async () => {})
    const update = { kind: 'message', id: 1 } as any

    await mw(update, next)

    expect(next).not.toHaveBeenCalled()
    await expect(waiter.promise).resolves.toEqual(update)
  })

  it('passes through (calls next) when no waiter matches', async () => {
    const reg = new WaiterRegistry()
    const mw = createWaitForMiddleware(reg)
    const next = vi.fn(async () => {})

    await mw({ kind: 'message' } as any, next)

    expect(next).toHaveBeenCalledOnce()
  })

  it('passes through when consume is false, but still resolves the waiter', async () => {
    const reg = new WaiterRegistry()
    const waiter = new Waiter<'message'>('message', { consume: false })

    reg.register(waiter)

    const mw = createWaitForMiddleware(reg)
    const next = vi.fn(async () => {})
    const update = { kind: 'message', id: 7 } as any

    await mw(update, next)

    expect(next).toHaveBeenCalledOnce()
    await expect(waiter.promise).resolves.toEqual(update)
  })

  it('ignores updates without a string kind', async () => {
    const reg = new WaiterRegistry()
    const mw = createWaitForMiddleware(reg)
    const next = vi.fn(async () => {})

    await mw({} as any, next)

    expect(next).toHaveBeenCalledOnce()
  })

  it('sends validate feedback to the originating chat and re-arms the waiter', async () => {
    const reg = new WaiterRegistry()
    const waiter = new Waiter<'message'>('message', {
      validate: () => 'must be a number'
    })

    reg.register(waiter)

    const send = vi.fn(() => Promise.resolve({}))
    const tg = { send } as unknown as Telegram
    const mw = createWaitForMiddleware(reg, tg)
    const next = vi.fn(async () => {})
    const update = { kind: 'message', chat: { id: 42 }, text: 'foo' } as any

    await mw(update, next)

    expect(send).toHaveBeenCalledWith(42, 'must be a number')
    expect(next).toHaveBeenCalledOnce()
    expect(reg.size('message')).toBe(1)
  })

  it('rejects the waiter with the transform error without rejecting dispatch', async () => {
    const reg = new WaiterRegistry()
    const boom = new Error('boom')
    const waiter = new Waiter<'message'>('message', {
      transform: () => {
        throw boom
      }
    })

    reg.register(waiter)

    const mw = createWaitForMiddleware(reg)
    const next = vi.fn(async () => {})

    await expect(mw({ kind: 'message' } as any, next)).resolves.toBeUndefined()
    await expect(waiter.promise).rejects.toBe(boom)
    expect(next).not.toHaveBeenCalled()
    expect(waiter.settled).toBe(true)
  })

  it('still calls next when consume is false and transform throws', async () => {
    const reg = new WaiterRegistry()
    const boom = new Error('boom')
    const waiter = new Waiter<'message'>('message', {
      consume: false,
      transform: () => {
        throw boom
      }
    })

    reg.register(waiter)

    const mw = createWaitForMiddleware(reg)
    const next = vi.fn(async () => {})

    await mw({ kind: 'message' } as any, next)

    await expect(waiter.promise).rejects.toBe(boom)
    expect(next).toHaveBeenCalledOnce()
  })
})
