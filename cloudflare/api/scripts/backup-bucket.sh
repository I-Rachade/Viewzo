#!/usr/bin/env bash
# The private bucket of the daily copies (src/backup.ts), in the EU:
#
#   bash scripts/backup-bucket.sh viewzo-copies
#
# Creates it when missing, with two rules on the database copies (db/): nobody
# can change or delete one for 30 days, not even the Worker or this token
# through a mistake in a script, and R2 deletes it after 35 days; and one on
# the journal archives (audit/), locked for 10 years. Run before
# every deploy: what exists already is left alone.
set -euo pipefail
cd "$(dirname "$0")/.."
bucket=$1
wr() { npx wrangler r2 bucket "$@" --jurisdiction eu; }

has() { grep -q "$2" <<< "$(wr "$1" list "$bucket")"; }

wr info "$bucket" > /dev/null 2>&1 || wr create "$bucket" > /dev/null
has lock keep-db || wr lock add "$bucket" keep-db db/ --retention-days 30 --force > /dev/null
has lifecycle expire-db || wr lifecycle add "$bucket" expire-db db/ --expire-days 35 --force > /dev/null
# The journal's old months (src/audit-archive.ts): kept 10 years, as books
# under OHADA rules, and never changed or deleted in that time.
has lock keep-audit || wr lock add "$bucket" keep-audit audit/ --retention-days 3650 --force > /dev/null
has lock keep-db
has lock keep-audit
echo "Backups: $bucket, database copies locked for 30 days, journal archives for 10 years"
