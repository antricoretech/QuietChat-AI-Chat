<div align="center">
  <img src="public/logo.jpg" alt="QuietChat Logo" width="120" style="border-radius: 20px;" />
  <h1>QuietChat</h1>
  <p><strong>Local-first AI Companion Chat, Async Image Generation &amp; Telegram Bot Platform</strong></p>
</div>

---

## Overview

**QuietChat** is a full-stack AI companion chat and image generation application built with Node.js, Express, PostgreSQL, Redis, BullMQ, and Grammy. It provides:

1. **Web Chat Experience (`/`)** — An obsidian-and-gold companion discovery & real-time SSE streaming chat UI with search, language filters, bio cards, starter galleries, and a photo lightbox.
2. **Telegram Bot (`@your_bot`)** — Native Telegram integration sharing the same persona catalog, credit wallets, conversation history, relationship memory, and async image delivery.
3. **Admin Persona Studio (`/admin`)** — A password-protected admin interface to create, edit, and delete companions, upload profile images, manage up to 3 gallery photos, edit bios, and configure per-message/per-photo credit pricing.

---

## Key Features

- **Multi-Provider LLM Routing**: Supports OpenAI-compatible endpoints including Groq, NEAR AI Cloud, OpenRouter, Venice, AI/ML API, and local Ollama (`src/providerRegistry.js`).
- **Cohesive Single-Message Replies**: Tuned prompts and sampling (`src/chatRoute.js`) for natural English and Roman-script Hinglish replies without split-message token waste.
- **Persistent Relationship Memory & KB**: Automatic conversation summarization (`src/memorySummarizer.js`) and persona knowledge-base fact retrieval (`src/knowledgeBase.js`).
- **Asynchronous Image Generation**: BullMQ worker (`src/worker.js`, `src/imageQueue.js`) with Redis Pub/Sub real-time delivery to both the web UI (SSE) and Telegram chats, plus instant starter-gallery matching (`src/starterGalleryMatcher.js`).
- **Atomic Credit Wallet**: PostgreSQL-backed credit ledger (`src/coinWallet.js`) with idempotent transactions and automatic refunds on generation failures.
- **Separated User & Admin Interfaces**: Users access `/` without admin links; admins unlock `/admin` using `ADMIN_API_KEY`.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| **Backend** | Node.js (ESM), Express |
| **Database** | PostgreSQL 17 (`pg`) |
| **Cache, Pub/Sub & Queue** | Redis 7.4 (`ioredis`), BullMQ |
| **Telegram Bot** | `grammy` (long polling + Redis Pub/Sub) |
| **LLM SDK** | `openai` (OpenAI-compatible REST/streaming) |
| **Frontend** | Vanilla HTML/CSS/JS, Lucide Icons, Cormorant Garamond + Plus Jakarta Sans |

---

## Project Structure

```text
.
├── docker-compose.local.yml   # Local PostgreSQL & Redis services
├── package.json               # Scripts & dependencies
├── sql/
│   └── init.sql               # PostgreSQL schema (personas, wallets, messages, memories)
├── data/
│   ├── dialogueKB.json        # Persona knowledge-base facts
│   └── personasSeed.json      # Companion seed dataset (28 personas)
├── public/
│   ├── index.html             # User-facing companion discovery & chat UI
│   ├── admin.html             # Password-protected Admin Persona Studio
│   ├── logo.jpg               # Brand emblem
│   ├── favicon.png            # Browser favicon
│   └── uploads/               # Uploaded persona & gallery images (git-ignored)
├── scripts/
│   ├── seedPersonas.js        # Seed initial personas into PostgreSQL
│   ├── verifyLocal.js         # Local DB/Redis/SSE verification script
│   └── test*.js               # Provider smoke tests
└── src/
    ├── server.js              # Express API, static hosting, SSE & embedded bot startup
    ├── adminAuth.js           # Email/password auth, scrypt hashing & Redis sessions
    ├── chatRoute.js           # Shared runChatTurn() service & /api/chat/stream SSE handler
    ├── telegramBot.js         # Telegram bot commands, handlers & Redis image subscriber
    ├── worker.js              # BullMQ image-generation worker entrypoint
    ├── imageQueue.js          # Queue, worker & image provider modes (mock/free_test/production)
    ├── personaStore.js        # Persona CRUD + Redis caching
    ├── coinWallet.js          # Atomic credit balance, deductions, refunds & top-ups
    ├── memorySummarizer.js    # Periodic relationship memory summarization
    ├── knowledgeBase.js       # Contextual fact retrieval
    ├── safetyFilter.js        # Pre-LLM safety checks
    ├── commonReplyCache.js    # Fast cached responses for common intents
    ├── imageIntentExtractor.js# Detects photo requests & compiles image prompts
    ├── starterGalleryMatcher.js # Matches photo requests to starter gallery items
    ├── providerRegistry.js    # Multi-provider health check & selection
    └── clients.js             # Shared pgPool, Redis, Pub/Sub & LLM clients
```

---

## Quick Start

### 1. Prerequisites
- **Node.js** 18+
- **Docker & Docker Compose** (or local PostgreSQL 17 & Redis 7)

### 2. Start PostgreSQL & Redis
```bash
docker compose -f docker-compose.local.yml up -d
```

### 3. Install Dependencies
```bash
npm install
```

### 4. Configure Environment
Copy `.env.example` to `.env` and fill in your API keys:
```bash
cp .env.example .env
```

### 5. Seed Personas
```bash
npm run seed
```

### 6. Run the App
Start the API server (also starts the Telegram bot automatically if `TELEGRAM_BOT_TOKEN` is set):
```bash
npm start
```
In a second terminal, start the BullMQ image generation worker:
```bash
npm run worker
```
*(Optional)* To run the Telegram bot as a separate process, set `TELEGRAM_BOT_ENABLED=false` in `.env` for the web server and run:
```bash
npm run bot
```

---

## Environment Variables

| Variable | Description | Default |
| --- | --- | --- |
| `PORT` | HTTP server port | `3000` |
| `DATABASE_URL` | PostgreSQL connection string | `postgresql://appuser:localpass@127.0.0.1:5432/quietchat_db` |
| `REDIS_URL` | Redis connection string | `redis://127.0.0.1:6379` |
| `UNCENSORED_LLM_BASE_URL` | Primary OpenAI-compatible LLM base URL | `https://api.aimlapi.com/v1` |
| `UNCENSORED_LLM_API_KEY` | Primary LLM API key (or `ollama`) | — |
| `UNCENSORED_LLM_MODEL` | Primary chat model ID | `Qwen/Qwen4-35B-A3B` |
| `IMAGE_PROVIDER_MODE` | `mock` \| `free_test` \| `production` | `free_test` |
| `UNCENSORED_IMAGE_API_URL` | Image generation API endpoint | `http://127.0.0.1:3000/api/mock-image` |
| `ADMIN_API_KEY` | API key for programmatic admin calls | `1234` |
| `ADMIN_EMAIL` | Default admin login email for `/admin` | `admin@quietchat.local` |
| `ADMIN_PASSWORD` | Default admin login password for `/admin` | `1234` |
| `TELEGRAM_BOT_TOKEN` | Bot token from `@BotFather` | — |
| `TELEGRAM_BOT_ENABLED` | Auto-start Telegram bot inside `src/server.js` | `true` |

---

## Telegram Bot Commands

| Command | Description |
| --- | --- |
| `/start` | Welcome message, active companion summary & quick actions |
| `/personas` | Browse and switch active companions via inline buttons |
| `/persona <id>` | Switch directly to a companion by ID |
| `/wallet` | View credit balance and add `+100 Test Credits` |
| `/reset` / `/clear` | Clear chat history and memory for the active companion |
| `/help` | List available commands |

---

## Admin Persona Studio (`/admin`)

1. Open `http://127.0.0.1:3000/admin`.
2. Sign in with your admin email and password (`ADMIN_EMAIL` / `ADMIN_PASSWORD`, default `admin@quietchat.local` / `1234`).
3. From the Studio you can:
   - Create, edit, or delete companions.
   - Upload, replace, or remove the **Profile Image** (saved as `public/uploads/personas/<slug>/<slug>-profile.<ext>`).
   - Edit the user-facing **Bio**, personality tags, system prompt, and visual DNA.
   - Add, update, or delete up to **3 Gallery Images** (saved as `public/uploads/personas/<slug>/<slug>-gallery-{1,2,3}.<ext>`).
   - Set **Credits per Message** and **Credits per Photo**.

---

## Key API Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/health` | PostgreSQL & Redis health check |
| `GET` | `/api/personas` | List active companions |
| `POST` | `/api/chat/stream` | SSE streaming chat turn |
| `GET` | `/api/events/:userId` | SSE channel for async `image_ready` / `image_failed` events |
| `GET` | `/api/history/:userId/:personaId` | Fetch chat history |
| `DELETE` | `/api/history/:userId/:personaId` | Clear chat history & memory |
| `GET` | `/api/wallet/:userId` | Get or initialize user credit wallet |
| `POST` | `/api/wallet/:userId/topup` | Add test credits |
| `POST` | `/api/admin/login` | *(Admin)* Sign in with email & password (sets session cookie) |
| `POST` | `/api/admin/logout` | *(Admin)* Revoke session cookie |
| `GET` | `/api/admin/me` | *(Admin)* Get current authenticated admin |
| `GET` | `/api/admin/personas` | *(Admin)* List all personas |
| `POST` | `/api/admin/personas` | *(Admin)* Create or update persona |
| `DELETE` | `/api/admin/personas/:id` | *(Admin)* Delete persona |
| `POST` | `/api/admin/upload` | *(Admin)* Upload persona/gallery image |
| `DELETE` | `/api/admin/upload` | *(Admin)* Delete uploaded image |

---

## Security Notes

- Never commit `.env` or real API keys (`.gitignore` excludes `.env` and `.env.*` while keeping `.env.example`).
- Change `ADMIN_API_KEY` from its local default before deploying to any public environment.
