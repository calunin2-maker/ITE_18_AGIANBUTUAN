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

- [x] Backend foundation and PostgreSQL readiness verified locally.
- [x] Tourist registration, login, and profile verified locally.
- [x] Provider registration, listing creation, and public browsing verified locally.
- [ ] Direct bookings. API implemented. Windows verification and GitHub push pending.
- [ ] External booking submission and provider verification.
- [ ] Road disruption reporting, review, and service availability.
- [ ] Affected bookings and rescheduling.
- [ ] Simulated payments, feedback, and notifications.
- [ ] End-to-end testing, frontend integration, and deployment.
- [ ] Test a fix for the Prisma dependency audit warnings.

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

## Provider services

- `GET /services/types` lists available categories. The migration seeds
  Accommodation, Food and Dining, Tours and Activities, and Transportation.
- `GET /services` and `GET /services/:id` return active listings publicly.
- `GET /services/mine` returns the signed-in provider's listings, including inactive ones.
- `POST /services` creates a listing for the signed-in provider. Send JSON with
  `serviceTypeId`, `name`, `description`, `location`, and `price` (a decimal string
  such as `"1250.00"`). The optional `isActive` defaults to `true`.
- `PATCH /services/:id` accepts changes to those fields from the owner. Set
  `isActive` to `false` to hide a listing.

The list endpoints accept an optional `page` query parameter and return up to
25 listings per page. Provider routes require the bearer token from login.

## Direct bookings

- `POST /bookings` creates a pending booking for the signed-in Tourist.
  Send `serviceId`, `scheduledDate` (YYYY-MM-DD), and optionally
  `scheduledTime` (HH:mm, Butuan local time). The service must be active.
  The API records the listing price as the booking total.
- `GET /bookings` lists a Tourist's own bookings or a Provider's bookings for
  their listings. Use the optional `page` query parameter for 25 results per page.
- `GET /bookings/:id` returns one booking using the same ownership rules.

These routes require the bearer token from login. Creating a pending booking
does not reserve capacity or confirm payment. Provider confirmation and
cancellation are pending.
