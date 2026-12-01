# Saltmarsh Outdoor Co. warehouse handoff

Saltmarsh sells outdoor gear online and packs orders at one warehouse in
Rockland, Maine. The owner manages prices, purchasing and access. Robin Pike
receives deliveries. The seven CSVs under `odoo/` are invented Odoo
import-compatible exports for the December 1, 2026 opening count. All amounts
are USD and each quantity is a count of saleable units or kits.

## First installation

From the Larder checkout, make a separate installation. Keep this directory
for subsequent starts. The seed and the example both start with an empty database.

```sh
git worktree add --detach ../saltmarsh-install HEAD
cd ../saltmarsh-install
cp examples/saltmarsh-outdoor/branding.json src/branding.json
cp examples/saltmarsh-outdoor/customization.json src/larder/customization.json
rer install
mkdir -p .seed
(umask 077 && printf '%s\n' '{"MAIL_PROVIDER":"development"}' > .seed/local-answers.json)
rer setup --owner-email owner@saltmarsh.example --answers .seed/local-answers.json --non-interactive
rer dev
```

If `rer` is missing, use the [existing-checkout install](../../README.md#run-it-locally).
For a Linux container with a non-reaping init, use the [wrapped setup and dev commands](../../RUN-LOCALLY.md#unattended-local-owner-setup). Open the private `RER_OPEN` locally, confirm the owner and press
**Finish setup**. Today reads **Today at the Rockland warehouse**. In
**Settings → US business settings**, save **Saltmarsh Outdoor Co.**, billing and
shipping at **18 Tidal Lane, Rockland, ME 04841**, accent **#17635B**, time zone
**America/New_York**, Monday–Friday, fiscal year starting **01-01**.

## Move the opening across once

In **Settings → Move in → Preview an Odoo export**, label the batch
**Rockland opening**. Select all seven files in `examples/saltmarsh-outdoor/odoo/`.
Enter **2026-12-01**, **Robin Pike** and **Odoo standard cost**. Before pressing
**Commit move-in**, check 3 products, 2 contacts, 1 location, 3 opening lines,
2 sales documents and 1 purchase order. Expect zero rejected or skipped rows,
zero unread columns, and both valuations **$564.00**, difference **$0.00**.
For a mismatch, correct the source and preview again.

| Pick shelf SKU | Gear department | Opening units | Unit cost | Opening value |
| --- | --- | ---: | ---: | ---: |
| DRY-20 | Paddling | 12 | $18.50 | $222.00 |
| LAMP-400 | Trail lighting | 8 | $24.00 | $192.00 |
| STAKE-6 | Shelter | 24 | $6.25 | $150.00 |

After commit, check these balances on **Stock**. The commit posted the counted
opening. Under **Orders**, source order **WEB-1042** has 3 of 5 dry bags still
due and unreserved. Open source quote **Q-81 → Preview quote** and check the
company name, address, green accent, Rockland pickup instructions and **USD
196.00** total. In **Make & buy → Purchase orders**, source **PO-208** has 6
of 10 headlamps still due. Larder gives each document its own internal number.

## Run the pick line and receiving desk

1. In **Settings → Items, contacts and locations → Add an item**, create
   `PAD-LEASH`, **Coiled paddle leash**, **Bought in**, base unit **each**, Gear
   department **Paddling**. Check the department in the item row. Search
   `paddling` in the top bar and check both the leash and dry bag. **Download
   active catalog CSV** includes both SKUs with `Paddling` in the `category`
   column. A new SKU starts with zero stock.
2. In **Settings → People and roles**, invite **Robin Pike** at
   **receiving@saltmarsh.example**. In a separate local browser profile, open
   the private dev entry, then `/signin` and **Sign in as Robin Pike**. In the
   owner profile use **Set a role → Robin Pike → Warehouse → Save role**.
   Refresh Robin’s app. Local invitations send no email.
3. As Robin, open **PO-208 → Receive delivery**. For the first carton, enter
   slip **NC-1201**, location **Rockland/Pick shelves**, quantity **1**,
   supplier lot **NC-LAMP-12**. Inspection starts on **Hold in quarantine**.
   Submit once. Verify one held headlamp, eight from the opening still on
   the shelf and five still due. The receiver can change the inspection choice
   when checks are complete. Robin can receive and the business archive returns
   403 for this role.

## Close and reopen

As owner, use **Settings → Business archive → Download archive** for the
restorable JSON, or **Download archive CSV** for tabular records. Keep
backups privately outside the checkout, along with this source revision and
the two example configuration files. Stop with `rer dev --stop`. To reopen,
run `rer dev` from **saltmarsh-install**, use the newly printed private entry
and check lot **NC-LAMP-12**. The installation retains the move-in and roles.
See [backup and restore](../../docs/backup-and-restore.md) for recovery.
