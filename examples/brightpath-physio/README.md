# Brightpath Physio

Brightpath Physio is a fictional Leeds clinic group. Its 30 practitioners work
at Kirkstall (8), Headingley (7), Chapel Allerton (9) and City Centre (6).
Kirkstall receives bulk orders and supplies the other clinics. This example
uses Larder for consumables stock, with no patient records or clinic billing.

## Launch the branded workspace

From the seed checkout, use a fresh local worktree. Apply the example branding
before the first launch so the branch keeps its generic defaults.

```sh
git worktree add --detach ../larder-brightpath HEAD
cd ../larder-brightpath
cp examples/brightpath-physio/branding.json src/branding.json
rer dev
```

Open the private local entry and finish first-run setup as the review owner.
Check that the Lobby and app say **Brightpath Physio**, the primary accent is
`#0B6654` and Stock describes the Kirkstall replenishment route. Use the
[local launch guide](../../RUN-LOCALLY.md) if the runtime or browser needs setup.

## Create and find a supply

In **Settings → Items, contacts and locations → Add an item**, create
**Resistance exercise band**, SKU `BAND-MED`, as **Bought in**, with base unit
`each` and **Supply category** `Rehabilitation consumables`. Check the item
list, search for `rehabilitation` in the top bar, then download the active
catalog CSV. The `BAND-MED` row should have `Rehabilitation consumables` in
its `category` column.

## Replenish clinic stock from Kirkstall

In **Items, contacts and locations**, add these four sites and one bin in each.
For every bin, choose its site and use bin sequence `1`.

| Site | Location name | Bin code |
| --- | --- | --- |
| Kirkstall | Kirkstall central cupboard | CENTRAL |
| Headingley | Headingley treatment cupboard | TREAT |
| Chapel Allerton | Chapel Allerton treatment cupboard | TREAT |
| City Centre | City Centre treatment cupboard | TREAT |

In **Bin rules** save one rule for `BAND-MED` for each treatment cupboard, all
sourced from **Kirkstall central cupboard**. Set minimum `12`, target `24` and
capacity `36`, leave the lot blank and enter a reason such as `Keep at least
twelve bands on hand between supply rounds`.

To try the workflow, record two **Stock → Opening stock** counts with a test
count sheet. Use 48 bands at Kirkstall and 8 at Headingley. Supply the count
date, who counted and a valuation basis. In **Stock → Transit and bin
movements** choose **Replenish to bin target**, `BAND-MED`, Kirkstall as
source, Headingley as destination, quantity `16` and a reason. The transfer
should leave 32 at Kirkstall and 24 at Headingley. A second replenishment is
refused because Headingley is now at or above its minimum.

The example uses the existing stock, catalog and bin-rule commands. Its colour,
wording and category label are checkout configuration. The generic seed changes
make that configuration visible and expose the existing category in the app.
