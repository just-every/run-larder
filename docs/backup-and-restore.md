# Backup and restore

Keep a copy of your business records, and bring them back into an empty installation.

Larder has two kinds of copy. The **business archive** is made in the app and holds your Larder records. The **installation backup** is made with `rer` and holds the whole installation, including your team's sign-in accounts.

## The business archive

On **Settings → Business archive**, the owner or an unrestricted manager presses **Download archive**. The file holds every record, the full movement ledger, reservations, approvals, attachments such as count sheets, and every recorded action, with a checksum. **Download archive CSV** carries the same business records in
`section,index,json` columns. Use JSON for restore. Keep your source revision
and checkout customization files alongside the backup. The destination owner
reinvites teammates and assigns their roles after a business archive restore.

To restore, the owner opens **Restore** in an empty installation and chooses the file. Larder checks the checksum first and writes nothing if the file was changed, and checks that every stock position matches the archive. Restore only works into an empty installation, so it can never mix two sets of records.

## The installation backup

From the Larder folder, stop the app and export:

```sh
rer dev --stop
rer export --output exports/installation.rer
```

To rehearse recovery, use a fresh checkout of the same adapted source revision. Install and import into that empty checkout before setting up the saved owner:

```sh
rer install
rer import --input /absolute/path/to/installation.rer --yes
rer setup --owner-email you@example.com
rer dev
```

Use the original owner mailbox and the [unattended local owner setup](https://github.com/just-every/run-larder/blob/main/RUN-LOCALLY.md#unattended-local-owner-setup) procedure in an agent shell. Re-enter private settings and sign in again. When Larder opens on the restored records, confirm the owner on **Finish setup** once more; the archive restores the business records, movements, company presentation and staff identities. Re-invite staff at their existing email to restore access to their role and history.

`rer reset --yes` deletes this computer's Larder data, so export first. `rer import` refuses an installation that already has records, and checks the whole file before it writes anything. Private settings such as the session secret stay in this folder's private settings file and are not in the backup.

## How often

Export after each move-in, before you change computers, and on a regular day each week. Keep the files somewhere other than the computer Larder runs on.
