<img src="public/brand/mark.svg" width="56" height="59" alt="Larder">

# Larder

Larder runs a small maker's operations: what can be promised, what must be bought or made, what actually moved, and what needs a person today. It takes one confirmed order through available to promise, atomic reservation, a purchase or a version-pinned work order, partial receipt with lots and quarantine, material issue and scrap, partial shipment, and a reconciled handoff to the accountant's own ledger. Agents prepare orders, purchases, merges, reschedules and reconciliations; people approve them. The first move-in kit reads Odoo exports.

Larder is being built into the manufacturing ERP and MRP a US maker of 5–50 people can switch to from Katana, MRPeasy or Fishbowl: planning materials and capacity, running the shop floor, tracing lots, costing actual production and syncing orders, shipping and accounting. [CONTRACT.md](CONTRACT.md) is that destination, with a status table of what is in code today; what is proven is in [ACCEPTANCE.md](ACCEPTANCE.md); the API agents use is in [API.md](API.md); the Odoo kit is in [MOVE-IN.md](MOVE-IN.md). Source code: [just-every/run-larder](https://github.com/just-every/run-larder).

## Where things are

- `src/larder/` — the operational domain: catalogue, stock movements and reservations, BOMs, sales, purchasing, production, planning, reversals, handoff, exceptions, agent proposals, the archive, and `odoo/` (the move-in kit). `api.ts` is the only HTTP door (`/api/larder/*`).
- `src/ui/` — the app at `/app`.
- `src/site/` — the run site (run-larder.com): the homepage, `/docs` and `/run`, built by `rer build --site`.
- `docs/` — the owner guides published at `/docs` on the run site.
- `migrations/core/0013_larder.sql` — the ledger schema with its append-only and oversell triggers; `0014_import_kit.sql` is Base's import-kit journal.
- `src/modules/import-kit/` — Base's import kit, copied from Base `79f61fa`.
- `tests/api/` — one Worker/D1 flow test per first-release clause; `tests/browser/` — the owner's journeys at 1440 and 390 pixels after a real setup.
- `fixtures/odoo/` — Odoo export-shaped CSV files written from Odoo's documentation, including rows Larder must refuse.

Tests: `pnpm run test:larder` (API flows) and `node tests/browser/run.mjs` (browser journeys). `rer verify` runs both with the build, typecheck and runtime checks.

## Adapt it to your business

The [Saltmarsh Outdoor Co. runbook](examples/saltmarsh-outdoor/RUNBOOK.md)
takes an online retailer from a blank local installation through an Odoo stock
and order move-in, branded customer quote and first warehouse receipt. It
includes the source CSVs, expected opening balances and a two-person role check.

Start with [ADAPT.md](ADAPT.md) for the installed brand, customer quote wording,
contact categories and receiving default. [ADAPTING.md](ADAPTING.md) covers
item categories and bin replenishment. The [Kettle & Crumb](examples/kettle-and-crumb/README.md)
and [Brightpath Physio](examples/brightpath-physio/README.md) examples exercise
those settings in other businesses.

## Run it locally

One line, as on [run-larder.com/run](https://run-larder.com/run), installs `rer` and starts Larder:

```sh
curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-larder
```

Git is required; rer brings Node and pnpm. Already have Node 22 or later? `npx -y @runeditrun/rer dev just-every/run-larder` does the same. To start it again later, run `cd run-larder && rer dev`.
This checkout is ready to run. From its root, `rer dev` alone launches it
for review: it installs pinned
dependencies, sets up a local owner on a free port, starts the real app and
prints `RER_READY` and a sign-in link. For a checkout you already have, run:

```sh
# If rer is missing, with Node 22 or later already available:
npx -y @runeditrun/rer cli install
export PATH="$HOME/.local/bin:$PATH"
rer dev
```

If the pinned tool downloads fail but npm is reachable, use the
[exact-version npm fallback](RUN-LOCALLY.md#when-pinned-tool-downloads-fail)
and retry `rer dev` in the same checkout. To install for a real owner, run the
verbs yourself:

```sh
rer install
rer setup --owner-email you@example.com
rer dev
```

For an agent shell, use [unattended local owner setup](RUN-LOCALLY.md#unattended-local-owner-setup).
For a container that leaves exited Workers behind, see
[Run inside a Linux container](RUN-LOCALLY.md#linux-containers-without-a-reaping-init).

Commands that run project work select the exact Node version declared by the
project. They use an exact matching installed runtime or a checksum-verified
copy cached at `~/.rer/node/node-vVERSION-PLATFORM-ARCH/`; when needed on
supported platforms, the runner retrieves the official Node release and checks
its SHA-256 against `SHASUMS256.txt`. It does not change global Node installations.
Set `RER_NODE_AUTO=0` to disable automatic selection. If selection is disabled
or acquisition fails, the command reports a repair invocation in this form:
`npm exec --yes --package=node@VERSION -- node SCRIPT VERB --cwd PROJECT`.
Help, check, describe, doctor and stop do not select or acquire Node.

After `RER_READY`, `dev` prints `RER_SIGNED_IN EMAIL` and `RER_OPEN URL`.
Open that URL on this computer: the app opens signed in as the owner and
finishes first-run setup at `/setup`. Treat the line as a credential.
`dev --as PERSONA` starts as a persona or signed out; legacy `dev --login`
uses the same automatic sign-in. The signed-in owner confirms the account at `/setup`. Once setup is complete,
`/setup` opens the app. Local runs send no email.

The saved local port is used; a first setup saves the first free port from 8787. Explicit ports are decimal
integers from 1 through 65535 and must be free; a busy requested port fails
instead of silently moving. Only `127.0.0.1`, `localhost` and `::1` are allowed.
Dev applies the selected host and port to both the listener and runtime bindings;
readiness is bounded and failure stops the owned processes.

Missing non-interactive setup answers exit 3 and name the manifest fields.
For unattended local setup, supply the owner mailbox and local mail provider
using the [private answers file procedure](RUN-LOCALLY.md#unattended-local-owner-setup).
The manifest lists the available fields. A setup rerun with the saved
owner and origin preserves existing owner/data and exact private settings.
Conflicting saved identity or origin reports an actionable recovery path.
Review reset's exact removal inventory before confirmation; export domain data
first if it should be restored, and import only into an empty destination.

Queue waits report immediately with a reason and numeric one-based position,
then refresh about every 15 seconds while waiting. Package mode has no queue status command; a waiting command reports its live position.

Use the setup prompt instead of `--owner-email` when entering the real owner
mailbox. Open the `RER_OPEN` URL printed by `dev` on this computer; the app opens
signed in as the owner. No external email is sent. `dev` serves
live editing with HMR. It stays in the foreground in an interactive terminal
and detaches when run without a terminal, unless overridden by a flag. Stop `dev` with
`rer dev --stop` or Ctrl-C, and stop `preview` with
`rer preview --stop` before build or verification.

### Set up for a company

A private answers file can include a `company` object alongside `OWNER_EMAIL`.
Supply the company name and use `about`, `offers` (each with a `name` and
optional `description`), or `hours` with a `timeZone` as needed. Each is
optional. Staff see the name, description and offers on Today after the owner
confirms setup at `/setup`. Private workspace requests require that confirmation.

With the company's approval, set `publishQuotePage` to `true` to publish the
provided quote details at `/`. A public contact alone, such as `email`, is
enough. To withdraw an existing quote page, repeat setup with
`company.publishQuotePage` explicitly set to `false`. Hosted changes take
effect when the approved Worker built with those answers is serving traffic.
The Lobby takes over and the signed-in profile is preserved. Leaving the
choice out preserves the existing publication state. Replaying earlier
answers preserves both the saved profile and a recorded withdrawal.

Run company setup in a private checkout. Keep the answers file mode 0600.
RER writes the filled `src/first-run.json` and may add contact information to
`src/branding.json`. Both are tracked seed files. Keep the filled copies
private and leave them out of commits to the seed. The browser bundle gets
only public branding. The Worker gets the projected profile fields it uses,
including approved public contact fields. Keep company-specific Worker
artifacts private, along with exported profiles and original answers.

Without first content, the app starts with the Lobby and an empty operational
ledger. Staff enter verified records through the native workflow or move-in.

```sh
rer verify
rer reset --yes
rer export --output exports/installation.rer
rer import --input exports/installation.rer --yes
rer deploy
rer describe
```

Run `pnpm exec playwright install chromium` once on a new machine. The browser
journey runner uses Corepack to install dependencies in its disposable checkout.
The full verification runs the build, typecheck, API, runtime and browser checks.
RER also checks hosted build assets, hydration, the agent door and statement size.
See [browser verification](RUN-LOCALLY.md#browser-verification) for the focused
journeys and the system Chromium option.

Reset is destructive local cleanup. Import requires an empty destination and
explicit confirmation. Use `rer describe` to inspect the
checkout's actual commands and flags. The maintained pins are Node 22.20.0 and
pnpm 10.12.4. Read `RUN-LOCALLY.md` for data custody, deploy requirements and
remote-transfer support.

## Built on Base

Larder was composed from Base's foundation at `79f61faef682f9d6cdb64e843cfbd3cf02887982` and runs Base's commands from the pinned `@runeditrun/rer` package. It includes Hono,
TanStack Start, Vite, React, Cloudflare, D1 and real owner/operator
authentication, with no precreated owner or sample business data.
The edition owns its complete product experience and may change its source,
schema, UI, framework, infrastructure and integration method.

Private HTTP routes and Start functions must authorize native sessions inside
every server function, including direct transport calls. Route guards alone are
insufficient. Keep server-only modules and secrets out of client bundles.
Unknown documents and missing assets return real 404s. Keep Queue/Cron handlers
and named Worker exports in `src/server.ts`; the dispatcher only selects HTTP
ownership.

The installed instance serves the Lobby at `/` unless the company has opted
into its public quote contact page. The Lobby reads `GET /setup/state` to show
the sign-in or first-run action. The installation name and accent come
from `src/branding.json` through `src/installation-brand.ts`. The run site's
identity lives in `src/identity.ts`. The run site (`src/site/pages.tsx`; the
landing in `src/site/landing/`, the guides rendered from `docs/*.md` and
`docs/site.json`, every Run page string in `src/site/run.json`, the domain in
`deploy-site.json`) is the landing whose action is Run <name>, `/run`, `/docs`
and a not-found page: `rer build --site` writes it to `dist/site`, `rer dev`
serves it as `RER_SITE`, and `rer deploy --site` publishes it (`--dry-run`
prints the plan; `.github/workflows/run-site.yml` deploys it from main to
https://run-larder.com once `RUN_SITE_DEPLOY` is set). The look (tokens, fonts, mark, riso goods) is in
`public/rer-theme.css`, `public/fonts/` and `public/brand/`.

The edition owns `rer-setup.json`, application branding and its installer
adapter. Keep one setup manifest and declare actual answers, defaults, managed
secrets, migrations, build targets, health checks and owner behavior there and
in the adapter. Setup must preserve existing local owner/data and exact private
settings on reruns. Never create a second owner or rotate secrets implicitly.

Local durable data lives in `.wrangler/state`; private settings default to
`.dev.vars` with mode 0600. The local installation backup includes native owner and teammate account
records and their roles. Private settings and active sessions are excluded.
The portable business archive retains original actor labels. Set up access for
its destination in Settings → People and roles. Every first-party seed verifies local export/import/export
equivalence across its supported resources. Preserve applied migration history
and require forward migrations for schema changes. Remote transfer is supported
only when the adapter covers all required resources.

`deploy --dry-run` builds and validates locally without provider requests. Real
deployment uses the owner-account procedure and requires its private account
credentials, declared migrations and a real verified mail configuration. Local
verification does not establish hosted acceptance, remote health or mail
delivery. See `OPERATIONS.md`, `ONBOARDING.md`, `SEED-COMMAND-CONTRACT.md` and
`RUN-LOCALLY.md` for the implemented requirements.

## Release listing

| Field | Value |
|---|---|
| Listing id (`seed.json.id`) | `larder` |
| `runUrl` | https://run-larder.com/run |
| `storesFiles` | `true`: evidence files people attach to counts, receipts and supplier confirmations (PDF, image, CSV, text or spreadsheet, up to 1 MiB each) are stored as bytes in the database with their SHA-256. Larder uses no R2 bucket. |

The release app capture at `.github/assets/release/larder-today-1440.png` is the real local app from `rer dev --demo`, signed in as Alex Morgan on the Today screen of the Walnut Workshop demo. Its SHA-256 is `b69d7f48966e519623030a50d3f7bfbc629871873ed8e15af9714fbf7aa80cb8` for the Site source gallery.
