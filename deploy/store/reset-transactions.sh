#!/usr/bin/env bash
# Clears the centre's transactions and keeps its master data (owner 2026-12-01, ADR-0269):
# what is cleared and kept is written at the top of reset-transactions.sql.
#
#   bash deploy/store/reset-transactions.sh          say what would happen, change nothing
#   bash deploy/store/reset-transactions.sh --yes    back up, stop the api, clear, start again
#
# Run in ~/bto on the store PC. Every till shift must be closed first. The backup it takes
# first (backup.sh) is the way back: docs/runbooks/store-install.md §9.
set -Eeuo pipefail
. "$(dirname "$0")/lib.sh"
cd "$REPO"

SQL=deploy/store/reset-transactions.sql
if [ "${1:-}" != "--yes" ]; then
  log "dry run: nothing changes. Rows that would be cleared:"
  centre_pg psql -U "$CENTRE_USER" -d "$CENTRE_DB" -At -v ON_ERROR_STOP=1 <<'SQL'
SELECT 'open till shifts: ' || count(*) FROM pos_shifts WHERE closed_at IS NULL;
SELECT 'stock ledger rows: ' || count(*) FROM stock_ledger;
SELECT 'receipts: ' || count(*) FROM goods_receipts;
SELECT 'sales orders: ' || count(*) FROM sales_orders;
SELECT 'till sales: ' || count(*) FROM pos_sales;
SELECT 'journal entries: ' || count(*) FROM fin.journal_entries;
SELECT 'products kept: ' || count(*) FROM products;
SELECT 'customers kept: ' || count(*) FROM customers;
SQL
  log "run again with --yes to clear them"
  exit 0
fi

# ADR-0284: the tills keep their own shifts. A shift still open there, or a document the centre has
# not taken yet, would be orphaned by the reset (2026-12-01: a till's shift stayed open after the
# centre forgot it, and its next sale was refused). Refuse until every till shift is closed and sent.
if edge_available; then
  EDGE_OPEN=$(edge_pg psql -U "$EDGE_USER" -d "$EDGE_DB" -At -v ON_ERROR_STOP=1 -c \
    "SELECT (SELECT count(*) FROM edge_shifts WHERE status = 'OPEN') || ' ' || (SELECT count(*) FROM edge_outbox WHERE status = 'PENDING')")
  read -r EDGE_SHIFTS EDGE_UNSENT <<<"$EDGE_OPEN"
  if [ "$EDGE_SHIFTS" != 0 ] || [ "$EDGE_UNSENT" != 0 ]; then
    log "the till server has $EDGE_SHIFTS open shift(s) and $EDGE_UNSENT unsent document(s): close every shift at the tills and wait until they are sent; nothing changed"
    exit 1
  fi
else
  log "the till server's database is not running here: make sure every till shift is closed"
fi

# Hold auto-deploy's own lock for the whole reset: a round already running is waited for (up to
# 20 minutes), and later rounds exit at once while the reset runs.
DEPLOY_STATE=${BTO_DEPLOY_STATE:-${XDG_STATE_HOME:-$HOME/.local/state}/bto-deploy}
mkdir -p "$DEPLOY_STATE"
exec 9>"$DEPLOY_STATE/auto-deploy.lock"
log "waiting for any update in progress to finish"
flock -w 1200 9 || { log "an update is still running after 20 minutes: nothing changed"; exit 1; }

TIMER=no
if systemctl --user is-active --quiet bto-auto-deploy.timer 2>/dev/null; then
  TIMER=yes
  systemctl --user stop bto-auto-deploy.timer
fi
restart() {
  "${STORE_COMPOSE[@]}" start api api-apps api-reports worker || true
  if [ "$TIMER" = yes ]; then systemctl --user start bto-auto-deploy.timer || true; fi
}
trap restart EXIT

log "backup first"
bash deploy/store/backup.sh

log "stopping the api and the worker"
"${STORE_COMPOSE[@]}" stop api api-apps api-reports worker

log "clearing the transactions (one transaction: all or nothing)"
centre_pg psql -U "$CENTRE_USER" -d "$CENTRE_DB" -v ON_ERROR_STOP=1 -1 -q -f - <"$SQL"

log "starting the api and the worker"
trap - EXIT
restart
log "done: the transactions are cleared; master data is kept"
