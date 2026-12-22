#!/usr/bin/env bash
# The online service's daily job (ops/cloud/README.md, step 7). In this order:
#   1. Keycloak's events of the people who deleted their account, and the sign-ins tried with an address that has no
#      account, are erased (forget-events.sql): the dump does not hold them.
#   2. The whole PostgreSQL cluster, the service's database and Keycloak's, is dumped and encrypted on the way (age), for
#      the public keys of TF_BACKUP_PUBLIC_KEYS. Nothing is written in clear, and the private key, which alone opens a
#      dump, is not on this machine. The 14 latest dumps stay here.
#   3. Every rclone remote of TF_BACKUP_REMOTES receives the new dump, then erases the ones older than 35 days: the
#      privacy policy says how long a deleted account stays in the backups. A remote that did not receive the new dump
#      erases nothing.
# A dump that only lives on the machine is not a backup: the provider can take the machine back. rclone keeps its own
# credentials, in its configuration on the machine. A failure never stops the steps that can still run; the job then
# exits 1. To restore a dump: restore.sh.
set -euo pipefail
umask 077

HERE="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="${ENV_FILE:-$HERE/../../.env.cloud}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups}"
KEEP="${KEEP:-14}"
KEEP_REMOTE_DAYS="${KEEP_REMOTE_DAYS:-35}"
CONTAINER="${PG_CONTAINER:-taskforce-postgres-cloud}"

FAILED=0
failed() {
  echo "[backup] $1" >&2
  FAILED=1
}
setting() {
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | tr -d "\"'\r"
}

# 1. Before the dump.
if docker exec -i "$CONTAINER" sh -c 'psql -U "$POSTGRES_USER" -d keycloak_prod -q -v ON_ERROR_STOP=1' \
  < "$HERE/forget-events.sql"; then
  echo "[backup] no event of a deleted account is left in Keycloak"
else
  failed "Keycloak's events of deleted accounts were not erased"
fi

# 2. The dump.
RECIPIENTS=()
for key in $(setting TF_BACKUP_PUBLIC_KEYS); do
  case "$key" in
    age1*) RECIPIENTS+=(-r "$key") ;;
    *)
      # Not printed: it could be the private key, put there by mistake.
      failed "TF_BACKUP_PUBLIC_KEYS holds something else than a public key of age (age1...): no dump"
      exit 1
      ;;
  esac
done
if [ "${#RECIPIENTS[@]}" -eq 0 ]; then
  failed "no public key in TF_BACKUP_PUBLIC_KEYS: no dump, it would be in clear"
  exit 1
fi

mkdir -p "$BACKUP_DIR"
DUMP="$BACKUP_DIR/taskforce-cluster-$(date -u +%Y%m%d-%H%M%S).sql.gz.age"
trap 'rm -f "$DUMP.partial"' EXIT
if ! docker exec "$CONTAINER" sh -c 'pg_dumpall -U "$POSTGRES_USER" --clean --if-exists' | gzip -9 \
  | age "${RECIPIENTS[@]}" > "$DUMP.partial"; then
  failed "the dump failed"
  exit 1
fi
mv "$DUMP.partial" "$DUMP"
echo "[backup] $(basename "$DUMP"), $(du -h "$DUMP" | cut -f1), encrypted for $((${#RECIPIENTS[@]} / 2)) public key(s)"

mapfile -t OLD < <(ls -1t "$BACKUP_DIR"/taskforce-cluster-*.sql.gz.age | tail -n +"$((KEEP + 1))")
if [ "${#OLD[@]}" -gt 0 ]; then rm -f "${OLD[@]}"; fi

# 3. The copies.
read -ra REMOTES <<< "$(setting TF_BACKUP_REMOTES)"
if [ "${#REMOTES[@]}" -eq 0 ]; then
  failed "no remote in TF_BACKUP_REMOTES: the dump stays on this machine only"
fi
for remote in "${REMOTES[@]}"; do
  if ! rclone copy "$DUMP" "$remote" --quiet; then
    failed "the copy to $remote failed"
  elif ! rclone delete "$remote" --include '/taskforce-cluster-*' --min-age "${KEEP_REMOTE_DAYS}d" --quiet; then
    failed "the dumps older than $KEEP_REMOTE_DAYS days were not erased from $remote"
  else
    echo "[backup] copied to $remote, where no dump is older than $KEEP_REMOTE_DAYS days"
  fi
done
exit "$FAILED"
