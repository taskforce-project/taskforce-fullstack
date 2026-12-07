#!/usr/bin/env bash
# The online service's daily backup (ops/cloud/README.md, step 7): the whole PostgreSQL cluster, the service's database
# and Keycloak's, with the 14 latest dumps kept on the machine (ops/backup/pg_backup.sh), then a copy of the new dump to
# every rclone remote named in TF_BACKUP_REMOTES (.env.cloud). A backup that only lives on the machine is not one: the
# provider can take the machine back. rclone keeps its own credentials, in its configuration on the machine.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
ENV_FILE="${ENV_FILE:-$REPO/.env.cloud}"
export BACKUP_DIR="${BACKUP_DIR:-$HOME/backups}"
export KEEP="${KEEP:-14}"
export PG_CONTAINER="${PG_CONTAINER:-taskforce-postgres-cloud}"

bash "$REPO/ops/backup/pg_backup.sh"

REMOTES="$(grep -E '^TF_BACKUP_REMOTES=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- | tr -d '"' || true)"
if [ -z "$REMOTES" ]; then
  echo "[backup] no remote in TF_BACKUP_REMOTES: the dump stays on this machine only" >&2
  exit 1
fi

LATEST="$(ls -1t "$BACKUP_DIR"/taskforce-cluster-*.sql.gz | head -n 1)"
FAILED=0
for remote in $REMOTES; do
  if rclone copy "$LATEST" "$remote" --quiet; then
    echo "[backup] copied $(basename "$LATEST") to $remote"
  else
    echo "[backup] the copy to $remote failed" >&2
    FAILED=1
  fi
done
exit "$FAILED"
