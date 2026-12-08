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

Before starting the API, generate a JWT signing secret and paste it into the
`JWT_SECRET=` line in your local `.env`. Generate a unique value per environment.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

For an existing PostgreSQL instance, set `DATABASE_URL` in `.env` and skip the Compose command. The database credentials in the example are for local development. Use `npm run dev` for watch mode.

```sh
curl -f http://localhost:3000/health
curl -f http://localhost:3000/health/ready
```

The first endpoint checks whether the API responds. The second returns HTTP 503 if the API cannot query PostgreSQL.

## Implementation status

The first migration creates roles, users and provider profiles, and seeds the Tourist, Provider and Administrator roles. Registration, login, and authenticated profiles are implemented. Service and booking APIs, external booking verification, disruption reporting, rescheduling, simulated payments, feedback and notifications are pending.

## Authentication

- `POST /auth/register` accepts JSON with `firstName`, `lastName`, `email`, and a
  `password` of 15 to 128 characters. The optional `role` defaults to `Tourist`.
  A `Provider` registration also requires `businessName`. Administrator accounts
  are provisioned separately from public registration.
- `POST /auth/login` accepts `email` and `password`. It returns the account profile
  and an access token valid for one hour.
- `GET /auth/me` returns the active account profile. Send
  `Authorization: Bearer <accessToken>`.

Future controllers can import `AuthModule` and use `@UseGuards(AccessGuard)`
and `@Roles(...)` to restrict a route. They must also check record ownership
where applicable. Role checks use the current database profile.
