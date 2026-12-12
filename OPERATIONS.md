# Foundation operations

Run all first-party operations from the composed, runnable edition checkout
with `rer`. Without it, start with
`npx -y @runeditrun/rer dev just-every/run-larder` (set up only:
`npx -y @runeditrun/rer setup just-every/run-larder`; without Node:
`curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-larder`). `rer dev` alone launches
a fresh checkout for review. The detailed flags and effects are in
`RUN-LOCALLY.md` and `SEED-COMMAND-CONTRACT.md`.

```sh
rer install
rer setup --owner-email you@example.com
rer dev
```

Use the setup prompt instead of the owner-email flag when entering the real
mailbox. `dev` prints an `RER_OPEN` link that signs you in as the owner; no
external email is sent. Stop `dev` with
`rer dev --stop` or Ctrl-C, and stop `preview` with
`rer preview --stop` before build or verification.

```sh
rer verify
rer reset --yes
rer export --output exports/installation.rer
rer import --input exports/installation.rer --yes
rer deploy
rer describe
```

Use `rer describe` to inspect the checkout's actual
capabilities. `rer check --profile first-party` validates the
declared command contract; it does not run application journeys or contact a
provider.

## Local data and recovery

Setup and development use explicit owner identity and real local migrations.
Dev and preview use the same owner and canonical `.wrangler/state`; local
sign-in is available only on loopback with the checkout's dev key. Any process
with access to the machine can read that key and sign in as the owner. Private settings are
kept in `.dev.vars` with mode 0600 and are not copied into build output.

Local export creates a private archive with an integrity receipt and explicit
exclusions. The foundation has no product-domain tables or background jobs; an
edition's archive contains the supported domain tables and resources that its
adapter declares. Owner/auth, bookkeeping, private settings and
transient runtime state are excluded. Import validates and restores atomically
into an empty destination; confirmed reset preserves export archives. Run setup
after restore to establish a fresh owner. Each first-party seed verifies local
export/import/export equivalence across its supported resources. Remote transfer
is available only when the adapter declares complete resource coverage.

Preserve ambiguous state and applied migration history. Never place a remote
credential, owner secret or local resource ID in source. A schema change needs
a forward migration and verified transition/recovery.

## Deployment

`rer deploy --dry-run` validates the real owner-account
deployment declaration and builds locally without provider requests. Real
deployment requires privately supplied `CLOUDFLARE_ACCOUNT_ID` and
`CLOUDFLARE_API_TOKEN`, the declared owner/session/setup secrets, and a real
verified mail sender in `deploy.json`. Follow the owner-account deploy-kit
instructions under `node_modules/@runeditrun/rer/modules/deploy-kit`; account scope,
resource ownership, migrations, receipt and health checks are defined there.
Local validation does not prove hosted acceptance, provider delivery or remote
health.

## Hosted installation

The seed-owned policy in ./packaging.json produces the hosted descriptor and
Managed workflow from the real Worker build. Run `pnpm run build`,
`pnpm delivery:spec` and `pnpm check:deployment-spec` before packaging with
`node scripts/delivery/base/cli.mjs package --config packaging.json --output rer-package`.
The artifact command is `node scripts/delivery/base/cli.mjs artifact --config packaging.json`.
Generated package and artifact folders are disposable and ignored.

The app surface assigns AUTH_ORIGIN. Managed hosting supplies RER mail, its
relay URL and a private installation credential. Assisted hosting offers RER,
Resend, SendGrid and Cloudflare with their required setup fields. Sender and
provider acceptance must be qualified separately before claiming delivery.
Local development continues to suppress outbound mail.

For recovery, pause writes and preserve the exact source, private settings and
applied migration bytes. Export the supported Larder records and attachments,
restore into empty resources, establish a fresh native owner, then re-export
and compare every record and attachment before routing traffic.

### Restore the previous Worker after 0.1.7

Migration `0030_company_profile.sql` adds a table that the v0.1.6 Worker can
ignore. For a code rollback, pause writes and export the current installation.
Record the current and previous Worker version IDs, the identity of the bound
D1 database and the applied entry for 0030. Check that the previous version has
the expected origin, database and sign-in settings.

In the owner's Cloudflare dashboard, open the installation Worker and its
**Deployments** tab. Roll back to the retained, known-good v0.1.6 Worker version
and its assets on the same Worker. Keep the current D1 database and bindings.
Retain `larder_company_profile` and the 0030 entry in the deployment migration
ledger (`d1_migrations`, or `_rer_deploy_migrations` on an older installation).
Use the retained version for this rollback. An ordinary deploy from the old
checkout declares a shorter migration history.

Check `/health`, sign in again as the owner using the installation's normal
sign-in method, and open an existing stock ledger entry. Compare its item,
location, movement identity and quantity with the pre-rollback read. Recheck
the 0030 table and migration entry, then resume writes. To return to 0.1.7 or a
later version, deploy with the full migration history intact. The runner can
then recognize 0030 as already applied.

The generated private INSTALLATION_KEY seals dependency signing keys. Keep its
private custody with installation recovery settings. Migration
./migrations/core/0019_dependency_keys_sealed.sql upgrades existing dependency
records without changing earlier SQL. Rotate custody through the supported
deploy command and retain the old key until re-sealing is confirmed.

## Restore after a Business access revocation

Keep the migration ledger and the current settings with the installation.
Full installation backups include `agent_door_access_revocations`. Before
reopening Business access on a restored copy, retain every unexpired denial
from the original store, including those recorded since the backup. Compare
the issuer, origin, business, installation, token ID and expiry. If a denial
is missing, keep Business bearer access closed until the token expires.
Earlier Workers do not enforce this table. Keep enforcement in place through
the last expiry before reverting code. Installer grants stay out of archives
and require new authorization on the destination.
