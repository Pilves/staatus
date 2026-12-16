# Staatus: free, open-source employee scheduling

Staatus is free, open-source staff scheduling and time tracking software for small teams such as cafés, restaurants, shops and production crews. Managers plan shifts and publish the rota. Employees check their shifts, request time off and swap shifts from their phones. Attendance, timesheets and payroll export are included, and self-hosted installations can add team tasks. It is MIT-licensed, runs on Next.js and PostgreSQL, and the interface is in English and Estonian.

To try Staatus without installing it, [create a free workspace](https://staatus.work/register) on the hosted service at [staatus.work](https://staatus.work). To run it yourself, see [Self-host](#self-host).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/landing/schedule-en-dark.png">
  <img src="public/landing/schedule-en-light.png" alt="A week of shifts in the Staatus schedule, with an open barista shift on Wednesday" width="1200">
</picture>

## Features

- **Shift planning and rotas:** set staffing needs by location, role and date, generate a draft schedule, adjust it by hand and publish it. Your manual assignments stay in place when you generate again.
- **Working-time rules:** before assigning a shift, Staatus checks availability, leave, rest between shifts, weekly rest and hour limits over the whole accounting period. The checks are built around the working and rest time rules of the Estonian Employment Contracts Act, with separate rules for minors.
- **Employee self-service:** people see their schedule in a mobile-friendly web app (PWA). They can request time off, give away or swap shifts and claim open shifts. Managers approve the requests in Staatus.
- **Notifications and calendar sync:** schedule changes appear in the app, with optional Telegram and push notifications. Employees can add their shifts to their own calendar app.
- **Attendance and time tracking:** clock in and out on a phone or a shared kiosk with PINs. Compare worked hours with the schedule, correct entries with a reason and export period reports and timesheets as CSV.
- **Pay and payroll:** hourly and monthly pay, night work, tip pooling and payroll export.
- **Team tasks:** plan each location's work as tasks that employees tick off during their shift. Self-hosted installations turn it on with `SELF_HOSTED_TASKS=1`.
- **Multi-location, multi-tenant:** each business gets its own workspace subdomain. Tenant data is isolated with PostgreSQL row-level security.

## Run locally

Install Node.js 22, npm, Docker and Docker Compose v2. The first install downloads packages from the public npm registry. From the repository directory, run the following commands.

```sh
npm ci
npm run setup:local
npm run dev
```

Open [the local workspace](http://team.localhost:3000). Sign in as `owner@example.invalid`. The setup command creates a random password in `.local/workspace-owner`. It also creates a private `.env`, a loopback-only PostgreSQL 16 instance and a restricted application database account. Re-running setup preserves the local accounts. Set `STAATUS_DB_PORT` before the first setup to use a port other than 55432.

Start the job worker in a second terminal. It delivers scheduled work, notifications and calendar updates. External email, push, assistant and calendar providers require their own configuration.

```sh
npm run worker
```

The account starts with a blank workspace. Use Settings to create a location and roles, add people, and create a draft schedule. `docker compose stop` stops PostgreSQL and preserves the data volume.

## Self-host

Run PostgreSQL 16, an application process and a worker process. Set `APP_ROOT_DOMAIN` to a domain you control and `NEXT_PUBLIC_APP_URL` to its HTTPS apex. Route both that domain and its wildcard subdomains to the app with valid TLS and the actual Host header. Workspace addresses use separate subdomains. Set `SUPPORT_EMAIL_ADDRESS` and customize the public privacy and terms texts for your operator.

Create a dedicated database owned by the migration account and a separate, unprivileged login for the app and worker. In `psql` as your database administrator, create the runtime role using `CREATE ROLE staatus_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;` and set its password interactively with `\password staatus_app`. Use a fresh role with no inherited memberships or object ownership.

From the source root, provide your migration owner's database URL in `MIGRATION_DATABASE_URL` and run the following after each upgrade. Migrations initialize the queue schema. The grants apply the restricted database permissions and preserve the append-only tables.

```sh
DATABASE_URL="$MIGRATION_DATABASE_URL" npm run db:migrate
psql "$MIGRATION_DATABASE_URL" -X -v app_role=staatus_app -f scripts/provision-runtime.sql
```

Configure the web app and worker with the restricted account's `DATABASE_URL`. Keep migration credentials in your deployment tooling.

Visitors to the apex `/register` page can create a free workspace without admin approval. The worker sends its one-time account setup link by email. Configure `SMTP_HOST`, `SMTP_FROM` (a bare sender address), `SMTP_PORT` and `SMTP_SECURE` for your mail server. For authenticated SMTP, set both `SMTP_USER` and `SMTP_PASSWORD`. With `SMTP_SECURE=false`, production requires STARTTLS. Use the same configuration for the app and the running worker. The pre-created local workspace works without a mail provider.

Workspace operations require an authenticated tenant member with the appropriate role. Provision platform administrators separately and restrict access to the admin host. `SELF_HOSTED_TASKS=1` enables Tasks on independent installations.

```sh
npm run build
npm start
# Run in a second process under the same runtime environment
npm run worker
```

The Dockerfile also provides an `app` target with the standalone Next server and a separate `worker` target. Supply runtime credentials when launching the containers. Put PostgreSQL on a private network, take backups and restore-test them before holding staff data.

## Contributions to service costs

All core features are free. Workspace owners can optionally make a one-time or monthly EUR contribution toward AI token costs in Settings → Support Staatus. Contributions provide no extra features, credits or priority. The example configuration sets `STRIPE_DONATIONS_ENABLED=false`. To enable contributions, supply your own `STRIPE_SECRET_KEY` and set `STRIPE_DONATIONS_ENABLED=true`. When the switch is absent, configuring a Stripe key also enables contributions. An explicitly empty switch or any value other than `true` disables new checkout. Owners can stop their own monthly contribution in Support Staatus.

## Verify and license

```sh
npm test
npm run typecheck
npm run lint
```

The unit tests cover scheduling, working hours, pay calculations, attendance, Tasks and tenant host routing. To include database integration cases, set `TEST_DATABASE_URL` to the restricted runtime account of a disposable migrated database and run `npm test`. These cases create synthetic workspaces, verify registration through a captured one-time email, exercise free access and mock the Stripe provider for one-time and monthly support. No live mail or Stripe account is needed for these tests.

Install Chromium to exercise Checkout retries, completed contributions and browser Back using a simulated payment provider. With the local app running, the browser smoke also exercises registration-page access, workspace sign-in and the protected admin host.

```sh
npx playwright install chromium
E2E_VERIFY=1 npm test
npm run test:browser
```

The application uses the MIT License. Third-party components retain the licenses listed in [the notices](THIRD_PARTY_NOTICES.md). [MIT license](LICENSE)
