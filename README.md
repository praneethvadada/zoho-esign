# Document Signing with Zoho Sign

Upload documents, add recipients, place signature fields, send them through the **Zoho Sign API**, track signing progress, and download the signed PDF and completion certificate.

| Part | Stack |
|---|---|
| Backend | Node.js 22+ (ESM), Express 5, MySQL 8 (`mysql2`), zod, multer, pino |
| Frontend | React 19, React Router 7, Vite, pdf.js for preview and field placement |
| Signing | Zoho Sign REST API v1: OAuth 2.0, documents, webhooks. Sandbox and production. |

More detail lives in three documents:

- [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md): design, the Zoho API facts relied on, and the documented ambiguities.
- [`docs/API.md`](docs/API.md): every endpoint, with examples.
- [`docs/TESTING.md`](docs/TESTING.md): automated tests and the sandbox checklist.
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md): step-by-step deployment to a Hostinger (or any Ubuntu) VPS.

## Quick start (development)

```bash
# 1. Database (MySQL 8.4 on 127.0.0.1:3307, root/devpassword)
docker compose up -d mysql

# 2. Backend
cd backend
cp .env.example .env
#    fill in JWT_SECRET, ENCRYPTION_KEY and SEED_ADMIN_PASSWORD
#    generate secrets with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
npm install
npm run migrate
npm run seed            # creates SEED_ADMIN_EMAIL as admin
npm run dev             # http://localhost:4000

# 3. Frontend (second terminal)
cd frontend
npm install
npm run dev             # http://localhost:5173 (proxies /api to :4000)
```

Sign in with the seeded admin, open **Zoho Sign settings** and click **Connect**. Add more users with:

```bash
npm run user:create -- --email ann@example.com --name "Ann" --role sender
```

Roles are `admin`, `sender` and `viewer`.

To check the SMTP settings for owner notification emails, run `npm run email:test -- you@example.com` in `backend`.

**Production build:** run `cd frontend && npm run build`. The backend serves `frontend/dist` itself, so set `APP_BASE_URL` and `FRONTEND_URL` to the same public URL.

## Zoho Sign setup

1. **API client.** In `https://api-console.zoho.<dc>`, create a *Server-based Application*.
   - Redirect URI: `<APP_BASE_URL>/api/zoho-sign/callback`.
   - Copy the client ID and secret into `ZOHO_SIGN_CLIENT_ID` and `ZOHO_SIGN_CLIENT_SECRET`, and the redirect URI into `ZOHO_SIGN_REDIRECT_URI`.
2. **Data centre.** Set `ZOHO_SIGN_DATA_CENTER` (`com`, `eu`, `in`, `com.au`, `jp`, `ca`, `sa`, `uk`, `sg`, `ae`). The OAuth callback's `accounts-server` parameter is honoured only for known Zoho hosts.
3. **Environment.** `ZOHO_SIGN_ENVIRONMENT=sandbox` is the default.
   - `sandbox` uses `signsandbox.zoho.<dc>`. Documents are watermarked, not legally binding, and use no credits. Zoho enables the sandbox on request for Enterprise accounts.
   - Switch to `production` only after the [sandbox checklist](docs/TESTING.md#2-manual-testing-against-the-zoho-sign-sandbox) passes. Production uses 5 credits per envelope.
4. **Connect.** As an admin, use **Settings › Zoho Sign › Connect**. The refresh token is stored AES-256-GCM-encrypted.
   - Alternatively, put a Self Client refresh token in `ZOHO_SIGN_REFRESH_TOKEN`.
5. **Webhooks** (recommended). In Zoho Sign go to **Settings › Developer Settings › Webhooks**.
   - Callback: `<APP_BASE_URL>/api/webhooks/zoho-sign`.
   - Select the document and recipient events.
   - Enable the **HMAC signature** and set the same secret in `ZOHO_SIGN_WEBHOOK_SECRET`.
   - Without webhooks, the scheduler still syncs in-flight documents every `ZOHO_SIGN_SYNC_INTERVAL_SECONDS` (default 300).
6. **Aadhaar eSign (optional, India only).** On the Recipients page each signer can be set to *Aadhaar eSign*. The signer then signs with an OTP sent to their Aadhaar-linked mobile, through Zoho's eMudhra integration. This needs a paid Zoho Sign account in the India data centre (`ZOHO_SIGN_DATA_CENTER=in`), and an admin must turn on Aadhaar eSign in Zoho Sign > Settings > Integrations. Each Aadhaar signature costs 2 credits. Set `ZOHO_SIGN_AADHAAR_DEFAULT=true` to preselect it for every new signer (the sender can still change it), or `ZOHO_SIGN_REQUIRE_AADHAAR=true` to make it mandatory.
7. **Signing on your own website (optional).** Set `ZOHO_SIGN_EMBEDDED_SIGNING=true` (and SMTP). Signers then get an email from you, not Zoho, with a personal link to `/sign` on your domain, and sign there. Zoho's signing screen is shown inside your page through Zoho's embedded signing. Set `APP_NAME` to the name signers should see. Approvers and viewers still receive Zoho's own emails, because Zoho embeds only signers.
8. **Signing inside people's accounts (for a platform where everyone logs in).** Administrators add people on the **People** page. A person with the *Employee* role can only log in to **My documents**, where they see what has been sent to their email address and sign it inside the platform (this needs `ZOHO_SIGN_EMBEDDED_SIGNING=true`). When it is their turn they get an in-app notification and, if SMTP is set, an email asking them to log in: that email carries no link that works without logging in. Recipients without an account still get a personal link, so SMTP is needed only for them. Senders can pick colleagues by name on the Recipients page. Signing is matched on email address, so each account's email must belong to that person.

## How it works

```
Upload ─► Recipients ─► Fields ─► Review & send
                                     │ validate → lock (draft→sending)
                                     │ POST /requests (file + actions)
                                     │ POST /requests/{id}/submit (fields)
                                     ▼
                         awaiting_signature ⇄ partially_signed
                           ▲  webhook (HMAC, de-duplicated) ─► debounced GET /requests/{id}
                           └─ scheduler fallback (MySQL lock, only due docs, backoff)
                                     ▼
          completed ─► GET /pdf + /completioncertificate ─► stored read-only with SHA-256
          declined | expired | recalled      (terminal states never regress)
```

### Backend layout

| Path | Contents |
|---|---|
| `modules/zoho-sign/zohoSign.auth.js` | OAuth connect flow, refresh-token exchange, in-memory access-token cache with single-flight refresh. |
| `modules/zoho-sign/zohoSign.client.js` | HTTP client. Handles 401 by refreshing and retrying, retries 429/5xx only for idempotent calls, and normalises Zoho error envelopes. |
| `modules/zoho-sign/zohoSign.service.js` | One function per Zoho endpoint. |
| `modules/zoho-sign/zohoSign.workflow.js` | Send, remind and recall orchestration. |
| `modules/zoho-sign/zohoSign.sync.js` | Status reconciliation, completed-file retrieval, scheduler. |
| `modules/zoho-sign/zohoSign.webhook.js` | Raw-body HMAC check, de-duplication, async processing. |
| `modules/zoho-sign/zohoSign.constants.js` | Every Zoho mapping (field types, statuses, coordinates) in one place. |
| `modules/zoho-sign/zohoSign.validation.js` | Request schemas and send-readiness checks. |
| `modules/documents/` | Upload, list, stats, CRUD, recipients, fields, downloads. |
| `models/` | Data access per table. |
| `middleware/` | Auth (the only seam to replace when adopting a host app's auth), upload, errors. |
| `db/migrations/` | Schema (`npm run migrate`, `npm run migrate:down`). |

### Database

| Table | Purpose |
|---|---|
| `documents` | Metadata, original/signed/certificate paths and hashes, Zoho request ID, status, settings. |
| `document_signers` | Recipients, Zoho `action_id`, status and timestamps. |
| `document_signature_fields` | Field type, recipient, position (PDF points, top-left origin). |
| `document_activity_logs` | Append-only audit log. |
| `zoho_sign_connections` | Encrypted refresh token, data centre, status. |
| `zoho_webhook_events` | Received webhooks (de-duplication and diagnostics). |
| `notifications` | In-app notifications. |
| `users` | Accounts and roles. |

## Security

- Zoho is called only from the backend. Access tokens live only in memory, and refresh tokens and offline verification codes are encrypted at rest.
- The OAuth `state` is bound to the admin's session. The callback's `accounts-server` is checked against an allowlist.
- Webhooks are verified with HMAC-SHA256 over the raw body, compared in constant time. An optional timestamp freshness check is available.
- Uploads are checked by extension, MIME type and magic bytes. Encrypted PDFs are rejected, and size and count are limited. Files are stored under random names outside the web root.
- RBAC and ownership are checked on every document route, including downloads. Unreadable documents return 404.
- The session cookie is httpOnly and SameSite=Lax, a CSRF header is required, login is rate limited, and helmet sets security headers including CSP.
- Signed files are write-once and read-only on disk, and their SHA-256 is re-verified on every download. Completed documents cannot be edited or deleted.
- Duplicate submissions are blocked by an atomic status transition. Zoho create and submit calls are never auto-retried.
- My documents shows a user only the recipient rows that match their own email; any other id returns 404. An employee account has no document permissions. Switching an account off ends its access on the next request.

## Tests

```bash
cd backend && npm test        # 85 unit and integration tests (integration tests need the docker MySQL)
```

## Before going to production

Follow [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md). It covers HTTPS, production `.env` values, systemd, nginx, backups and updates. Then:

- [ ] Run the sandbox checklist on the deployed site. Pay particular attention to **field positioning** and **webhook signature** (marked ⚠ in `docs/TESTING.md`).
- [ ] Only then set `ZOHO_SIGN_ENVIRONMENT=production`.
- [ ] Keep `JWT_SECRET` and `ENCRYPTION_KEY` in a password manager or secret store, and copy backups off the server.
