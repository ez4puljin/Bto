#!/usr/bin/env bash
# The store edge on an Ubuntu PC (ADR-0067, ADR-0136; docs/runbooks/edge-install.md).
# Installs Docker when it is missing, writes deploy/edge/.env with fresh local secrets (never the
# centre's: the kiosk links the edge with an admin's code), builds and starts the three containers
# and prints the kiosk's address. Run again to update after `git pull`; an existing .env is kept.
#
# An update never closes the tills (ADR-0298): both images are built while the old ones serve;
# the till server is swapped at a quiet moment (no card payment waiting, no sale in the last few
# seconds; at most EDGE_QUIET_MAX_SECONDS of waiting, 120 by default), alone, while the kiosk's
# Caddy holds the tills' requests until the new one listens (Caddyfile.edge); the kiosk itself is
# replaced only when its pages or its Caddyfile changed; a new till server that does not become
# healthy is put back to the one before at once.
#
#   bash deploy/edge/setup.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

COMPOSE_FILE=deploy/edge/docker-compose.edge.yml
ENV_FILE=deploy/edge/.env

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

random_hex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }

if [ ! -f "$ENV_FILE" ]; then
  echo "== $ENV_FILE үүсгэж байна (шинэ нууц утгууд)"
  umask 077
  cat >"$ENV_FILE" <<EOF
KIOSK_PORT=7400
EDGE_DB_PASSWORD=$(random_hex 24)
EDGE_JWT_SECRET=$(random_hex 32)
CENTRAL_API_URL=
EDGE_NODE_TOKEN=
POS_PIN_PEPPER=
EBARIMT_PROVIDER=fake
POSAPI_URL=
EBARIMT_BRANCH_NO=
EBARIMT_LOOKUP_URL=https://api.ebarimt.mn
EOF
else
  echo "== $ENV_FILE байгаа тул хэвээр үлдээлээ"
fi

PORT=$(grep -E '^KIOSK_PORT=' "$ENV_FILE" | cut -d= -f2)
PORT=${PORT:-7400}

COMPOSE=("${DOCKER[@]}" compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE")
# shellcheck source=deploy/swap-lib.sh
. deploy/swap-lib.sh
EDGE_IMAGE=bto-api:edge-local
KIOSK_IMAGE=bto-web:edge-local
EDGE_PREVIOUS=bto-api:edge-previous
KIOSK_PREVIOUS=bto-web:edge-previous

running_image() {
  local name
  name=$("${COMPOSE[@]}" ps -q "$1" 2>/dev/null | head -n 1)
  [ -n "$name" ] || return 0
  "${DOCKER[@]}" inspect "$name" --format '{{.Image}}' 2>/dev/null || true
}
image_id() { "${DOCKER[@]}" image inspect "$1" --format '{{.Id}}' 2>/dev/null || true; }

# A quiet moment at the tills (ADR-0298): no card payment waiting for the terminal's answer and no
# sale in the last QUIET_SECONDS. Waits at most EDGE_QUIET_MAX_SECONDS; then the swap goes ahead
# anyway, as the kiosk's Caddy holds the requests of the few seconds it takes.
wait_for_quiet() {
  local limit=${EDGE_QUIET_MAX_SECONDS:-120} quiet=${EDGE_QUIET_SECONDS:-15} waited=0 answer pending since
  while :; do
    answer=$("${COMPOSE[@]}" exec -T edge-db psql -U edge -d tugeel_edge -Atc \
      "SELECT (SELECT count(*) FROM edge_card_attempts WHERE status = 'PENDING'
                 AND created_at > now() - interval '10 minutes')
              || ' ' || coalesce((SELECT floor(extract(epoch FROM now() - max(sold_at)))::int
                                  FROM edge_sales), 999999)" 2>/dev/null || true)
    pending=${answer%% *}
    since=${answer##* }
    if [ -z "$answer" ]; then
      echo "   кассын өгөгдлийн санг уншиж чадсангүй; шууд сольж байна"
      return 0
    fi
    if [ "$pending" = "0" ] && [ "$since" -ge "$quiet" ] 2>/dev/null; then
      echo "   касс чөлөөтэй (сүүлийн борлуулалтаас $since сек, хүлээгдэж буй карт 0)"
      return 0
    fi
    if [ "$waited" -ge "$limit" ]; then
      echo "   $limit сек хүлээсэн ч касс завгүй хэвээр; сольж байна (хүсэлтүүд хэдэн секунд хүлээнэ)"
      return 0
    fi
    sleep 3
    waited=$((waited + 3))
  done
}

if [ -z "$(running_image edge)" ]; then
  echo "== Edge-ийг бүтээж асааж байна (эхний удаа 10-20 минут)"
  "${COMPOSE[@]}" up -d --build --wait
else
  # What runs now is the way back, before the new build takes the tags.
  if [ -n "$(image_id "$EDGE_IMAGE")" ]; then "${DOCKER[@]}" image tag "$EDGE_IMAGE" "$EDGE_PREVIOUS"; fi
  if [ -n "$(image_id "$KIOSK_IMAGE")" ]; then "${DOCKER[@]}" image tag "$KIOSK_IMAGE" "$KIOSK_PREVIOUS"; fi
  echo "== Кассын серверийн шинэ хувилбарыг бүтээж байна (касс ажилласаар байна)"
  "${COMPOSE[@]}" build edge kiosk
  "${COMPOSE[@]}" up -d --wait edge-db
  # The door first: the swap of the till server below is then made behind the Caddy that holds
  # the tills' requests (its Caddyfile may be the part that changed).
  if door_unchanged kiosk "$KIOSK_IMAGE" deploy/edge/Caddyfile.edge; then
    echo "== Посын хуудас өөрчлөгдөөгүй тул солиогүй"
  else
    echo "== Посын хуудсыг сольж байна (1 секунд орчим)"
    wait_for_quiet
    if ! "${COMPOSE[@]}" up -d --no-deps --wait --timeout 2 kiosk; then
      echo "АЛДАА: шинэ посын хуудас ажиллаж эхэлсэнгүй; өмнөх хувилбарыг буцааж тавьж байна" >&2
      if [ -n "$(image_id "$KIOSK_PREVIOUS")" ]; then
        "${DOCKER[@]}" image tag "$KIOSK_PREVIOUS" "$KIOSK_IMAGE"
        "${COMPOSE[@]}" up -d --no-deps --wait --force-recreate --timeout 2 kiosk || true
      fi
      exit 1
    fi
  fi
  if [ "$(running_image edge)" != "$(image_id "$EDGE_IMAGE")" ]; then
    echo "== Кассын чөлөөтэй мөчийг хүлээж байна"
    wait_for_quiet
    echo "== Кассын серверийг сольж байна (кассын хүсэлтүүд хэдэн секунд хүлээнэ)"
    if ! "${COMPOSE[@]}" up -d --no-deps --wait edge; then
      echo "АЛДАА: шинэ кассын сервер ажиллаж эхэлсэнгүй; өмнөх хувилбарыг буцааж тавьж байна" >&2
      if [ -n "$(image_id "$EDGE_PREVIOUS")" ]; then
        "${DOCKER[@]}" image tag "$EDGE_PREVIOUS" "$EDGE_IMAGE"
        "${COMPOSE[@]}" up -d --no-deps --wait --force-recreate edge || true
      fi
      exit 1
    fi
  else
    echo "== Кассын сервер өөрчлөгдөөгүй тул солиогүй"
  fi
fi

if command -v ufw >/dev/null 2>&1 && sudo ufw status 2>/dev/null | grep -q '^Status: active'; then
  sudo ufw allow "$PORT/tcp" >/dev/null
fi

IP=$(hostname -I 2>/dev/null | awk '{print $1}')
echo
echo "Бэлэн. Посын хуудас: http://${IP:-<энэ компьютерийн IP>}:$PORT"
echo "Анх удаа нээхэд «Төв системтэй холбох» дэлгэц гарна: төвийн хаяг, пос серверийн код,"
echo "«Супермаркет → Пос» хуудасны пос серверийн мөрөөс авсан «Холбох код»-ыг оруулна."
echo "Дараа нь энэ хаяг посын жагсаалтыг харуулна; кассчны компьютер өөрийн посыг сонгоно"
echo "(жишээ нь http://${IP:-<IP>}:$PORT/K1)."
