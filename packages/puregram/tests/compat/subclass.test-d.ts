import { Telegram } from 'puregram'
// eslint-disable-next-line import/no-unresolved -- resolver does not follow the subpath exports map
import { TelegramCore } from 'puregram/runtime'

declare function use (...values: unknown[]): void

class Embedded extends TelegramCore {
  constructor () {
    super({})
  }

  override async shutdown () {
    await super.shutdown()
  }

  protected override async handleIncoming (raw: Record<string, unknown>) {
    await super.handleIncoming(raw)
  }

  protected callApi (_method: string, _params?: Record<string, unknown>) {
    return Promise.resolve({})
  }

  protected reportDispatchError (_error: Error, _raw: Record<string, unknown>) {}
}

class Custom extends Telegram {
  override async shutdown () {
    await super.shutdown()
  }

  protected override async handleIncoming (raw: Record<string, unknown>) {
    await super.handleIncoming(raw)
  }

  protected override isDuplicateUpdate (raw: Record<string, unknown>) {
    return super.isDuplicateUpdate(raw)
  }

  protected override async bootstrap () {
    await super.bootstrap()
  }
}

use(new Embedded())
use(new Custom({ token: 'x' }))
