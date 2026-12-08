# AgianButuan API and deployment guide

Use JSON for writes unless a route specifies multipart. After login, send
`Authorization: Bearer <accessToken>` on protected requests. IDs are UUIDs.
Send dates as `YYYY-MM-DD`, local times as `HH:mm`, and money as decimal strings
such as `"100.00"`. Schedules use Butuan local time. The original listing and
booking routes return camelCase fields. The workflow routes below return
database field names in snake_case, including `booking_id` after external
approval. Date/time columns in workflow records serialize as ISO values.
Lookup IDs are obtained from the corresponding GET endpoints.

## Administrator and one-pass local test

After copying the update, stop the old API, leave PostgreSQL running, and run
these commands from the existing backend folder in PowerShell.

```powershell
npm.cmd ci
npm.cmd run db:migrate
npm.cmd run build
```

Create a dedicated local test administrator once. Use a new password with at
least 15 characters. This command reads the password privately and makes it
available to child processes in this PowerShell window.

```powershell
$adminEmail = 'agian-admin-smoke@example.com'
$adminCredential = Get-Credential -UserName $adminEmail -Message 'Enter a local AgianButuan test admin password'
$env:ADMIN_PASSWORD = $adminCredential.GetNetworkCredential().Password
npm.cmd run admin:create -- $adminEmail
```

In a second PowerShell window in the backend folder, run `npm.cmd start`.
Wait for the server to start, then run the following back in the first window.
The script creates sample accounts, bookings and evidence, and changes then
restores the local commission rate. Run it on a local test database.

```powershell
node scripts/smoke-workflows.cjs $adminEmail
Remove-Item Env:ADMIN_PASSWORD
```

On a later test run, sign in with the same local admin password. The creation
command is only needed once for that account. Test output reports each workflow
group. Keep the first window open until you finish the test.

## Booking and availability

| Method and route | Access and input |
| --- | --- |
| `POST /external-booking-requests` | Tourist. Send `serviceId`, `externalReference`, `scheduledDate`, and optional `scheduledTime`. |
| `GET /external-booking-requests` | Tourist sees their own requests. Provider sees requests for their listings. |
| `POST /external-booking-requests/:id/review` | Owning Provider. Send `status` as `Approved` or `Rejected`. Approval creates a confirmed external booking priced from the current listing. |
| `POST /bookings/:id/status` | Owning Provider or Administrator confirms or completes. Tourist can cancel their own booking, and responsible Providers and Administrators can cancel. Send `status` as `Confirmed`, `Cancelled`, or `Completed`. |
| `GET /services/:id/availability-blocks` | Signed-in users can see current blocks. |
| `POST /services/:id/availability-blocks` | Owning Provider or Administrator. Send `startsOn`, `endsOn`, `reason`, and optional `disruptionId`. Dates are inclusive. |
| `POST /availability-blocks/:id/end` | Owning Provider or Administrator ends a block. |

New direct bookings respect active availability blocks. Ending a block leaves the
record in the database. Cancellation requires refunding paid transactions and
closing active rescheduling requests first. Completion requires the scheduled
date to have arrived.

## Disruptions

| Method and route | Access and input |
| --- | --- |
| `GET /disruption-types` | Signed-in users get the report categories. |
| `POST /disruptions` | Any role. Send `disruptionTypeId`, `title`, `roadName`, `locationDescription`, optional `description`, numeric `latitude`/`longitude`, and optional timezone-qualified `startedAt`/`expectedEndAt`. |
| `GET /disruptions`, `GET /disruptions/:id` | Verified and resolved reports are visible to signed-in users. Reporters can view their own unverified reports. Administrators can view all reports. Detail includes descriptions, history, and evidence metadata. |
| `POST /disruptions/:id/descriptions` | Reporter or Administrator. Send `category` and `description`. Categories include Incident Description, Road Condition, Tourist Impact, and Resolution Details. |
| `POST /disruptions/:id/review` | Administrator sends `status` as `Verified`, `Rejected`, or `Resolved` and optional `remarks`. |
| `POST /disruptions/:id/media` | Reporter or Administrator. Multipart field `file` accepts JPEG, PNG, WebP, MP4, or PDF up to 5 MiB. |
| `GET /disruptions/:id/media/:fileId` | Users who can view the report can download its evidence. |
| `POST /disruptions/:id/affected-bookings` | Responsible Provider or Administrator. Send `bookingId` and `remarks` explaining the impact. The report must be verified and any reported date window must cover the booking. |
| `GET /affected-bookings` | Tourists and Providers see links they are involved in. Administrators see all links. |

Identifying an affected booking is a manual decision. The system checks
ownership and the reported date window. It does not infer road routes from a map.

## Rescheduling

| Method and route | Access and input |
| --- | --- |
| `GET /rescheduling-requests` | Participants or Administrator. |
| `POST /rescheduling-requests` | Tourist. Send `affectedBookingId` and `reason`. |
| `GET /rescheduling-requests/:id/offers` | Participants or Administrator. |
| `POST /rescheduling-requests/:id/offers` | Owning Provider. Send `alternativeDate` and optional `alternativeTime`, `alternativeLocation`, `additionalCost`, and `remarks`. |
| `POST /rescheduling-requests/:id/offers/:offerId/decision` | Tourist sends `status` as `Accepted` or `Rejected`. Owning Provider may send `Withdrawn`. |
| `POST /rescheduling-requests/:id/confirm` | Owning Provider confirms the accepted offer. The API records history and changes the booking schedule and agreed total. |
| `POST /rescheduling-requests/:id/close` | Tourist sends `Cancelled`, provider sends `Rejected`, or Administrator sends `Rejected` or `Expired` when permitted by the current state. |

One request per affected booking may be active. A request can have multiple offers.
One offer can be accepted per request. Provider confirmation closes that request.

## Simulated payments, feedback, and notifications

| Method and route | Access and input |
| --- | --- |
| `GET /payment-options` | Signed-in users get method and mode IDs. |
| `POST /bookings/:id/payments` | Tourist who owns the confirmed booking. Send `paymentMethodId`, `paymentModeId`, and `amount`. |
| `GET /bookings/:id/payments`, `GET /bookings/:id/payments/:paymentId` | Participants or Administrator. Lists include balance. Details include allocations and logs. |
| `POST /bookings/:id/payments/:paymentId/status` | Owning Provider confirms or fails direct attempts and may refund paid direct transactions. The Tourist can simulate system attempts as `Paid` or `Failed`. The Administrator can record changes for either mode, including system refunds. |
| `GET /commission-rates`, `POST /commission-rates` | Administrator. POST accepts `ratePercentage` between 0 and 100 as a decimal string. Default is 0. |
| `POST /bookings/:id/feedback` | Owning Tourist on a completed booking. Send integer `rating` from 1 to 5 and optional `comments`. |
| `GET /bookings/:id/feedback` | Participants or Administrator. |
| `GET /notifications`, `POST /notifications/:id/read` | Signed-in user can list and mark their own in-app notifications read. |

Payments are simulated. Payment records use `SIM-` references. Confirmation
supports partial payments, prevents overpayment, and snapshots provider and platform
allocations. A refund updates the balance and preserves the historical allocations.
No financial credentials are used.

## Frontend and deployment

Set the frontend API base URL to the deployed URL, or
`http://localhost:3000` for local development. Add the frontend origin
(e.g. `http://localhost:5173`) to the backend's `CORS_ORIGINS` when they run on
different origins. Keep the JWT signing key only on the backend. In-app
notifications are available through the API for a frontend to poll.

Configure `DATABASE_URL`, `JWT_SECRET`, and optionally `PORT`,
`CORS_ORIGINS`, and `EVIDENCE_DIRECTORY`. Use a persistent filesystem volume
for evidence, back it up with the database, and run a single API replica with
local evidence storage. Run database migrations before starting the new release.
An HTTPS reverse proxy can use `/health/ready` to check database connectivity.

The Dockerfile has a build stage for migrations and a runtime stage for the API.
Example commands for a Docker host with a reachable PostgreSQL server:

```sh
docker build --target build -t agianbutuan-migrations .
docker run --rm --env-file release.env agianbutuan-migrations npm run db:migrate
docker build -t agianbutuan-api .
docker run --env-file release.env -p 127.0.0.1:3000:3000 \
  -v agianbutuan-evidence:/app/data/evidence agianbutuan-api
```

Use a private `.env` file or platform secrets for those values. The example
`release.env` must also be kept private and outside the build context.
`EVIDENCE_DIRECTORY` should be omitted in the container unless the volume mount
is adjusted to match. The Docker Compose file in this repo still starts the
local database only.

## Database maintenance

The workflow migration maintains its tables through SQL and the workflow
controllers access them using Prisma's parameterized SQL methods. It uses
database checks for fixed statuses and allocation types and database lookup
tables for configurable categories, payment methods and payment modes.
Use `prisma migrate deploy` to apply checked-in migrations.
