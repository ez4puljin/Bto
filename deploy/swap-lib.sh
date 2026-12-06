#!/usr/bin/env bash
# Shared by deploy/store/deploy-lib.sh and deploy/edge/setup.sh (ADR-0298). Sourced after DOCKER
# and COMPOSE are set, never run on its own.
#
# A door (the centre's `web`, the tills' `kiosk`) is a Caddy serving the pages built into its
# image. Every update rebuilt the image and so restarted the door, closing it for one or two
# seconds for everyone, although the pages were the same. door_unchanged says when nothing the
# door serves or reads changed, so the update leaves the running door alone.

# The digest of the pages under /srv: of a running container (`ctr <name>`) or of an image
# (`img <ref>`). Empty when it cannot be read.
pages_digest() {
  local what=$1 ref=$2 script='cd /srv && find . -type f -exec sha256sum {} + | sort | sha256sum'
  if [ "$what" = ctr ]; then
    "${DOCKER[@]}" exec "$ref" sh -c "$script" 2>/dev/null | cut -c1-64 || true
  else
    "${DOCKER[@]}" run --rm --entrypoint sh "$ref" -c "$script" 2>/dev/null | cut -c1-64 || true
  fi
}

# True when the running door of <service> serves the same pages as <image>, reads the same
# <caddyfile> and has the same compose settings (environment, ports, mounts), so recreating it
# would change nothing but its image id. False when anything cannot be read: then it is replaced.
door_unchanged() {
  local service=$1 image=$2 caddyfile=$3 name want have running built
  name=$("${COMPOSE[@]}" ps -q "$service" 2>/dev/null | head -n 1)
  [ -n "$name" ] || return 1
  want=$("${COMPOSE[@]}" config --hash "$service" 2>/dev/null | awk '{print $2}')
  have=$("${DOCKER[@]}" inspect "$name" --format '{{index .Config.Labels "com.docker.compose.config-hash"}}' 2>/dev/null)
  [ -n "$want" ] && [ "$want" = "$have" ] || return 1
  # A mounted Caddyfile that git replaced is a new file the container does not see.
  "${DOCKER[@]}" exec "$name" cat /etc/caddy/Caddyfile 2>/dev/null | cmp -s - "$caddyfile" || return 1
  running=$(pages_digest ctr "$name")
  built=$(pages_digest img "$image")
  [ -n "$running" ] && [ "$running" = "$built" ]
}
