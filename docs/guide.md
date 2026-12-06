# Developer Guide: Kagumi Dough

**Status:** Current as of M3 Admin: products + media (closed 2026-11-27)

Every command in this guide was run during M0, M1, M2 or M3 or is a script in `package.json`. When the guide and `package.json` differ, `package.json` is right and the guide is corrected. A new command is added here only after it has been run.

## 1. Project Overview

Kagumi Dough is the website of a homemade bakery in Surakarta (Solo): a storefront with a cart that sends one prefilled WhatsApp order, and an admin dashboard for products and media, orders and statistics.

M0 built the foundation: design tokens and the theme toggle, the full database schema with one migration, and a development seed. M1 builds the storefront on it. So far that is the shared order rules in `src/lib`, a statically rendered home page with the navigation, hero, product-name marquee, how-to-order steps, CTA band and footer, the menu with filter chips and product cards, the product detail dialog, the cart (sheet, toast, mobile cart bar and nav cart button, kept in `localStorage`), and checkout: the `createOrder` Server Action writes the order in one transaction with a per-visitor rate limit, and the cart sheet's form opens the prefilled WhatsApp message in the same tab, also when saving fails. M2 adds the admin: login with scrypt-hashed passwords, sessions and an account lockout, the admin shell with its status bar, and the orders pages, a list with status chips, search and pagination and a detail page that changes the status and keeps its history. M3 adds products and media: the products list with a show/hide switch, the product form, deletion that queues the product's Cloudinary assets before destroying them, and a media panel that uploads photos and videos from the browser straight to Cloudinary with a server signature, so the storefront shows real photos and videos.

**Stack**

| Technology | Used for |
| --- | --- |
| Next.js 16 (App Router), React 19, TypeScript | The whole app, storefront and admin, in one project |
| Prisma 7 with `@prisma/adapter-neon` | Database access. The generated client lives in `src/generated/prisma` |
| Neon Postgres | Two branches: production and development (§4) |
| Vercel | Hosting. Functions run in `sin1` (Singapore), set in `vercel.json` |
| CSS Modules + `src/styles/tokens.css` | Styling with design tokens only (§6) |
| Vitest 5 | Unit tests and database tests (`tests/`) |
| Playwright | End-to-end tests (`e2e/`) |
| ESLint 9 (`eslint-config-next`) | Lint |

**Where to go for more.** This guide covers how to work in the repository day to day. The documents below own their topics; read the section you need, not the whole file.

| Document | Covers |
| --- | --- |
| [prd.md](prd.md) | Scope, goals, non-goals, functional requirements (FR…) |
| [system-design.md](system-design.md) | Architecture, data flows, environments (§4.10), configured values (§9), verification plan (§10) |
| [erd.md](erd.md) | Every table, field, index, CHECK constraint and FK behavior |
| [design.md](design.md) | Design tokens (light and dark), type scale, component patterns |
| [adrs/](adrs/README.md) | Decisions that are expensive to reverse: in-house auth, Prisma on Neon, in-house analytics |

Rules for AI agents working in this repository (approvals, safety, scope) live in the project's local agent rules file, which is not committed. This guide does not repeat them.

## 2. Getting Started

### Prerequisites

- Node.js 24 (`"engines": { "node": "24.x" }` in `package.json`) and the npm that ships with it.
- Network access to Google Fonts during `npm run dev` and `npm run build`: `next/font/google` downloads Figtree at build time, not at page load.
- Playwright's Chromium browser, for `npm run test:e2e`. Playwright prints the install command when the browser is missing.

### Install

```sh
npm ci
```

`npm ci` runs the `postinstall` script, `prisma generate`, which writes the Prisma client to `src/generated/prisma`. That folder is git-ignored and always regenerated. npm 11 warns that the install scripts of `prisma` and `@prisma/engines` were skipped (`allowScripts`); that is expected, and every command below works without them.

### Environment variables

Copy `.env.example` to `.env` (git-ignored). The project owner supplies the values. A local `.env` only ever holds the **development** branch values. The one local file with production values is `.env.prod-admin`, for the production run of `create-admin` (§4); never put production values in any other local file.

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Pooled connection string of the development branch (host contains `-pooler`). Used by the app at runtime and by the seed and tests |
| `DIRECT_URL` | Direct (unpooled) connection string of the development branch. Used by the Prisma CLI |
| `DEV_DATABASE_HOST` | The direct host of the development branch (§4). The seed and `tests/db` refuse to run when `DATABASE_URL` points at any other host |
| `TRACKING_SECRET` | Secret of the daily salt of the visitor hash (`src/lib/tracking.ts`), used by `createOrder` for the checkout rate limit and by `login` for the login failure limit. The project owner generates it (for example `openssl rand -hex 32`) and enters it; nobody else reads it. Without it every checkout and every login returns the `server` result. The Vitest tests pass their own fake secret and don't need it |
| `ADMIN_EMAIL` | Email of your development admin account. Read only by `node scripts/create-admin.ts` (§4) |
| `ADMIN_PASSWORD` | Password of that account, 12 to 1024 characters. Read only by `node scripts/create-admin.ts`; never printed. Never a Vercel variable (System Design §8) |
| `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME` | Cloud name of the shop's Cloudinary account. Public: inlined into client code at build time, so a change needs a new build |
| `CLOUDINARY_API_KEY` | API key of that account. Server only; sent to the admin's browser with each upload signature |
| `CLOUDINARY_API_SECRET` | API secret of that account. Read only by `src/lib/cloudinary.ts`; never printed, logged or sent. Local runs, tests and previews upload to the folder `kagumi/dev/products`, production to `kagumi/products` (System Design §4.5). The Vitest tests stub Cloudinary and don't need these three |

`CREATE_ADMIN_TARGET` and `PROD_DATABASE_HOST` are not `.env` names: they belong only in the separate file of the production admin account (§4).

The shop has one Cloudinary account with one API key pair per environment: the development pair for local runs, tests and previews, the production pair for production. The cloud name is the same for both.

To check that both admin variables are set without printing them:

```sh
node -e "process.loadEnvFile(); console.log(['ADMIN_EMAIL','ADMIN_PASSWORD'].map(k => k + (process.env[k] ? ' set' : ' missing')).join(', '))"
```

The same check for the three Cloudinary variables:

```sh
node -e "process.loadEnvFile(); console.log(['NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME','CLOUDINARY_API_KEY','CLOUDINARY_API_SECRET'].map(k => k + (process.env[k] ? ' set' : ' missing')).join(', '))"
```

`npm run build`, `npm run dev`, `npm test` and `npm run test:e2e` all need `.env`. Without `DATABASE_URL` the build fails with `DATABASE_URL is not set`, because the home page imports `src/lib/db.ts`.

### Check which database you are pointing at

Run this before any command that writes to a database (tests, seed, migrations). It prints only the host and database name of `DIRECT_URL`, never the URL:

```sh
node -e "process.loadEnvFile(); const u = new URL(process.env.DIRECT_URL); console.log(u.hostname, u.pathname.slice(1))"
```

The output must be `ep-dark-bird-a1woad4p.ap-southeast-1.aws.neon.tech neondb`. If it is anything else, stop: your `.env` points at the wrong branch.

### Run locally

```sh
npm run dev
```

Open http://localhost:3000. The storefront shows the products of the development branch. The dev server renders the page on every request, but the product list is cached (`unstable_cache`, tag `products`, revalidate 3600 s) under `.next/dev/cache`, so a second request does not query the database.

## 3. Commands

Every script in `package.json`:

| Command | Runs | What it does |
| --- | --- | --- |
| `npm run dev` | `next dev` | Development server on port 3000 |
| `npm run build` | `next build` | Production build. Applies no migration and writes to no database. It may read: the static storefront of M1 reads products at build time, locally from the development branch in `.env` |
| `npm run start` | `next start` | Serves the output of `npm run build` |
| `npm run lint` | `eslint .` | Lint. `src/generated/` and `.vercel/` are ignored |
| `npm run typecheck` | `next typegen && tsc --noEmit` | Generates Next.js route types, then type-checks |
| `npm test` | `vitest run` | All Vitest tests, **including `tests/db`**, which connect to the development branch and write inside transactions that are always rolled back. Files run one at a time (`fileParallelism: false`). `tests/db/checkout.test.ts` inserts most orders in rolled-back transactions, and each run moves `orders_id_seq` by about 12 (a rollback does not undo `nextval()`). It also commits rows and deletes them at the end: one `rate_limits` row of its concurrency test (random `test:barrier:` key), and from its `checkout()` tests one order with its item, status change and `CHECKOUT` event plus three `rate_limits` rows, under names and keys unique to the run. Those tests need the seeded Kastengel and Nastar (§4) and change no product. `tests/db/auth.test.ts` runs its logins, sessions and admin resets in rolled-back transactions; its concurrency tests commit one admin under a random `test-…@kagumi.test` email, update its lockout columns, and delete it at the end (its sessions go with it). It also runs `node scripts/create-admin.ts` with fake input that fails before anything commits: on a broken rule; with `DATABASE_URL` naming a database that does not exist on the development host, once with valid input and once with a broken rule; and in production mode (§4) with only the variables of the test passed, on fake hosts that don't resolve or on that missing database, each refused before any connection. `tests/db/orders.test.ts` runs in rolled-back transactions with explicit ids, so `orders_id_seq` does not move (its last test checks it); its status-change tests (fault injection, the two row-lock barriers, `setOrderStatus`) commit six orders under the customer "Test M2.5", a fake number and ids above 2 100 000 000 (never from the sequence), each with its history, and delete them at the end. `tests/db/orders-page.test.ts` calls the order list page with its database set to a rolled-back transaction (explicit ids, nothing persists). `tests/db/products.test.ts` runs the product list queries, `setActive` and `setProductActive` (its database set to the test's transaction) in rolled-back transactions with fixture products named `Test M3.1 …` and media rows that are never uploaded; its delete tests (`deleteProductRow`, `processDeletions`, `deleteProduct`) add one order with a negative id, one event and `pending_deletions` rows in the same rolled-back transactions, with the Cloudinary destroy stubbed; its media tests (`addMediaRow`, `setMainRow`, `moveRow`, `deleteMediaRow` and their actions, with upload responses signed with a fake secret) run in rolled-back transactions too. Its concurrency test commits one hidden product named `Test M3 …` with two media rows that were never uploaded, and deletes it at the end. `tests/db/tracking.test.ts` runs the `/api/t` recorder in rolled-back transactions at a fixed time in 2031, and the route's `POST` once with its database set to such a transaction, with fixture products named `Test M4.1 …`: nothing persists. No Vitest test calls Cloudinary. |
| `npm run test:unit` | `vitest run --exclude 'tests/db/**'` | Vitest tests that need no database |
| `npm run test:e2e` | `playwright test` | Playwright tests in `e2e/` at 360 px and desktop width, in four projects: `mobile-360` and `desktop` run every spec except the product specs (`e2e/admin-products.spec.ts` and `e2e/admin-media.spec.ts`), which run in `products-360` and `products-desktop` only after both have finished, because they make products visible on the storefront while the storefront specs expect exactly the seed. Each product project runs one spec at a time (`workers: 1`), to keep the load on the dev server down: with four product specs at once, logins and admin actions slowed down. Deleting a medium waits for the real Cloudinary destroy, which takes seconds on a slow route (over the phone hotspot, Node reached `api.cloudinary.com` over IPv6 in 4–7 s on 2026-11-25). If a test of the first two projects fails, the product projects are skipped. Starts `npm run dev` itself unless `PLAYWRIGHT_BASE_URL` is set. **Storefront visits write events (M4 plan D12):** the projects' default user agent ends in `kagumi-e2e-headless`, so `/api/t` drops their beacons as a bot; every context with its own `kagumi-e2e/…` user agent (the checkout and admin specs' visitors) and `e2e/tracking.spec.ts` (per run and per project the beacons of its two tests: two `page_view`, one `product_view` and three `add_to_cart` of the seeded Kastengel) record `events` and `track:` `rate_limits` rows on the development branch. Nothing is deleted. The home page reads its products from the development branch (cached by the dev server, §2), and `e2e/storefront.spec.ts` and `e2e/menu.spec.ts` expect the nine products of the seed (§4) in `sortOrder`, and `e2e/detail.spec.ts` its names, prices and descriptions, and `e2e/cart.spec.ts` Hampers Natal as a pre-order at Rp35.000 with the deadline 2026-12-10 and Soft Cookies as ready stock without a price. **`e2e/checkout.spec.ts` writes orders to the development branch:** per run one order per project from its happy path and five from its rate-limit test (desktop only), each with its item, status change, `CHECKOUT` event and `rate_limits` row, under the customer name "E2E Playwright" and a fake number. Nothing is deleted. It needs `TRACKING_SECRET` in `.env` (without it every checkout returns `server`) and the seeded Kastengel, Bolu Gulung and Nastar. Every test is its own visitor (a user agent unique to the test and run), and `wa.me` is intercepted, so no message reaches the shop. **`e2e/admin-orders.spec.ts` writes orders too:** per run one order per project (Kastengel × 2 and Bolu Gulung × 1, delivery) with the same data and guards, then finds it in `/admin/pesanan` with the `e2e-orders@kagumi.test` account. Nothing is deleted. **`e2e/admin-order-detail.spec.ts` writes orders too:** per run two orders per project (the same lines, delivery, with a note) with the same data and guards, one per test that places an order; with the `e2e-detail@kagumi.test` account it changes the first one's status four times and the second one's five times (one history row each, two of them from a second and a third tab). Its other tests write nothing but their logins. Nothing is deleted. **Before the tests, the global setup (`e2e/global-setup.ts`) writes to the development branch:** it creates or resets the seven e2e admin accounts of `e2e/admin.ts` (`e2e-…@kagumi.test`) with a new random password per run, which reaches the tests only through `process.env` and is never written to a file or printed; the reset deletes their sessions and clears the lockout. It then deletes every product whose name starts with `E2E ` (left by a failed run of a product spec) through the app's delete path: its media are queued in `pending_deletions` and destroyed on Cloudinary with the real API (`kagumi/dev/products`); a destroy that fails (for example without the three Cloudinary variables) leaves its queue row on the development branch. **`e2e/admin-products.spec.ts` writes products:** per run and per product project it inserts two hidden products named `E2E list …` and `E2E closed …` (category "E2E"), and on desktop shows and hides the first through the list's switch (also by keyboard and from a second tab) and the second once (to refresh the list) with the `e2e-products@kagumi.test` account, and places one checkout that the server rejects (a `rate_limits` row, no order); on desktop it also creates one product through the form (`E2E form …`) and deletes one product (`E2E hapus …`, inserted hidden, shown through the switch) through the delete confirmation; before it ends it hides any of them still shown, through the switch, and deletes the rest through the app's delete path. **`e2e/admin-media.spec.ts` uploads to Cloudinary:** per run and per product project it inserts one hidden product named `E2E media …` and, with the `e2e-media@kagumi.test` account, uploads `images/hampers-natal.jpg` and `e2e/fixtures/clip.mp4` through the media panel into `kagumi/dev/products`, adds one medium row that was never uploaded, sets the main photo, moves and deletes that row (its destroy answers "not found"); its last test shows the product on the storefront through the edit form's switch, opens its card and detail gallery as a visitor of its own, deletes the clip through the panel (a real destroy) and hides the product again (if a failure leaves it shown, `afterAll` hides it through the form first); at the end it deletes the product through the app's delete path, which destroys the remaining uploads; a destroy that fails leaves its `pending_deletions` row on the development branch, and the spec then fails. Its refused files (an 11 MB photo, `e2e/fixtures/long.mp4`, a GIF) never leave the browser. One more step intercepts the uploads: the first fails, the second gets a fake response the spec signs with `CLOUDINARY_API_SECRET` for an asset that doesn't exist, which the server refuses and sends through the delete queue (its destroy answers "not found"). `e2e/login.spec.ts` then creates sessions for them and locks `e2e-lockout@kagumi.test` for 15 minutes (desktop project only). **Never run `npm run test:e2e` against a deployed URL:** with `PLAYWRIGHT_BASE_URL` set the global setup returns before loading `.env`, only `e2e/theme.spec.ts` may run, and `e2e/checkout.spec.ts`, `e2e/login.spec.ts` and `e2e/tracking.spec.ts` throw at load |
| `npm run vercel-build` | `prisma migrate deploy && next build` | **Run by Vercel only**, instead of `build`. Applies pending migrations to the branch of that Vercel environment, then builds. Never run it locally |
| `postinstall` | `prisma generate` | Runs automatically after `npm ci`; regenerates the Prisma client |

The checks every change must pass:

```sh
npm run lint
npm run typecheck
npm test
```

**Network rule (TD-006, M5 plan D6).** Before run 1 of a milestone close's regression, and before checks against production, print the default gateway and run the read-only probe on the network in use:

```sh
route -n get default | grep gateway
node scripts/probe-db.ts
```

The probe times ten one-statement transactions on the development branch and prints `ok` when every one after the first (a new connection's start) took under 200 ms, `slow` (exit 1) otherwise. Go ahead only on `ok`; on `slow`, switch networks (the Wi-Fi or the phone hotspot) and probe again. Record the gateway and the probe's line in the handoff. Neither network is reliably clean: the Wi-Fi drops new connections, the hotspot has been slow to Neon and to Cloudinary over IPv6 (TD-006). Task runs may use any network; a failure on a connection error there is reported, never retried silently.

Other commands:

| Command | Purpose |
| --- | --- |
| `npx vitest run tests/db` | Only the database tests |
| `npx playwright test e2e/admin-products.spec.ts --no-deps` | Only the product spec, without its dependency projects (naming a spec alone still runs both of them in full). Writes as `npm run test:e2e` describes |
| `npx playwright test e2e/admin-media.spec.ts --no-deps` | Only the media spec, the same way. Uploads to Cloudinary and writes as `npm run test:e2e` describes |
| `node scripts/probe-db.ts` | The network probe of the rule above. Reads only; refuses unless `DATABASE_URL` is the development branch |
| `E2E_CPU_RATE=6 npx playwright test --project=desktop --workers=1 --timeout=90000`, then `E2E_CPU_RATE=6 npx playwright test --project=products-desktop --no-deps --timeout=90000` | The hydration sweep (TD-008): every page's CPU slowed 6× through a CDP session (`e2e/throttle.ts`), so an action taken before React attaches its handlers fails. Unset, `E2E_CPU_RATE` has no effect. One worker: with four throttled workers (M5.4), server round trips passed the 5 s `expect` timeout from load alone (12 failures, all passing on one worker), which hides a real race among them. Writes as `npm run test:e2e` describes. A failing first action after a navigation is repeated in `expect(…).toPass()`, its assertion unchanged |
| `npx lighthouse@13.6.0 https://kagumi-dough.vercel.app/ --only-categories=performance,accessibility --output=json --output=html --output-path=docs/reviews/lighthouse/<id>-<theme>-<n> --chrome-flags="--headless=new --blink-settings=preferredColorScheme=<1 light, 0 dark>" --emulated-user-agent="Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Mobile Safari/537.36 Chrome-Lighthouse"` | Lighthouse mobile against production (System Design §10): three runs per theme, report the median. Always pass the theme flag: without it headless Chrome follows the Mac's appearance (a dark Mac measured the "light" runs in dark, M5.5). Check the theme in the report's final screenshot. The reports go to `docs/reviews/` (local only). Lighthouse is not in `package.json`. The user agent is Lighthouse's own mobile one with `Chrome-Lighthouse` added (M4 plan L1): the storefront's beacon carries it and `/api/t` drops it as a bot, so a run writes nothing (checked against `next dev` in M4.1). Always pass it |
| `node scripts/create-admin.ts` | Creates or resets the development admin account from `ADMIN_EMAIL` and `ADMIN_PASSWORD` (§4) |
| `node --env-file=.env.prod-admin scripts/create-admin.ts` | Creates or resets the production admin account; the project owner only (§4) |
| `PLAYWRIGHT_BASE_URL=https://kagumi-dough.vercel.app npx playwright test e2e/theme.spec.ts --project=mobile-360 --project=desktop` | The theme tests against production, with no local server. Name the two projects: without them the product projects pull in their dependency projects in full, and the specs that write throw at load, so no test runs (M3 release). Writes nothing: the projects' default user agent ends in `kagumi-e2e-headless`, so `/api/t` drops the storefront's beacon as a bot |

## 4. Database

### The two Neon branches

| Branch | Used by | Who writes to it |
| --- | --- | --- |
| production | The Vercel production deployment | Only the production build (`vercel-build`) and the running app. Never a developer machine: no tests, seeds, scripts or Prisma CLI commands |
| development | Local development, tests, the seed, Vercel preview deployments | Developers, tests and the preview build |

**The development branch is the disposable database:** host `ep-dark-bird-a1woad4p.ap-southeast-1.aws.neon.tech` (the pooled host adds `-pooler` to the first label), database `neondb`. Tests, seeds and scripts run only against it. Connection strings and passwords are never written into the repository.

### Schema and migrations

The schema is `prisma/schema.prisma` and matches [erd.md](erd.md). Migrations live in `prisma/migrations/`. Some database objects exist only as raw SQL appended to a migration, because Prisma's schema language can't express them: the five CHECK constraints and the partial unique index `product_media_one_main_per_product` (see `prisma/migrations/20261116083312_init/migration.sql`).

How a migration is made (System Design §4.10):

1. Change `prisma/schema.prisma` to match the ERD.
2. Generate the SQL with `prisma migrate diff`. The first migration was generated with:

   ```sh
   npx prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script
   ```

   A later migration diffs from the current state instead of from empty. The exact command for it is added here when the first such migration is made.
3. Read the generated SQL. `schema.prisma` does not know about the raw-SQL CHECK constraints and the partial index, so a diff can propose dropping them. Remove any such drop, and append any new raw SQL by hand.
4. Save it as `prisma/migrations/<timestamp>_<name>/migration.sql` and apply it to the development branch, after the host check (§2):

   ```sh
   npx prisma migrate deploy
   npx prisma migrate status
   ```

   `migrate status` must report `Database schema is up to date!`.
5. Commit the migration. The preview build applies it to the development branch (already applied, so nothing pending), and the production build applies it to production (§5).

**Never use `prisma migrate dev`.** It needs a shadow database, and it would drop the raw-SQL objects. `prisma migrate reset` and `prisma db push` are not part of this workflow either.

**Keep migrations compatible with the live deployment.** The production build migrates before the new code is live, so the old code runs against the new schema for a while. Add columns and tables first; remove old ones in a later deploy.

### Seed

```sh
npx prisma db seed
```

This runs `node prisma/seed.ts` (configured in `prisma.config.ts`). It inserts each listed product whose name is not in `products` yet and leaves existing rows unchanged, so a second run inserts nothing (`inserted 0 products; products has 9 rows`). The list is the 7 sample products plus two development fixtures for the checkout tests: **Nastar** (pre-order, Rp90.000, deadline 2026-11-01, so always closed) and **Kastengel** (ready stock, Rp85.000, no deadline, the open priced product). It refuses to run unless the host of `DATABASE_URL`, without `-pooler`, equals `DEV_DATABASE_HOST`. Never seed production.

After seeding, the dev server may still serve the old product list from `.next/dev/cache` (§2) for up to an hour. Empty that folder before `npm run test:e2e` so the page reads the new list.

### Admin account

```sh
node scripts/create-admin.ts
```

Run the host check (§2) first. The script loads `.env`, refuses to run unless `DATABASE_URL` is the development branch (the seed's guard), and then, in one transaction, inserts the admin from `ADMIN_EMAIL` and `ADMIN_PASSWORD` (§2) or, when that email exists, replaces its password hash, clears its lockout and deletes its sessions. Other admin rows are untouched. It prints exactly `admin account created` or `admin account reset`, never the email or the password. A broken rule (an email without exactly one `@` or longer than 254 characters, a password under 12 or over 1024 characters) exits with code 1 and a message naming the rule; the rules are checked before the database is touched. Never run it this way against production: the production account has its own mode (below).

**The production account** (System Design §4.4; M5 plan D1, D10). Only the project owner runs it, from their own machine. Write a separate file `.env.prod-admin` in the repository root (git-ignored by `.env*`; agents never open it) with five names:

| Variable | Value |
| --- | --- |
| `CREATE_ADMIN_TARGET` | `production` |
| `DATABASE_URL` | Pooled connection string of the **production** branch, the bare `postgresql://…` URL (not Neon's `psql '…'` snippet) |
| `PROD_DATABASE_HOST` | The host of that URL **without** `-pooler`, nothing else: no scheme, user, port or path |
| `ADMIN_EMAIL` | The owner's email |
| `ADMIN_PASSWORD` | 12 to 1024 characters |

Not `.env.production.local`: Next.js loads that name into `next build`. Then run:

```sh
node --env-file=.env.prod-admin scripts/create-admin.ts
```

It does not load `.env`. It refuses, with one line naming the rule and exit code 1, before any connection, unless `PROD_DATABASE_HOST` is set, the `DATABASE_URL` host with `-pooler.` removed equals it, and, when `DEV_DATABASE_HOST` is set in that file, it differs from it. The file above doesn't set it, so check the host you type into `PROD_DATABASE_HOST` against the Neon console: it is the only proof of the target. Any other `CREATE_ADMIN_TARGET` value is refused too. The input rules and the output are the development ones. If it answers `DATABASE_URL host must equal PROD_DATABASE_HOST`, this prints which part of the file is off, as booleans, never a value:

```sh
node --env-file=.env.prod-admin -e 'const e=process.env,u=e.DATABASE_URL??"",h=e.PROD_DATABASE_HOST??"",ok=URL.canParse(u),host=ok?new URL(u).hostname:"";console.log({urlParses:ok,prodHasPooler:h.includes("-pooler"),prodHasSlashColonAt:/[\/:@]/.test(h),prodLowercase:h===h.toLowerCase(),hostsMatch:host.replace("-pooler.",".")===h})'
```

Afterwards give the password to the owner through a private channel, and delete the file or move it out of the repository. Changing the password later is the same run with the same email (`admin account reset`, which also logs the owner out everywhere).

### Schema test

`tests/db/schema.test.ts` compares the database catalog (tables, enums, columns, CHECK constraints, indexes, foreign keys) with the ERD, and checks constraint behavior in transactions that always roll back. It runs as part of `npm test`, uses the same `DEV_DATABASE_HOST` guard as the seed, and connects through `src/lib/db.ts`.

## 5. Environments and Deploy

| Environment | Git branch | Database | Migrations |
| --- | --- | --- | --- |
| Production (`https://kagumi-dough.vercel.app`) | `main` | Neon production branch | `vercel-build` runs `prisma migrate deploy` before `next build`. A failed migration fails the build, and the previous deployment keeps serving |
| Preview | every other branch, in practice `develop` | Neon development branch | Same build step, against the development branch |
| Local | — | Neon development branch, from `.env` | By hand (§4) |

**Vercel variables.** `DATABASE_URL` and `DIRECT_URL` are entered by hand per Vercel environment: production values in Production only, development values in Preview only, nothing in Development. `TRACKING_SECRET` likewise: the development value in Preview, a different production value in Production, both marked sensitive. The Neon Vercel integration is not installed, because it would create a database branch per preview deployment while previews must use the one development branch. Changing Vercel or Neon settings is done by the project owner.

**Deploy flow.**

1. Push `develop`: Vercel builds a preview deployment on the development branch. Preview URLs are behind Vercel login.
2. At a milestone close: switch to `main`, run `git merge --ff-only develop`, push `main`, and switch back to `develop`. The push starts the production build, which applies pending migrations to the production branch.

On this machine the macOS keychain holds a different GitHub account, so pushes use the `gh` login through an inline credential helper. No git config is changed:

```sh
git -c credential.helper= -c 'credential.helper=!gh auth git-credential' push origin <branch>
```

Vercel Cron runs only on the production deployment, so scheduled jobs never touch the development branch.

## 6. Project Structure

```
src/
  app/               App Router: layout.tsx (fonts, theme script), icons
    (store)/page.tsx The storefront home page: static, products cached with the tag `products`
    (store)/actions.ts  "use server": createOrder, its only export (every export of this file is a public endpoint)
    admin/actions.ts "use server": login (public) and logout
    api/t/route.ts   POST /api/t, the public beacon endpoint (System Design §4.6): always 204; the only route handler without requireAdmin() (the gate test's PUBLIC_ROUTES)
    admin/login/     The login page and its form
    admin/(protected)/  Every admin page behind the session: the layout, /admin (redirects to /admin/pesanan), pesanan/ and produk/. The layout and each page call requireAdmin()
                     pesanan/[id]/ is the order detail; pesanan/actions.ts is "use server" with setOrderStatus, its only export
                     produk/ is the products list (chips, table, 360 px cards) with ActiveSwitch; produk/baru/ (new) and produk/[id]/ (edit)
                     share ProductForm (form.module.css); the edit page passes DeleteProduct (the delete confirmation) into its action bar
                     and MediaPanel (media.module.css: drop zone, browser check, uploads to Cloudinary with progress, grid with main,
                     move and remove) as its right-hand panel;
                     produk/actions.ts is "use server" with setProductActive, createProduct, updateProduct, deleteProduct and the media
                     actions getUploadSignature, addProductMedia, setMainMedia, moveMedia and deleteMedia
                     not-found.tsx is the admin 404 inside the shell; admin/error.tsx is the admin error page (no shell);
                     admin/title.module.css is the admin page title (design.md §3), composed by every admin page's h1
                     The layout is the design.md §7 shell (sidebar, mobile top bar and bottom nav) with the status bar; the bottom nav comes before the content in the DOM (TD-005)
    fonts/           Self-hosted Switzer font files
  components/        Shared components with their CSS Modules. Storefront: StoreProvider (products, WIB date, cart state, the three /api/t beacons),
                     Menu, OpenPreOrderNotice, ProductCard, ProductThumb (a Client Component: the product's first image through
                     next/image with the Cloudinary loader, otherwise the pastel placeholder; every product visual on the storefront
                     and the admin products list), PromoCard, ProductDetail (the gallery: the selected medium in the main slot, a
                     video with controls and its poster, never autoplaying; the thumbnail row with two or more media), Dialog (modal, side, and the small confirm variant), QuantityStepper, Tag, Toast, CartButton,
                     CartBar, CartSheet (steps cart → form → result), CheckoutForm (calls createOrder), OrderResult (the
                     WhatsApp bubble: the only module with the design.md §2.7 colors), Field (admin height, "Rp" prefix), SegmentedControl
                     (admin pill variant), Button (also the admin danger variant), ThemeToggle
                     (label prop: the admin sidebar item; applies the stored theme when the head script did not run). Admin: AdminNav (sidebar and bottom-nav items "Pesanan" and "Produk", the NEW count pill), Switch (design.md §5, controlled), Tag (also the admin "Disembunyikan" tag), OrderStatusBadge, StatusPicker (calls setOrderStatus), LinkPending (marks a link whose page is loading)
  lib/
    db.ts            The Prisma client on the pooled URL through @prisma/adapter-neon
    order.ts         Order number, rupiah, WIB dates and times, the WhatsApp message and URL, the admin phone display and chat link, the cart limits (no imports)
    validation.ts    Checkout schema, phone normalization, the admin product form's productInput and the /api/t body (parseTrackEvent) (zod)
    menu.ts          Storefront product types, the row mapper (it holds the tone list, so the storefront's cache key changes with it) and the menu rules: sort, filter, open pre-order, promo product (imports only ./order)
    cart.ts          The cart in localStorage['kagumi-cart']: load rules, add, set, remove (imports only ./order and a type from ./menu)
    tracking.ts      Server only (node:crypto): request IP and user agent, the visitor hash, the rate-limit upsert, the bot filter and the /api/t recorder (recordEvent, activeProductIds)
    checkout.ts      Server only: placeOrder (the checkout transaction) and checkout (maps any throw to "server"); exports the CreateOrderResult type
    password.ts      Server only: scrypt hashing and verification, the dummy verification, normalizeEmail (imports only node:crypto)
    auth.ts          Server only: login attempts with the lockout, sessions, getAdmin and requireAdmin
    orders.ts        Server only: admin order queries, each taking the client: statusBarCounts, listOrders (filter, search, 50 per page), statusCounts, getOrder, changeOrderStatus (row lock); the list URL rules
    products.ts      Server only: admin product queries, each taking the client: parseProductFilter, listProducts (media in display order, photo and video counts, closed flag), productCounts, setActive,
                     getProduct, categories, nextSortOrder, createProductRow, updateProductRow, deleteProductRow (queues the media in
                     pending_deletions with the delete), processDeletions (destroys and clears or counts up the queue rows); media:
                     listMedia (display order), addMediaRow, setMainRow, moveRow, deleteMediaRow, each locking the product row first
    cloudinary.ts    Server only (node:crypto, fetch, reads CLOUDINARY_API_SECRET): uploadFolder, signParams, verifyUploadResponse, checkUpload,
                     destroyAsset. No client component may import it (tests/media.test.ts)
    media.ts         Client-safe, imports nothing: upload limits and formats, the picker's accept string, checkFile, the refusal messages,
                     the duration chip, the Cloudinary delivery URLs and the next/image loader
  styles/tokens.css  Every design token, light and dark, and the global base rules
  generated/prisma/  Generated Prisma client (git-ignored, written by prisma generate)
prisma/
  schema.prisma      Data model (matches docs/erd.md)
  migrations/        SQL migrations, including raw-SQL CHECK constraints and the partial index
  seed.ts            Development seed with the development-host guard
scripts/
  create-admin.ts    Creates or resets the development admin account (§4), with the seed's guard; production mode for the owner's account
  probe-db.ts        Read-only network probe of §3: ten timed one-statement transactions on the development branch, with the seed's guard
tests/               Vitest tests; tests/db/ needs the development branch. tests/admin-actions.test.ts is the admin gate test
e2e/                 Playwright tests; global-setup.ts resets the e2e admin accounts listed in admin.ts and deletes leftover `E2E …` products through the delete path;
                     fixtures/ holds clip.mp4 (2 s) and long.mp4 (31 s), 160×200 VP9 videos for the media spec;
                     every spec imports from throttle.ts, which slows each page's CPU when E2E_CPU_RATE is set (§3)
public/images/       Brand images
images/              Original brand images, the source of the copies in src/app/ and public/images/; hampers-natal.jpg is also the photo e2e/admin-media.spec.ts uploads
docs/                Design documents, ADRs and this guide
next.config.ts       Security headers for every path (System Design §8; 'unsafe-eval' only in development); agentRules off
prisma.config.ts     Prisma CLI config: schema, migrations, seed command, DIRECT_URL
vercel.json          Function region sin1
```

The `@/` import alias points to `src/`. Files that the seed loads through Node (such as `src/lib/db.ts`) import relatively with a `.ts` extension, because Node's type stripping does not know the alias.

## 7. Conventions

**Styling**

- Components reference design tokens only (`var(--…)` from `src/styles/tokens.css`). The few literal colors allowed are listed in [design.md](design.md) §2.7. `tests/tokens.test.ts` checks that the tokens equal `design.md` §2 and rejects color literals in CSS Modules and components.
- One CSS Module per component, next to it. No global styles beyond `tokens.css`.
- Both themes are required. The theme is `data-theme` on `<html>`, stored in `localStorage['kagumi-theme']`, and applied by an inline script that is the first child of `<head>`, so there is no flash.
- `prefers-reduced-motion: reduce` is handled once, globally, in `tokens.css`.

**Data**

- Money is integer rupiah. Calendar dates and statistics use `Asia/Jakarta`.
- Enums are English in code and mapped to Indonesian labels in the UI.
- Database names are snake_case through `@@map` / `@map`; Prisma model and field names are camelCase.

**Language**

- All site copy (storefront and admin) is Bahasa Indonesia.
- Code, comments and files in `docs/` are English.

**Hard rules**

- No secret in tracked files: no connection string, host password or token in code, docs, tests or commit messages. Secrets live only in `.env*` (git-ignored) and in Vercel. `.env.example` lists names without values.
- No customer data (names, WhatsApp numbers, addresses, notes) in logs, docs or test fixtures.
- Never weaken or skip a failing test to make it pass.
- The generated Prisma client is never committed or edited.
- Documents link only to committed files.

## 8. Workflow

- **Branches.** `main` is the production branch; every push to it deploys production and migrates the production database. Daily work happens on `develop`. A milestone close merges `develop` into `main` with `git merge --ff-only develop` (§5). History on `main` is never rewritten.
- **Commits.** `type(task): summary`, where `type` is `feat`, `fix`, `test`, `docs` or `chore` and `task` is the task ID, for example `feat(M0.3): Prisma schema, init migration, Neon client, seed and schema test`.
- **Plan before code.** Work follows a milestone and task plan. Each task is planned and approved before files change, and is verified with the checks in §3 before it is committed.
- **Pull requests.** No pull-request process exists yet; work is committed directly on `develop`.

## 9. Common Pitfalls

| Symptom | Cause | Fix |
| --- | --- | --- |
| `npm run build` or `npm run dev` fails with `DATABASE_URL is not set` | No `.env`, or the variable is empty | Create `.env` from `.env.example` with the development values (§2) |
| `tests/db` or the seed stops with `… refusing to run` | `DATABASE_URL` is not the host in `DEV_DATABASE_HOST` | Run the host check (§2) and fix `.env`. Never "fix" the guard |
| `npm run typecheck` or `npm run build` fails in `.next/dev/types/validator.ts` with `Cannot find module ../../../src/app/page.js` after a route file was moved or deleted | `.next/dev/types` is left over from an earlier `npm run dev` | Start `npm run dev` or `npm run test:e2e` once; the dev server regenerates it |
| A migration diff drops a CHECK constraint or `product_media_one_main_per_product` | `schema.prisma` does not model the raw-SQL objects | Remove the drop from the SQL before applying (§4) |
| `prisma migrate dev` asks for a shadow database | It is the wrong command here | Use `migrate diff` and `migrate deploy` (§4) |
| npm warns that install scripts of `prisma` / `@prisma/engines` were skipped | npm 11 `allowScripts` | Harmless; nothing needs them |
| Vercel build log warns about the Node version | The Vercel project setting differs from `engines` | Harmless: `engines` (`24.x`) wins |
| Build fails while offline | `next/font/google` downloads Figtree at build time | Build with network access |
