# fastify webhook example

a minimal puregram bot served via fastify.

## prerequisites

- a public https url that forwards to this server (production: nginx / cloud load balancer; dev: ngrok / cloudflared)
- a bot token from @BotFather

## run

```sh
cp .env.example .env
# fill in TOKEN, WEBHOOK_URL and WEBHOOK_SECRET
yarn install
yarn dev
```

fastify binds its port first, then the bot calls `telegram.api.setWebhook(...)`, so telegram never gets a webhook url that nothing is listening on. if registration fails, the listener is closed and the error is rethrown. incoming `POST /webhook` requests go through puregram's `fastifyAdapter`. `WEBHOOK_SECRET` is required (the example exits without it; 1-256 characters of `A-Z a-z 0-9 _ -`) and is checked against `x-telegram-bot-api-secret-token` on every request. SIGINT / SIGTERM close the fastify server and run `telegram.shutdown()` once.

## how it works

`tg.webhookHandler()` returns a framework-agnostic handler. `fastifyAdapter` wraps it into a fastify-compatible route handler — fastify already parses json bodies, so no raw stream buffering is needed.

## see also

- [raw http webhook](../raw-http/)
