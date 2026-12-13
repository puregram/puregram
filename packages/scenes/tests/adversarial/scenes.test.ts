import { session } from '@puregram/session'
import { MemoryStorage } from '@puregram/storage'
import { describe, expect, it, vi } from 'vitest'

import { scenes, StepScene, type SceneInterface } from '../../src'
import { feed, rawMessage } from '../helpers/feed'
import { makeTg } from '../helpers/make-tg'

async function boot (sceneList: SceneInterface[], storage = new MemoryStorage()) {
  const { tg, mock } = await makeTg(t => t
    .extend(session({ storage }))
    .extend(scenes({ scenes: sceneList }))
  )

  tg.catch(() => {})
  await tg.start()

  return { tg, mock, storage }
}

describe('entering, leaving and re-entering', () => {
  it('re-entry after leave starts from a fresh state and step 0', async () => {
    const log: string[] = []
    const wizard = new StepScene('wizard', {
      enterHandler: (p) => {
        log.push(`enter:${JSON.stringify(p.scene.state)}`)
      },
      leaveHandler: () => {
        log.push('leave')
      },
      steps: [
        async (p) => {
          p.scene.state.n = 1
          await p.scene.step.next({ silent: true })
        },
        async (p) => {
          log.push(`step1:${p.scene.state.n as number}`)
          await p.scene.leave()
        }
      ]
    })
    const { tg, mock } = await boot([wizard])

    tg.onMessage(async (m) => {
      await m.scene.enter('wizard')
    })

    await feed(tg, rawMessage(1, 1, '/go'))
    await feed(tg, rawMessage(1, 1, 'x'))
    await feed(tg, rawMessage(1, 1, '/go'))
    await feed(tg, rawMessage(1, 1, 'y'))

    expect(log).toEqual(['enter:{}', 'step1:1', 'leave', 'enter:{}', 'step1:1', 'leave'])

    await tg.shutdown()
    await mock.stop()
  })

  it('entering the scene that is already active does not fire its leaveHandler', async () => {
    const leave = vi.fn()
    const enter = vi.fn()
    const wizard = new StepScene('wizard', { enterHandler: enter, leaveHandler: leave, steps: [() => {}] })
    const { tg, mock } = await boot([wizard])

    tg.onMessage(async (m) => {
      await m.scene.enter('wizard')
    })

    await feed(tg, rawMessage(1, 1, 'a'))

    expect(enter).toHaveBeenCalledTimes(1)
    expect(leave).not.toHaveBeenCalled()

    await tg.shutdown()
    await mock.stop()
  })
})

describe('nested transitions', () => {
  it('entering another scene inside a step leaves the first once and skips its remaining body', async () => {
    const log: string[] = []
    const second = new StepScene('second', {
      enterHandler: () => {
        log.push('second:enter')
      },
      steps: [() => {
        log.push('second:step')
      }]
    })
    const first = new StepScene('first', {
      leaveHandler: () => {
        log.push('first:leave')
      },
      afterStep: () => {
        log.push('first:after')
      },
      steps: [async (p) => {
        log.push('first:step')
        await p.scene.enter('second')
        log.push('first:after-enter')
      }]
    })
    const { tg, mock, storage } = await boot([first, second])

    tg.onMessage(async (m) => {
      await m.scene.enter('first')
    })

    await feed(tg, rawMessage(1, 1, 'go'))

    expect(log).toEqual(['first:step', 'first:leave', 'second:enter', 'second:step', 'first:after-enter'])

    const stored = await storage.get('user:1:chat:1') as { __scene: { current: string } }

    expect(stored.__scene.current).toBe('second')

    await tg.shutdown()
    await mock.stop()
  })

  it('leaving inside enterHandler skips the first step and clears the scene', async () => {
    const step = vi.fn()
    const wizard = new StepScene('wizard', {
      enterHandler: async (p) => {
        await p.scene.leave()
      },
      steps: [step]
    })
    const { tg, mock, storage } = await boot([wizard])

    tg.onMessage(async (m) => {
      await m.scene.enter('wizard')
    })

    await feed(tg, rawMessage(1, 1, 'go'))

    expect(step).not.toHaveBeenCalled()
    expect(((await storage.get('user:1:chat:1')) as { __scene?: unknown } | undefined)?.__scene).toBeUndefined()

    await tg.shutdown()
    await mock.stop()
  })

  it('entering another scene inside enterHandler does not run the first scene\'s steps', async () => {
    const stepA = vi.fn()
    const stepB = vi.fn()
    const b = new StepScene('b', [stepB])
    const a = new StepScene('a', {
      enterHandler: async (p) => {
        await p.scene.enter('b')
      },
      steps: [stepA]
    })
    const { tg, mock } = await boot([a, b])

    tg.onMessage(async (m) => {
      await m.scene.enter('a')
    })

    await feed(tg, rawMessage(1, 1, 'go'))

    expect(stepA).not.toHaveBeenCalled()
    expect(stepB).toHaveBeenCalledTimes(1)

    await tg.shutdown()
    await mock.stop()
  })
})

describe('several bots with identical scene names', () => {
  it('each bot runs its own scene object for the same slug and session key', async () => {
    const aStep = vi.fn()
    const bStep = vi.fn()
    const a = await boot([new StepScene('wizard', [aStep])])
    const b = await boot([new StepScene('wizard', [bStep])])

    for (const { tg } of [a, b]) {
      tg.onMessage(async (m) => {
        await m.scene.enter('wizard')
      })
    }

    await feed(a.tg, rawMessage(1, 1, 'go'))
    await feed(b.tg, rawMessage(1, 1, 'go'))
    await feed(b.tg, rawMessage(1, 1, 'again'))

    expect(aStep).toHaveBeenCalledTimes(1)
    expect(bStep).toHaveBeenCalledTimes(2)

    for (const { tg, mock } of [a, b]) {
      await tg.shutdown()
      await mock.stop()
    }
  })

  it('removing a scene from one bot leaves the other bot\'s registry intact', async () => {
    const a = await boot([new StepScene('wizard', [() => {}])])
    const b = await boot([new StepScene('wizard', [() => {}])])

    expect(a.tg.scenes.remove('wizard')).toBe(true)
    expect(b.tg.scenes.has('wizard')).toBe(true)

    for (const { tg, mock } of [a, b]) {
      await tg.shutdown()
      await mock.stop()
    }
  })
})

describe('enterHandler semantics', () => {
  it('fires a StepScene enterHandler only on entry', async () => {
    const enter = vi.fn()
    const wizard = new StepScene('wizard', { enterHandler: enter, steps: [() => {}] })
    const { tg, mock } = await boot([wizard])

    tg.onMessage(async (m) => {
      if (m.text === 'go') {
        await m.scene.enter('wizard')
      }
    })

    await feed(tg, rawMessage(1, 1, 'go'))
    await feed(tg, rawMessage(1, 1, 'a'))
    await feed(tg, rawMessage(1, 1, 'b'))

    expect(enter).toHaveBeenCalledTimes(1)

    await tg.shutdown()
    await mock.stop()
  })

  it('fires a custom scene without dispatchHandler on every update while active', async () => {
    const enter = vi.fn()
    const custom: SceneInterface = { slug: 'custom', enterHandler: enter, leaveHandler: () => {} }
    const { tg, mock } = await boot([custom])

    tg.onMessage(async (m) => {
      if (m.text === 'go') {
        await m.scene.enter('custom')
      }
    })

    await feed(tg, rawMessage(1, 1, 'go'))
    await feed(tg, rawMessage(1, 1, 'a'))
    await feed(tg, rawMessage(1, 1, 'b'))

    expect(enter).toHaveBeenCalledTimes(3)

    await tg.shutdown()
    await mock.stop()
  })
})

describe('business chats', () => {
  it('lets the business owner\'s message advance the customer\'s scene step', async () => {
    const seen: number[] = []
    const wizard = new StepScene('wizard', [
      async (p) => {
        seen.push((p as unknown as { from: { id: number } }).from.id)
        await p.scene.step.next({ silent: true })
      },
      (p) => {
        seen.push((p as unknown as { from: { id: number } }).from.id)
      }
    ])
    const { tg, mock } = await boot([wizard])
    const customer = 500
    const owner = 900
    const business = { business_connection_id: 'bc1' }

    tg.on('business_message', async (m) => {
      await m.scene.enter('wizard')
    })

    await feed(tg, rawMessage(customer, customer, 'hi', business, 'business_message'))
    await feed(tg, rawMessage(customer, owner, 'owner speaks', business, 'business_message'))

    expect(seen).toEqual([customer, owner])

    await tg.shutdown()
    await mock.stop()
  })
})

describe('missing or malformed session', () => {
  it('attaches no scene when the session plugin yields no session for the update', async () => {
    const { tg, mock } = await makeTg(t => t
      .extend(session({ getStorageKey: () => undefined }))
      .extend(scenes({ scenes: [new StepScene('wizard', [() => {}])] }))
    )
    let attached: unknown = 'unset'

    tg.catch(() => {})
    tg.onMessage((m) => {
      attached = (m as { scene?: unknown }).scene
    })
    await tg.start()
    await feed(tg, rawMessage(1, 1, 'x'))

    expect(attached).toBeUndefined()

    await tg.shutdown()
    await mock.stop()
  })
})

describe('malformed session contents', () => {
  it.each([
    ['a string', 'oops'],
    ['a number', 5],
    ['null', null]
  ])('attaches no scene and still runs handlers when the stored session is %s', async (_name, stored) => {
    const storage = new MemoryStorage()

    await storage.set('user:1:chat:1', stored)

    const { tg, mock } = await boot([new StepScene('wizard', [() => {}])], storage)
    const attached: unknown[] = []

    tg.onMessage((m) => {
      attached.push((m as { scene?: unknown }).scene)
    })

    await feed(tg, rawMessage(1, 1, 'x'))

    expect(attached).toEqual([undefined])

    await tg.shutdown()
    await mock.stop()
  })

  it.each([
    ['a non-object __scene', { __scene: 'x' }],
    ['a non-object __scene.state', { __scene: { current: 'wizard', state: 'x' } }]
  ])('survives %s and lets the user re-enter', async (_name, stored) => {
    const storage = new MemoryStorage()

    await storage.set('user:1:chat:1', stored)

    const step = vi.fn()
    const { tg, mock } = await boot([new StepScene('wizard', [step])], storage)

    tg.onMessage(async (m) => {
      await m.scene.enter('wizard')
    })

    await feed(tg, rawMessage(1, 1, 'x'))

    expect(step).toHaveBeenCalledTimes(1)

    await tg.shutdown()
    await mock.stop()
  })

  it('runs handlers and can enter a scene when the stored scene slug is no longer registered', async () => {
    const storage = new MemoryStorage()

    await storage.set('user:1:chat:1', { __scene: { current: 'ghost' } })

    const step = vi.fn()
    const { tg, mock } = await boot([new StepScene('wizard', [step])], storage)
    const seen: string[] = []

    tg.onMessage(async (m) => {
      seen.push(m.text!)
      await m.scene.enter('wizard')
    })

    await feed(tg, rawMessage(1, 1, 'x'))

    expect(seen).toEqual(['x'])
    expect(step).toHaveBeenCalledTimes(1)

    await tg.shutdown()
    await mock.stop()
  })
})
