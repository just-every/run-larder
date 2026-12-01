# Maintain an adapted Larder checkout

Keep a Git reference to the exact Larder release or commit you started from.
Commit company source edits together on your own branch. Record the settings
you changed and the screens and permissions you rely on. [Juniper Legal](examples/juniper-legal/README.md)
shows what that record can look like for an office-supplies installation.

- Setup reads the display name and primary colour from `src/branding.json`
  and saves the two answers back into that file. Review its diff after setup.
  Check the installed Lobby, sign-in, first-run flow and app separately.
  The Lobby shows the name from `src/identity.ts` beside its shared sign-in and
  setup instructions. The installed app has its own labels in `src/ui/` and
  uses the shared tokens in `public/rer-theme.css`. Keep any edits to
  these shared files in a small company commit so they can be reviewed again.
- Item attributes are existing data. Enter `Name: Value` in **Settings →
  Items, contacts and locations → Add an item → Variant attributes** and set
  **Variant of** to show the attributes in the Items list. Search by attribute
  label or value in the app's top bar. The active catalog CSV stores the pairs
  as JSON in `attributes`; both business archive formats preserve them.
  Items under the same variant template must have distinct attribute sets.
- Set purchasing thresholds in **Settings → Approvals**. They are live
  records and travel with the archive. The legal business profile and
  purchasing thresholds currently use Larder's US/USD model.

## Rehearse a release upgrade

1. Read the target tag's `CHANGELOG.md` and note the candidate revision,
   dependency pins, and any migration or archive-format changes. Stop the
   source app and make both copies described in [Backup and restore](docs/backup-and-restore.md).
   Keep the old checkout and its data available until the rehearsal passes.
2. From your company checkout, create a test worktree at its current revision.
   If you renamed the seed remote to `upstream`, fetch the target tag there;
   use `origin` if it still points to Larder.

   ```sh
   git fetch upstream tag v0.1.5
   git worktree add -b rehearsal/larder-v0.1.5 ../larder-v0.1.5 HEAD
   cd ../larder-v0.1.5
   git merge --no-ff --no-commit v0.1.5
   git status --short
   ```

3. Keep the seed's new package and lockfile pins. Resolve shared source
   conflicts by reading both sides of the change. Keep the new behavior and
   reapply the company's wording or layout where it still fits. Preserve every
   applied migration byte-for-byte and put new schema work in a forward
   migration. If a company migration and the seed reuse the same filename,
   compare both against the applied history before designing the forward
   migration. For a conflict in `CONTRACT.md`, resolve it first and keep the
   incoming clause judgments. Regenerate its views and refresh the source lock
   from the merged tree, as described in [AGENTS.md](AGENTS.md). Resolve a lock
   conflict by taking the incoming lock as input and regenerating it.

   ```sh
   node src/base/contract-docs.mjs write
   node src/base/contract-docs.mjs check
   git add -u
   node scripts/edition-authoring/cli.mjs lock
   git add sources.lock.json
   node scripts/edition-authoring/cli.mjs check
   git commit
   ```

4. In the rehearsal worktree, install the target revision's pins. Try restoring
   a private copy of the old installation backup into the empty rehearsal
   checkout. If it cannot cross the version boundary, retain the refusal and
   rehearse the documented migration via a copy of the old installation.
   The [local run guide](RUN-LOCALLY.md) covers setup and private state. Where
   only the business archive crosses the boundary, re-establish team access
   and reapprove any suspended workflows explicitly.
5. Sign in as the owner and as a restricted teammate. Exercise the business's
   customized screens and at least one permitted action and one refused
   action. Compare export totals, stock positions and attachment digests.
   Run the focused checks and `rer verify`. Keep the previous revision and
   its pre-upgrade backup together for recovery. Restore that backup into an
   empty checkout of the old revision if you need to roll back a migrated
   database.

## Checks for these paths

Run from the checkout root with the project’s pinned Node and pnpm on PATH.
The focused backup test starts its own installation and runs directly in the
shell.

```sh
node --test --test-concurrency=1 tests/api/backup.test.mjs
node tests/browser/run.mjs catalog.spec.ts scopes.spec.ts approvals.spec.ts
```

Run browser evidence outside the product checkout. Where Chromium is already
installed, set `LARDER_CHROMIUM_PATH` to its executable. Use
`LARDER_WORK_DIR` for the browser runner's disposable checkout and `TMPDIR`
for API fixtures on systems whose default temporary directory is unsuitable.
