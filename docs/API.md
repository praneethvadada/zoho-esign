# API reference

Base URL: `http://localhost:4000/api` (development). All responses are JSON unless noted.

## Conventions

| Topic | Rule |
|---|---|
| Authentication | Session cookie `zs_session` (httpOnly, SameSite=Lax), issued by `POST /auth/otp/verify` or `POST /auth/login`. Sessions are stored and can be ended. |
| CSRF | Every non-GET request must send `X-Requested-With: XMLHttpRequest`. Webhooks are exempt. |
| Errors | `{"error": {"code": "...", "message": "...", "details": [...]}}`. Validation errors (422) list `{path, message}` per field. |
| Access | `admin`: everything. `hr`: all HR work and every document. `employee`: their own records, and their team's if people are assigned to them. The earlier roles `sender` (own documents) and `viewer` (read-only) still work for existing accounts. A document you cannot read returns **404**, not 403. |
| Zoho errors | Failed Zoho calls return **502** with `code: ZOHO_API_ERROR`. Zoho not connected returns **503** with `ZOHO_NOT_CONNECTED`. |

For curl, keep a cookie jar:

```bash
H='-H X-Requested-With:XMLHttpRequest'
curl -c jar -b jar $H -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.com","password":"…"}' http://localhost:4000/api/auth/login
```

---

## Authentication

| Method | Path | Notes |
|---|---|---|
| POST | `/auth/otp/request` | `{email}`. Always answers the same, whether or not the account exists. |
| POST | `/auth/otp/verify` | `{email, code}` → user + permissions. |
| POST | `/auth/login` | `{email, password}` → user + permissions. Rate limited to 10 failures per 15 min. |
| POST | `/auth/logout` | Clears the session cookie. |
| POST | `/auth/logout-all` | Ends every session of this account. |
| GET | `/auth/sessions` | This account's sessions. |
| GET | `/auth/me` | Current user, with `permissions`, `app_name`, features and employee record. |
| GET | `/auth/app` | Public: `{app_name, …}` for the login page, including whether emailed codes are available. |

### User accounts (`users:manage`, administrators)

| Method | Path | Notes |
|---|---|---|
| GET | `/users` | Everyone: `id, name, email, role, is_active, last_login_at, created_at`. Never password hashes. |
| POST | `/users` | `{name, email, role, password}` (password optional, at least 10 characters). 409 if the email is taken. Roles: `admin`, `hr`, `employee`. |
| PATCH | `/users/:id` | Any of `{name, role, is_active, password}`. An administrator cannot change their own role or switch themselves off (409). Switching an account off ends its access on its next request. |
| GET | `/users/directory` | `documents:create`: `[{name, email}]` of active people, for picking recipients. |

## Zoho Sign connection

| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/zoho-sign/connect` | admin | Redirects to Zoho's consent screen. `?format=json` returns `{url}` instead. Sets a short-lived state cookie. |
| GET | `/zoho-sign/callback` | admin | Zoho redirects here. The code is exchanged, the refresh token is encrypted and stored, and the browser is redirected to `/settings/zoho?connected=1` or `?error=<reason>`. |
| GET | `/zoho-sign/connection-status` | any | `{configured, connected, source, environment, is_test_mode, data_center, connection_status}`. Admins also get the API URL, webhook info and sync settings. `?verify=true` (admin) refreshes a token and makes one test call. |
| POST | `/zoho-sign/disconnect` | admin | Revokes the refresh token at Zoho and disconnects. |

## Documents

### `POST /documents/upload`

Multipart form fields:

| Field | Description |
|---|---|
| `files` | 1–10 files (PDF, DOC, DOCX), each up to `MAX_UPLOAD_MB`. Repeat the field for multiple files. |
| `metadata` | Optional JSON array, one object per file: `[{document_name, description, category}]`. |
| `document_name`, `description`, `category` | Optional fallback values for a single file. |

Each file becomes its own draft. The content is verified by magic bytes, and encrypted PDFs are rejected.

```bash
curl -b jar $H -F files=@contract.pdf -F document_name='Service agreement' -F category=Contracts \
  http://localhost:4000/api/documents/upload
```

→ `201 {"data": [ {document…} ]}`

### `GET /documents`

| Query | Values |
|---|---|
| `search` | Matches name, description, ID, recipient name or email. |
| `status` | `draft`, `sending`, `awaiting_signature`, `partially_signed`, `completed`, `declined`, `expired`, `recalled`, `failed`, or `sent` (everything that has left draft). |
| `category`, `environment` | Exact match (`environment` is `sandbox` or `production`). |
| `sort` | `id`, `document_name`, `created_at`, `updated_at`, `document_status`, `signer_count`. |
| `order` | `asc` or `desc`. |
| `page`, `pageSize` | `pageSize` is 1–100. |

→ `{"data": [{id, document_name, category, document_status, zoho_environment, signer_count, signed_count, has_signed_file, has_certificate, created_at, updated_at, …}], "pagination": {page, pageSize, total, totalPages}}`

### Other document endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/documents/stats` | Dashboard counts: `total`, `draft`, `sent_for_signature`, `awaiting_signature`, `partially_signed`, `completed`, `declined`, `expired`, `recalled`, `failed`. Scoped to what the user can see. |
| GET | `/documents/categories` | Distinct categories. |
| GET | `/documents/:id` | Document, `signers[]`, `fields[]` and `capabilities` (which actions this user may take now). |
| PUT | `/documents/:id` | `{document_name?, description?, category?}`. The name can only change before sending. |
| DELETE | `/documents/:id` | Soft delete, allowed for draft, failed, recalled, declined and expired. Completed documents cannot be deleted. |
| GET | `/documents/:id/activity` | Audit trail, newest first. |

### `PUT /documents/:id/signers` (drafts only)

```json
{
  "is_sequential": true,
  "signers": [
    { "recipient_name": "Priya Client", "recipient_email": "priya@client.example", "designation": "Director",
      "signing_order": 1, "action_type": "SIGN", "verification_type": "EMAIL" },
    { "recipient_name": "Rahul", "recipient_email": "rahul@acme.example", "recipient_country_code": "+91",
      "recipient_phone": "9876543210", "signing_order": 2, "action_type": "APPROVER", "verification_type": "SMS" },
    { "recipient_name": "Archive", "recipient_email": "archive@acme.example", "signing_order": 3,
      "action_type": "VIEW", "verification_type": "NONE" }
  ]
}
```

| Field | Rules |
|---|---|
| `action_type` | `SIGN`, `APPROVER` or `VIEW`. At least one recipient must sign or approve. |
| `verification_type` | `EMAIL`, `SMS` (needs a phone and country code), `OFFLINE` (needs `verification_code`, 4–32 chars, stored encrypted and never returned), or `NONE`. |
| `signing_method` | `STANDARD` or `AADHAAR`; if omitted, `AADHAAR` when `ZOHO_SIGN_AADHAAR_DEFAULT=true`, otherwise `STANDARD`. `AADHAAR` which makes the signer use Aadhaar eSign. Only for `action_type: "SIGN"`. It is sent to Zoho as `allowed_cloud_provider_ids: [25]`. Sending is refused unless the connected Zoho account is in the India data centre. With `ZOHO_SIGN_REQUIRE_AADHAAR=true`, every signer is stored as `AADHAAR` whatever is sent. |
| `signing_order` | Renumbered 1..n for sequential signing. Every recipient gets 1 for parallel. |
| `id` | Send an existing signer's `id` to update it and keep its fields. Signers that are left out are deleted along with their fields. |

### `PUT /documents/:id/fields` (drafts only)

```json
{
  "pages": [{ "width": 612, "height": 792 }],
  "fields": [
    { "signer_id": 12, "field_type": "SIGNATURE", "required": true,
      "field_position": { "page": 0, "x": 72, "y": 650, "width": 150, "height": 40 } }
  ]
}
```

| Field | Rules |
|---|---|
| `field_type` | `SIGNATURE`, `INITIALS`, `FULL_NAME`, `EMAIL`, `DATE` (signing date), `TEXT` (optional `default_value`) or `CHECKBOX`. |
| `field_position` | PDF points from the page's **top-left** corner. `page` is 0-based. |
| `pages` | Page sizes measured by the editor. Used to reject fields that fall off the page. |

## Signing

### `POST /documents/:id/send-for-signature`

```json
{
  "email_subject": "Please sign: Service agreement",
  "email_message": "Hi, please review and sign.",
  "expiration_date": "2027-01-15",
  "email_reminders": true,
  "reminder_period": 3,
  "is_sequential": true
}
```

The server validates the stored file (SHA-256), the recipients and the field assignments. Every signer needs a Signature field, every approver at least one field, and view-only recipients cannot have fields.

It then locks the document (`draft|failed → sending`), creates the Zoho request, submits it with fields, and returns the updated document.

| Response | Meaning |
|---|---|
| 200 | Sent. `document_status` is `awaiting_signature`. |
| 409 | Already sent or being sent (duplicate-submission protection). |
| 422 | Not ready to send. `details` lists every problem. |
| 502 | Zoho rejected the request. The document becomes `failed` and keeps `last_error`. Sending again discards the stale Zoho draft first. |

### Status, reminders and recall

| Method | Path | Notes |
|---|---|---|
| GET | `/documents/:id/signing-status` | Local status plus signers. `?refresh=true` fetches the latest from Zoho (throttled per document by `ZOHO_SIGN_MANUAL_REFRESH_MIN_SECONDS`). |
| POST | `/documents/:id/remind` | Zoho re-emails pending recipients. For signers on this website, the app re-emails their personal link instead. One reminder per `ZOHO_SIGN_REMIND_COOLDOWN_MINUTES` (429 otherwise). |
| POST | `/documents/:id/recall` | `{reason?}`. Cancels signing at Zoho. Only for `awaiting_signature` and `partially_signed`. |

### Signing on this website (`ZOHO_SIGN_EMBEDDED_SIGNING=true`)

When a document is sent, every `SIGN` recipient is created at Zoho with `is_embedded: true`, so Zoho sends them no email. Each one gets a personal link, `<FRONTEND_URL>/sign#<token>`, emailed from `MAIL_FROM_EMAIL` when it is their turn (immediately for parallel signing), with reminders every `reminder_period` days. The request also sets `redirect_pages`, which sends signers back to `/sign/complete?result=signed|completed|declined|later`. Documents record `signing_mode` (`email` or `embedded`), and signers record `is_embedded`, `invited_at`, `last_invited_at`, `invite_count` and `link_opened_at`. The token is never returned by the API except through the audited "copy link" endpoint below.

Sender endpoints (session cookie, `send` permission on the document):

| Method | Path | Notes |
|---|---|---|
| POST | `/documents/:id/signers/:signerId/resend-link` | Emails the link again. 409 if it isn't that signer's turn, or they've already signed. |
| POST | `/documents/:id/signers/:signerId/signing-link` | Returns `{url}` so the link can be shared another way. Recorded as `signing_link_copied`. |

Public endpoints for signers (no account; the token goes in the JSON body so it stays out of URLs and logs; rate-limited per IP):

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/public/signing/lookup` | `{token, refresh?}` | `{app_name, document_name, sender_name, recipient_name, signing_method: aadhaar\|electronic, expires_at, state}`. `state` is one of `ready`, `waiting` (not their turn), `signed`, `completed`, `declined`, `expired`, `recalled` or `unavailable`. `refresh: true` pulls the latest status from Zoho first, at most once every 10 s per document. Unknown tokens return 404. |
| POST | `/public/signing/session` | `{token}` | `{sign_url}`: a one-time Zoho signing URL, valid for 2 minutes, from `POST /requests/{id}/actions/{action_id}/embedtoken` with `host` set to the `FRONTEND_URL` origin. 409 `NOT_READY` unless `state` is `ready`. 502 `SIGNING_UNAVAILABLE` if Zoho refuses, also recorded as `signing_session_failed`. |

Signing inside your account (any signed-in user; recipients are matched on the account's email; any other id returns 404):

| Method | Path | Notes |
|---|---|---|
| GET | `/me/signing` | `{data: [...], pending, app_name}`. Each item: `signer_id, document_id, document_name, sender_name, action_type, signing_method, state, sent_at, expires_at, completed_at, signed_at, can_download_signed`. `state` is as above, plus `by_email` for a recipient who acts through Zoho's own email (approvers, viewers, documents not signed on this website). Drafts and failed sends are not listed. |
| POST | `/me/signing/:signerId/session` | `{sign_url}`, as `/public/signing/session`. Recorded as `signing_session_started` by that user, with `via: account`. |
| POST | `/me/signing/:signerId/refresh` | Pulls the latest status (at most once every 10 s per document) and returns the item. Call it after signing. |
| GET | `/me/signing/:signerId/signed` | The signed PDF, for any recipient of a completed document. Audited like other downloads. |

When it is the turn of a signer who has an active account, they get an in-app notification of type `signature_requested` and, if SMTP is set, an email whose button opens `/my-documents?open=<signerId>` (login required) instead of the personal link. With no SMTP, sending is refused only if a signer has no account.

```bash
curl -s -X POST https://sign.example.com/api/public/signing/lookup \
  -H 'Content-Type: application/json' -H 'X-Requested-With: XMLHttpRequest' \
  -d '{"token":"<43-character token from the email link>"}'
```

## Downloads

| Method | Path | Notes |
|---|---|---|
| GET | `/documents/:id/original` | The uploaded file, unchanged. |
| GET | `/documents/:id/signed` | The signed PDF from Zoho, available once completed. |
| GET | `/documents/:id/certificate` | Zoho's completion certificate. |

`?disposition=inline` serves PDFs inline for preview. Every download re-verifies the file's SHA-256 and writes an audit entry. Files are sent with `Cache-Control: private, no-store`.

## Notifications

| Method | Path | Notes |
|---|---|---|
| GET | `/notifications?unread=true&limit=30` | `{data, unreadCount}`. |
| POST | `/notifications/:id/read` | |
| POST | `/notifications/read-all` | |

Notification types: `document_sent`, `signing_pending`, `recipient_signed`, `document_completed`, `document_declined`, `document_expired`, `document_recalled`, `send_failed`. They are also emailed to the document owner when SMTP is configured.

## Webhooks

### `POST /webhooks/zoho-sign`

Called by Zoho Sign. No session is used. The request is authenticated by `X-ZS-WEBHOOK-SIGNATURE` = base64(HMAC-SHA256(secret, raw body)).

| Response | Meaning |
|---|---|
| 200 `{"status":"received"}` | Stored. Processed asynchronously. |
| 200 `{"status":"duplicate"}` | The identical body was already received. |
| 401 | Bad or missing signature, or a stale `X-ZS-WEBHOOK-TIMESTAMP` when `ZOHO_SIGN_WEBHOOK_MAX_AGE_SECONDS > 0`. |
| 503 | No secret is configured. Webhooks are always rejected in that case unless `ZOHO_SIGN_WEBHOOK_ALLOW_UNSIGNED=true` outside production. |

Test locally:

```bash
BODY='{"requests":{"request_id":"<zoho request id>"},"notifications":{"operation_type":"RequestCompleted"}}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$ZOHO_SIGN_WEBHOOK_SECRET" -binary | base64)
curl -X POST http://localhost:4000/api/webhooks/zoho-sign -H 'Content-Type: application/json' \
  -H "X-ZS-WEBHOOK-SIGNATURE: $SIG" --data "$BODY"
```

## Health

`GET /health` → `{"status":"ok","environment":"sandbox"}`

## HR (`/api/hr`)

All paths below start with `/api/hr`. Successful answers are `{"data": …}`. Dates are `YYYY-MM-DD`, months `YYYY-MM`.

- **Who** says who may call it: *self* (an employee, own records), *team* (a manager or Team Lead, assigned people only), *HR* (HR and administrators), *admin*.
- When a feature is switched off, its endpoints are refused for everyone it no longer covers.

### People

| Method and path | Who | Notes |
|---|---|---|
| `GET /employees?search&status&category_id&department_id&supervisor_id&page&pageSize` | HR, team | Managers get their team, without private details. |
| `POST /employees` | HR | Creates the record. `activate: true` also sends the invitation. |
| `GET /employees/options` | HR | Names for pickers. |
| `GET /employees/export`, `?template=1` | HR | Excel export, or the empty import sheet. |
| `POST /employees/import` | HR | Excel file. Reports problems by row. |
| `GET`, `PUT /employees/me` | self | Own profile, contacts, education, skills, bank and PAN. |
| `GET`, `PUT /employees/:id` | HR (GET: team) | Changes go to the employment history and the audit log. |
| `POST /employees/:id/activate` | HR | Activates the account and sends the invitation. |
| `POST /employees/:id/compensation` | HR | A new pay record from a date. Earlier records are kept. |
| `POST /employees/:id/shift`, `/confirm-probation`, `/tasks`, `/complete-onboarding` | HR | |
| `PUT /employees/:id/tasks/:taskId` | HR | Onboarding checklist. |
| `GET /employees/onboarding/open` | HR | Everyone still onboarding. |
| `GET`, `POST /extensions`, `POST /extensions/:id/cancel` | HR | New terms apply when the agreement is finished and the date has come. |

### Time

| Method and path | Who | Notes |
|---|---|---|
| `GET /attendance/me?month` | self | |
| `POST /attendance/me/check-in`, `/check-out` | self | Needs *Employee attendance login*. |
| `POST /attendance/me-corrections` | self | `{work_date, requested_status, reason}` |
| `GET /attendance/day?date`, `/month?month` | HR, team | |
| `POST /attendance/mark` | HR, team | `{date, entries: [{employee_id, status, remarks}], reason}`. A locked month accepts only HR, with a reason. |
| `GET /attendance/corrections`, `POST /attendance/corrections/:id` | HR, team | |
| `POST /attendance/locks` | HR | Locks or unlocks a month. |
| `GET /timesheets/me?month`, `PUT /timesheets/me` | self | `{work_date, entries, submit}` |
| `GET /timesheets/team?month`, `GET /timesheets/:id`, `POST /timesheets/:id/review` | HR, team | `decision`: `approved`, `rejected`, `correction`. |
| `POST /timesheets/finalise` | HR | `outcome`: `accepted`, `excused`, `unpaid`. |
| `GET /leave?employee_id&year`, `GET /leave/calendar?from&to` | self, team, HR | |
| `POST /leave`, `POST /leave/:id/cancel` | self, HR | |
| `PUT /leave/balance` | HR | Adjusts a balance, with a reason. |

### Pay

| Method and path | Who | Notes |
|---|---|---|
| `GET /payroll/me`, `GET /payroll/me/:id/payslip` | self | Finalised months only. |
| `GET /payroll`, `GET /payroll/:month` | HR | |
| `POST /payroll/:month/calculate` | HR | Repeatable until finalised. |
| `POST /payroll/:month/finalise` | HR | `{accept_exceptions, reason}`. 409 while there are unresolved exceptions. |
| `POST /payroll/adjustments`, `DELETE /payroll/adjustments/:id` | HR | Negative amounts are deductions. |
| `POST /payroll/entries/:id/pay`, `GET /payroll/entries/:id/payslip` | HR | Records a payment; moves no money. |
| `GET /expenses?scope=me\|team\|all`, `POST /expenses`, `POST /expenses/:id/cancel` | self, team, HR | |
| `POST /expenses/:id/pay` | HR | For claims paid outside payroll. |

### Documents

| Method and path | Who | Notes |
|---|---|---|
| `GET /documents/mine`, `GET /documents/mine/:id/pdf` | self | Finished documents only. |
| `GET`, `POST /documents`; `GET`, `PUT /documents/:id`; `GET /documents/:id/pdf` | HR | Text can change only before it is sent. |
| `POST /documents/:id/approve` | HR | |
| `POST /documents/:id/send` | HR | Sends through Zoho Sign. `{prepare_only: true}` stops at field placement. |
| `POST /documents/:id/finalise` | HR | Issues it, or stores a copy signed on paper. |
| `POST /documents/:id/email`, `/revise`, `/void` | HR | `revise` makes a new version. Signed files are never replaced. |
| `GET /documents/:id/versions/:versionId/pdf` | HR | |
| `GET /documents/library` | HR | Types, templates, clauses, conditions and placeholders. |
| `POST /documents/library/:kind`, `PUT …/:id`, `GET …/:id/versions` | HR | `kind`: `types`, `templates`, `clauses`. |
| `POST /documents/library-tools/import-docx`, `/preview` | HR | |

### Everything else

| Method and path | Who | Notes |
|---|---|---|
| `GET /exits/mine`, `POST /exits/resign` | self | |
| `GET`, `POST /exits`; `GET`, `PUT /exits/:id`; `POST /exits/:id/cancel`, `/settlement`, `/complete`; `PUT /exits/:id/clearances/:item` | HR | Certificates are created only when chosen. |
| `GET /approvals`, `POST /approvals/:id/decide` | the approver | `{approve, note}` |
| `GET /performance?scope&employee_id`, `/goals`, `/reviews`, `/feedback` | self, team, HR | Self-assessment, then the manager's review. |
| `GET /training/mine`, `POST /training/mine/:id/complete` | self | |
| `GET`, `POST /training`, `PUT /training/:id`, `POST /training/:id/assign` | HR | |
| `GET /assets/mine`, `POST /assets/mine/:id/acknowledge` | self | |
| `GET`, `POST /assets`; `GET`, `PUT /assets/:id`; `POST /assets/:id/assign`, `/return`, `/maintenance` | HR | |
| `GET /reports`, `GET /reports/:key?month\|from&to&department_id&format` | HR | `format`: `json`, `xlsx`, `csv`, `pdf`. |
| `GET /dashboard/me`, `/team`, `/hr` | self, team, HR | |
| `GET /masters`, `POST /masters/:kind`, `PUT /masters/:kind/:id` | HR | Entries are archived, not deleted. |
| `POST /files`, `GET /files/:id` | the owner, their manager for work files, HR | Private uploads. |
| `GET`, `PUT /settings/:key` | HR (`company`: admin) | `company`, `approvals`, `reminders`. |
| `GET /features`, `PUT /features/:key` | HR | `{enabled, category_ids, employee_overrides}` |
| `GET /email-templates`, `PUT /email-templates/:id`, `GET /email-logs` | HR | Status `accepted` means the mail server took it, not that it was delivered. |
| `GET /smtp`, `POST /smtp/test` | admin | The password is never returned. |
| `GET /audit` | admin | Read-only. |
| `GET`, `POST /announcements` | everyone; HR posts | |
| `GET`, `POST /helpdesk` | self, HR | |
