#!/usr/bin/env bash
# Forced command for the CI deploy key (/opt/callingagex/bin/ci-entry.sh).
# In ~deploy/.ssh/authorized_keys:
#   command="/opt/callingagex/bin/ci-entry.sh",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ssh-ed25519 AAAA... github-actions
#
# The CI key can ONLY run these three commands, nothing else on the server.
set -euo pipefail

read -r -a ARGS <<< "${SSH_ORIGINAL_COMMAND:-}"

case "${ARGS[0]:-}" in
  deploy)
    [[ ${#ARGS[@]} -eq 3 ]] || { echo "usage: deploy <staging|production> <tag>" >&2; exit 2; }
    exec /opt/callingagex/bin/deploy.sh "${ARGS[1]}" "${ARGS[2]}"
    ;;
  stop-staging)
    exec /opt/callingagex/bin/deploy.sh stop staging
    ;;
  *)
    echo "command not allowed" >&2
    exit 1
    ;;
esac
