#!/usr/bin/env bash
# Calling Agex deploy script — installed on the VPS at /opt/callingagex/bin/deploy.sh.
#
#   deploy.sh <staging|production> <image-tag>   pull images, start, smoke test, roll back on failure
#   deploy.sh stop <staging>                     stop staging (it runs on demand only)
#
# Database migrations are NOT run here; CI runs them (as callingagex_app) before calling this.
set -euo pipefail

BASE=/opt/callingagex
COMPOSE_FILE="$BASE/docker-compose.yml"

usage() {
  echo "usage: deploy.sh <staging|production> <image-tag> | deploy.sh stop staging" >&2
  exit 2
}

ports_for() {
  case "$1" in
    production) WEB_PORT=3100; API_PORT=4100; VOICE_PORT=4300 ;;
    staging)    WEB_PORT=3200; API_PORT=4200; VOICE_PORT=4400 ;;
    *) usage ;;
  esac
}

compose() {
  docker compose -f "$COMPOSE_FILE" "$@"
}

export_env() {
  export APP_ENV="$1" IMAGE_TAG="$2" ENV_DIR="$BASE/$1" WEB_PORT API_PORT VOICE_PORT
  GHCR_OWNER="$(cat "$BASE/ghcr_owner")"
  export GHCR_OWNER
}

smoke_test() {
  local tries=45
  for ((i = 1; i <= tries; i++)); do
    if curl -fsS "http://127.0.0.1:${API_PORT}/api/ready?worker=1" >/dev/null 2>&1 &&
       curl -fsS "http://127.0.0.1:${WEB_PORT}/healthz" >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

[[ $# -eq 2 ]] || usage

if [[ "$1" == "stop" ]]; then
  [[ "$2" == "staging" ]] || { echo "only staging can be stopped this way" >&2; exit 2; }
  ports_for staging
  export_env staging "$(cat "$BASE/staging/.current_tag" 2>/dev/null || echo none)"
  compose stop
  echo "staging stopped"
  exit 0
fi

ENV_NAME="$1"
TAG="$2"
ports_for "$ENV_NAME"
[[ "$TAG" =~ ^[A-Za-z0-9._-]{1,128}$ ]] || { echo "invalid image tag" >&2; exit 2; }

STATE_FILE="$BASE/$ENV_NAME/.current_tag"
PREVIOUS_TAG="$(cat "$STATE_FILE" 2>/dev/null || true)"

echo "==> Deploying $ENV_NAME @ $TAG (previous: ${PREVIOUS_TAG:-none})"
export_env "$ENV_NAME" "$TAG"
compose pull --quiet
compose up -d --remove-orphans

if smoke_test; then
  echo "$TAG" > "$STATE_FILE"
  docker image prune -f >/dev/null 2>&1 || true
  echo "==> $ENV_NAME is healthy on $TAG"
  exit 0
fi

echo "!! Smoke test failed for $ENV_NAME @ $TAG" >&2
compose ps >&2 || true
compose logs --tail=50 api worker voice web >&2 || true

if [[ -n "$PREVIOUS_TAG" && "$PREVIOUS_TAG" != "$TAG" ]]; then
  echo "==> Rolling back to $PREVIOUS_TAG" >&2
  export_env "$ENV_NAME" "$PREVIOUS_TAG"
  compose up -d --remove-orphans
  if smoke_test; then
    echo "==> Rolled back to $PREVIOUS_TAG" >&2
  else
    echo "!! Rollback is also unhealthy — manual attention needed" >&2
  fi
fi
exit 1
