import type { SceneInterface } from '../scenes/scene'
import type { SceneState } from '../types'

import {
  LastAction,
  type SceneContextEnterOptions,
  type SceneContextLeaveOptions,
  type SceneContextOptions,
  type ScenePayload,
  type SceneSessionState
} from './scene.types'

export type { ScenePayload, SceneSessionState }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/**
 * per-update scene controller — attached as `update.scene` by the scenes plugin.
 * methods mutate `update.session.__scene`, which the session proxy flushes on dispatch end
 */
export class SceneContext<S = SceneState> {
  /** lazy proxy bound to payload.session.__scene */
  session!: SceneSessionState
  /** lazy proxy bound to payload.session.__scene.state */
  state!: S
  /** set during leave(), surfaced inside the scene's leaveHandler */
  cancelled = false
  lastAction: LastAction = LastAction.None
  /** controlled-behavior leave flag — mirrors v2 */
  leaving = false

  private navigations = 0
  private readonly payload: ScenePayload
  private readonly store: ScenePayload['session']
  private readonly manager: SceneContextOptions['manager']

  constructor (options: SceneContextOptions) {
    this.payload = options.payload
    this.store = options.session ?? options.payload.session
    this.manager = options.manager
    this.updateSession()
  }

  /** the currently-active scene resolved from session.__scene.current, or undefined */
  get current (): SceneInterface | undefined {
    const slug = this.session.current

    if (slug === undefined) {
      return undefined
    }

    return this.manager.get(slug)
  }

  /** bumped by every enter, leave and dispatch; lets a running step detect that the scene moved on */
  get navigationId () {
    return this.navigations
  }

  async enter (slug: string, options: SceneContextEnterOptions<S> = {}) {
    this.navigations++

    const scene = this.manager.strictGet(slug)
    const isCurrent = this.current?.slug === scene.slug

    if (!isCurrent) {
      if (!this.leaving) {
        const leaveOptions: SceneContextLeaveOptions = {}

        if (options.silent !== undefined) {
          leaveOptions.silent = options.silent
        }

        await this.leave(leaveOptions)
      }

      if (this.leaving) {
        this.leaving = false
        this.reset()
      }
    }

    this.lastAction = LastAction.Enter
    this.session.current = scene.slug
    Object.assign(this.state as object, options.state ?? {})

    if (options.silent) {
      return
    }

    await scene.enterHandler(this.toHandlerPayload())
  }

  /** runs the active scene for the current update without firing its enterHandler when the scene supports it */
  async dispatch () {
    const { current } = this

    if (!current) {
      throw new Error('there is no active scene to enter')
    }

    if (current.dispatchHandler === undefined) {
      await this.enter(current.slug)

      return
    }

    this.navigations++
    this.lastAction = LastAction.Enter

    await current.dispatchHandler(this.toHandlerPayload())
  }

  async reenter () {
    const { current } = this

    if (!current) {
      throw new Error('there is no active scene to enter')
    }

    await this.enter(current.slug)
  }

  async leave (options: SceneContextLeaveOptions = {}) {
    const { current } = this

    if (!current) {
      return
    }

    this.navigations++
    this.leaving = true
    this.lastAction = LastAction.Leave

    if (!options.silent) {
      this.cancelled = options.cancelled ?? false
      await current.leaveHandler(this.toHandlerPayload())
    }

    if (this.leaving) {
      this.reset()
    }

    this.leaving = false
    this.cancelled = false
  }

  /** drops session.__scene; subsequent reads see a fresh empty proxy */
  reset () {
    delete this.store.__scene
    this.updateSession()
  }

  private toHandlerPayload () {
    // structural unwrapping — runtime payload is the wrapped update with session + scene attached;
    // handler sees a SceneHandlerPayload view of the same object
    return this.payload as unknown as Parameters<SceneInterface['enterHandler']>[0]
  }

  private updateSession () {
    const sessionTarget: SceneSessionState = isRecord(this.store.__scene) ? this.store.__scene : {}

    this.session = new Proxy<SceneSessionState>(sessionTarget, {
      set: (target, key, value: unknown) => {
        const writable = target as Record<string, unknown>

        writable[key as string] = value
        this.store.__scene = target

        return true
      }
    })

    const stateTarget = (isRecord(this.session.state) ? this.session.state : {}) as S & object

    this.state = new Proxy<S & object>(stateTarget, {
      set: (target, key, value: unknown) => {
        const writable = target as unknown as Record<string, unknown>

        writable[key as string] = value
        this.session.state = target as Record<string, unknown>

        return true
      }
    }) as S
  }
}
