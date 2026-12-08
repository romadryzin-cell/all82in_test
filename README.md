# ALL 82 in — Telegram Mini App

Starter project for a tournament-registration club app.

## What's included
- React + Vite + TypeScript frontend
- Express API + Prisma + PostgreSQL
- Telegram Mini App `initData` validation on the server
- JWT session after Telegram validation
- Tournament list, registration and cancellation
- Basic admin endpoints and role model
- Docker deployment files

## Important
This is a **starter for testing**, not a production-certified gambling/poker platform.
Before using real users or personal data, arrange legal review, Russian 152-FZ compliance,
Russian data-localization review, security testing, backups and monitoring.
Do not use real personal data on free foreign hosting.

## Deploy with Render (test only)
1. Push the contents of this folder to a private GitHub repository.
2. Create a Render Web Service from that repository and select **Docker**.
3. Create a PostgreSQL database (or use a compatible PostgreSQL provider).
4. Set these environment variables on the web service:
   - `DATABASE_URL` — PostgreSQL connection string
   - `JWT_SECRET` — random secret, at least 32 characters
   - `BOT_TOKEN` — token from BotFather (keep private)
   - `BOT_USERNAME` — `all82in_bot`
   - `OWNER_TELEGRAM_IDS` — comma-separated numeric Telegram user IDs
   - `APP_URL` — public HTTPS URL of the deployed app
   - `CORS_ORIGIN` — same public HTTPS URL
   - `PORT` — `3000`
5. Deploy. The container applies the Prisma schema and starts the API.
6. In BotFather, configure the Mini App URL to the public HTTPS URL.

Never commit `.env` or paste `BOT_TOKEN` into GitHub/chat.

## Local Docker test
Copy `.env.example` to `.env`, fill in values, then:
`docker compose up --build`

The app is served by the API on port 3000.
