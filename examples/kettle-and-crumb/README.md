# Kettle & Crumb

An independent bakery in Mt Eden supplies sourdough, pastries and buns to
40 cafés across Auckland. The dispatch team plans three morning van runs.
The receiving team checks incoming ingredient lots and paperwork before
releasing them for production.

## Try it locally

Use a fresh checkout of this revision so the example starts with an empty
installation. From its root, apply the two source files before running setup.

```sh
cp examples/kettle-and-crumb/branding.json src/branding.json
cp examples/kettle-and-crumb/customization.json src/larder/customization.json
rer dev
```

Open the private owner entry, finish first-run setup and check the plum accent
and **Today’s bake and café deliveries** on Today. The locally served seed
marketing site still describes Larder.

1. Open **Settings → Items, contacts and locations**. Add a customer called
   Harbour Lane Café and choose **North Shore** as its delivery run. Check the
   contact row, then search for `north shore` or `north-shore` in the top bar.
   When a café moves to another run, use **Edit** beside its delivery run and
   save the new one.
2. In **Settings → Business archive**, export JSON or CSV. The café’s record
   carries `contactCategory: "north-shore"` in `records.parties`. The CSV section
   is `records.parties` with that same record in its JSON cell. Restore the JSON
   archive into an empty installation to recover the saved run. With the example
   configuration applied, the code displays as **North Shore**.
3. Add a supplier, a bought ingredient and a receiving location. Draft and
   approve a purchase order, then open **Receive delivery** on the order.
   The form starts on **Hold in quarantine**. Enter the packing slip, location,
   quantity and supplier lot, then receive it. The stock is held until a person
   applies the normal quarantine decision. The receiver can select **Accept into
   stock** when the checks are already complete and Larder permits acceptance.

To run the same checks automatically in a disposable local installation, stop
the dev server and run `node tests/browser/run.mjs customization.spec.ts` with
Chromium available. The [adoption guide](../../ADAPT.md) describes the same
extension points for other businesses.

Larder’s native company profile still uses US addresses, US time zones and
functional USD. This example exercises operations only. It leaves NZD, NZ GST
and New Zealand accounting outside the example.
