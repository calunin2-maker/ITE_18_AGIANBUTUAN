# AgianButuan backend

NestJS API with Prisma and PostgreSQL for the AgianButuan tourism road disruption system.

## Local setup

Install Node.js 22 or newer and either Docker with Compose or PostgreSQL 16.

```sh
cp .env.example .env
docker compose up -d --wait
npm ci
npm run db:migrate
npm run build
npm start
```

For an existing PostgreSQL instance, set `DATABASE_URL` in `.env` and skip the Compose command. The database credentials in the example are for local development. Use `npm run dev` for watch mode.

```sh
curl -f http://localhost:3000/health
curl -f http://localhost:3000/health/ready
```

The first endpoint checks whether the API responds. The second returns HTTP 503 if the API cannot query PostgreSQL.

## Implementation status

The first migration creates roles, users and provider profiles, and seeds the Tourist, Provider and Administrator roles. Authentication, service and booking APIs, external booking verification, disruption reporting, rescheduling, simulated payments, feedback and notifications are pending.
