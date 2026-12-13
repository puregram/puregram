---
title: custom updates
description: register your own update kinds and emit them through puregram's dispatch pipeline alongside bot-api updates
---

# custom updates

puregram's dispatch pipeline isn't limited to updates that come from telegram. you can register your own update kinds — cron ticks, webhook callbacks from payment providers, internal job-completion signals — and emit them through the same `onUpdate` / `on<Kind>` chain that bot-api updates use

```ts
import { Telegram } from 'puregram'
import { CustomUpdate } from '@puregram/api'

const tg = Telegram.fromToken(process.env.TOKEN!)

tg.defineUpdate('job_done')

setInterval(() => {
  void tg.emit('job_done', { jobId: 'abc', result: { ok: true } })
}, 5000)

tg.onUpdate((update) => {
  if (update instanceof CustomUpdate && update.kind === 'job_done') {
    console.log(update.raw.jobId)
    console.log(update.raw.result)
  }
})
```

## the api

### `tg.defineUpdate(name)`

registers a new update kind. must be called before the first `emit` with that name — emitting an undeclared kind throws at runtime

```ts
tg.defineUpdate('payment_received')
```

payloads are untyped (`Record<string, unknown>`) — read fields through `update.raw`

### `tg.emit(name, payload)`

constructs a `CustomUpdate` from the registered kind and payload, then routes it through the dispatch pipeline. the payload is available as `update.raw`, and its fields are also copied onto the update instance at runtime (not reflected in the types, so prefer `update.raw.amount`)

::: tip emit is fire-and-forget
`tg.emit(...)` returns a promise that resolves once dispatch finishes (it rejects only for a kind that wasn't defined). errors thrown inside handlers are reported via the same `tg.catch` / `swallowDispatchErrors` path as bot-api update errors
:::

## the `CustomUpdate` class

a custom update carries:

| field | type | description |
| --- | --- | --- |
| `kind` | `string` (your name) | the update kind discriminant |
| `raw` | `Record<string, unknown>` | the original payload object |

`update.is(kind)` works the same as on bot-api updates — it's a type predicate. custom kinds don't match bot-api kind checks and vice versa

## registering a handler

custom updates flow through the same `onUpdate` path:

```ts
// cross-kind handler — sees everything
tg.onUpdate((update) => {
  if (update.kind === 'job_done') {
    // a CustomUpdate — read the payload from update.raw
  }
})

// kind-specific handler
tg.on('job_done', (update) => {
  if (update instanceof CustomUpdate) {
    console.log(update.raw.jobId)
  }
})
```

`tg.on(kind, handler)` accepts any string and hands you `AnyUpdate`, so narrow with `instanceof CustomUpdate` before reading `update.raw`

## when to use custom updates

custom updates are a good fit when:

- you have an external event source (payment provider webhook, cron job, message queue) and want a single dispatch entry point
- you're building a plugin that produces its own event kinds and wants handlers to use the same priority/middleware stack
- you need `tg.catch` and `swallowDispatchErrors` to cover non-telegram errors uniformly

for most cases a plain callback or event emitter is simpler. custom updates shine when the thing emitting events needs to be decoupled from the thing handling them, and you already have handlers registered on `tg`

## see also

- [plugins & .extend](/guide/concepts/plugins) — plugins are the main consumer of `defineUpdate` and `emit`
- [updates](/guide/concepts/updates) — the bot-api update side of the dispatch pipeline
