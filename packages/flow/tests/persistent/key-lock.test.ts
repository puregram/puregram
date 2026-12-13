import { describe, expect, it } from 'vitest'

import { KeyLock } from '../../src/persistent/key-lock'

const tailsOf = (lock: KeyLock) => (lock as unknown as { tails: Map<string, unknown> }).tails

describe('KeyLock', () => {
  it('runs tasks of one key in order and leaves no entries behind', async () => {
    const lock = new KeyLock()
    const order: number[] = []

    await Promise.all([
      lock.run('k', async () => {
        await new Promise<void>(resolve => setTimeout(resolve, 5))
        order.push(1)
      }),
      lock.run('k', () => {
        order.push(2)

        return Promise.resolve()
      })
    ])

    expect(order).toEqual([1, 2])
    expect(tailsOf(lock).size).toBe(0)
  })

  it('does not leak or block after a rejection', async () => {
    const lock = new KeyLock()

    await expect(lock.run('k', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    await expect(lock.run('k', () => Promise.resolve(3))).resolves.toBe(3)
    expect(tailsOf(lock).size).toBe(0)
  })

  it('does not serialize different keys', async () => {
    const lock = new KeyLock()
    let release = () => {}
    const held = lock.run('a', () => new Promise<void>((resolve) => {
      release = resolve
    }))

    await expect(lock.run('b', () => Promise.resolve('done'))).resolves.toBe('done')
    release()
    await held
  })
})
