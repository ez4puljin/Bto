#!/usr/bin/env bash
# The centre on the store's Ubuntu PC, beside the store edge (ADR-0186;
# docs/runbooks/store-install.md). Safe to run again: it keeps deploy/store/.env and the data.
#
#   bash deploy/store/setup.sh           build, provision, migrate; start when the database was
#                                        seeded or started before, otherwise stop and say what is next
#   bash deploy/store/setup.sh --start   the same, and start even with an empty database
#
# Secrets are made here, on the box, into deploy/store/.env (chmod 600) and are never printed.
set -euo pipefail
cd "$(dirname "$0")/../.."

COMPOSE_FILE=deploy/store/docker-compose.store.yml
ENV_FILE=deploy/store/.env
START_EMPTY=no
CI_CHECK=yes
ONLY_WEB=no
for arg in "$@"; do
  case "$arg" in
    --start) START_EMPTY=yes ;;
    # Only the office's pages changed (ADR-0204): build the web image alone and restart its door;
    # the api, the database and the migrations are left as they are.
    --only-web) ONLY_WEB=yes ;;
    # CI has not seen this commit, or its answer is not to be waited for: deploy anyway.
    --no-ci-check) CI_CHECK=no ;;
    *)
      echo "Танигдаагүй сонголт: $arg (--start, --no-ci-check, --only-web)" >&2
      exit 64
      ;;
  esac
done

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "== Docker суулгаж байна (sudo нууц үг асууж магадгүй)"
  sudo apt-get update
  sudo apt-get install -y docker.io docker-compose-v2
  sudo systemctl enable --now docker
  sudo usermod -aG docker "$USER" || true
fi

# Until the user logs in again after joining the docker group, docker needs sudo.
DOCKER=(docker)
if ! docker info >/dev/null 2>&1; then DOCKER=(sudo docker); fi
COMPOSE=("${DOCKER[@]}" compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE")
# The way back, the rolling of the app replicas and what CI said (ADR-0196); needs DOCKER, COMPOSE.
# shellcheck source=deploy/store/deploy-lib.sh
. "$(dirname "$0")/deploy-lib.sh"

random_hex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }
random_base64() { head -c "$1" /dev/urandom | base64 | tr -d '\n'; }

# Adds a variable the file does not have yet; an existing line is never changed or shown.
ensure_var() {
  local name=$1 value=$2
  if ! grep -q "^${name}=" "$ENV_FILE"; then printf '%s=%s\n' "$name" "$value" >>"$ENV_FILE"; fi
}

if [ ! -f "$ENV_FILE" ]; then
  echo "== $ENV_FILE үүсгэж байна (шинэ нууц утгууд, дэлгэцэд гарахгүй)"
  (umask 077 && : >"$ENV_FILE")
else
  echo "== $ENV_FILE байгаа тул хэвээр үлдээлээ"
fi
chmod 600 "$ENV_FILE"
ensure_var STORE_HTTP_PORT 80
ensure_var STORE_PG_PORT 15433
ensure_var STORE_PUBLIC_HOST ""
# The company's own outside names (ADR-0329); they answer once the owner's Cloudflare tunnel routes
# them here. Not secrets. An installation for another company empties them in its .env.
ensure_var STORE_PUBLIC_HOST_WEB app.bto.mn
ensure_var STORE_PUBLIC_HOST_ORGIL orgil.bto.mn
ensure_var STORE_PUBLIC_HOST_STAFF staff.bto.mn
ensure_var STORE_PUBLIC_COUNTRIES MN
ensure_var LOG_LEVEL info
ensure_var POSTGRES_PASSWORD "$(random_hex 24)"
ensure_var APP_DB_PASSWORD "$(random_hex 24)"
ensure_var MIGRATOR_DB_PASSWORD "$(random_hex 24)"
ensure_var AI_DB_PASSWORD "$(random_hex 24)"
ensure_var JWT_SECRET "$(random_hex 32)"
ensure_var AUTH_PEPPER "$(random_hex 32)"
ensure_var POS_PIN_PEPPER "$(random_hex 32)"
ensure_var AI_KEY_SECRET "$(random_base64 32)"
ensure_var ERKHET_KEY_SECRET "$(random_base64 32)"
ensure_var LLM_PROVIDER ""
ensure_var LLM_MODEL ""
ensure_var LLM_API_KEY ""
ensure_var LLM_BASE_URL ""
ensure_var BACKUP_DIR /var/backups/bto
ensure_var BACKUP_KEEP_DAYS 14
ensure_var BACKUP_USB_DIR /mnt/bto-backup
ensure_var BACKUP_USB_KEEP_DAYS 90

setting() { grep -E "^$1=" "$ENV_FILE" | head -n 1 | cut -d= -f2-; }
PORT=$(setting STORE_HTTP_PORT)
PORT=${PORT:-80}
# This PC's address on the store's LAN, where a phone on the store's Wi-Fi downloads an app update
# (ADR-0166, docs/modules/mobile.md §9); written once, and the owner may change or empty it in the file.
lan_origin() {
  local address
  address=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{ for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit } }')
  [ -n "$address" ] || return 0
  if [ "$PORT" = 80 ]; then printf 'http://%s' "$address"; else printf 'http://%s:%s' "$address" "$PORT"; fi
}
ensure_var APP_RELEASE_LAN_ORIGIN "$(lan_origin)"

FREE_GB=$(df -BG --output=avail . | tail -n 1 | tr -dc '0-9')
if [ "${FREE_GB:-0}" -lt 15 ]; then
  echo "АНХААР: дискний сул зай ${FREE_GB} GB тул бүтээхээс өмнө цэвэрлэж байна" >&2
  bash deploy/store/housekeeping.sh --quiet || true
fi

APP_VERSION=$(git rev-parse --short HEAD 2>/dev/null || echo local)
export APP_VERSION

if [ "$CI_CHECK" = "yes" ]; then
  case "$(ci_verdict)" in
    success) echo "== CI энэ хувилбарыг шалгасан: ногоон" ;;
    failure)
      echo "ЗОГСЛОО: CI энэ хувилбар дээр алдаа олсон ($APP_VERSION)." >&2
      echo "Засвар хийгээд дахин push хийнэ үү. Заавал тавих бол:  bash deploy/store/setup.sh --no-ci-check" >&2
      exit 1
      ;;
    pending) echo "== АНХААР: CI энэ хувилбарыг шалгаж дуусаагүй байна. Үргэлжлүүлж байна." ;;
    cancelled) echo "== АНХААР: CI энэ хувилбарыг шинэ push-ийн улмаас зогсоосон. Үргэлжлүүлж байна." ;;
    *) echo "== CI-ийн хариу мэдэгдэхгүй (GitHub-д нэвтрээгүй эсвэл ажиллаагүй). Үргэлжлүүлж байна." ;;
  esac
fi

# What runs now is kept as :store-previous, so rollback.sh is a retag instead of a rebuild.
keep_previous_images

if [ "$ONLY_WEB" = "yes" ]; then
  echo "== Зөвхөн вэб хуудсыг бүтээж байна — хувилбар $APP_VERSION"
  "${COMPOSE[@]}" build web
  echo "== Вэбийн хаалгыг солиж байна (1 секунд орчим)"
  open_door
  record_deployed "$APP_VERSION"
  echo "Бэлэн: вэб хуудас $APP_VERSION. Api өмнөх хувилбараараа ажиллаж байна."
  exit 0
fi

echo "== Image-үүдийг бүтээж байна (эхний удаа 10-20 минут) — хувилбар $APP_VERSION"
"${COMPOSE[@]}" build api web

echo "== Өгөгдлийн санг асааж, эрх ба хүснэгтүүдийг бэлтгэж байна"
"${COMPOSE[@]}" up -d --wait postgres
if ! "${COMPOSE[@]}" run --rm provision; then
  echo "Өгөгдлийн санд нэвтэрч чадсангүй. $ENV_FILE-ийг шинээр үүсгэсэн бол хуучин сангийн нууц үг" >&2
  echo "таарахгүй: docs/runbooks/store-install.mn.md-ийн «Алдаа гарвал» хэсгийг үз." >&2
  exit 1
fi
"${COMPOSE[@]}" run --rm migrate

# A database nobody has started holds no permissions yet: the api writes them at its first start.
STARTED=$("${COMPOSE[@]}" exec -T postgres psql -U postgres -d bto -Atc 'SELECT count(*) FROM permissions')
if [ "$STARTED" = "0" ] && [ "$START_EMPTY" = "no" ]; then
  cat <<EOF

Өгөгдлийн сан бэлэн, ХООСОН байна (хэн ч нэвтрээгүй, систем асаагаагүй).
Дараагийн алхам — хоёрын нэг:
  1. Үндсэн өгөгдлийг (бараа, харилцагч, ажилтан, үнэ, данс) хуулах:
     docs/runbooks/store-install.mn.md-ийн 3-р хэсэг. Хуулсны дараа энэ скриптийг дахин ажиллуулна.
  2. Хоосон системээр эхлэх:  bash deploy/store/setup.sh --start
EOF
  exit 0
fi

# The two apps keep answering while the centre is updated (ADR-0196): their processes are
# replaced one at a time, before the rest of the stack restarts together.
echo "== Аппын процессуудыг ээлжлэн солиж байна"
roll_service api-apps
roll_service api-reports

echo "== Төв системийг асааж байна"
start_stack
record_deployed "$APP_VERSION"

if command -v ufw >/dev/null 2>&1 && sudo -n true 2>/dev/null &&
  sudo ufw status 2>/dev/null | grep -q '^Status: active'; then
  sudo ufw allow "$PORT/tcp" >/dev/null
elif command -v ufw >/dev/null 2>&1; then
  echo "Галт хана (ufw) идэвхтэй бол нэг удаа:  sudo ufw allow $PORT/tcp"
fi

# The watchman (ADR-0195): a round every minute as this user's timer; silent until
# alerts-setup.sh has connected the owner's Telegram.
if command -v systemctl >/dev/null 2>&1 && [ "$(id -u)" != "0" ]; then
  bash "$(dirname "$0")/install-watch-timer.sh" >/dev/null 2>&1 ||
    echo "Харуулын timer суусангүй. Гараар:  bash deploy/store/install-watch-timer.sh"
fi

# The images this update replaced and their build cache are cleaned as the last step of the round
# in auto-deploy.sh (and nightly in backup.sh), not here: the till server is built next from these
# layers (ADR-0211). After an update by hand:  bash deploy/store/housekeeping.sh

IP=$(hostname -I 2>/dev/null | awk '{print $1}' || true)
SUFFIX=""
if [ "$PORT" != "80" ]; then SUFFIX=":$PORT"; fi
cat <<EOF

Бэлэн. Төв систем: http://${IP:-<энэ компьютерийн IP>}$SUFFIX   (хувилбар $APP_VERSION)
Зөвхөн дэлгүүрийн дотоод сүлжээнээс нээгдэнэ. Посын хуудас хэвээр: http://${IP:-<IP>}:7400
Нөөцлөлтийг нэг удаа тохируулна:  sudo bash deploy/store/install-backup-timer.sh
Утас руу сэрэмжлүүлгийг нэг удаа тохируулна:  bash deploy/store/alerts-setup.sh
Ямар нэг зүйл эвдэрвэл өмнөх хувилбар руу буцаах:  bash deploy/store/rollback.sh
Заавар: docs/runbooks/store-install.mn.md
EOF
