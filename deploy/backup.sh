#!/usr/bin/env bash
# Back up the database and the stored documents (originals, signed PDFs, certificates).
# Run as root. Nightly at 02:30:
#   echo '30 2 * * * root /opt/zoho-esign/deploy/backup.sh' | sudo tee /etc/cron.d/zoho-esign-backup
# Copy the backup folder off the server too: a backup on the same VPS does not survive losing the VPS.
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/zoho-esign}"
DB_NAME="${DB_NAME:-zoho_esign}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/zoho-esign}"
KEEP_DAYS="${KEEP_DAYS:-14}"

stamp="$(date +%Y%m%d-%H%M%S)"
umask 077
mkdir -p "$BACKUP_DIR"

# Write to .part files and rename only on success, so a failed run never leaves a file that looks like a backup.
db_part="$BACKUP_DIR/.db-$stamp.sql.gz.part"
storage_part="$BACKUP_DIR/.storage-$stamp.tar.gz.part"
trap 'rm -f "$db_part" "$storage_part"' EXIT

# Ubuntu's MySQL lets the system root user in over the socket without a password.
mysqldump --single-transaction --quick --no-tablespaces "$DB_NAME" | gzip > "$db_part"
tar -C "$APP_DIR/backend" -czf "$storage_part" storage
mv "$db_part" "$BACKUP_DIR/db-$stamp.sql.gz"
mv "$storage_part" "$BACKUP_DIR/storage-$stamp.tar.gz"

find "$BACKUP_DIR" -type f \( -name 'db-*.sql.gz' -o -name 'storage-*.tar.gz' \) -mtime +"$KEEP_DAYS" -delete
echo "Backup written to $BACKUP_DIR (db-$stamp.sql.gz, storage-$stamp.tar.gz)"
