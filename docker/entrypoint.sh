#!/bin/sh
# Railway mounts volumes owned by root. Give the data directory to the
# unprivileged node user, then run the agent as that user.
set -eu

DATA_DIR="${DATA_DIR:-/data}"
mkdir -p "$DATA_DIR"

if [ "$(id -u)" -eq 0 ]; then
  chown -R node:node "$DATA_DIR"
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi

exec "$@"
