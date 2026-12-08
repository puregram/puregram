import { api } from 'sdk'
import type { TaskInfo } from 'sdk'

import { TelegramCore, resolveDownloadTarget } from 'puregram/runtime'
import type { CoreOptions, DownloadTarget } from 'puregram/runtime'

import { normalizeError, runRequest } from './request'

export interface ServerlessBotOptions extends CoreOptions {
  debug?: boolean | ((template: string, ...args: unknown[]) => void)
}

function debugToConsole (template: string, ...args: unknown[]) {
  let index = 0
  const text = template.replace(/%[sdifjoO%]/g, (token) => {
    if (token === '%%' || index >= args.length) {
      return token === '%%' ? '%' : token
    }

    const value = args[index++]

    if (token === '%d' || token === '%i' || token === '%f') {
      const number = Number(value)

      return String(token === '%i' ? Math.trunc(number) : number)
    }

    return typeof value === 'string' && token === '%s' ? value : JSON.stringify(value) ?? String(value)
  })

  console.debug(text, ...args.slice(index))
}

export interface WebAppUser {
  id: number
  is_bot?: boolean
  first_name: string
  last_name?: string
  username?: string
  language_code?: string
  is_premium?: boolean
  added_to_attachment_menu?: boolean
  allows_write_to_pm?: boolean
  photo_url?: string
}

export interface WebAppChat {
  id: number
  type: 'group' | 'supergroup' | 'channel'
  title: string
  username?: string
  photo_url?: string
}

export interface WebAppInitData {
  query_id?: string
  user?: WebAppUser
  receiver?: WebAppUser
  chat?: WebAppChat
  chat_type?: 'sender' | 'private' | 'group' | 'supergroup' | 'channel'
  chat_instance?: string
  start_param?: string
  can_send_after?: number
  auth_date: number
  hash: string
  signature?: string
}

export interface EndpointContext {
  initData: WebAppInitData
}

export type EndpointHandler = (input: Record<string, unknown>, ctx: EndpointContext) => unknown

export interface TaskContext {
  task: TaskInfo
}

export type TaskHandler<I extends object = Record<string, unknown>> = (input: I, ctx: TaskContext) => unknown

const moduleName = /^[A-Za-z_][A-Za-z0-9_]*$/

export class ServerlessBot<Ext = unknown> extends TelegramCore<Ext> {
  private readonly debug: ((template: string, ...args: unknown[]) => void) | undefined
  private readonly endpoints = new Map<string, EndpointHandler>()
  private readonly tasks = new Map<string, TaskHandler>()

  constructor (options: ServerlessBotOptions = {}) {
    const debug = options.debug === true
      ? debugToConsole
      : typeof options.debug === 'function' ? options.debug : undefined

    super(options, debug)
    this.debug = debug
  }

  describeSubscriptions () {
    const { kinds, opaque } = this.dispatcher.collectAllowedKinds()

    return { updates: [...kinds], opaque, endpoints: [...this.endpoints.keys()], tasks: [...this.tasks.keys()] }
  }

  endpoint (name: string, handler: EndpointHandler) {
    register(this.endpoints, 'Endpoint', name, handler)

    return this
  }

  /**
   * register a background task built into `tgcloud/tasks/<name>.js`. it runs when code
   * calls `tasks.enqueue(name, input)` or when a `tgcloud.jsonc` schedule fires
   *
   * @example
   * ```ts
   * tg.task<{ chatId: number }>('remind', async ({ chatId }) => {
   *   await tg.api.sendMessage({ chat_id: chatId, text: 'time to stretch!' })
   * })
   *
   * tg.onMessage(async (message) => {
   *   await tasks.enqueue('remind', { chatId: message.chat.id }, { delay: 3600 })
   * })
   * ```
   */
  task<I extends object = Record<string, unknown>> (name: string, handler: TaskHandler<I>) {
    register(this.tasks, 'Task', name, handler as TaskHandler)

    return this
  }

  async handleEndpoint (name: string, input: Record<string, unknown>, ctx: EndpointContext) {
    const handler = this.endpoints.get(name)

    if (handler === undefined) {
      throw new TypeError(`Endpoint '${name}' is not registered on this bot; rebuild after changing endpoints`)
    }

    await this.start()

    return await handler(input, ctx)
  }

  async handleTask (name: string, input: Record<string, unknown>, ctx: TaskContext) {
    const handler = this.tasks.get(name)

    if (handler === undefined) {
      throw new TypeError(`Task '${name}' is not registered on this bot; rebuild after changing tasks`)
    }

    await this.start()

    return await handler(input, ctx)
  }

  async handleUpdate (raw: unknown): Promise<void> {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw) ||
        !('update_id' in raw) || !Number.isSafeInteger(raw.update_id) || Number(raw.update_id) < 0) {
      throw new TypeError('handleUpdate expects an Update object with a non-negative integer update_id')
    }

    const update = raw as Record<string, unknown>

    await this.start()

    try {
      await this.handleIncoming(update)
    } catch (error) {
      await this.reportDispatchError(error as Error, update)
    }
  }

  async download (target: DownloadTarget) {
    try {
      return await api.getFileContent(resolveDownloadTarget(target).fileId)
    } catch (error) {
      throw normalizeError(error)
    }
  }

  async downloadIterable (target: DownloadTarget) {
    try {
      const { body } = await api.getFileStream(resolveDownloadTarget(target).fileId)

      return body
    } catch (error) {
      throw normalizeError(error)
    }
  }

  downloadStream () {
    throw new TypeError('Node streams are unavailable in Telegram Serverless; use downloadIterable instead')
  }

  downloadToFile () {
    throw new TypeError('Filesystem downloads are unavailable in Telegram Serverless; use download or downloadIterable instead')
  }

  getFileURL () {
    throw new TypeError('Telegram Serverless does not expose token-bearing file URLs; use download or downloadIterable instead')
  }

  createActionController () {
    throw new TypeError('Recurring chat actions require timers unavailable in Telegram Serverless; send a single chat action instead')
  }

  withChatAction () {
    throw new TypeError('Recurring chat actions require timers unavailable in Telegram Serverless; send a single chat action instead')
  }

  protected callApi (method: string, params?: Record<string, unknown>) {
    return runRequest(this.hooks, this.options.defaultParams, method, params, this.debug)
  }

  protected async reportDispatchError (error: Error, raw: Record<string, unknown>) {
    if (!await this.hooks.runDispatchError(error, { raw })) {
      throw error
    }
  }
}

function register<H> (registry: Map<string, H>, kind: string, name: string, handler: H) {
  if (!moduleName.test(name)) {
    throw new TypeError(`${kind} name '${name}' must contain only letters, digits, and _, and must not start with a digit`)
  }

  if (registry.has(name)) {
    throw new TypeError(`${kind} '${name}' is already registered`)
  }

  registry.set(name, handler)
}

export function createBot (options: ServerlessBotOptions = {}) {
  return new ServerlessBot(options)
}
