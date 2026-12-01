# Adapt Larder to a business

Start with a clean checkout and [launch Larder locally](README.md#run-it-locally).
Review the empty app and its existing settings. Keep changes for your business
in an example or your own branch. Apply source configuration before first setup
or stop dev and restart it after editing an existing installation.
The app's **US business settings** screen edits legal and accounting details.
Use the source files below for the installed brand and workflow defaults.

| Change | Where to make it |
| --- | --- |
| Installed name, accent and wording | Edit `name`, `primaryColor` (six-digit hex) and optional `todayHeading` in `src/branding.json`. The installer also accepts `APP_NAME` and `PRIMARY_COLOR` as setup answers and preserves the heading. The name reaches the Lobby, sign-in and the app. The accent reaches their controls via the installed theme and colours auth email buttons. The public seed site has its own identity and theme. |
| Contact category | In `src/larder/customization.json`, replace `contactCategory: null` with a label and `options` containing unique, stable string `value` codes and display `label` strings. Use operational categories such as delivery runs. The existing contact form, list, top-bar search and business archive use this field. |
| Purchase receiving default | Set `receiptInspectionDefault` in the same file to `quarantine`, `accept` or `""` (ask the receiver to choose). This sets the purchase order’s **Receive delivery** form. The person submits the choice, and the existing receipt, stock and quarantine rules still apply. API and scan inputs have their documented behaviour. |

For a **customer quote**, save the legal name, billing and shipping addresses
and document accent in **Settings → US business settings**. A saved document
accent overrides the checkout accent. Set optional plain-text `quoteFooter`
in `src/branding.json` for instructions printed after a quote's total. Open
an unconfirmed quote in **Orders → Preview quote** to check the customer copy.

For an **item category**, set `categoryLabel` in `src/branding.json`. On an
Odoo move-in include **Product Category → Name** (`categ_id/name`) in
`product.product.csv`. Blank or absent values leave the category empty.
After commit check a source SKU, search its category and download the active
catalog CSV. If you already committed an export without categories, update the
existing IDs using the [catalog bulk edit](ADAPTING.md#categories-and-workflow-settings).
For a complete local handoff, follow the [Saltmarsh runbook](examples/saltmarsh-outdoor/RUNBOOK.md).

Category values belong to each contact and round-trip as part of the existing
`parties` collection. Labels and choices belong to this checkout. Keep a code
when renaming its label. If a code is retired or the configuration is absent
after restore, the list and search still show the saved code. Existing contacts
can remain uncategorized. To change a saved value, choose **Edit** beside the
contact’s category in **Settings → Items, contacts and locations**. Select an
empty choice to clear it. API clients use the versioned [`party.save` command](API.md#commands).
Reload an open app after writing through the API to read the new state.

For a change outside these points, put writes through
`src/larder/api.ts` and reuse the current role check and atomic commit. Add new
record fields to the normal create and read paths, inspect the archive and test
a restore. JSON fields on existing records often need no new D1 migration.
Read [AGENTS.md](AGENTS.md) before changing product behaviour.

[Kettle & Crumb](examples/kettle-and-crumb/README.md) is a worked example
that uses both configuration files.

Run `node tests/browser/run.mjs customization.spec.ts` for a focused check of
the current checkout's brand, contact category and receiving default. The runner
builds a disposable installation. See [README.md](README.md#where-things-are)
for the full suite.
