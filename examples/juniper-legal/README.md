# Juniper Legal office operations

Juniper Legal is a fictional 25-lawyer Toronto employment-law firm. The
office coordinator manages supplies for hearing rooms and printed hearing
kits. Use synthetic facilities data. Client matters and documents belong in
the firm's matter system. This example uses Larder's USD purchasing model;
Canadian billing and tax setup are outside the example.

## Set up the example

From the Larder root, apply the example to a clean company checkout before
running setup.

```sh
git apply --check examples/juniper-legal/branding.patch
git apply examples/juniper-legal/branding.patch
rer dev
```

Open the private local entry and finish setup. The patch sets the setup name
and accent to Juniper Legal and Juniper green. The Lobby wording, app title,
header, planner text and shared theme require source edits in this edition.
The patch keeps those edits together. Setup will reuse its name and accent.

On **Settings → Items, contacts and locations**, add the item from
[catalog-item.json](catalog-item.json). Use `Office supplies` in **Variant of**
and `Supply programme: Hearing-room kit` in **Variant attributes**. The value
appears in the Items list. Search for `Hearing-room kit` and check that the
result is `JL-HEARING-FOLDER`. Download the active **Catalog CSV** and check
that its `attributes` cell contains the same pair. It will also appear in
`records.items` in the Business archive JSON.

On **Settings → Approvals**, set **Purchase orders (spend)** to two
signatures from USD 250, valid for 1,440 minutes. See
[purchase-policy.json](purchase-policy.json) for the equivalent
`approval.policy` command payload. This is an owner setting using the seed's
existing approval workflow.

Invite Jordan Chen at `supplies@example.test` using
[People and roles](../../docs/people-and-roles.md). Give Jordan the **Buyer**
role. In a separate profile, confirm Jordan can add a supply item and draft
a purchase order. Jordan cannot manage team roles or download the business
archive. Have the owner draft a synthetic USD 300 order and sign it first.
Check it remains a draft until Jordan signs the same version. A buyer needs a
different person to approve a draft they prepared themselves.

## Rehearse an upgrade and recovery

Follow [the upgrade guide](../../ADAPTING.md) and
[Backup and restore](../../docs/backup-and-restore.md). Verify the Juniper
branding is still present in the restored source checkout and check the
supply programme, exact stock positions, attachment bytes and approval policy.
An installation backup retains Jordan's account and role. A business archive
retains prior actor labels, so recreate Jordan's account and role on that
destination before the teammate check.

The source merge was rehearsed from `v0.1.3` to `v0.1.5`. The theme,
branding JSON, Lobby wording and app title carried across. Two files
conflicted. In `src/ui/shell.tsx`, both sides edited the planner sentence.
The resolution kept upstream's proposal author display and Juniper's wording.
`sources.lock.json` was regenerated from the merged tree. The current patch
targets the newer shell. To replay on `v0.1.3`, use a disposable checkout,
apply the clean hunks and manually port the planner hunk, keeping the old
tag's author display until the merge.
