#!/usr/bin/env bash
# The call bridge on the Linux server (`pipewire` mode, ADR-0232 stage 3 without a PC): the line's
# Android phone is the server's Bluetooth headset. Run as the user whose desktop/PipeWire session
# owns the Bluetooth audio, from the real system's checkout:
#
#   bash ~/bto/tools/call-bridge/linux/install.sh --key 'bpl_…'      install or update, start
#   bash ~/bto/tools/call-bridge/linux/install.sh --pair-phone        Bluetooth pairing (2 minutes)
#   bash ~/bto/tools/call-bridge/linux/install.sh --code              a 6-digit code for the app
#   bash ~/bto/tools/call-bridge/linux/install.sh --doctor            what is missing
#   bash ~/bto/tools/call-bridge/linux/install.sh --uninstall
#
# Nothing here needs sudo except the packages it names when they are missing. Never prints the key.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$HERE/../windows/btobridge"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}/btocall"
export BTOCALL_HOME="${BTOCALL_HOME:-$HOME/.btocall}"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT=bto-call-bridge.service
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
PY="$DATA/venv/bin/python"

say() { printf '%s\n' "$*"; }
# The paired devices' addresses: `paired-devices` before BlueZ 5.66, `devices Paired` after.
paired() {
  local out
  out="$(bluetoothctl paired-devices 2>/dev/null || true)"
  if [[ -z "$out" || "$out" == *Invalid* ]]; then out="$(bluetoothctl devices Paired 2>/dev/null || true)"; fi
  printf '%s\n' "$out" | awk '$1 == "Device" {print $2}' | sort
}
bridge() { PYTHONPATH="$DATA/app" "$PY" -m btobridge "$@"; }

need_packages() {
  local missing=()
  command -v python3 >/dev/null || missing+=(python3)
  python3 -c 'import venv, ensurepip' 2>/dev/null || missing+=(python3-venv)
  command -v pw-dump >/dev/null && command -v pw-record >/dev/null || missing+=(pipewire-bin)
  command -v pactl >/dev/null || missing+=(pulseaudio-utils)
  command -v bluetoothctl >/dev/null || missing+=(bluez)
  if ((${#missing[@]})); then
    say "Дутуу программ байна. Эхлээд үүнийг ажиллуулна уу:"
    say "  sudo apt install -y ${missing[*]}"
    exit 2
  fi
}

install_app() {
  need_packages
  mkdir -p "$DATA/app" "$BTOCALL_HOME" "$UNIT_DIR"
  rm -rf "$DATA/app/btobridge.new"
  cp -r "$SRC" "$DATA/app/btobridge.new"
  rm -rf "$DATA/app/btobridge"
  mv "$DATA/app/btobridge.new" "$DATA/app/btobridge"
  find "$DATA/app/btobridge" -name '__pycache__' -prune -exec rm -rf {} +
  if [[ ! -x "$PY" ]]; then
    python3 -m venv "$DATA/venv"
  fi
  "$PY" -m pip install -q --disable-pip-version-check websockets==17.4 numpy==2.5.4 soxr==1.1.0
}

write_config() {
  local key="$1" server="$2"
  "$PY" - "$BTOCALL_HOME/config.json" "$key" "$server" <<'PYEOF'
import json, os, sys
path, key, server = sys.argv[1:4]
data = {}
if os.path.exists(path):
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
if key:
    data["key"] = key
data["server"] = server
data["mode"] = "pipewire"
data.setdefault("decide_s", 2.0)
tmp = path + ".tmp"
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2, ensure_ascii=False)
    f.write("\n")
os.chmod(tmp, 0o600)
os.replace(tmp, path)
PYEOF
}

write_unit() {
  cat > "$UNIT_DIR/$UNIT" <<UNITEOF
[Unit]
Description=Bto phone AI call bridge (the line's phone over the server's Bluetooth)
After=pipewire.service wireplumber.service network-online.target
Wants=pipewire.service wireplumber.service

[Service]
Environment=BTOCALL_HOME=$BTOCALL_HOME
Environment=PYTHONPATH=$DATA/app
ExecStart=$PY -m btobridge serve
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNITEOF
  systemctl --user daemon-reload
  systemctl --user enable --now "$UNIT" >/dev/null
  systemctl --user restart "$UNIT"
}

case "${1:-}" in
  --key)
    key="${2:-}"
    server="${3:-http://127.0.0.1}"
    [[ "$key" =~ ^bpl_[0-9]+_[A-Za-z0-9_-]{20,}$ ]] || { say "Түлхүүр буруу байна (bpl_… байх ёстой)."; exit 2; }
    install_app
    write_config "$key" "$server"
    write_unit
    loginctl show-user "$(id -un)" -p Linger 2>/dev/null | grep -q 'Linger=yes' \
      || say "Анхаар: сервер дахин асахад автоматаар эхлэхийн тулд: sudo loginctl enable-linger $(id -un)"
    if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q 'Status: active'; then
      say "Галт хана идэвхтэй байна. Утас холбогдохын тулд: sudo ufw allow from 192.168.1.0/24 to any port 8766 proto tcp"
    fi
    say "Суулгалаа. Дараагийн алхам: --pair-phone (Bluetooth), дараа нь --code (аппын код)."
    bridge check || true
    ;;
  --update)
    install_app
    systemctl --user restart "$UNIT"
    say "Шинэчиллээ."
    ;;
  --pair-phone)
    need_packages
    say "Утсан дээр Тохиргоо → Холболт → Bluetooth-ийг нээж, «$(hostname)» гэснийг сонгоно уу."
    say "Хослох хүсэлт гарвал утсан дээр «Хослох» дарна. 2 минут хүлээнэ..."
    before="$(paired)"
    { printf 'power on\nagent NoInputNoOutput\ndefault-agent\npairable on\ndiscoverable on\n'; sleep 120; printf 'discoverable off\nquit\n'; } \
      | bluetoothctl >/dev/null 2>&1 &
    pid=$!
    found=""
    for _ in $(seq 1 120); do
      sleep 1
      now="$(paired)"
      found="$(comm -13 <(printf '%s\n' "$before") <(printf '%s\n' "$now") | head -n1)"
      [[ -n "$found" ]] && break
    done
    kill "$pid" 2>/dev/null || true
    bluetoothctl discoverable off >/dev/null 2>&1 || true
    if [[ -z "$found" ]]; then
      say "Утас хослогдсонгүй. Дахин оролдоно уу."
      exit 1
    fi
    bluetoothctl trust "$found" >/dev/null
    "$PY" - "$BTOCALL_HOME/config.json" "$found" <<'PYEOF'
import json, os, sys
path, address = sys.argv[1:3]
with open(path, encoding="utf-8") as f:
    data = json.load(f)
data["phone_bt_address"] = address
tmp = path + ".tmp"
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2, ensure_ascii=False)
    f.write("\n")
os.replace(tmp, path)
PYEOF
    say "Утас хослогдлоо ($found). Одоо --code."
    ;;
  --code)
    bridge pair
    ;;
  --doctor)
    bridge doctor
    bridge status || true
    ;;
  --uninstall)
    systemctl --user disable --now "$UNIT" >/dev/null 2>&1 || true
    rm -f "$UNIT_DIR/$UNIT"
    systemctl --user daemon-reload || true
    rm -rf "$DATA"
    say "Устгалаа. Тохиргоо $BTOCALL_HOME-д үлдсэн (түлхүүртэй): хэрэггүй бол өөрөө устгана."
    ;;
  *)
    sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
