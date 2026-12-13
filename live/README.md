# live integration tests

opt-in checks that talk to the real telegram bot api. they are not part of `yarn test` or ci: `live/` is not a workspace and the root `test` script only runs workspace packages.

## what they cover

- `tests/markdown-v2.live.ts` sends what `toMarkdown` emits for italic and underline combinations (nested, adjacent, unicode, line breaks, literal underscores) and compares the entities telegram returns. it also sends the raw `\r` separator and the documented `___italic underline_**__` form
- `tests/legacy-markdown.live.ts` sends `Markdown.escape` output with backslashes, and the close-and-reopen form of `Markdown.bold` / `Markdown.italic`
- `tests/callback-data.live.ts` sends keyboards whose `callback_data` contains NUL and other control characters, through a raw json body and through puregram's own transport, and reads the echoed `reply_markup` back. it also probes the 64 byte limit and a lone surrogate
- `tests/webhook.live.ts` checks `setWebhook` secret token validation and the `allowed_updates` omitted versus `[]` semantics through `getWebhookInfo`

## run

use a dedicated test bot (create one with @BotFather just for this) and a private chat with it, never a production bot or a real group. the bot must have been started by you in that chat. the webhook tests call `setWebhook` and finally `deleteWebhook`, replacing whatever webhook the bot had.

```sh
PUREGRAM_LIVE_TOKEN=<test bot token> \
PUREGRAM_LIVE_CHAT_ID=<id of your private chat with the test bot> \
npx vitest run --config live/vitest.config.ts
```

the token is only read from `PUREGRAM_LIVE_TOKEN`; nothing falls back to another variable, a file or a stored login. when either variable is missing every test is skipped and a notice is printed.

run it from the repository root. no build is needed: the config aliases `puregram` to its sources, but `@puregram/api` must be built (`yarn workspace @puregram/api build`).

optional variables:

| variable | effect |
|---|---|
| `PUREGRAM_LIVE_WEBHOOK_URL` | an https url you control, used instead of the placeholder `https://example.com/puregram-live` in the webhook tests; enables the secret header delivery test |
| `PUREGRAM_LIVE_AWAIT_PRESS_SECONDS` | enables the callback round trip test: the bot posts a button, you press it within this many seconds, and `callback_query.data` is compared with the sent value. it deletes the webhook and long polls `getUpdates` |

every message the tests send is deleted afterwards.

## what stays unverified

- the callback round trip needs a human press (`PUREGRAM_LIVE_AWAIT_PRESS_SECONDS`)
- delivery of the `X-Telegram-Bot-Api-Secret-Token` header needs a receiver reachable by telegram; the test only sets it and tells you where to look
- `setWebhook` against the placeholder host may be refused by telegram for reasons unrelated to the secret token; use `PUREGRAM_LIVE_WEBHOOK_URL` if so
- the exact rate limit of consistent `kv` reads in the telegram serverless runtime cannot be tested here (that runtime is not the bot api)
- these tests assert the behaviour read from tdlib and telegram-bot-api sources; the production servers may be a different build
