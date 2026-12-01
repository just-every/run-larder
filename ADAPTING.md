# Adapt an installation

Start with `rer dev` from a clean checkout and finish first-run setup as the
local owner. Use a second checkout for company-specific source changes so you
can compare it with the seed. The [Brightpath Physio example](examples/brightpath-physio/README.md)
shows a complete small adaptation.

## Installation branding

Edit `src/branding.json` before launch or build. `name` is the installed
workspace name in the Lobby, sign-in, setup and app. `primaryColor` is a
six-digit hex value used for the installed action and focus colours.
Optional `stockIntro` is the introductory line on Stock, and `categoryLabel`
is the visible label in the item form and list. Keep `category` as the API and CSV
field name so existing clients and exports keep working.

`rer setup --answers` also accepts `APP_NAME` and `PRIMARY_COLOR` and updates
those two values in the checkout without discarding the wording. Those are
source changes, so review the diff before committing. See [ONBOARDING.md](ONBOARDING.md)
for the manifest and private setup inputs. The installed pages share
`/installation-theme.css`; the public run site uses `public/rer-theme.css`
and has its own copy, artwork and deployment declaration.

## Categories and workflow settings

Open **Settings → Items, contacts and locations**. **Add an item** accepts an
optional `category` of up to 200 characters through the existing `item.save`
command. The same page lists it and offers **Download active catalog CSV**.
The top-bar search matches categories case-insensitively from the items the
current user can already read. Use the catalog CSV preview and approval flow to
edit categories in bulk. See [API.md](API.md#catalog-bulk-edits-eng-007).

Use owner-controlled settings for workflow changes. For multi-site stock,
create a site and at least one named bin per site. In **Items, contacts and
locations → Bin rules**, choose the item, destination bin and source location,
then set minimum, target and capacity in base units. In **Stock → Transit and
bin movements**, **Replenish to bin target** requires the configured source,
a destination below minimum and the exact quantity to reach the target. The
minimum does not trigger an automatic movement. The API commands and their
authority are documented in [API.md](API.md#warehouse-transit-bin-rules-and-property).

Larder’s legal profile and functional currency are US and USD. A site or bin
may carry a non-US location name. Supporting non-US accounting and local
business dates requires separate domain work.

## Check changes locally

Run `pnpm run test:larder` for domain changes and
`node tests/browser/run.mjs catalog.spec.ts` for the catalog journey. Run
`rer verify` for the full wall. Stage intentional edits before generating
and checking the edition source lock as directed in [AGENTS.md](AGENTS.md).
