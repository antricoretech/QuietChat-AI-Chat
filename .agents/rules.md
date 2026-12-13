# QuietChat Project Rules & Conventions

- **Runtime**: Node.js with ES Modules (`"type": "module"`). Always include `.js` extensions on all relative imports.
- **Database**: PostgreSQL (`pg` pool in `src/clients.js`). Schema is defined idempotently in `sql/init.sql`.
- **Cache & Queue**: Redis (`ioredis` with `maxRetriesPerRequest: null` for BullMQ compatibility) and BullMQ (`Queue("image-gen")` / `Worker("image-gen")`).
- **Process Separation**: `src/server.js` runs the HTTP/SSE Express server and MUST NOT start the BullMQ `Worker`. Run `src/worker.js` as a separate process.
- **Persona Caching**: Personas are stored in PostgreSQL and cached in Redis (`persona:<id>` and `personas:active_list`). Any `upsertPersona` must invalidate both caches.
- **Coin Economy**: All coin deductions must be atomic (`UPDATE user_wallets SET coin_balance = coin_balance - $2 WHERE user_id = $1 AND coin_balance >= $2`) and all refunds must be idempotent using `tx_id` in `coin_transactions`.
- **Environment**: Secrets and provider URLs live in `.env` (copied from `.env.example`). Never commit `.env`.
