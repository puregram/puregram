import { AsyncLocalStorage } from 'node:async_hooks'

import { Telegram, type IncomingDispatch } from 'puregram'
// eslint-disable-next-line import/no-unresolved -- resolver does not follow the subpath exports map
import { TelegramCore, type AsyncContext } from 'puregram/runtime'

class Embedded extends TelegramCore {
  constructor (context: AsyncContext = AsyncLocalStorage) {
    super({}, undefined, context)
  }

  protected callApi (_method: string, _params?: Record<string, unknown>) {
    return Promise.resolve({})
  }

  protected reportDispatchError (_error: Error, _raw: Record<string, unknown>) {}
}

class Counting extends Telegram {
  seen = 0

  protected override admitIncoming (raw: Record<string, unknown>): IncomingDispatch {
    this.seen += 1

    return super.admitIncoming(raw)
  }
}

export { Counting, Embedded }
