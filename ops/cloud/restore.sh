#!/usr/bin/env bash
# Puts back a dump made by backup.sh. It REPLACES everything: the accounts, the service's database and Keycloak's.
#
# The dump is decrypted on the computer that holds the private key, which never comes to this machine, and arrives here
# through SSH, on the standard input (ops/cloud/README.md, step 7):
#   age -d -i taskforce-backup.key <dump>.sql.gz.age | ssh ubuntu@<machine> 'bash ~/taskforce/ops/cloud/restore.sh'
#
# Nothing is touched before the whole dump has arrived and is known to be complete. The service stops for the time of
# the restoration, and starts again only if it succeeded.
set -euo pipefail
umask 077

CONTAINER="${PG_CONTAINER:-taskforce-postgres-cloud}"
read -ra CLIENTS <<< "${PG_CLIENTS:-taskforce-backend-cloud taskforce-keycloak-cloud}"

DUMP="$(mktemp)"
trap 'rm -f "$DUMP"' EXIT
cat > "$DUMP"
END="$(gunzip < "$DUMP" 2> /dev/null | tail -n 5 || true)"
if ! gunzip -t < "$DUMP" 2> /dev/null || [[ "$END" != *"cluster dump complete"* ]]; then
  echo "[restore] this is not a complete dump: nothing was changed" >&2
  exit 1
fi

echo "[restore] stopping ${CLIENTS[*]}"
docker stop "${CLIENTS[@]}" > /dev/null
# The dump also recreates its administrator, who is the one restoring it: those two lines alone are left out.
if ! gunzip < "$DUMP" | sed -E '/^(DROP ROLE IF EXISTS|CREATE ROLE) postgres;$/d' \
  | docker exec -i "$CONTAINER" sh -c 'psql -U "$POSTGRES_USER" -d postgres -q -v ON_ERROR_STOP=1' > /dev/null; then
  echo "[restore] the restoration failed half-way: the service stays stopped. Run it again, with this dump or another." >&2
  exit 1
fi
echo "[restore] starting ${CLIENTS[*]}"
docker start "${CLIENTS[@]}" > /dev/null
echo "[restore] done: the service answers again in a minute or two"
