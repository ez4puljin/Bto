#!/usr/bin/env bash
# A new PC from nothing: the program from GitHub, the data from the owner's Google Drive (ADR-0291).
# For the day the store's server is lost with everything on it (docs/runbooks/store-install.md §9).
#
# On the new PC (Ubuntu, the same address 192.168.1.250 on the router, signed in as the account
# that will run Bto, e.g. nvme-server):
#
#   sudo apt-get install -y git
#   git clone https://github.com/ez4puljin/Bto.git ~/bto && cd ~/bto
#   bash deploy/store/restore-from-drive.sh
#
# It asks for two things: the Google sign-in (a browser on this PC, or from another PC through
# `ssh -t -L 53682:127.0.0.1:53682 <user>@<this PC> "cd ~/bto && bash deploy/store/restore-from-drive.sh"`)
# and the backup password from paper. Then it fetches the newest night and the files, puts the
# settings back, builds the version of that night, restores the centre's and the till server's
# databases and the files, moves to the current main, starts everything and sets up the nightly
# backup again. One to three hours, most of it the first build and the files' download.
#
# It refuses a PC where Bto's database already exists: it is never a way to overwrite live data.
set -Eeuo pipefail
cd "$(dirname "$0")/../.."
REPO=$(pwd)
trap 'echo "ЗОГСЛОО: мөр $LINENO дээр алдаа гарлаа. Дээрх мессежийг Claude-д илгээнэ үү." >&2' ERR

if [ "$(id -u)" = "0" ]; then
  echo "sudo-гүйгээр, Bto-г ажиллуулах хэрэглэгчээр ажиллуулна: bash deploy/store/restore-from-drive.sh" >&2
  exit 1
fi
step() { printf '\n== %s\n' "$*"; }

step "1/9 Шалгаж байна"
sudo -v
if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "Docker суулгаж байна"
  sudo apt-get update -qq
  sudo apt-get install -y -qq docker.io docker-compose-v2
  sudo systemctl enable --now docker
  sudo usermod -aG docker "$USER"
fi
if ! docker info >/dev/null 2>&1; then
  # Joined the docker group in this run: carry on inside the group without logging out.
  if [ -z "${BTO_RESTORE_SG:-}" ] && command -v sg >/dev/null 2>&1; then
    exec sg docker -c "BTO_RESTORE_SG=1 bash '$REPO/deploy/store/restore-from-drive.sh'"
  fi
  echo "Docker ажиллахгүй байна. Гараад дахин нэвтэрч, энэ командыг дахин ажиллуулна уу." >&2
  exit 1
fi
if docker volume inspect bto-store_pg >/dev/null 2>&1; then
  echo "Энэ PC дээр Bto-гийн өгөгдлийн сан аль хэдийн байна. Сэргээлт зөвхөн шинэ, хоосон PC дээр хийгдэнэ." >&2
  echo "(Ажиллаж буй системийг дарж бичихгүйн тулд зогслоо.)" >&2
  exit 1
fi

step "2/9 Google Drive-д нэвтэрч, нөөцийн нууц үгийг оруулна"
sudo bash deploy/store/offsite.sh connect

step "3/9 Хамгийн сүүлийн нөөцийг Drive-аас татаж байна"
WORK="$HOME/bto-restore"
NIGHT=$(sudo bash deploy/store/offsite.sh fetch "$WORK" | tail -n 1)
# The last minutes too (ADR-0293): the newest weekly base and every WAL file after it.
PITR=""
if BASE=$(sudo bash deploy/store/offsite.sh fetch-pitr "$WORK/pitr" | tail -n 1) && [ -n "$BASE" ]; then
  PITR="$WORK/pitr"
  echo "Суурь хуулбар: $BASE, өөрчлөлтийн файл: $(find "$PITR/wal" -name '*.gz' | wc -l)"
else
  echo "Drive дээр суурь хуулбар алга: шөнийн нөөцөөр сэргээнэ."
fi
sudo chown -R "$(id -u):$(id -g)" "$WORK"
chmod 700 "$WORK"
echo "Нөөц: $(basename "$NIGHT")"

step "4/9 Тохиргоо, нууц түлхүүрүүдийг буцааж тавьж байна"
umask 077
cp "$NIGHT/store.env" deploy/store/.env
if [ -f "$NIGHT/edge.env" ]; then cp "$NIGHT/edge.env" deploy/edge/.env; fi
chmod 600 deploy/store/.env deploy/edge/.env 2>/dev/null || true
COMMIT=$(tr -dc '0-9a-f' <"$NIGHT/commit.txt" 2>/dev/null || true)
# The base and WAL bring the database to its last minutes, so the current main fits it; the night's
# dump fits the night's version.
if [ -n "$PITR" ]; then COMMIT=""; fi
if [ -n "$COMMIT" ]; then
  git fetch -q origin
  git checkout -q --detach "$COMMIT"
  echo "Тэр шөнийн хувилбар: $COMMIT"
fi

# shellcheck source=deploy/store/lib.sh
. deploy/store/lib.sh

step "5/9 Програмыг бүтээж байна (20-40 минут)"
bash deploy/store/setup.sh --no-ci-check

step "6/9 Төв системийн өгөгдлийг сэргээж байна"
"${STORE_COMPOSE[@]}" stop api api-apps api-reports worker web >/dev/null 2>&1 || true
if [ -n "$PITR" ]; then
  echo "Суурь хуулбар дээр өөрчлөлтүүдийг дараалан тавьж байна"
  "${STORE_COMPOSE[@]}" stop postgres
  docker run --rm -v bto-store_pg:/var/lib/postgresql -v "$PITR":/pitr:ro \
    -v "$REPO/deploy/store/pitr-prepare.sh":/pitr-prepare.sh:ro postgres:18 bash /pitr-prepare.sh
  "${STORE_COMPOSE[@]}" up -d postgres
  for _ in $(seq 1 360); do
    state=$("${STORE_COMPOSE[@]}" exec -T postgres psql -U postgres -d postgres -Atc 'SELECT pg_is_in_recovery()' 2>/dev/null || true)
    [ "$state" = "f" ] && break
    sleep 5
  done
  if [ "$state" != "f" ]; then
    echo "Өөрчлөлтүүдийг тавьж дуусгасангүй (30 минут). docker logs bto-store-postgres-1 -ийг Claude-д илгээнэ үү." >&2
    exit 1
  fi
  "${STORE_COMPOSE[@]}" exec -T postgres psql -U postgres -d postgres -qc 'ALTER SYSTEM RESET restore_command' -c 'ALTER SYSTEM RESET recovery_target_action' -c 'SELECT pg_reload_conf()' >/dev/null
  "${STORE_COMPOSE[@]}" exec -T postgres psql -U postgres -d bto -Atc "SELECT 'Сүүлийн гүйлгээний цаг: ' || coalesce(max(created_at)::text, '-') FROM audit_log" 2>/dev/null || true
else
  "${STORE_COMPOSE[@]}" exec -T postgres dropdb -U postgres --if-exists bto
  "${STORE_COMPOSE[@]}" exec -T postgres createdb -U postgres -T template0 -E UTF8 --locale-provider=icu --icu-locale=und bto
  "${STORE_COMPOSE[@]}" exec -T postgres pg_restore -U postgres -d bto --exit-on-error <"$NIGHT/centre.dump"
fi
"${STORE_COMPOSE[@]}" run --rm provision
echo "Зураг, файлуудыг буцааж хуулж байна"
docker run --rm -v bto-store_storage:/data/storage -v "$WORK/storage":/from:ro bto-api:store-local cp -a /from/. /data/storage/

step "7/9 Системийг асааж, одоогийн хувилбар руу шилжүүлж байна"
bash deploy/store/setup.sh --no-ci-check
if [ -n "$COMMIT" ]; then
  git checkout -q main
  git pull -q --ff-only origin main
  bash deploy/store/setup.sh --no-ci-check
fi

step "8/9 Посын серверийг сэргээж байна"
if [ -f "$NIGHT/edge.dump" ] && [ -f deploy/edge/.env ]; then
  bash deploy/edge/setup.sh
  "${EDGE_COMPOSE[@]}" stop kiosk edge
  "${EDGE_COMPOSE[@]}" exec -T edge-db dropdb -U edge --if-exists tugeel_edge
  "${EDGE_COMPOSE[@]}" exec -T edge-db createdb -U edge -T template0 -E UTF8 tugeel_edge
  "${EDGE_COMPOSE[@]}" exec -T edge-db pg_restore -U edge -d tugeel_edge --exit-on-error <"$NIGHT/edge.dump"
  bash deploy/edge/setup.sh
else
  echo "Нөөцөд посын сервер алга: алгасав."
fi

step "9/9 Гаднын хаяг (Cloudflare), шөнийн нөөцлөлт, автомат шинэчлэлт"
CF_NOTE="Cloudflare: нөөцөд алга. app.puljika.site-ийг Cloudflare-ийн хянах самбараас энэ PC руу дахин холбоно."
if [ -f "$NIGHT/cloudflared.tgz" ]; then
  tar -C "$HOME" -xzf "$NIGHT/cloudflared.tgz"
  if ! command -v cloudflared >/dev/null 2>&1; then
    tmp=$(mktemp -d)
    curl -fsSL -o "$tmp/cloudflared.deb" https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb
    sudo dpkg -i "$tmp/cloudflared.deb" >/dev/null
    rm -rf "$tmp"
  fi
  if [ -f "$HOME/.config/systemd/user/cloudflared.service" ]; then
    sudo loginctl enable-linger "$USER" || true
    systemctl --user daemon-reload
    systemctl --user enable --now cloudflared
    CF_NOTE="Cloudflare: сэргээсэн (app.puljika.site хэдэн минутын дараа нээгдэнэ)."
  else
    CF_NOTE="Cloudflare: тохиргоо ~/.cloudflared-д буцсан, үйлчилгээг гараар асаана."
  fi
fi
sudo bash deploy/store/install-backup-timer.sh >/dev/null
bash deploy/store/install-auto-deploy-timer.sh >/dev/null || echo "Автомат шинэчлэлт суусангүй: bash deploy/store/install-auto-deploy-timer.sh"
sudo bash deploy/store/restore-drill.sh >/dev/null 2>&1 || true

trap - ERR
cat <<EOF

=====================================================================
 СЭРГЭЭЛТ ДУУСЛАА. Нөөц: $(basename "$NIGHT")
 - $CF_NOTE
 - Шөнийн нөөцлөлт болон Google Drive руу илгээх нь дахин ажиллана.
 - Тэр шөнөөс хойш хийсэн гүйлгээ байхгүй: e-Barimt-ийн баримтаас нөхнө.
 - Кассын компьютерууд хуучин хаягаар (192.168.1.250) өөрөө холбогдоно.
 Нөөцийн хуулбар $WORK-д байна; шалгасны дараа устгаж болно.
=====================================================================
EOF
