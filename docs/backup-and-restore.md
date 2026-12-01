# Backup and restore

| Copy | Use it for | What comes back |
| --- | --- | --- |
| **Business archive** | Keep a portable copy of your records or carry them to an independently owned installation. | Larder records, movements, reservations, approvals, command outcomes, attachment bytes and original actor labels. Set up people and permissions again on the destination. |
| **Installation backup** | Recover a local installation including its native team. | Larder records and native account records, including the owner, teammates and their Larder roles. Sign in again after restore. |

Keep your adapted source revision and setup inputs separately. Both copies
contain business data. Restrict their access and store them outside the machine
running Larder. The installation backup excludes sessions, private runtime
settings and dependency keys. Keep the private settings securely if you need
to recover the same configuration.

## Take your business records with you

As the owner or an unrestricted manager, open **Settings → Business archive**.
**Download archive** produces JSON for restore. **Download archive CSV** has the
same data in a tabular interchange format. Individual original attachments
are also available through their source records. The archive formats and the
attachment route are in [the move-in reference](https://github.com/just-every/run-larder/blob/main/MOVE-IN.md#portable-business-export).

Start Larder in a separate checkout and finish first-run setup as its owner.
Before adding any Larder data or assigning any Larder role there, open
**Settings → Business archive → Restore** and select the JSON. Larder checks
its checksum and reconciles stock positions before committing. A failed check
or an occupied destination leaves the destination unchanged.
If the destination reports unsupported collections, use a release that can
read every collection in the archive. JSON restores are limited to 64 MiB.
For a larger local installation, use the installation backup below.

Re-export and compare the item counts and identifiers, exact stock positions,
and attachment digests. Restore preserves historical actor labels. Roles for
people absent from the destination become inert historical records. Reinvite
staff and assign their current roles in **Settings → People and roles**.
After business restore, integration grants are revoked, report schedules are
paused, automatic scheduling grants return to draft, and pending model consent
is cleared. Earlier Odoo move-ins remain in history and cannot be undone from
the restored installation.

## Recover a local installation

From the adapted checkout, stop both local servers and export:

```sh
rer dev --stop
rer preview --stop
rer export --output exports/installation.rer
```

Use a fresh checkout of the same source revision, including any local
migrations and branding. Use an absolute path to the private copy of the
backup. Import before setup so setup can reuse the restored owner:

```sh
rer install
rer import --input /absolute/path/to/installation.rer --yes
rer setup --owner-email owner@example.test
rer dev
```

Use the source installation's owner mailbox in the setup command. Re-enter
the private configuration appropriate to the destination. For unattended local
setup, put `{"MAIL_PROVIDER":"development"}` in a mode-0600 file at
`.seed/restore-answers.json` inside the destination checkout. Add
`--answers .seed/restore-answers.json --non-interactive` to the setup command.
The answers file must be inside the checkout. Local development sends no
outbound mail.

If **Finish setup** appears, confirm it. Sign in again as the owner and as a
teammate, and verify their records and role. Check the restored movements and attachments against
the business archive you exported before the move.

For recovery in the same checkout, `rer reset --yes` can empty the destination
after you have checked the backup in a fresh checkout. Reset removes local
data and private settings. The import also refuses an occupied destination.
Remote installation transfer is unsupported.

Export after each move-in, before an upgrade, and on a regular schedule.
