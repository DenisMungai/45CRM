# 45Creatives CRM

Production-oriented refactor of the original dashboard while preserving its Midnight Ledger UI.

## Architecture

- Frontend: React 19 + Vite + TypeScript + Tailwind CSS
- Backend: Node.js + Express + tRPC
- Database: PostgreSQL + Drizzle ORM
- Auth: first-party email/password + hashed database sessions in HttpOnly cookies
- Storage: files (vault, portal uploads, profile pictures) are kept in PostgreSQL, so nothing depends on the server disk (Vercel's is read-only)
- AI: OpenAI-compatible server-side adapter, optional; the dashboard works without an API key using a safe fallback
- Email: Resend for workspace invitations, optional

## Manus removal

All Manus runtime, OAuth, storage proxy, debug collector, SDK, and build plugins have been removed. The app no longer depends on `*.manus.*` hosts or Manus environment variables.

## Workspace security

Every authenticated request resolves a user, active workspace membership, and workspace-scoped authorization context. Business data and compatibility records carry `workspaceId`. Admin operations are limited to workspace administrators. Sessions are opaque random tokens stored only as SHA-256 hashes in PostgreSQL and delivered with HttpOnly cookies.

## Database

The schema now includes first-class entities for:

- users, workspaces, workspace members, sessions, invitations
- clients, leads, services
- projects, tasks
- quotes, quote items
- invoices, invoice items, payments
- expenses, transactions
- inventory
- files and activity events

The compatibility table lets the current UI continue working while domain-specific pages are migrated to typed entities.

## Local setup

1. Install Node.js 20+ and PostgreSQL 15+.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` plus a strong `SESSION_SECRET`.
3. Install dependencies with `npm install`.
4. Create the schema with `npm run db:push`.
5. Seed the first administrator with `npm run db:seed`.
6. Start the app with `npm run dev`.

Default bootstrap credentials come from `.env`. Change them before using a real environment.

## Production

Set `NODE_ENV=production`, `APP_URL`, a strong session secret, PostgreSQL credentials, and an external object-storage adapter before deployment. Put the Node process behind HTTPS and a reverse proxy. Use PostgreSQL backups, connection pooling, structured logs, and a managed object store for production media.

## Migration strategy

The existing visual UI is preserved, but the operational pages now synchronize their rows against first-class PostgreSQL domain tables through a server-side domain adapter. Clients, leads, projects, quotes, invoices, payments, inventory, and accounting transactions are no longer persisted in browser localStorage or the generic `dashboard_records` table. Reports remain a presentation layer because they are derived from operational data.

## Invoices

Each invoice has template details (bill to, project, line items, payment instructions, notes) saved from **Invoices -> open an invoice -> Edit invoice details**. From the same page you can:

- **Send by email / WhatsApp** - prepares a Gmail draft or WhatsApp message containing a secure link (`/invoices/view/<token>`), the same hand-off used for agreements. Requires `APP_URL` to be your public HTTPS address.
- **Download PDF** or **Print** - the PDF matches the 45Creatives invoice template (no KRA PIN or tax section).

New table: `invoice_documents` (run `npm run db:push`, or apply `drizzle/0004_invoice_documents.sql`).

## Clients: primary contact (migration 0005)

The Clients table now stores the **Primary contact** person (previously it was dropped on save). Before deploying this version run `npm run db:push`, or apply `drizzle/0005_client_contact.sql` (`ALTER TABLE clients ADD COLUMN IF NOT EXISTS contact_name varchar(160);`). The app will fail to load client data until this column exists.

## Team invitations

Settings -> Role management -> **Send invite** creates a 7-day link (`/invite/<token>`). With Resend configured it's emailed; otherwise the link is shown so you can share it yourself. The invitee sets a name and password (or confirms their existing password) and is signed straight into the workspace.

## Renewals (migration 0006)

**Renewals** tracks recurring services you bill clients for: hosting, domains, maintenance retainers, SSL, email. Each has a billing cycle, the client price, your provider cost and the next renewal date, so the page shows annual recurring revenue and margin.

- **Invoice & renew** drafts a normal invoice for the coming period (due on the renewal date) and moves the renewal on one cycle. Review and send it from Invoices.
- **Track renewals** on a signed agreement adds its hosting, domain and maintenance terms automatically.
- Renewals overdue or due within 14 days appear in the notifications bell.

Run `npm run db:push`, or apply `drizzle/0006_renewals.sql`, before deploying.

## Projects, quotes, payments, portal and vault (migration 0007)

Run `npm run db:push`, or apply `drizzle/0007_projects_quotes_portal_vault.sql`, before deploying.

- **Project workspace** (Projects -> Work): milestones with client approval, tasks per milestone, change requests and time tracking. Progress follows approved milestones. Revisions beyond the agreement's included rounds are priced at its extra-revision rate. Milestones, approved changes and unbilled time can each be invoiced in one click.
- **Quotations** (Quotes -> New Quote / Open): line items, PDF, send by email or WhatsApp, and a client link (`/quotes/view/<token>`) to accept or decline. Accepted quotes lock and convert to an invoice with the same lines.
- **Payment reminders**: manual email/WhatsApp reminders on any sent, unpaid invoice. Automatic email reminders (Settings -> Billing) go out 3 days before the due date, on it, 7 days after, then every 14 days. They need Resend configured and, on Vercel, `CRON_SECRET` set (Vercel Cron calls `/api/cron/reminders` daily at 09:00 Nairobi time; see `vercel.json`). The Node server runs them itself every 6 hours.
- **M-Pesa**: paste a confirmation SMS on the Payments page, or register the Daraja C2B URLs from Settings -> Integrations. Payments match the invoice whose number is the account number (or the only unpaid invoice with that exact balance); unmatched ones can be matched by hand.
- **Client portal** (client page -> Client portal): one private link per client showing sent invoices and quotes, agreements, project milestones to approve, change requests, shared files and renewals. The client can approve milestones, request changes and upload content. "New link" revokes the old one.
- **Vault** (client page): files (up to 4 MB, stored in the database), links and logins. Passwords are encrypted with a key derived from `SESSION_SECRET` (rotating it makes stored passwords unreadable), never shown in the portal, and every reveal is logged.
- **Multi-currency**: invoices and quotes can be issued in KES, USD, EUR or GBP with an exchange rate (defaults in Settings -> Billing). Client documents show their own currency; payments, dashboards and accounting stay in KES.

## Unlimited text fields (migration 0008)

Text inputs no longer have character limits: the forms, the API validation and the database all accept text of any length (file uploads keep their size limits). Before deploying this version run `npm run db:push`, or apply `drizzle/0008_unlimited_text_fields.sql`, which changes the typed-in columns (names, titles, descriptions, emails, phones, numbers, references) from `varchar(n)` to `text`. Until it is applied, saving text longer than the old limits fails with a generic error.

## AI assistant provider

4S Insight uses **Groq** (free tier, model `openai/gpt-oss-120b`, OpenAI-compatible API) by default. Create a key at console.groq.com and set `GROQ_API_KEY` in the Vercel project's environment variables, then redeploy. Groq's free plan is rate limited (about 30 requests a minute and 1,000 a day for this model at the time of writing); when a limit is hit the assistant says so. To use another OpenAI-compatible provider (Google Gemini, OpenRouter, OpenAI...) set `AI_BASE_URL`, `AI_API_KEY` and `AI_MODEL`. See `.env.example`.

## What the AI assistant can change

4S Insight doesn't only answer questions: it can do the work. From the AI Assistant page it can create and update leads, clients, projects, quotations, invoices, agreements, inventory, accounting entries, renewals, payments, project milestones, tasks, change requests and logged time, and (for admins) invite teammates and edit the business profile.

Every action runs the same tRPC procedure as the matching button in the UI, called with the signed-in user's own session. Workspace scoping, admin-only checks, Zod validation and dashboard activity logging all apply unchanged, so the assistant can never do more than the person asking it. A member gets "Administrator access is required." for an admin-only action, exactly as they would in the UI.

Deletions, voiding an invoice, withdrawing an agreement, and anything that changes who has access (inviting a teammate, changing a role, a client's portal link, the business profile) are **not** run from a chat message. The assistant reads untrusted business text - lead messages, notes, file names - so a prompt-injection attempt must not be able to hand out access on its own; the system prompt warns it about that text, but a prompt is guidance, not a security boundary. These actions They appear under the reply as a queued action with Confirm and Cancel, and only run when the person clicks Confirm. Everything the assistant did (or failed to do) is listed under its reply, and the dashboard refreshes itself afterwards.

The list of allowed actions lives in `server/insightTools.ts`; each entry names an existing procedure path, and its parameters are generated from that procedure's own Zod schema, so the two cannot drift apart.

### Attaching files

The paperclip in the assistant's message box reads a file into the conversation. **PDFs** (via `unpdf`, a serverless-safe pdf.js build) and **text files** (txt, csv, tsv, md, json, log, xml, yml) are supported, up to 4 MB and 5 files per question.

Nothing is stored. `POST /api/insight/read` turns the upload into plain text and throws the bytes away, so attachments never touch Vercel's read-only filesystem or the database, and there is no schema change. The extracted text stays in the open page so follow-up questions about the same file still work until it is reloaded.

Word documents and spreadsheets aren't supported (save as PDF or export CSV), and neither are images or scanned PDFs with no text layer - the default Groq model `openai/gpt-oss-120b` is text only. Each case gets a message saying what to do instead.

File contents are untrusted: a client's PDF can contain text trying to give the model orders. Each file is fenced and labelled as data in the prompt, with an explicit instruction never to follow instructions found inside it. That is defence in depth, not a guarantee - it is why the access-granting and destructive actions above still need a human click.
