import { describe, expect, it, vi } from 'vitest'

import { SceneContext } from '../../src/contexts/scene'
import { LastAction } from '../../src/contexts/scene.types'
import { SceneManager } from '../../src/manager'
import { StepScene } from '../../src/scenes/step'

const makePayload = () => {
  const session: Record<string, unknown> = { __scene: { current: 'wizard' } }

  return { session }
}

describe('StepScene', () => {
  it('constructed from a steps array uses no enter/leave handlers', async () => {
    const step = vi.fn()
    const scene = new StepScene('wizard', [step])
    const manager = new SceneManager()

    manager.add(scene)

    const payload = makePayload() as never
    const sceneCtx = new SceneContext({ payload, manager })

    ;(payload as { scene?: SceneContext }).scene = sceneCtx

    await scene.enterHandler(payload)

    expect(step).toHaveBeenCalled()
  })

  it('constructed from full options invokes enterHandler then steps[0]', async () => {
    const enter = vi.fn()
    const step0 = vi.fn()
    const scene = new StepScene('wizard', { enterHandler: enter, steps: [step0] })
    const manager = new SceneManager()

    manager.add(scene)

    const payload = makePayload() as never
    const sceneCtx = new SceneContext({ payload, manager })

    ;(payload as { scene?: SceneContext }).scene = sceneCtx

    await scene.enterHandler(payload)

    expect(enter).toHaveBeenCalled()
    expect(step0).toHaveBeenCalled()
  })

  it('does not invoke step[0] if enterHandler called scene.leave()', async () => {
    const step0 = vi.fn()
    const scene = new StepScene('wizard', {
      enterHandler: (p) => {
        p.scene.lastAction = LastAction.Leave
      },
      steps: [step0]
    })
    const manager = new SceneManager()

    manager.add(scene)

    const payload = makePayload() as never
    const sceneCtx = new SceneContext({ payload, manager })

    ;(payload as { scene?: SceneContext }).scene = sceneCtx

    await scene.enterHandler(payload)

    expect(step0).not.toHaveBeenCalled()
  })

  it('leaveHandler defaults to a noop', async () => {
    const scene = new StepScene('wizard', [() => {}])
    const payload = makePayload() as never

    await expect(scene.leaveHandler(payload)).resolves.toBeUndefined()
  })

  it('leaveHandler runs user-supplied leaveHandler', async () => {
    const leave = vi.fn()
    const scene = new StepScene('wizard', { leaveHandler: leave, steps: [() => {}] })
    const payload = makePayload() as never

    await scene.leaveHandler(payload)

    expect(leave).toHaveBeenCalled()
  })

  it('does not run the old afterStep after a step body enters another scene', async () => {
    const log: string[] = []
    const b = new StepScene('b', {
      steps: [() => log.push('b.step0')],
      afterStep: () => log.push('b.after')
    })
    const a = new StepScene('a', {
      steps: [async (p) => {
        log.push('a.step0')
        await p.scene.enter('b')
      }],
      afterStep: () => log.push('a.afterStep')
    })
    const manager = new SceneManager({ scenes: [a, b] })
    const payload: { session: Record<string, unknown>, scene?: SceneContext } = { session: {} }

    payload.scene = new SceneContext({ payload: payload as never, manager })
    await payload.scene.enter('a')

    expect(log).toEqual(['a.step0', 'b.step0', 'b.after'])
  })

  it('does not run the old afterStep after a step body reenters', async () => {
    const after = vi.fn()
    let calls = 0
    const scene = new StepScene('r', {
      steps: [async (p) => {
        if (calls++ === 0) {
          await p.scene.reenter()
        }
      }],
      afterStep: after
    })
    const manager = new SceneManager({ scenes: [scene] })
    const payload: { session: Record<string, unknown>, scene?: SceneContext } = { session: {} }

    payload.scene = new SceneContext({ payload: payload as never, manager })
    await payload.scene.enter('r')

    expect(calls).toBe(2)
    expect(after).toHaveBeenCalledTimes(1)
  })

  it('fires enterHandler on enter and explicit reenter, not on per-update dispatch', async () => {
    const enter = vi.fn()
    const step = vi.fn()
    const scene = new StepScene('wizard', { enterHandler: enter, steps: [step, step] })
    const manager = new SceneManager({ scenes: [scene] })
    const payload: { session: Record<string, unknown>, scene?: SceneContext } = { session: {} }

    payload.scene = new SceneContext({ payload: payload as never, manager })
    await payload.scene.enter('wizard')

    for (let i = 0; i < 3; i++) {
      payload.scene = new SceneContext({ payload: payload as never, manager })
      await payload.scene.dispatch()
    }

    expect(enter).toHaveBeenCalledTimes(1)
    expect(step).toHaveBeenCalledTimes(4)

    await payload.scene.reenter()

    expect(enter).toHaveBeenCalledTimes(2)
  })

  it('a custom scene without dispatchHandler still gets enterHandler per update', async () => {
    const enter = vi.fn()
    const custom = { slug: 'custom', enterHandler: enter, leaveHandler: () => {} }
    const manager = new SceneManager({ scenes: [custom] })
    const payload: { session: Record<string, unknown>, scene?: SceneContext } = { session: {} }

    payload.scene = new SceneContext({ payload: payload as never, manager })
    await payload.scene.enter('custom')

    for (let i = 0; i < 2; i++) {
      payload.scene = new SceneContext({ payload: payload as never, manager })
      await payload.scene.dispatch()
    }

    expect(enter).toHaveBeenCalledTimes(3)
  })

  it('leave() from afterStep ends the scene without clearing firstTime afterwards', async () => {
    const leave = vi.fn()
    const scene = new StepScene('wizard', {
      steps: [() => {}],
      leaveHandler: leave,
      afterStep: p => p.scene.leave()
    })
    const manager = new SceneManager({ scenes: [scene] })
    const payload: { session: Record<string, unknown>, scene?: SceneContext } = { session: {} }

    payload.scene = new SceneContext({ payload: payload as never, manager })
    await payload.scene.enter('wizard')

    expect(leave).toHaveBeenCalledTimes(1)
    expect(payload.session.__scene).toBeUndefined()
  })

  it('enter(other) from enterHandler skips the entering scene steps', async () => {
    const aStep = vi.fn()
    const bStep = vi.fn()
    const b = new StepScene('b', [bStep])
    const a = new StepScene('a', {
      enterHandler: p => p.scene.enter('b'),
      steps: [aStep]
    })
    const manager = new SceneManager({ scenes: [a, b] })
    const payload: { session: Record<string, unknown>, scene?: SceneContext } = { session: {} }

    payload.scene = new SceneContext({ payload: payload as never, manager })
    await payload.scene.enter('a')

    expect(aStep).not.toHaveBeenCalled()
    expect(bStep).toHaveBeenCalledTimes(1)
    expect((payload.session.__scene as { current?: string }).current).toBe('b')
  })
})
