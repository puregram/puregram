import type { UpdateKindMap } from '@puregram/api'

import type { Waiter } from './waiter'

export type MatchOutcome<K extends keyof UpdateKindMap> =
  | { outcome: 'none' }
  | { outcome: 'rejected', feedback: string | undefined }
  | { outcome: 'matched', waiter: Waiter<K> }

export class WaiterRegistry {
  // queue is heterogeneous over K — each kind owns its own queue of typed waiters
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- intentional erasure across update kinds
  private readonly queues = new Map<string, Waiter<any>[]>()

  private closed = false

  register<K extends keyof UpdateKindMap, T> (waiter: Waiter<K, T>) {
    if (this.closed) {
      waiter.cancel()
    }

    if (waiter.settled) {
      return
    }

    const queue = this.queues.get(waiter.kind as string)

    if (queue) {
      queue.push(waiter)
    } else {
      this.queues.set(waiter.kind as string, [waiter])
    }

    waiter.onSettle(() => {
      this.remove(waiter)
    })
  }

  match<K extends keyof UpdateKindMap> (kind: K, update: UpdateKindMap[K]): Waiter<K> | undefined {
    const queue = this.queues.get(kind as string)

    if (!queue) {
      return undefined
    }

    for (const candidate of [...queue] as Waiter<K>[]) {
      if (candidate.match(update)) {
        this.remove(candidate)

        return candidate
      }
    }

    return undefined
  }

  // a reject leaves every waiter armed, and reports feedback only from one whose filter accepted
  // eslint-disable-next-line local-rules/no-redundant-return-type -- discriminated outcome documents the contract
  matchOrPeek<K extends keyof UpdateKindMap> (kind: K, update: UpdateKindMap[K]): MatchOutcome<K> {
    const queue = this.queues.get(kind as string)

    if (!queue) {
      return { outcome: 'none' }
    }

    let feedback: string | undefined

    for (const candidate of [...queue] as Waiter<K>[]) {
      if (candidate.match(update)) {
        this.remove(candidate)

        return { outcome: 'matched', waiter: candidate }
      }

      if (!candidate.settled) {
        feedback ??= candidate.lastValidationFeedback
      }
    }

    return this.queues.has(kind as string) ? { outcome: 'rejected', feedback } : { outcome: 'none' }
  }

  size (kind: string) {
    return this.queues.get(kind)?.length ?? 0
  }

  cancelAll () {
    const waiters = [...this.queues.values()].flat()

    this.queues.clear()

    for (const waiter of waiters) {
      waiter.cancel()
    }
  }

  /** cancels every waiter and cancels any registered afterwards, until `open()` */
  close () {
    this.closed = true
    this.cancelAll()
  }

  open () {
    this.closed = false
  }

  private remove (waiter: { kind: keyof UpdateKindMap }) {
    const queue = this.queues.get(waiter.kind as string)

    if (!queue) {
      return
    }

    const index = queue.indexOf(waiter as Waiter<keyof UpdateKindMap>)

    if (index !== -1) {
      queue.splice(index, 1)
    }

    if (queue.length === 0) {
      this.queues.delete(waiter.kind as string)
    }
  }
}
