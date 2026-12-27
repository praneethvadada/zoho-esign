# Zoho Sign Integration: Implementation Plan

## 1. What was found during inspection

| Item | Finding | Consequence |
|---|---|---|
| Project folder | Empty. No existing application, schema or auth system. | Build a standalone app. Keep the Zoho Sign module self-contained so it can be lifted into a host app later. |
| Toolchain | Node 26, npm 11, MySQL 26.7 (Homebrew), Docker 29 with `mysql:8.4` image | Node/Express backend with ESM, MySQL 8 schema, Docker for a disposable dev/test DB on port 3307. |
| Auth system | None | A minimal JWT-cookie auth with roles is added behind `middleware/auth.middleware.js` (`authenticate`, `authorize(permission)`). It is the only seam to replace if a host app's auth is adopted. |
| Notifications | None | `notifications` table + in-app bell + optional SMTP email through one `notification.service.js`. |

## 2. Zoho Sign API facts used (from the official docs, Dec 2026)

| Topic | Fact | Source |
|---|---|---|
| Base URL | `https://sign.zoho.<dc>/api/v1/`, header `Authorization: Zoho-oauthtoken <token>` | api-endpoint.html, quick-start |
| Data centres | com, eu, in, com.au, jp, ca (zohocloud.ca), sa, uk, sg, ae. Token requests must go to the matching `accounts` domain | api-endpoint.html |
| OAuth | `POST https://accounts.zoho.<dc>/oauth/v2/token`, `grant_type=refresh_token` with client id/secret/redirect_uri. Access tokens last about 1 hour. Refresh tokens last until revoked | quick-start |
| Scopes | `ZohoSign.documents.CREATE/READ/UPDATE` (reference) and `ZohoSign.documents.ALL` (quick-start). Configurable | oauth.html |
| Create | `POST /requests`, multipart: `data` = `{"requests":{...}}` and one or more `file` parts. Returns `request_id`, `document_ids[]`, `actions[].action_id`, status `draft` | create-document.html |
| Actions | `action_type` SIGN, VIEW, APPROVER, INPERSONSIGN. `verify_recipient`, `verification_type` EMAIL, SMS or OFFLINE (`verification_code`) | create-document.html |
| Fields | Grouped object (`image_fields`, `text_fields`, `date_fields`, `check_boxes`, …). `field_type_name` is one of Signature, Initial, Name, Email, Date, CustomDate, Textfield, Checkbox, …. Properties: `x_coord`, `y_coord`, `abs_width`, `abs_height`, `page_no` (0-based in every example), `is_mandatory` | update-document.html, send-document-for-signature.html |
| Rule | "Every action except VIEW must have at least one field" | use-cases |
| Submit | `POST /requests/{id}/submit` with form field `data` (actions with fields) | send-document-for-signature.html |
| Details | `GET /requests/{id}`: `request_status`, `expire_by` (epoch ms), `actions[].action_status` | get-details-of-a-particular-document.html |
| Status values | List filter: all, completed, scheduled, inprogress, correction, rejected, expired, recalled, draft. Basic concepts also mentions "declined". Action: UNOPENED, VIEWED, SIGNED (plus NOACTION in create response) | get-document-list.html, basic-concepts.md |
| Remind / Recall | `POST /requests/{id}/remind`, `POST /requests/{id}/recall` | remind-recipient.html, recall-document.html |
| Delete | `PUT /requests/{id}/delete` (moves to trash; `recall_inprogress`, `reason`) | delete-document.html |
| Downloads | `GET /requests/{id}/pdf` (PDF, or ZIP for multiple files; `with_coc`, `merge`), `GET /requests/{id}/completioncertificate` | download-pdf.html, download-completion-certificate.html |
| Webhooks | Registered in the UI (Settings › Developer Settings › Webhooks, max 2 per account, 5 in sandbox). Payload `{requests:{...}, notifications:{operation_type, action_id, performed_by_email, performed_at, reason, ...}}`. Signature: `X-ZS-WEBHOOK-SIGNATURE` = base64(HMAC-SHA256(key=secret, msg=raw body)) | help.zoho.com webhook articles |
| Sandbox | Separate domain `signsandbox.zoho.<dc>`, Enterprise plan, enabled on request, watermark on documents, no credits used, 200 docs/month, 100 stored | help.zoho.com sandbox article |
| Credits | Production: 5 credits per envelope submitted via API | quick-start |

### Where the docs are ambiguous, and how the code handles it

| Ambiguity | Handling |
|---|---|
| Fields as a grouped object (reference pages) vs. a flat array (some samples) | Grouped by default. `ZOHO_SIGN_FIELDS_FORMAT=flat` switches without code changes. |
| Coordinate unit and origin are never stated | Stored and sent as PDF points from the page's top-left corner, rounded to integers. Isolated in `zohoSign.constants.js#toZohoField`. **Verify in sandbox.** |
| No complete `request_status` enum. "declined" vs "rejected" | Both map to `declined`. Unknown values are logged and leave the status unchanged. |
| No documented APPROVED or DECLINED `action_status` | Handled defensively, since webhooks report `RequestRejected`. |
| Webhook HMAC text says `payload+secret`, but the sample code uses the secret as the HMAC key | Follow the sample code. Optional timestamp header gives a freshness check. |
| Email subject has no documented parameter | Mapped to `request_name`, which Zoho uses in its email subject. The message goes into `notes`. |
| Rate limits not documented | Retries with backoff only on 429/5xx/network errors, and only for idempotent calls. Create and submit are never retried blindly. |

## 3. Architecture

```
backend/
  app.js / server.js              Express app factory and process entry
  config/                         env parsing, Zoho DC table, role→permission map
  db/                             mysql2 pool, transactions, migrations, seed and user CLI
  middleware/                     auth, upload (multer + magic-byte checks), errors, validation
  models/                         Document, DocumentSigner, DocumentSignatureField,
                                  DocumentActivity, ZohoSignConnection, User, Notification, WebhookEvent
  modules/
    auth/                         login, logout, me
    documents/                    upload, list, stats, CRUD, signers, fields, downloads
    notifications/                in-app notifications API + email fan-out
    zoho-sign/
      zohoSign.config (in config/), zohoSign.auth.js (OAuth + token cache),
      zohoSign.client.js (HTTP, retries, error normalisation),
      zohoSign.service.js (create/submit/details/remind/recall/download),
      zohoSign.sync.js (status reconciliation, completion handling, scheduler),
      zohoSign.webhook.js, zohoSign.validation.js, zohoSign.constants.js,
      zohoSign.controller.js, zohoSign.routes.js
  services/                       storage (local, swappable), crypto (AES-256-GCM, scrypt), email
  tests/                          node:test unit tests + integration tests against a mock Zoho server
frontend/                         React + Vite + pdf.js
docs/                             this plan, API reference, testing guide
```

### Key flows

1. **Send for signature**: validate → atomically move `draft|failed → sending` (prevents duplicate submissions) → create the Zoho request with the file and actions → persist `request_id` and `action_id`s immediately → submit with fields → `awaiting_signature`. On failure the status becomes `failed` with the Zoho error. A retry deletes the stale Zoho draft first.
2. **Status sync**: the webhook is verified by HMAC, deduplicated by body hash, stored, acknowledged with 200, then processed. It records signer-level events (who, when, decline reason) and triggers a debounced `GET /requests/{id}` for the authoritative status. A scheduler (default every 5 minutes, MySQL `GET_LOCK` so only one instance runs) syncs only in-flight documents whose `next_sync_at` is due, with exponential backoff on errors. Webhook activity pushes `next_sync_at` out, so polling drops when webhooks are healthy.
3. **Completion**: on the `completed` transition, the signed PDF and certificate are downloaded once (lock and idempotent check), written read-only under new paths, and stored with SHA-256 hashes. The hash is checked again on every download. Originals are never touched.

### Status model

`draft → sending → awaiting_signature → partially_signed → completed`, with terminal side exits `declined`, `expired` and `recalled`, plus `failed` (send error, retryable). Terminal states never regress, which guards against out-of-order webhooks.

The dashboard's "Sent for signature" card counts every document that has left draft.

### Roles

This is the original signing-only model. `sender` and `viewer` are no longer given out; see [section 6](#6-trivon-people) for the current roles.

| Permission | admin | sender | viewer |
|---|---|---|---|
| Manage Zoho connection | ✔ | | |
| Upload / edit / send / remind / recall | all docs | own docs | |
| View and download | all docs | own docs | all docs (read-only) |

## 4. Security measures

- Zoho calls happen only on the backend. Tokens never reach the browser. The access token is cached in memory only.
- The refresh token is AES-256-GCM encrypted at rest. The key comes from `ENCRYPTION_KEY`. OFFLINE verification codes are also encrypted.
- The OAuth `state` is checked against an httpOnly cookie. The `accounts-server` callback parameter is checked against an allowlist of Zoho domains before the client secret is sent there.
- Uploads: extension, MIME type and magic bytes are checked. Encrypted PDFs are rejected. There are size and count limits. Files are stored under random names outside any web root and written read-only.
- RBAC and ownership checks run on every document route, including downloads.
- Session cookie is httpOnly and SameSite=Lax. A custom-header CSRF check runs on mutating requests. Login is rate limited. Security headers come from helmet.
- Every document action is written to `document_activity_logs` with actor, IP and metadata.
- Completed documents cannot be edited or deleted. Signed files are write-once, and their hashes are verified on download.

## 5. Testing approach

- Automated: unit tests (crypto, HMAC, status mapping, field mapping, validation, file sniffing). Integration tests run the real app against MySQL (Docker) and a mock Zoho server that covers OAuth refresh, create, submit, details, remind, recall, PDF and certificate download, 401 token refresh and 503 retries.
- Manual: a sandbox checklist (`docs/TESTING.md`) covering every scenario in the brief, including the items that only a real Zoho account can confirm (coordinate units, webhook signature format).

## 6. TRIVON PEOPLE

The HR platform is built around the signing engine above, which it reuses unchanged in behaviour. An HR document becomes an ordinary signing document when it is sent, so sending, syncing, reminders and signed copies all go through the same code.

```mermaid
flowchart LR
  B[Browser: React] -->|/api| A[Express]
  A --> H[modules/hr]
  A --> D[modules/documents and zoho-sign]
  H -->|send for signature| D
  D <-->|API and webhooks| Z[Zoho Sign]
  H --> E[Email service] --> G[Google Workspace SMTP]
  H & D --> M[(MySQL)]
  H & D --> F[(Private files)]
  J[Jobs every 5 min] --> H
```

### Main records

```mermaid
erDiagram
  users ||--o| employees : "signs in as"
  employees ||--o{ employment_records : "history"
  employees ||--o{ compensation_records : "pay by date"
  employees ||--o{ attendance_records : ""
  employees ||--o{ timesheets : ""
  employees ||--o{ leave_requests : ""
  employees ||--o{ generated_documents : ""
  document_templates ||--o{ generated_documents : ""
  generated_documents |o--o| documents : "sent for signature as"
  payroll_runs ||--o{ payroll_entries : ""
  employees ||--o{ payroll_entries : ""
  employees ||--o{ employee_exits : ""
```

The full schema is in `db/migrations/007_people_platform.js`.

### Decisions

| Topic | Decision | Why |
|---|---|---|
| Database access | Plain SQL through `mysql2`, not Prisma | The existing application already works this way. |
| Background work | A scheduler guarded by a MySQL lock, not Redis and BullMQ | One small server, no extra service to run. Reminders are recorded, so they are not repeated. |
| Files | Private local storage behind `storage.service.js`, not S3 | Same as the signing engine. That file is the place to add S3. |
| Logging | `pino`, not Winston | Already in use. |
| Features | One switch per feature, read by the menu, the pages and the API | No separate show or hide setting that could disagree. |
| Managers | Employees with assigned people, not a role | Access follows the assignment and ends with it. |
| Missing timesheet | A flag. Only HR decides its effect on pay | It never becomes an absence by itself. |
| Finalised payroll | Fixed. Differences are adjustments in a later month | Payslips already issued stay true. |
| Statutory deductions | Entered by HR per person | Rules change and need an accountant. |
