# Email sending problems

Applies to: Vendure 4 with `@vendure/email`, the email package of projects
made with `@vendure/create`. A Vendure 3 project, or a v4 project that still
uses `@vendure/email-plugin`, is covered at the end.

## How a project made with `@vendure/create` sends email

- `src/vendure-config.ts` declares `CloudEmailPlugin.init({ emails, defaultFrom,
  globalTemplateVars })` in the `store` extension. It does not declare
  `EmailPlugin`, `transport`, `devMode`, `route` or `outputPath`: Vendure Cloud
  refuses them, and the Cloud runtime supplies them.
- `src/email/index.ts` exports `emails`, the list of emails the server sends.
  `src/email/order-confirmation/` is the project's own copy of the order
  confirmation, a `definition.ts` and a `template.tsx`.
- `vendure dev` keeps every email in a local mailbox at
  `http://localhost:3000/mailbox` and sends nothing. When deployed, Vendure
  Cloud sends the email.

## Symptoms

- Order confirmation, verification or password reset emails do not arrive.
- The local mailbox, or System > Emails in the Dashboard, shows no email.
- Links in emails point to the wrong URL.
- A template error, or a preview that does not render.
- The server refuses to start with a message about `EmailPlugin`.

## Checks

1. **Start-up refusal.** "EmailPlugin ... is supplied by Vendure Cloud" means
   the config declares `EmailPlugin` directly. Use `CloudEmailPlugin.init`
   with `emails`, `defaultFrom` and `globalTemplateVars`, and optionally
   `templateLoader` and `orderHistory`.
   "The email options set options the platform supplies" means it sets
   `transport`, `emailSender`, `devMode`, `outputPath` or `route`. Remove them.
2. **Emails listed.** Run `vendure email list`. An email that is missing is
   not in `emails` in `src/email/index.ts`.
3. **Worker.** The plugin sends emails through the job queue. When the worker
   does not run, no email is sent. Do the worker checks in `startup.md`.
4. **Render.** `vendure email check` renders every email and fails on a
   template that throws. The failing stage is in the message: `sample` (no
   data to preview: place, ship or refund an order, or pass `--arg
   order=CODE`), `filter`, `data`, `recipient`, `render` or `queue`.
5. **Sent or not.** `vendure email send <type> --to you@example.com` sends
   through the real pipeline. `vendure email outbox --since 5m --wait 15`
   shows what the server has sent. If an action should have sent an email, run
   the action, then the outbox command.
6. **Filter.** An email's `filter` can skip an event. The order confirmation
   is sent only on the transition to `PaymentSettled`, and only when the order
   has a customer.
7. **Text edited in the Dashboard.** Text saved in System > Emails beats the
   default in `template.tsx`. `vendure email render` prints an `Edited:` line
   for it. Use "Use default" in the Dashboard, or edit the text there.
8. **Links.** The links in the account emails come from `globalTemplateVars`
   in `src/vendure-config.ts`. They are built from the `STOREFRONT_URL` and
   `SERVER_URL` environment variables, which default to `http://localhost:3001`
   and `http://localhost:3000`. Set both for a deployed environment.
9. **Both packages.** A project that configures `@vendure/email-plugin` as
   well as `@vendure/email` refuses to start, because every email would be
   sent twice. Keep one.

## Remedies

| Cause                                  | Remedy                                                                        |
| -------------------------------------- | ----------------------------------------------------------------------------- |
| `EmailPlugin` declared in a Cloud app  | Use `CloudEmailPlugin.init({ emails, defaultFrom, globalTemplateVars })`      |
| Worker not running or in-memory queue  | Start the worker with a shared job queue strategy (`cases/startup.md`)        |
| Email missing from the list            | Add it to `emails` in `src/email/index.ts`                                    |
| Template throws                        | Fix `template.tsx`, then run `vendure email check`                            |
| No sample data for a preview           | Place, ship or refund an order, or pass `--arg order=CODE`                    |
| Wrong links in emails                  | Set `STOREFRONT_URL` and `SERVER_URL`, or the URLs in `globalTemplateVars`    |
| A text change in code has no effect    | The text was edited in the Dashboard. Use "Use default" there                 |

Docs: `https://docs.vendure.io/guides/core-concepts/email/`. The agent guide
of the package is `node_modules/@vendure/email/AGENTS.md`.

## Vendure 3, or `@vendure/email-plugin`

The rest of this file is for a project that uses `@vendure/email-plugin`.
The admin password reset email is a default handler since v3.8.0.

### Symptoms (`@vendure/email-plugin`)

- Order confirmation, verification or password reset emails do not arrive.
- No email is sent in development, or the dev mailbox is empty.
- SMTP errors in the log.
- Links in emails point to the wrong URL.
- A template error, or a template is not found.

### Checks (`@vendure/email-plugin`)

1. **Plugin present.** The context inventory lists `@vendure/email-plugin`,
   and the config `plugins` array has `EmailPlugin.init(...)`.
   Doc: `reference/core-plugins/email-plugin`
2. **Worker.** The EmailPlugin sends emails through the job queue (queue
   name `send-email`). When the worker does not run, or the job queue is
   in-memory with a separate worker, no email is sent. Do the worker checks in
   `startup.md`.
   Doc: `developer-guide/worker-job-queue#what-does-vendure-use-the-job-queue-for`
3. **Dev mode or transport.** With `devMode: true`, the plugin writes emails
   as HTML files to `outputPath` and does not send them. The dev mailbox is at
   the `route` path, for example `http://localhost:3000/mailbox`. Without dev
   mode, read the `transport.type`: `smtp`, `ses`, `sendmail`, `file`, `none`
   or `testing`. `none` and `testing` send nothing.
   Doc: `reference/core-plugins/email-plugin#dev-mode`,
   `reference/core-plugins/email-plugin/transport-options`
4. **Handlers.** Check that `handlers` includes `defaultEmailHandlers` or
   the custom handler for the event. A handler's `filter()` can skip an
   event. The order confirmation handler sends only on the transition to
   `PaymentSettled` and only when the order has a customer.
   Doc: `core-concepts/email#emaileventhandlers`
5. **Templates.** Check that the template path or `templateLoader` points to
   a directory that exists in the running app, also in the production build.
   When the plugin was installed by hand, the templates must be copied from
   `node_modules/@vendure/email-plugin/templates`.
   Doc: `reference/core-plugins/email-plugin#email-templates`
6. **Global template variables.** Links in emails come from
   `globalTemplateVars`, for example `verifyEmailAddressUrl` and
   `passwordResetUrl`. In v3.8.0 and later, the admin reset link needs
   `adminPasswordResetUrl`.
   Doc: `core-concepts/email#email-variables`
7. **SMTP.** Ask the user to set `logging: true` and `debug: true` on the
   SMTP transport and the logger level to `Debug`, then to send you the
   output with credentials removed.
   Doc: `reference/core-plugins/email-plugin#troubleshooting-smtp-connections`

### Remedies (`@vendure/email-plugin`)

| Cause                                 | Remedy                                                                      | Reference                                                              |
| ------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Worker not running or in-memory queue | Start the worker with a shared job queue strategy                           | `cases/startup.md`                                                     |
| Dev mode in the wrong environment     | Use `devMode` only in development; set a `transport` for other environments | `reference/core-plugins/email-plugin#dev-mode`                         |
| SMTP connection or auth errors        | Turn on SMTP `logging` and `debug`, then fix host, port or credentials      | `reference/core-plugins/email-plugin#troubleshooting-smtp-connections` |
| Handler missing or filtered           | Add the handler, or change its filter                                       | `reference/core-plugins/email-plugin/email-event-handler`              |
| Templates not found                   | Copy the templates and point the template loader at them                    | `reference/core-plugins/email-plugin#email-templates`                  |
| Wrong links in emails                 | Set the URL variables in `globalTemplateVars`                               | `core-concepts/email#email-variables`                                  |
| Different SMTP settings per channel   | Use a transport function                                                    | `reference/core-plugins/email-plugin#dynamic-smtp-settings`            |

All references are paths under `https://docs.vendure.io/current/core/`.
