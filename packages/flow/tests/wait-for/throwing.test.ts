import type { Telegram } from 'puregram'
import { describe, expect, it, vi } from 'vitest'

import { createWaitForMiddleware } from '../../src/wait-for/middleware'
import { WaiterRegistry } from '../../src/wait-for/registry'
import { Waiter } from '../../src/wait-for/waiter'

const boom = (message: string) => () => {
  throw new Error(message)
}

const photo = { kind: 'message', chat: { id: 1 }, raw: { chat: { id: 1 } } } as never

describe('throwing filter / validate', () => {
  it('rejects only the offending waiter and keeps dispatching', async () => {
    const reg = new WaiterRegistry()
    const bad = new Waiter<'message'>('message', { filter: boom('bad filter') })
    const good = new Waiter<'message'>('message', {})

    reg.register(bad)
    reg.register(good)

    const mw = createWaitForMiddleware(reg)
    const next = vi.fn()

    await mw(photo, next)

    await expect(bad.promise).rejects.toThrow('bad filter')
    await expect(good.promise).resolves.toBe(photo)
    expect(next).not.toHaveBeenCalled()
    expect(reg.size('message')).toBe(0)
  })

  it('reaches next() when the only waiter throws', async () => {
    const reg = new WaiterRegistry()
    const bad = new Waiter<'message'>('message', { validate: boom('bad validate') })

    reg.register(bad)

    const mw = createWaitForMiddleware(reg)
    const next = vi.fn()

    await mw(photo, next)

    await expect(bad.promise).rejects.toThrow('bad validate')
    expect(next).toHaveBeenCalledTimes(1)
    expect(reg.size('message')).toBe(0)
  })

  it('still calls next() before surfacing a failed feedback send', async () => {
    const reg = new WaiterRegistry()
    const waiter = new Waiter<'message'>('message', { validate: () => 'nope' })

    reg.register(waiter)

    const tg = { send: vi.fn().mockRejectedValue(new Error('send failed')) } as unknown as Telegram
    const mw = createWaitForMiddleware(reg, tg)
    const next = vi.fn()

    await expect(mw(photo, next)).rejects.toThrow('send failed')
    expect(next).toHaveBeenCalledTimes(1)
    expect(reg.size('message')).toBe(1)
  })
})
