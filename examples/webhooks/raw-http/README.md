# raw http webhook

zero-deps webhook server using node's built-in `http` via puregram's bundled listener.

## run

```sh
cp .env.example .env
# fill in TOKEN, WEBHOOK_URL and WEBHOOK_SECRET
yarn install
yarn dev
```

`tg.startWebhook` calls `setWebhook` on the telegram api, spins up a node `http` server, and closes that server itself on `telegram.shutdown()`. `WEBHOOK_SECRET` is required (1-256 characters of `A-Z a-z 0-9 _ -`): the server refuses to start without it and rejects any request that doesn't carry it in `x-telegram-bot-api-secret-token`. SIGINT / SIGTERM trigger a single `telegram.shutdown()`.

## see also

- [fastify webhook](../fastify/)
