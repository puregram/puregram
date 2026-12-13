---
title: polling
description: run your bot with long-polling — the simplest transport, great for development and small bots
---

# polling

`telegram.startPolling()` is the simplest way to run a bot. it long-polls `getUpdates`, dispatches each batch, and repeats. no public URL required, no TLS setup — just run the file and it works

```ts
import { Telegram } from 'puregram'

const tg = Telegram.fromToken(process.env.TOKEN!)

tg.onMessage(async (m) => {
  await m.reply('hello')
})

await tg.startPolling()
```

## `StartPollingOptions`

all fields are optional:

| field | type | default | description |
|---|---|---|---|
| `offset` | `number` | none | starting `update_id` for the next `getUpdates`. rarely needed — useful for resume-from-checkpoint flows |
| `timeout` | `number` (sec) | `15` | long-poll timeout passed to `getUpdates`. the request's abort deadline is `timeout` plus `apiTimeout`, so a long poll is never cut short by `apiTimeout` |
| `allowedUpdates` | `string[] \| 'auto'` | `tg.options.allowedUpdates` | restrict which update kinds telegram delivers. `[]` means "everything except opt-in kinds"; `'auto'` derives the set from your registered handlers |
| `dropPendingUpdates` | `boolean \| string[]` | `false` | drain the queued backlog before subscribing. `true` drops all; pass an array to drop only listed kinds |
| `concurrency` | `number` | `Infinity` | cap the number of concurrent dispatches |
| `maxInFlight` | `number` | `Infinity` | backpressure — stop pulling new updates while this many dispatches are in flight (running + queued), resume as they settle |
| `sequentializeBy` | `(raw) => string \| undefined` | `undefined` | return a key to serialize dispatches per-key (FIFO within a key, parallel across keys) |

`allowedUpdates` can also be set at construction time — that value is the default for every subsequent `startPolling` or webhook call:

```ts
const tg = new Telegram({
  token: process.env.TOKEN!,
  allowedUpdates: ['message', 'callback_query']
})
```

a per-call `allowedUpdates` overrides the constructor default for that call only

set `allowedUpdates: 'auto'` (constructor or per-call) and puregram derives the minimal set from your registered handlers — `onMessage` + `onCallbackQuery` becomes `['message', 'callback_query']`, with opt-in kinds pulled in only when you actually handle them:

```ts
const tg = new Telegram({
  token: process.env.TOKEN!,
  allowedUpdates: 'auto'
})

tg.onMessage(handler)
tg.onCallbackQuery(handler)

// puregram subscribes to exactly ['message', 'callback_query']
await tg.startPolling()
```

handlers gated by opaque raw predicates (a bare `tg.onUpdate(fn)`) can't be analysed, so `'auto'` safely falls back to telegram's default subscription

## opting into every update kind

telegram's default `allowed_updates` excludes opt-in kinds like `chat_member`, `business_message`, and `chat_join_request`. to receive them you must list every desired kind explicitly. `UpdatesFilter` is a small helper that builds that list for you:

```ts
import { Telegram, UpdatesFilter } from 'puregram'

// subscribe to every update kind, including opt-in ones
const tg = new Telegram({
  token: process.env.TOKEN!,
  allowedUpdates: UpdatesFilter.all()
})

// every kind except a few
await tg.startPolling({
  allowedUpdates: UpdatesFilter.except(['business_connection', 'business_message'])
})

// single kind — no need to wrap it in an array
UpdatesFilter.except('chat_member')
```

| method | returns |
|---|---|
| `UpdatesFilter.all()` | `UpdateKind[]` — every known kind |
| `UpdatesFilter.except(kind)` | `UpdateKind[]` — every kind except the named one |
| `UpdatesFilter.except([...kinds])` | `UpdateKind[]` — every kind except the listed ones |

::: tip raw list
if you want the underlying constant: `import { UPDATE_KINDS } from 'puregram'` — readonly tuple of every update kind in dispatch order
:::

## stopping

```ts
tg.stopPolling()      // halts the poll loop and aborts the open getUpdates; running handlers keep going

await tg.shutdown()   // stops polling, drains in-flight handlers, then fires onShutdown plugin hooks
```

`shutdown()` runs in this order: it stops intake, runs every `registerCleanup` callback (plugins use these to cancel waiters and live streams), waits for in-flight handlers, then runs every `onShutdown` hook. concurrent calls share one run, and a later call returns at once until the bot starts again

- **from inside a handler.** the handler that calls `shutdown()` is no longer waited for, so `await tg.shutdown()` there doesn't deadlock, even when several handlers do it at once or an outside `shutdown()` is already running. the code after the `await` runs once the hooks are done. updates queued behind that handler (same `sequentializeBy` key, or waiting for a `concurrency` slot) still run before the hooks
- **failures.** a throwing cleanup or hook doesn't skip the rest. `shutdown()` then rejects with the hook's error (an `AggregateError` when several failed); `Telegram` logs cleanup errors under `puregram:dispatch` instead of rejecting. either way the bot can be started again
- **from a cleanup or an `onShutdown` hook**, `shutdown()` returns at once
- **from a plugin `install` or an `onInit` hook**, `shutdown()` cancels the start: the teardown runs right away, the rest of the `onInit` hooks are skipped, and `start()` rejects
- **starting and stopping at once.** a `startPolling()` or `startWebhook()` still starting when `shutdown()` runs resolves without starting anything: `startWebhook` returns a result with `server: undefined`. webhook deliveries that arrive while the drain runs get a `503`, so telegram redelivers them. a `getUpdates` batch that comes back after the stop is not dispatched; telegram sends it again on the next start

for a graceful SIGTERM handler:

```ts
process.on('SIGTERM', async () => {
  await tg.shutdown()
})
```

::: warning one polling session at a time
calling `startPolling` twice on the same `Telegram` instance throws. telegram also returns `409` if two processes run `getUpdates` for the same token simultaneously — with the default `apiRetryLimit: -1` the loop keeps retrying every `apiWait` ms like after any other error, and with a finite limit it stops at once (see [delivery guarantees](#delivery-guarantees))
:::

## delivery guarantees

telegram considers an update confirmed as soon as `getUpdates` is called with an `offset` higher than its `update_id`, and forgets unconfirmed updates after 24 hours. puregram calls `getUpdates` again right after it dispatches a batch, so the offset moves past that batch while its handlers are still running

- **a handler that is running when the process crashes is lost.** its update was confirmed by the next poll, so telegram will not send it again. delivery to handlers is at-most-once
- **a batch that never reached the handlers is delivered again.** `stopPolling()` and `shutdown()` abort the `getUpdates` request that is open, and its batch is not dispatched and its offset is not advanced, so telegram sends it on the next start. a crash while a poll is open behaves the same way
- **an orderly `shutdown()` loses nothing that was started.** the loop stops asking for new batches, running and queued handlers finish, and only then do the `onShutdown` hooks run. `stopPolling()` alone does not wait for handlers
- **the offset survives `stopPolling()` and `startPolling()`** on the same `Telegram` instance, so a restart continues where the loop stopped. a new process starts from telegram's own cursor unless you pass `offset`
- **`dropPendingUpdates` wins over `offset`.** the backlog is confirmed on telegram's side before the loop starts, so a lower `offset` cannot bring it back; a higher `offset` skips ahead
- **an update id that comes back in a later batch runs twice** unless `dedupeUpdates` is on
- **a rejected handler does not stop the loop.** the error goes to `tg.catch(...)` and the next update is dispatched as usual
- **network errors** are retried after `apiWait` ms and count against `apiRetryLimit`; any successful poll resets the count. `apiRetryLimit: -1` retries forever, including after a `409`. with a finite limit a `409` stops the loop at once. stopping cancels a pending retry wait

## see also

- [webhook](/guide/deployment/webhook) — production transport with bring-your-own framework support
- [the telegram client](/guide/concepts/the-telegram-client) — constructor options, lifecycle, `shutdown`
- [resilience](/guide/deployment/resilience) — concurrency, flood-wait retries, error handling
