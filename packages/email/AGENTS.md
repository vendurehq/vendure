# @vendure/email: guide for agents

How to change, add and verify the emails of a Vendure server that uses `@vendure/email`.

## Where things are

- `src/email/<type>/template.tsx`: what the email looks like. Subject, HTML body, optional plain text.
- `src/email/<type>/definition.ts`: when it is sent (event and filter), to whom, and the data the template gets.
- `src/email/index.ts`: the list of emails the server sends. `vendure-config.ts` passes it to `EmailPlugin.init({ emails })`.
- `vendure-config.ts`: `defaultFrom` and `globalTemplateVars`. `globalTemplateVars.branding` sets the shop name, logo, colours and footer text of every email.

If `src/email/<type>/` does not exist, the server uses the package default. Copy it into the project with `npx vendure email eject <type>`, then add the import to `src/email/index.ts`.

## The loop

Run these while the server and the worker are running. Add `--json` to any command to get one JSON document: `status` is `ok`, `failed` or `error`, and the result is in `output`.

1. Edit `template.tsx` or `definition.ts`. The server restarts on save.
2. `npx vendure email render <type> --preview`. It renders the email from real database data and prints `previewUrl`, which serves the rendered HTML without a login, to requests from the same machine only. Screenshot it with the browser 600px wide (desktop) and 375px wide (mobile). People use the Dashboard page System > Emails for the same preview.
3. Repeat until it looks right.
4. `npx vendure email check --language en,de` (use the shop's languages). It renders every email. Exit code 0 means no template threw. Fix any `Warning:` line it prints too.
5. Optional: `npx vendure email send <type> --to you@example.com` sends through the real job queue and worker, and waits until the email is in the dev outbox.

Exit codes: `0` success, `1` the email failed or nothing arrived in time, `2` the server is not reachable (`email.unreachable`: start the server, or fix `--url`). A failed email has the error code `email.failed`, and its message names the stage it failed at:

| Stage | Meaning | Where to look |
|---|---|---|
| `lookup` | Unknown email type | `src/email/index.ts` |
| `sample` | No database data for a preview | Create the data (place, ship or refund an order), or pass `--arg order=CODE` |
| `filter` | The definition's `filter`, or the `filter` of an email extension, rejected the sample | `definition.ts`, the extension, or pick other data with `--arg` |
| `data` / `recipient` | That function in the definition threw | `definition.ts` |
| `extensions` | An email extension threw (the message names it) | The extension in `EmailPlugin.init({ extensions })` |
| `render` | The template threw | `template.tsx` |
| `queue` | Not queued, or no worker processed it | Start the worker |

Sample data arguments: `--arg order=CODE` for order emails, `--arg target=<fulfillment, payment or refund id>` for emails about one of those, `--arg email=x@y.com` for account emails.

To check that a real action sends an email: run the action (e.g. a GraphQL mutation), then `npx vendure email outbox --since 2m --to <address> --wait 15`.

## Writing templates

- Put every piece of text a shop might want to change in the template's `content` (label + English default) and read it with `useEmailContent()`. Values the text can include go in `variables` and are written `{{ name }}`; use `orderVariables()` for order emails. Admins edit this text in the Dashboard (System > Emails), per language and Store.
- Text edited in the Dashboard beats the default in `template.tsx`. If `render` prints an `Edited:` line (JSON: `email.contentOrigins` with `store` or `all-stores`), changing that slot's default in code will not show. Say so instead of editing the file.
- Use the components exported by `@vendure/email`: `EmailLayout` (always the root), `EmailSection` (`variant="muted"` for a grey box), `EmailTitle` (one per email, at the top), `EmailHeading` (small section label), `EmailText`, `EmailMutedText`, `EmailDivider`, `EmailButton` (`fallbackLink` also prints the URL), `Money`, `FormattedDate`, `OrderHighlights`, `OrderSummary`, `AddressBlock`, `FulfillmentSummary`. Pass `branding` from the props to `EmailLayout`. The order components and `EmailButton` have fixed labels (such as "Order number" or "Qty"). To make them translatable, spread `orderHighlightsContent`, `orderSummaryContent`, `fulfillmentSummaryContent` or `emailButtonContent` into `content` for the components the template uses.
- Reuse the colours, font and spacing in the exported `emailTheme` so a custom email matches the defaults. The brand colour (`branding.primaryColor`) is for buttons and links only.
- Use inline `style` props only. Email clients ignore `<style>` blocks, external CSS, class names, flexbox and grid. Lay out columns with `Row` and `Column` (exported by `@vendure/email`), or tables.
- Image URLs must be absolute. Order line images already are.
- Props have been through JSON: dates are ISO strings, money values are integers in minor units (use `<Money value={...} currencyCode={order.currencyCode} />`), and entity getters and methods are gone.
- Format money and dates with `Money` and `FormattedDate`. They use the email's language.
- To translate text, read the language with `useEmailContext().languageCode` and pick strings from a map.
- The subject is `subject: props => string`, or a string with `{{ path.to.value }}` placeholders.

## Changing when an email is sent or what data it gets

The ejected definition spreads the package default:

```ts
export const orderShippedEmail = defineEmail({
    ...packageDefault,
    template: OrderShippedTemplate,
});
```

Override one field and keep the rest. For example, add data for the template:

```ts
data: async input => ({
    ...(await packageDefault.data!(input)),
    loyaltyPoints: await input.injector.get(LoyaltyService).getPoints(input.ctx, input.event.order),
}),
```

Then add `loyaltyPoints` to the template's props interface.

To add a labelled value (such as a PO number) to emails without ejecting them, or to stop an email of another package, use an email extension in `EmailPlugin.init({ extensions })`: `defineEmailExtension({ name, emails: [orderConfirmationEmail], filter, data, sample, variables, rows: { details: {...}, lineDetails: {...} } })`. Pass definitions in `emails` to get typed data and rows. `rows` fills the extension points that every listed email declares in its `extensionPoints`: the default order emails declare `details` and (except `order-refunded`) `lineDetails`; the account emails declare none.

An extension that should apply only to the listed emails that the project configures sets `skipUnconfiguredEmails: true`. Without it, the server refuses to start when the extension names an email that is not configured.

An ejected or custom template must render every extension point its definition declares: `<EmailExtensionRows extensionPoint={emailDetails} />` for `details`, and `OrderSummary` or `FulfillmentSummary` (or `<EmailExtensionItemRows extensionPoint={orderLineDetails} item={line} />` under each line) for `lineDetails`. For a per-item extension point of your own email, render `<EmailExtensionItemRows extensionPoint={myPoint} item={item} />` for each item. `useEmailExtensionRows(extensionPoint, item?)` returns the rows with their `label`, for a layout of your own; do not build the label slot name yourself. `render` and `check` print a `Warning:` line (JSON: `email.warnings`, `results[].warnings`) for an extension point that has rows but was not rendered. Keep the component that renders it.

## Adding an email

Create `src/email/<type>/definition.ts` with `defineEmail({ type, label, event, filter, data, recipient, template, sample })` (`filter` may be async and gets `{ injector }`; `createEmailContext`, `toApiId`, `fromApiId` and `requireStore` help with `context`, links and `sample`) and a `template.tsx` with `defineEmailTemplate()`. Add it to `src/email/index.ts`. Write a `sample` function so that `render`, `check` and the preview work. To let admins send it from the order detail page, add `orderSend: { targets, createEvent }`: `targets` lists what the email can be about and whether the current state allows sending it.

## Things not to do

- Don't configure `@vendure/email-plugin` as well. The server refuses to start, because every email would be sent twice.
- Don't remove the spread of the package default from a definition unless you mean to own all of its logic.
- Don't finish without running `vendure email check`.
