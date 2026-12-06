#!/usr/bin/env bash
# Run by restore-from-drive.sh inside a throwaway postgres:18 container (ADR-0293), with the centre's
# data volume at /var/lib/postgresql and the fetched base and WAL files at /pitr (read-only).
# Replaces the new PC's empty cluster with the base, and tells PostgreSQL to replay every WAL file
# at its next start and then open for work. Never run on a box whose data is to be kept.
set -euo pipefail

PGROOT=/var/lib/postgresql
DATA="$PGROOT/18/docker"
WAL="$PGROOT/wal-restore"

[ -f /pitr/base.tar.gz ] || { echo "no /pitr/base.tar.gz" >&2; exit 1; }
[ -d "$PGROOT/18" ] || { echo "no cluster at $PGROOT/18" >&2; exit 1; }

find "$DATA" -mindepth 1 -delete
tar -xzf /pitr/base.tar.gz -C "$DATA"

mkdir -p "$WAL"
find "$WAL" -mindepth 1 -delete
if [ -d /pitr/wal ]; then
  find /pitr/wal -maxdepth 1 -name '*.gz' -exec cp -t "$WAL" {} +
fi

cat >>"$DATA/postgresql.auto.conf" <<EOF
restore_command = 'gunzip -c $WAL/%f.gz > %p'
recovery_target_action = 'promote'
EOF
touch "$DATA/recovery.signal"
chown -R postgres:postgres "$PGROOT"
chmod 700 "$DATA"
echo "base: $(du -sh "$DATA" | cut -f1), WAL files: $(find "$WAL" -name '*.gz' | wc -l)"
