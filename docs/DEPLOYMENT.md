# Deploying to a Hostinger VPS

This guide takes a fresh Hostinger VPS to a running HTTPS site. Before release, this exact stack was tested end to end: Ubuntu's MySQL 8.0 over its Unix socket, Node.js 24 LTS, and a production-mode start.

**Stack on the server:** Ubuntu 24.04, Node.js 24 LTS, MySQL 8.0 (Ubuntu package), nginx with Let's Encrypt, systemd.

**Deployment files used below:**

| File | Purpose |
|---|---|
| [`deploy/zoho-esign.service`](../deploy/zoho-esign.service) | systemd unit: runs the app as an unprivileged user, restarts it on failure, and lets it write only to document storage. |
| [`deploy/nginx.conf`](../deploy/nginx.conf) | Reverse proxy, upload size limit, timeouts. |
| [`deploy/backup.sh`](../deploy/backup.sh) | Database and document backup. |

## Before you start

- **VPS:** pick the plain **Ubuntu 24.04** template, without a control panel. Panels such as CloudPanel manage nginx themselves and conflict with step 7. The smallest KVM plan is enough.
- **Domain:** create an `A` record such as `sign.yourcompany.com` pointing to the VPS IP. HTTPS is **required**: the login cookie is `Secure`, so the app cannot be used at `http://<ip>`.
- **Zoho API client** (see the README). Add the redirect URI `https://sign.yourcompany.com/api/zoho-sign/callback`.
- **SMTP credentials** for email notifications (optional).

Below, replace `sign.example.com` with your domain and `VPS_IP` with the server's IP. The commands run as `root`, which is Hostinger's default login. The app itself runs as an unprivileged user.

## 1. Prepare the server

```bash
ssh root@VPS_IP
apt update && apt upgrade -y
apt install -y nginx mysql-server certbot python3-certbot-nginx rsync

# Node.js 24 LTS
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt install -y nodejs
node --version            # v24.x

# The user that runs the app (no shell, no login)
useradd --system --home-dir /opt/zoho-esign --shell /usr/sbin/nologin zohosign
mkdir -p /opt/zoho-esign

# Firewall: SSH and web only. The app (port 4000) and MySQL stay private.
ufw allow OpenSSH && ufw allow 'Nginx Full' && ufw --force enable
```

If you turned on the VPS firewall in Hostinger's hPanel, allow ports 22, 80 and 443 there as well.

## 2. Create the database

```bash
DBPASS=$(openssl rand -base64 24); echo "Database password: $DBPASS"    # keep it for step 4
mysql <<SQL
CREATE DATABASE zoho_esign CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'zohosign'@'localhost' IDENTIFIED BY '$DBPASS';
GRANT ALL PRIVILEGES ON zoho_esign.* TO 'zohosign'@'localhost';
SQL
```

Ubuntu's MySQL listens only on localhost by default. Leave it that way.

## 3. Upload the code

Run this on **your computer**, from the folder that contains the project:

```bash
rsync -az --no-owner --no-group --delete \
  --exclude node_modules --exclude .env --exclude storage --exclude dist --exclude .DS_Store \
  "$HOME/Desktop/zoho esign/" root@VPS_IP:/opt/zoho-esign/
```

- The trailing `/` after the folder name matters: it copies the folder's contents.
- `--delete` never touches the excluded paths on the server, so your `.env` and stored documents are safe.

## 4. Configure

```bash
cd /opt/zoho-esign/backend
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # run twice: JWT_SECRET, ENCRYPTION_KEY
openssl rand -hex 24                                                           # ZOHO_SIGN_WEBHOOK_SECRET
nano .env
```

Set these values in `.env`. Everything else can keep its default.

```ini
NODE_ENV=production
APP_BASE_URL=https://sign.example.com
FRONTEND_URL=https://sign.example.com
COOKIE_SECURE=true

DB_SOCKET_PATH=/var/run/mysqld/mysqld.sock
DB_USER=zohosign
DB_PASSWORD=<database password from step 2>
DB_NAME=zoho_esign

JWT_SECRET=<generated>
ENCRYPTION_KEY=<generated>

SEED_ADMIN_EMAIL=<your email>
SEED_ADMIN_PASSWORD=<a strong password>

ZOHO_SIGN_CLIENT_ID=<from the Zoho API console>
ZOHO_SIGN_CLIENT_SECRET=<from the Zoho API console>
ZOHO_SIGN_REDIRECT_URI=https://sign.example.com/api/zoho-sign/callback
ZOHO_SIGN_DATA_CENTER=com            # in, eu, com.au … where your Zoho account lives
# ZOHO_SIGN_REQUIRE_AADHAAR=true     # every signer must use Aadhaar eSign (needs DATA_CENTER=in)
# ZOHO_SIGN_AADHAAR_DEFAULT=true     # or: Aadhaar preselected, the sender may change it per signer
# ZOHO_SIGN_EMBEDDED_SIGNING=true    # signers sign on this site (in their account, or by emailed link); links come from MAIL_FROM_EMAIL
ZOHO_SIGN_ENVIRONMENT=sandbox        # switch to production after the sandbox checklist passes
ZOHO_SIGN_WEBHOOK_SECRET=<generated>

APP_NAME=TRIVON PEOPLE
APP_TIME_ZONE=Asia/Kolkata

SMTP_HOST=smtp.gmail.com             # needed: people sign in with emailed codes
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=hr@trivonssn.com
SMTP_PASSWORD=<app password, see below>
MAIL_FROM_NAME=TRIVON PEOPLE
MAIL_FROM_EMAIL=hr@trivonssn.com
```

`DB_SOCKET_PATH` is important. Over TCP without TLS, MySQL 8 refuses the app's login after every MySQL restart, and the app would then fail to start after a reboot. The socket avoids this.

Store `JWT_SECRET` and `ENCRYPTION_KEY` in a password manager:
- Losing `ENCRYPTION_KEY` makes **every stored bank account and PAN unreadable**, and means reconnecting Zoho and re-entering offline verification codes. Never change it once people have entered their details.
- Changing `JWT_SECRET` signs everyone out.

Lock down the secrets and create the storage folder:

```bash
chown root:zohosign .env && chmod 640 .env
install -d -o zohosign -g zohosign -m 750 /opt/zoho-esign/backend/storage
```

### Google Workspace email

1. Sign in to the `hr@trivonssn.com` mailbox and turn on **2-Step Verification** (Google Account › Security).
2. Create an **App password** and put it in `SMTP_PASSWORD`. Do not use the mailbox password. If App passwords are missing, the Workspace administrator has to allow them.
3. Check that the domain of the sending address (`trivonssn.com`) has SPF, DKIM and DMARC set up in Google Workspace. Otherwise sign-in codes may land in spam.
4. After step 5 below, run `npm run email:test -- you@example.com`, or use **Settings › Email › Mail server**.

The site's address and the sending address may be on different domains, as TRIVONEXUS.com and trivonssn.com are. Both come from `.env`; neither is written into the code. Tell staff which address to expect mail from.

Google limits how many messages a mailbox can send in a day. Failed emails are retried and shown in **Settings › Email › Log**.

## 5. Install, migrate, build

```bash
cd /opt/zoho-esign/backend
npm ci --omit=dev
npm run migrate
npm run seed                      # creates the admin from SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD

cd /opt/zoho-esign/frontend
npm ci && npm run build           # the backend serves frontend/dist
```

After you have signed in once, remove `SEED_ADMIN_PASSWORD` from `.env`.

Check the email settings with `npm run email:test -- you@yourcompany.com` (run in `backend`). On failure it says what to fix.

## 6. Start the app

```bash
cp /opt/zoho-esign/deploy/zoho-esign.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now zoho-esign
systemctl status zoho-esign --no-pager
curl -s http://127.0.0.1:4000/api/health     # {"status":"ok","environment":"sandbox"}
```

If the status is not `active (running)`, see the log with `journalctl -u zoho-esign -n 50 --no-pager`. A configuration problem is listed line by line.

## 7. nginx and HTTPS

```bash
sed -i 's/sign.example.com/YOUR.DOMAIN/' /opt/zoho-esign/deploy/nginx.conf
cp /opt/zoho-esign/deploy/nginx.conf /etc/nginx/sites-available/zoho-esign
ln -s /etc/nginx/sites-available/zoho-esign /etc/nginx/sites-enabled/
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx

certbot --nginx -d YOUR.DOMAIN     # choose to redirect HTTP to HTTPS
```

Certbot renews the certificate automatically. Open `https://YOUR.DOMAIN` and sign in as the seeded admin.

## 8. Connect Zoho Sign

1. **Connect.** Go to **Zoho Sign settings › Connect**, approve, then click **Test connection**.
2. **Webhook.** In Zoho Sign (sandbox), open **Settings › Developer settings › Webhooks** and add:
   - callback URL `https://YOUR.DOMAIN/api/webhooks/zoho-sign`
   - the document and recipient events
   - HMAC enabled, with the secret set to `ZOHO_SIGN_WEBHOOK_SECRET`
3. **Sandbox checklist.** Run [docs/TESTING.md § 2](TESTING.md#2-manual-testing-against-the-zoho-sign-sandbox), especially field positions and webhooks.
4. **Go live.**
   1. Set `ZOHO_SIGN_ENVIRONMENT=production` and run `systemctl restart zoho-esign`.
   2. Click **Test connection**. If it fails, click **Disconnect** and **Connect** again.
   3. Add the same webhook in the production Zoho Sign account.

   Production sends use Zoho credits and are legally binding.

## 9. Backups

```bash
echo '30 2 * * * root /opt/zoho-esign/deploy/backup.sh' > /etc/cron.d/zoho-esign-backup
/opt/zoho-esign/deploy/backup.sh          # run once now to check it works
```

The script writes `db-*.sql.gz` and `storage-*.tar.gz` to `/var/backups/zoho-esign` and keeps 14 days. A failed run leaves no partial files.

These backups are on the same VPS. Also copy them elsewhere, or turn on Hostinger's VPS backups or snapshots in hPanel.

To restore:

```bash
systemctl stop zoho-esign
gunzip -c /var/backups/zoho-esign/db-<stamp>.sql.gz | mysql zoho_esign
tar -C /opt/zoho-esign/backend -xzf /var/backups/zoho-esign/storage-<stamp>.tar.gz
systemctl start zoho-esign
```

## 10. Updating

Run a backup first.

Updating from the earlier signing-only version runs migration `007`. Documents, accounts and signing history are kept. **Everyone is signed out once**, because sessions are now stored in the database. `sender` and `viewer` accounts keep working; change them to HR in **Settings › User accounts** when ready. `npm run migrate:down` removes the HR tables **and their data**, so do not use it to go back after real use: restore the backup instead. Then repeat the rsync from step 3 and, on the server:

```bash
cd /opt/zoho-esign/backend && npm ci --omit=dev && npm run migrate
cd /opt/zoho-esign/frontend && npm ci && npm run build
systemctl restart zoho-esign
```

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Sign-in seems to work but returns to the login page | You are on `http://` or the IP address. The session cookie only works over HTTPS: use `https://YOUR.DOMAIN`. |
| `502 Bad Gateway` | The app is not running. Run `journalctl -u zoho-esign -n 50 --no-pager`. |
| Service keeps restarting; the log says `Invalid configuration` | Fix the `.env` values listed in the log, then run `systemctl restart zoho-esign`. |
| Log mentions `caching_sha2_password` or `PUBLIC_KEY_RETRIEVAL` | `DB_SOCKET_PATH` is not set, so the app is using TCP. See step 4. |
| `413 Request Entity Too Large` on upload | `client_max_body_size` in the nginx site is smaller than the upload limits. |
| Zoho shows `invalid redirect uri` | `ZOHO_SIGN_REDIRECT_URI` must match the API console entry exactly, including `https` and the path. |
| Statuses update only every few minutes | Webhooks are not arriving, so the 5-minute fallback sync is doing the work. Run `journalctl -u zoho-esign \| grep -i webhook`. `bad_signature` means the secret in Zoho and `.env` differ. |

The logs are JSON. For readable output run `journalctl -u zoho-esign -f -o cat | npx pino-pretty`.
