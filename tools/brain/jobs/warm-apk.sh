#!/usr/bin/env bash
# warm-apk.sh <variant>: right after a publish, downloads the new APK once through the outside name
# so Cloudflare's Ulaanbaatar edge keeps it (the release's own file name is cached for a year,
# ADR-0166): no phone on mobile data then waits for the store's ~9 Mbit/s line. Runs in the
# background (the job's publish does not wait), at most 15 minutes, and its result goes only to its
# own log. A phone on the store's Wi-Fi does not need it: it downloads from the LAN copy
# (docs/modules/mobile.md §9).
set -u
variant=${1:?variant}
host=${BTO_PUBLIC_URL:-https://app.puljika.site}
log=${XDG_STATE_HOME:-$HOME/.local/state}/bto-jobs/warm-$variant.log
mkdir -p "$(dirname "$log")"
setsid bash -c '
  sleep 5
  {
    echo "== $(date "+%F %T") warm $0"
    curl -sSL --max-time 900 -o /dev/null \
      -w "status=%{http_code} bytes=%{size_download} seconds=%{time_total} url=%{url_effective}\n" \
      "$0" || echo "curl failed ($?)"
  } >>"$1" 2>&1
' "$host/api/v1/app-releases/$variant/apk" "$log" </dev/null >/dev/null 2>&1 &
echo "warming the Cloudflare cache in the background ($log)"
