#!/usr/bin/env bash
# The nightly backup's copy off the box, to the owner's Google Drive, encrypted (ADR-0291).
#
# backup.sh keeps every night on the box's one disk. This script sends the night's folder and the
# uploaded files to Google Drive through rclone, encrypted on the box with a password only the
# owner holds on paper: Google and anyone in the Drive see only scrambled names and bytes.
#
#   sudo bash deploy/store/offsite.sh setup      once: rclone, the Google sign-in, the password
#   sudo bash deploy/store/offsite.sh push <night folder>   backup.sh runs this every night
#   sudo bash deploy/store/offsite.sh status     what the Drive holds
#   sudo bash deploy/store/offsite.sh verify     fetch the newest night back and run the drill on it
#   sudo bash deploy/store/offsite.sh fetch <to folder>   the newest night and the files, decrypted
#   sudo bash deploy/store/offsite.sh connect    a new PC: sign in again, password from paper
#   sudo bash deploy/store/offsite.sh wal        send the finished WAL files (the bto-wal-push timer, every minute)
#   sudo bash deploy/store/offsite.sh base       a physical base backup to the Drive (backup.sh, weekly)
#   sudo bash deploy/store/offsite.sh fetch-pitr <to folder>   the newest base and every WAL file after it
#
# ADR-0295: with the base (weekly, the newest two kept) and the WAL files (every change, sent within
# minutes), a lost server is rebuilt to its last few minutes, not to last night.
#
# The Google sign-in needs a browser. From the owner's PC, one command signs in through the box:
#   ssh -t -L 53682:127.0.0.1:53682 nvme-server@192.168.1.250 "sudo bash ~/bto/deploy/store/offsite.sh setup"
# and the address it prints is opened in that PC's browser (the tunnel brings Google's answer back).
#
# The rclone settings (the Drive token and the password, obscured) are kept in OFFSITE_RCLONE_CONF,
# readable by root only. They are not in the backup itself: a new PC signs in again and is given
# the password from paper (deploy/store/restore-from-drive.sh).
set -Eeuo pipefail
# shellcheck source=deploy/store/lib.sh
. "$(dirname "$0")/lib.sh"

CONF=${OFFSITE_RCLONE_CONF:-$(store_setting OFFSITE_RCLONE_CONF /etc/bto/rclone.conf)}
REMOTE=${OFFSITE_REMOTE:-$(store_setting OFFSITE_REMOTE bto-crypt:)}
KEEP_DAYS=${OFFSITE_KEEP_DAYS:-$(store_setting OFFSITE_KEEP_DAYS 30)}
DRIVE_FOLDER=${OFFSITE_DRIVE_FOLDER:-$(store_setting OFFSITE_DRIVE_FOLDER Bto-backup)}
BACKUP_DIR=${BACKUP_DIR:-$(store_setting BACKUP_DIR /var/backups/bto)}
case "$KEEP_DAYS" in '' | *[!0-9]*) echo "OFFSITE_KEEP_DAYS must be a number" >&2; exit 64 ;; esac

rc() { rclone --config "$CONF" "$@"; }

configured() { [ -s "$CONF" ] && command -v rclone >/dev/null 2>&1; }

install_rclone() {
  if command -v rclone >/dev/null 2>&1; then return 0; fi
  log "rclone суулгаж байна"
  if command -v apt-get >/dev/null 2>&1; then
    apt-get install -y -qq curl unzip >/dev/null 2>&1 || { apt-get update -qq && apt-get install -y -qq curl unzip >/dev/null; }
  fi
  curl -fsSL https://rclone.org/install.sh | bash >/dev/null || {
    apt-get install -y -qq rclone >/dev/null
  }
  command -v rclone >/dev/null 2>&1 || { echo "rclone суусангүй" >&2; exit 1; }
}

# Signs in to Google (drive.file: rclone sees only the files it wrote itself, nothing else in the
# owner's Drive) and writes the encrypted remote over the folder OFFSITE_DRIVE_FOLDER.
#   connect <password>
connect() {
  local password=$1
  mkdir -p "$(dirname "$CONF")"
  chmod 700 "$(dirname "$CONF")"
  : >"$CONF"
  chmod 600 "$CONF"
  echo
  echo "== Google-д нэвтрэх"
  echo "   Доор гарах http://127.0.0.1:53682/... хаягийг энэ компьютерийн Chrome дээр нээгээд,"
  echo "   Google бүртгэлээ сонгож «Continue / Зөвшөөрөх» дарна. Дуусахаар энд өөрөө үргэлжилнэ."
  echo
  rc config create gdrive drive scope=drive.file
  rc lsd gdrive: >/dev/null
  rc config create "${REMOTE%:}" crypt remote="gdrive:$DRIVE_FOLDER" \
    password="$(rclone obscure "$password")" filename_encryption=standard \
    directory_name_encryption=true --no-obscure >/dev/null
}

cmd_setup() {
  [ "$(id -u)" = "0" ] || { echo "sudo-оор ажиллуулна" >&2; exit 1; }
  install_rclone
  if [ -s "$CONF" ]; then
    echo "Google Drive нөөцлөлт аль хэдийн тохируулагдсан ($CONF)."
    echo "Дахин тохируулах бол эхлээд энэ файлыг устгана: sudo rm $CONF"
    exit 1
  fi
  local password typed
  password=$(head -c 64 /dev/urandom | base64 | tr -dc 'A-HJ-NP-Za-km-z2-9' | head -c 20)
  password="${password:0:5}-${password:5:5}-${password:10:5}-${password:15:5}"
  connect "$password"
  echo
  echo "=================================================================="
  echo "  НӨӨЦИЙН НУУЦ ҮГ (цаасан дээр бичээд найдвартай газар хадгална):"
  echo
  echo "        $password"
  echo
  echo "  Энэ нууц үггүйгээр Drive дээрх нөөцийг ХЭН Ч нээж чадахгүй."
  echo "  Энд хадгалагдахгүй, дахин харуулахгүй."
  echo "=================================================================="
  while :; do
    read -r -p "Бичиж авсан нууц үгээ шалгахын тулд яг адилхан бичнэ үү: " typed
    if [ "$typed" = "$password" ]; then break; fi
    echo "Таарсангүй. Дахин оролдоно уу (том, жижиг үсэг ялгаатай)."
  done
  clear 2>/dev/null || true
  echo "Нууц үг зөв. Одоо сүүлийн шөнийн нөөцийг Drive руу илгээж байна (анх удаа зурагнууд удаан явна)…"
  local newest
  newest=$(newest_night "$BACKUP_DIR/daily")
  if [ -n "$newest" ]; then
    cmd_push "$newest"
  else
    echo "Сервер дээр шөнийн нөөц алга: эхлээд  sudo systemctl start bto-backup.service"
  fi
  echo
  echo "Болсон. Шөнө бүр 02:30-ийн нөөцийн дараа сервер Google Drive руу өөрөө илгээнэ."
}

# connect: a new PC signs in again with the password from paper (restore-from-drive.sh). The
# password is right when the Drive's nights can be read with it.
cmd_connect() {
  [ "$(id -u)" = "0" ] || { echo "sudo-оор ажиллуулна" >&2; exit 1; }
  install_rclone
  local password nights
  while :; do
    read -r -s -p "Цаасан дээр бичсэн НӨӨЦИЙН НУУЦ ҮГ: " password
    echo
    [ -n "$password" ] && break
  done
  connect "$password"
  nights=$(rc lsf --dirs-only "${REMOTE}daily" 2>/dev/null | grep -cE '^20' || true)
  if [ "${nights:-0}" = "0" ]; then
    rm -f "$CONF"
    echo "Энэ нууц үгээр Drive дээрх нөөц нээгдсэнгүй (нууц үг буруу эсвэл өөр Google бүртгэл)." >&2
    echo "Дахин оролдоно уу: sudo bash deploy/store/offsite.sh connect" >&2
    exit 1
  fi
  echo "Нууц үг зөв: Drive дээр $nights шөнийн нөөц байна."
}

newest_night() {
  find "$1" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??_????' 2>/dev/null | sort | tail -n 1
}

# push <night folder>: the night, then the files written since the last push, then old nights out.
cmd_push() {
  local night=$1 stamp
  configured || { echo "Google Drive тохируулаагүй (sudo bash deploy/store/offsite.sh setup)" >&2; return 3; }
  [ -f "$night/SHA256SUMS" ] || { echo "no night folder at '$night'" >&2; return 64; }
  stamp=$(basename "$night")
  log "Drive: sending $stamp"
  rc copy "$night" "${REMOTE}daily/$stamp" --transfers 2 --retries 5 --low-level-retries 20
  # Uploaded files are written once under a random name and never changed: copy, never sync, so a
  # file lost on the box is never removed from the Drive.
  if [ -d "$BACKUP_DIR/storage" ]; then
    rc copy "$BACKUP_DIR/storage" "${REMOTE}storage" --transfers 4 --retries 5 --low-level-retries 20
  fi
  # What Bto itself let go (ADR-0312; backup.sh wrote the names) leaves the Drive too, one named
  # file at a time, into the Drive's trash where Google keeps it 30 more days. A name that is not
  # there (another folder, already gone) is nothing to do.
  if [ -s "$BACKUP_DIR/purged-keys.txt" ]; then
    local key gone=0
    while IFS= read -r key; do
      case "$key" in *[!0-9a-z.-]*|'') continue ;; esac
      if rc deletefile "${REMOTE}storage/public/$key" >/dev/null 2>&1 \
        || rc deletefile "${REMOTE}storage/private/$key" >/dev/null 2>&1; then
        gone=$((gone + 1))
      fi
    done <"$BACKUP_DIR/purged-keys.txt"
    log "Drive: $gone purged files removed"
  fi
  # Readable back: every file of the night is listed with its size on the Drive.
  rc check -q "$night" "${REMOTE}daily/$stamp" --size-only --one-way >/dev/null
  prune_remote
  log "Drive: $stamp sent"
}

# Nights older than KEEP_DAYS go, the newest one always stays. Removed files go to the Drive's
# trash, where Google keeps them 30 more days.
prune_remote() {
  local cutoff night all newest
  cutoff=$(date -d "-$KEEP_DAYS days" +%Y-%m-%d)
  all=$(rc lsf --dirs-only "${REMOTE}daily" 2>/dev/null | tr -d '/' | grep -E '^20[0-9]{2}-[0-9]{2}-[0-9]{2}_[0-9]{4}$' | sort || true)
  newest=$(printf '%s\n' "$all" | tail -n 1)
  for night in $all; do
    if [ "$night" != "$newest" ] && [[ "${night:0:10}" < "$cutoff" ]]; then
      log "Drive: removing $night (older than $KEEP_DAYS days)"
      rc purge "${REMOTE}daily/$night"
    fi
  done
}

cmd_status() {
  configured || { echo "Google Drive тохируулаагүй."; return 3; }
  echo "Drive дээрх шөнүүд:"
  rc lsf --dirs-only "${REMOTE}daily" | tr -d '/' | sort | sed 's/^/  /'
  echo "Файлууд (зураг гэх мэт):"
  rc size "${REMOTE}storage" 2>/dev/null | sed 's/^/  /' || echo "  алга"
  echo "Google Drive-ийн багтаамж:"
  rc about gdrive: 2>/dev/null | sed 's/^/  /' || true
}

# fetch <to folder> [night]: the night (the newest by default) into <to>/<night>, checked against
# its checksums, and the files into <to>/storage. Prints the night's folder.
cmd_fetch() {
  local to=$1 night=${2:-}
  configured || { echo "Google Drive тохируулаагүй." >&2; return 3; }
  if [ -z "$night" ]; then
    night=$(rc lsf --dirs-only "${REMOTE}daily" | tr -d '/' | grep -E '^20' | sort | tail -n 1)
  fi
  [ -n "$night" ] || { echo "Drive дээр шөнийн нөөц алга." >&2; return 1; }
  mkdir -p "$to/$night" "$to/storage"
  log "Drive: fetching $night" >&2
  rc copy "${REMOTE}daily/$night" "$to/$night" --transfers 4 --retries 5 >&2
  (cd "$to/$night" && sha256sum --quiet -c SHA256SUMS) >&2
  if [ "${OFFSITE_FETCH_STORAGE:-1}" = "1" ]; then
    log "Drive: fetching the files" >&2
    rc copy "${REMOTE}storage" "$to/storage" --transfers 8 --retries 5 >&2
  fi
  printf '%s\n' "$to/$night"
}

# verify: the newest night is fetched back from the Drive (without the files) and restored into the
# scratch database by restore-drill.sh. Proves the Drive copy, the password and the dump together.
cmd_verify() {
  local tmp night
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/bto-offsite-verify.XXXXXX")
  trap 'rm -rf "$tmp"' RETURN
  night=$(OFFSITE_FETCH_STORAGE=0 cmd_fetch "$tmp")
  bash "$REPO/deploy/store/restore-drill.sh" "$night"
}

# Where PostgreSQL gzips each finished WAL file (docker-compose.store.yml, archive_command).
wal_archive_dir() {
  if [ -n "${BTO_WAL_ARCHIVE:-}" ]; then printf '%s' "$BTO_WAL_ARCHIVE"; return; fi
  local mp
  mp=$(docker volume inspect bto-store_pg -f '{{.Mountpoint}}' 2>/dev/null || true)
  [ -n "$mp" ] && printf '%s/wal-archive' "$mp"
}
WAL_STATUS=${BTO_WAL_STATUS:-/var/lib/bto/wal-push.txt}

# wal: every finished WAL file goes to the Drive and leaves the box. Quiet when there is nothing.
cmd_wal() {
  local dir n
  dir=$(wal_archive_dir)
  [ -n "$dir" ] && [ -d "$dir" ] || return 0
  if ! configured; then
    # No Drive: the files are of no use without a base there; a week is kept, the disk is not filled.
    find "$dir" -maxdepth 1 -name '*.gz' -mtime +7 -delete
    return 0
  fi
  n=$(find "$dir" -maxdepth 1 -name '*.gz' | wc -l)
  mkdir -p "$(dirname "$WAL_STATUS")"
  if [ "$n" -gt 0 ]; then
    if ! rc move "$dir" "${REMOTE}wal" --include '*.gz' --transfers 2 --retries 3 --low-level-retries 10 -q; then
      echo "FAILED $(date '+%Y-%m-%d %H:%M') — $n WAL files waiting" >"$WAL_STATUS.tmp"
      chmod 644 "$WAL_STATUS.tmp"
      mv "$WAL_STATUS.tmp" "$WAL_STATUS"
      return 1
    fi
  fi
  # The first line is the time of the last successful round; the watchman reads its age.
  { echo "OK $(date '+%Y-%m-%d %H:%M') — $n sent"; } >"$WAL_STATUS.tmp"
  chmod 644 "$WAL_STATUS.tmp"
  mv "$WAL_STATUS.tmp" "$WAL_STATUS"
}

has_base() { rc lsf --dirs-only "${REMOTE}base" 2>/dev/null | grep -qE '^20'; }

# base: a physical copy of the whole centre database, the start the WAL files are replayed onto.
cmd_base() {
  configured || { echo "Google Drive тохируулаагүй" >&2; return 3; }
  local stamp tmp keep all n oldest days
  stamp=$(date +%Y-%m-%d_%H%M)
  tmp="$BACKUP_DIR/base-tmp"
  rm -rf "$tmp"
  mkdir -p "$tmp"
  log "base: pg_basebackup"
  centre_pg pg_basebackup -U "$CENTRE_USER" -D - -Ft -z -X none -c fast >"$tmp/base.tar.gz"
  gzip -t "$tmp/base.tar.gz"
  (cd "$tmp" && sha256sum base.tar.gz >SHA256SUMS)
  # The segment the backup ended in is finished at once, so the base is whole on the Drive soon.
  centre_pg psql -U "$CENTRE_USER" -d postgres -Atqc 'SELECT pg_switch_wal()' >/dev/null || true
  rc copy "$tmp" "${REMOTE}base/$stamp" --retries 5 --low-level-retries 20
  rc check -q "$tmp" "${REMOTE}base/$stamp" --size-only --one-way >/dev/null
  rm -rf "$tmp"
  log "base: $stamp sent"
  keep=${OFFSITE_BASE_KEEP:-$(store_setting OFFSITE_BASE_KEEP 2)}
  all=$(rc lsf --dirs-only "${REMOTE}base" | tr -d '/' | grep -E '^20' | sort)
  n=$(printf '%s\n' "$all" | grep -c . || true)
  for old in $(printf '%s\n' "$all" | head -n "$((n > keep ? n - keep : 0))"); do
    log "base: removing $old"
    rc purge "${REMOTE}base/$old"
  done
  # WAL older than the oldest kept base (with a day to spare) is never replayed again.
  oldest=$(rc lsf --dirs-only "${REMOTE}base" | tr -d '/' | grep -E '^20' | sort | head -n 1)
  days=$((($(date +%s) - $(date -d "${oldest:0:10}" +%s)) / 86400 + 1))
  rc delete --min-age "${days}d" "${REMOTE}wal" -q 2>/dev/null || true
}

# fetch-pitr <to>: the newest base and every WAL file into <to>/base.tar.gz and <to>/wal.
cmd_fetch_pitr() {
  local to=$1 base
  configured || { echo "Google Drive тохируулаагүй." >&2; return 3; }
  base=$(rc lsf --dirs-only "${REMOTE}base" 2>/dev/null | tr -d '/' | grep -E '^20' | sort | tail -n 1)
  [ -n "$base" ] || return 1
  mkdir -p "$to/wal"
  log "Drive: fetching base $base and the WAL files" >&2
  rc copy "${REMOTE}base/$base" "$to" --retries 5 >&2
  (cd "$to" && sha256sum --quiet -c SHA256SUMS) >&2
  rc copy "${REMOTE}wal" "$to/wal" --transfers 8 --retries 5 >&2
  printf '%s\n' "$base"
}

case "${1:-}" in
  setup) cmd_setup ;;
  connect) cmd_connect ;;
  wal) cmd_wal ;;
  base) cmd_base ;;
  has-base) configured && has_base ;;
  fetch-pitr) cmd_fetch_pitr "${2:?target folder}" ;;
  push) cmd_push "${2:?night folder}" ;;
  status) cmd_status ;;
  fetch) cmd_fetch "${2:?target folder}" "${3:-}" ;;
  verify) cmd_verify ;;
  configured) configured ;;
  *)
    sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'
    exit 64
    ;;
esac
