# Testing

## 1. Automated tests

```bash
docker compose up -d mysql     # from the repository root (MySQL 8.4 on 127.0.0.1:3307)
cd backend && npm test
```

121 tests in seven files. Email goes to a mock mail server and signing to a mock Zoho server, so nothing leaves the machine.

**Check that the summary says `skipped 0`.** Tests that need MySQL skip themselves when they cannot connect. If they skip although MySQL is running, set `TEST_DB_SOCKET` to its socket file: over TCP, MySQL 8 can refuse the first login after a restart.

| Suite | File | Needs | Covers |
|---|---|---|---|
| Unit (42 tests) | `tests/unit.test.js` | nothing | AES-GCM encryption and tamper detection, password hashing, webhook HMAC (valid, wrong, hex, re-serialised body, missing secret), status mapping, field mapping (grouped format, page_no, rounding), send-readiness validation, signer schemas, signing-order normalisation, file sniffing, data-centre URLs, permissions |
| Integration (25 tests) | `tests/integration.test.js` | MySQL | The real Express app and MySQL against a **mock Zoho server** (`tests/helpers/mockZoho.js`) that implements Accounts OAuth and the Sign endpoints with documented request and response shapes |
| Signing on this site (10), accounts (8) | `tests/embedded.test.js`, `tests/platform.test.js` | MySQL | Signing pages and links; signing inside accounts |
| HR units (11) | `tests/hr.unit.test.js` | nothing | Pay calculation, template conditions and placeholders, signature positions on the page |
| HR acceptance (10) | `tests/hr.acceptance.test.js` | MySQL | The ten acceptance scenarios, start to finish |
| HR modules (15) | `tests/hr.modules.test.js` | MySQL | Privacy between people, private files, attendance locks, leave, payroll, documents, exits, reports, features off, reminders without duplicates, migration down and up |

Each file that needs MySQL drops and recreates its own test database (`zoho_esign_test` for the integration suite).

- Point it at another MySQL with `TEST_DB_HOST`, `TEST_DB_PORT` (or `TEST_DB_SOCKET` for a Unix socket), `TEST_DB_USER` and `TEST_DB_PASSWORD`.
- Set `SKIP_DB_TESTS=1` to skip it.

### Integration test coverage

| Area | What is verified |
|---|---|
| OAuth connection | State cookie checked. Forged state rejected. Untrusted `accounts-server` refused, so the client secret is never sent there. Refresh token stored encrypted. Connection verify call works. |
| Access-token refresh | When Zoho answers 401, the client refreshes the token once and retries. |
| Upload | Valid PDF accepted. Spoofed content and `.txt` rejected. Multi-file upload creates one draft per file. |
| RBAC | Viewers cannot upload or edit. Senders cannot see or download others' documents (404). |
| Recipients | Per-field 422 errors. Sequential order. SIGN, APPROVER and VIEW recipients. EMAIL and NONE verification. |
| Field validation | Send refused while signers lack Signature fields or approvers lack fields. |
| Send | Zoho receives the file, actions, order, verification, expiry and reminders. Fields go to the correct `action_id` even when Zoho returns actions in a different order. |
| Duplicate protection | Three concurrent sends produce exactly one submit. Sent documents cannot be re-sent, edited or deleted. |
| Webhooks | Bad or missing signature rejected. Valid signature accepted. Duplicate body ignored. Signer marked SIGNED with Zoho's timestamp. Logged exactly once across webhook and sync. |
| Completion | Signed PDF and certificate downloaded once, stored separately from the original, served intact, hidden from other users. Approver shown as APPROVED. |
| Out-of-order events | A late "viewed" event does not regress a signed recipient or a completed document. |
| Declined | Reason recorded on the signer and included in the owner's notification. |
| Expired | Fallback scheduler picks it up with no webhook. |
| Recall and remind | Recall works. Reminder cooldown enforced (429). |
| API failures | 503 on reads retried with backoff. A failed submit marks the document `failed` with Zoho's message, and the retry deletes the stale Zoho draft. A failed create is **not** retried (no duplicate envelopes). |
| Dashboard | Stats per user. Filters, search by recipient email, sorting, pagination. Sort-column injection rejected. |
| Audit | Full activity trail recorded. |
| Signing on this website | Signers marked embedded; redirect pages set; personal links emailed in turn; tokens never exposed; reminders; outcome after completion (`embedded.test.js`). |
| Signing inside accounts | Admin-only People API; employees have no document access; works with no SMTP for account holders, refused for signers without one; in-app notification in turn; only your own signing can be opened; refresh after signing; signed copy for recipients only; switching off ends access (`platform.test.js`). |

### UI walkthrough (headless Chrome)

During development the built frontend was driven end to end with Puppeteer against the mock Zoho server: login, upload, three recipients, placing and dragging fields on a rendered 2-page PDF, review, send, a signing webhook, a completion webhook, then the details, activity, preview, dashboard, completed, settings, notifications and mobile views. No page errors, console errors or 5xx responses occurred. The payload received by the mock Zoho server had the expected grouped fields with `page_no: 1` for the second page.

The TRIVON PEOPLE screens were checked the same way. Every menu page was opened as administrator, HR, manager and employee, at desktop and phone width, and every button and dialog was used. A second run went through the real forms: signing in with an emailed code, adding an employee, sending an offer letter, completing a profile, timesheet, leave, approvals, attendance, and switching a feature off and on.

These browser scripts are not part of the repository. `npm test` covers the API behind the screens, not the screens.

## 2. Manual testing against the Zoho Sign sandbox

The mock proves our side of the contract. These checks prove Zoho's side, and **must be done before production**.

### Setup

1. Ask Zoho to enable the sandbox (Enterprise plan: email `support@zohosign.com`). Then go to **Settings › Developer settings › Sandbox › Create**.
   - Sandbox documents are watermarked, use no credits, and are limited to 200 sends a month and 100 stored documents.
   - Recipients and users need verified email addresses.
2. Create a *Server-based application* in the API console for your data centre (`https://api-console.zoho.<dc>`). Use the redirect URI `<APP_BASE_URL>/api/zoho-sign/callback`.
3. In `backend/.env`, set `ZOHO_SIGN_ENVIRONMENT=sandbox`, the client ID and secret, the redirect URI and `ZOHO_SIGN_DATA_CENTER`.
   - The sandbox API host is `signsandbox.zoho.<dc>`. If Zoho gives you a different host, set `ZOHO_SIGN_API_BASE_URL`.
4. Expose the backend publicly for webhooks, e.g. `cloudflared tunnel --url http://localhost:4000`.
   - In the sandbox, add a webhook with callback `<public URL>/api/webhooks/zoho-sign`, all document and recipient events, and an HMAC secret.
   - Put the same secret in `ZOHO_SIGN_WEBHOOK_SECRET`.

### Checklist

| # | Scenario | Steps | Expected |
|---|---|---|---|
| 1 | OAuth connection | Settings › Zoho Sign › Connect, approve, then **Test connection** | "Connected". Test passes. `zoho_sign_connections` holds an encrypted token. |
| 2 | Token refresh | Wait over an hour (or restart the server), then open a document and use **Refresh status** | Works. The log shows "Zoho access token refreshed". |
| 3 | Upload | Upload a PDF, a DOCX and a renamed `.exe` | PDF and DOCX accepted. The fake file is rejected. |
| 4 | Single recipient | One signer with a signature field. Send, then sign from the email | Document becomes Completed. Signed PDF and certificate are downloadable. |
| 5 | Multiple recipients, sequential | Signers A then B, sequential | B is emailed only after A signs. Status is Partially signed after A. |
| 6 | Parallel | Same two signers, parallel | Both are emailed at once. |
| 7 | **Field positioning** ⚠ | Place fields near the four corners and the centre of page 1 and page 2. Send, then open the signing link | **Fields appear exactly where placed.** If they are offset, scaled or mirrored vertically, adjust `toZohoField` in `zohoSign.constants.js` (see below). |
| 8 | **Fields payload format** ⚠ | Scenario 4 | Zoho accepts the grouped `fields` object. If submit fails with a field-format error, set `ZOHO_SIGN_FIELDS_FORMAT=flat`. |
| 9 | Declined | Decline as a recipient with a reason | Status Declined. The reason appears on the recipient and in the notification. |
| 10 | Expired | Send with tomorrow's expiry and let it lapse, or extend in Zoho | Status Expired via webhook, or via the scheduler within `ZOHO_SIGN_SYNC_INTERVAL_SECONDS`. |
| 11 | Status sync without webhooks | Disable the webhook in Zoho, then sign | Status still updates within the sync interval. |
| 12 | Webhook signature | Watch the server log during scenario 4 | No "Rejected Zoho webhook" entries. The algorithm already reproduces the worked example on Zoho's HMAC help page (unit test). Keep **Enable timestamp** off in Zoho: Zoho doesn't document how the timestamp enters the signature. |
| 13 | Recall and remind | Recall an in-progress document. Remind on another | Recall: recipients' links stop working. Remind: recipients get an email. |
| 14 | Verification methods | One signer each with Email, SMS and Offline verification | Zoho asks for the corresponding code. |
| 14a | Aadhaar eSign | India data-centre account, Aadhaar eSign turned on by an admin in Zoho Sign > Settings > Integrations. Choose **Aadhaar eSign** for one signer, or set `ZOHO_SIGN_REQUIRE_AADHAAR=true` | The signer can't finish with a normal signature. They're sent to eMudhra, enter their Aadhaar number or VID and the OTP sent to their Aadhaar-linked mobile. The signed PDF shows a certificate in their name under signature properties. 2 credits per Aadhaar signature. Check `zoho_last_response` for `allowed_cloud_provider_ids` to confirm Zoho kept the setting. |
| 14b | Signing on this website | `ZOHO_SIGN_EMBEDDED_SIGNING=true`, SMTP set, `APP_NAME` set. Send to two signers in sequence (use your own addresses) | Zoho sends the signers nothing. Signer 1 gets your email with "Review and sign". The link opens `/sign#…` on your domain and Zoho's signing screen appears inside the page. With Aadhaar, check whether eMudhra's step works inside the frame. If not, use "Open it in this window". After signing, the page says "Thank you" and signer 2 gets their email. Check whether Zoho still emails a completed copy to embedded signers: the docs don't say. |
| 14c | Signing inside accounts (HR platform) | See "Testing as an HR platform" below | Employees sign from My documents without leaving the platform. |
| 15 | API failure | Temporarily set a wrong `ZOHO_SIGN_API_BASE_URL` and send | Document becomes `failed` with a clear error. After fixing it, a resend works. |

⚠ marks behaviour the Zoho documentation does not fully specify. See section 2 of `docs/IMPLEMENTATION_PLAN.md`. The code isolates each assumption so a sandbox finding is a one-line change.

### Testing as an HR platform

Everyone logs in, and signing happens inside the platform. Needs `ZOHO_SIGN_EMBEDDED_SIGNING=true`. SMTP is optional when every signer has an account. Use three browsers, or one normal window plus private windows, so that three people are logged in at once.

1. **Admin › People.** Add *Asha* and *Ravi* as **Employee**, using email addresses you can check. Copy each first password from the green box: it is shown once.
2. **Admin or a Sender › Upload document.** On Recipients, type *Asha* and pick her (her email fills in, with "Has an account here"). Add Ravi as signer 2, keep the order sequential and leave **Aadhaar eSign** on for Asha. Place a signature field for each, then **Send**.
3. **Asha logs in** (private window). She lands on **My documents**, with no dashboard and no other documents, a red count on the bell and "1" beside My documents. **Review and sign** opens the signing screen inside the page. She signs with the Aadhaar OTP, and the page says "Thank you. Your signature … has been recorded."
4. **Ravi logs in.** His notification "Please sign …" has arrived, and the document is waiting for him. Before Asha signed it showed "Others sign first".
5. **The sender** opens the document's Recipients tab, which shows "Asked to sign in their account" and when each person opened it. **Remind** sends a fresh notification.
6. **After Ravi signs**, both employees see **Completed** and a **Signed copy** button.
7. **Checks.**
   - An employee who opens `/completed` or `/documents/1` is sent back to My documents.
   - Switching Asha off on the People page logs her out at her next click.
   - Nothing an employee sees mentions Zoho, except Zoho's own signing screen inside the frame and eMudhra's Aadhaar page.

### TRIVON PEOPLE before real use

- [ ] A sign-in code arrives from the HR address, in the inbox and not in spam, on Gmail and one other provider.
- [ ] An invitation, a leave decision and an announcement arrive.
- [ ] An offer letter is signed by the company and then the employee in the Zoho sandbox. The signatures sit on the signature lines, and the signed copy appears under **My documents**.
- [ ] One past month of payroll, for a few real people, matches your accountant's figures to the rupee.
- [ ] A lawyer has reviewed the templates and clauses.
- [ ] A backup has been restored on another machine, and a bank account number is readable there.

### Test vs production documents

- Every document records the environment it was sent through (`zoho_environment`).
- The UI shows a **TEST** badge on sandbox documents and a site-wide banner while `ZOHO_SIGN_ENVIRONMENT=sandbox`.
- Switching to `production` changes only new sends. Existing sandbox documents keep their TEST badge.
