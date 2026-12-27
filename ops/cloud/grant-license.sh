#!/usr/bin/env bash
# A team plan given by hand (ops/cloud/README.md, step 10): a trial, or a plan offered to the pilot. A team that pays
# through Stripe is not changed here: its subscription is, in the Stripe dashboard. The person must have a TaskForce
# account, made in the desktop app or on the account pages, so that the service knows the address. Run on the service's
# machine, from the repository.
#   bash ops/cloud/grant-license.sh grant <owner email> <team name> <TRIAL|GRANTED> <seats, 2 or more> <days, 366 at most>
#   bash ops/cloud/grant-license.sh add <member email> <owner email> [MEMBER|ADMIN]
#   bash ops/cloud/grant-license.sh remove <member email>
#   bash ops/cloud/grant-license.sh show
# The desktop apps get the change within a day while they run online, or at their next start: the license is signed
# again at each renewal.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
ENV_FILE="${ENV_FILE:-$REPO/.env.cloud}"
PG_CONTAINER="${PG_CONTAINER:-taskforce-postgres-cloud}"

setting() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '"' || true; }
DB_USER="$(setting DB_USER)"; DB_USER="${DB_USER:-taskforce}"
DB_NAME="$(setting DB_NAME)"; DB_NAME="${DB_NAME:-taskforce}"

usage() { sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
psql_run() { docker exec -i "$PG_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -q "$@"; }
# The active person behind an address, or nothing.
person() { psql_run -tA -v email="$1" <<'SQL'
SELECT id FROM users WHERE lower(email) = lower(:'email') AND is_active;
SQL
}
require_person() {
  if [ -z "$(person "$1")" ]; then
    echo "[grant-license] no active account has the address $1: ask them to make their account, then run this again" >&2
    exit 1
  fi
}

case "${1:-}" in
  grant)
    [ $# -eq 6 ] || usage
    email="$2"; name="$3"; plan="$4"; seats="$5"; days="$6"
    case "$plan" in TRIAL|GRANTED) ;; *) echo "[grant-license] the plan is TRIAL or GRANTED: TEAM comes from Stripe" >&2; exit 2 ;; esac
    # The name is in the license, and the app shows it: a character at least that is not a space, a tab or a line
    # break, the rule of the database (V138).
    [[ "$name" =~ [^[:space:]] ]] || { echo "[grant-license] the team needs a name" >&2; exit 2; }
    [ "${#name}" -le 120 ] || { echo "[grant-license] the team's name: 120 characters at most" >&2; exit 2; }
    # A team is two people at least, a trial or an offered plan as the plans that will be sold. A team of 2 seats may
    # have only its owner for a while: the seats are what it may hold, not who is in it.
    # Digits, and few of them, before any comparison: the shell compares numbers it can hold only.
    [[ "$seats" =~ ^[1-9][0-9]{0,3}$ ]] && [ "$seats" -ge 2 ] || {
      echo "[grant-license] seats: 2 or more, 9999 at most. A team is two people at least; it may have only its owner for a while" >&2
      exit 2
    }
    # A year at most: a plan is renewed by running grant again before its end.
    [[ "$days" =~ ^[1-9][0-9]{0,2}$ ]] && [ "$days" -le 366 ] || {
      echo "[grant-license] days: from 1 to 366. To renew a plan, run grant again" >&2
      exit 2
    }
    require_person "$email"
    # A team that pays through Stripe keeps what its subscription says: the next webhook would undo a plan given here,
    # and the owner pays for the seats. Once its subscription has ended, a plan can be given again.
    paying="$(psql_run -tA -v email="$email" <<'SQL'
SELECT o.name FROM organizations o JOIN organization_members m ON m.organization_id = o.id AND m.role = 'OWNER'
JOIN users u ON u.id = m.user_id
WHERE lower(u.email) = lower(:'email') AND o.subscription_status IN ('active', 'trialing', 'past_due', 'unpaid');
SQL
)"
    if [ -n "$paying" ]; then
      echo "[grant-license] the team $paying pays through Stripe: change its subscription in the Stripe dashboard, or give a plan once it has ended" >&2
      exit 1
    fi
    # A person is in one team only: a member of another team leaves it first.
    elsewhere="$(psql_run -tA -v email="$email" <<'SQL'
SELECT o.name FROM organization_members m JOIN organizations o ON o.id = m.organization_id JOIN users u ON u.id = m.user_id
WHERE lower(u.email) = lower(:'email') AND m.role <> 'OWNER';
SQL
)"
    if [ -n "$elsewhere" ]; then
      echo "[grant-license] $email is in the team $elsewhere, and a person is in one team only: remove them from it first (remove $email)" >&2
      exit 1
    fi
    # Never fewer seats than the people already in the team. A team's owner is its OWNER member: the database keeps
    # it there only, one per team.
    members="$(psql_run -tA -v email="$email" <<'SQL'
SELECT count(*) FROM organization_members m
WHERE m.organization_id = (SELECT o.organization_id FROM organization_members o JOIN users u ON u.id = o.user_id
                           WHERE lower(u.email) = lower(:'email') AND o.role = 'OWNER');
SQL
)"
    if [ "${members:-0}" -gt "$seats" ]; then
      echo "[grant-license] the team of $email has $members people: give it $members seats or more, or remove someone first" >&2
      exit 1
    fi
    # The team the person owns, given this plan; when they own none, a new team with them as its owner. One statement:
    # a team is never without its owner.
    psql_run -v email="$email" -v name="$name" -v plan="$plan" -v seats="$seats" -v days="$days" <<'SQL'
WITH person AS (
  SELECT id FROM users WHERE lower(email) = lower(:'email') AND is_active
), owned AS (
  SELECT m.organization_id AS id FROM organization_members m JOIN person ON person.id = m.user_id WHERE m.role = 'OWNER'
), made AS (
  INSERT INTO organizations (uuid, name, plan, seats, paid_until, created_at, updated_at, created_by, updated_by)
  SELECT gen_random_uuid(), :'name', :'plan', :seats, (now() AT TIME ZONE 'UTC') + make_interval(days => :days),
         now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC', 'grant-license.sh', 'grant-license.sh'
  FROM person WHERE NOT EXISTS (SELECT 1 FROM owned)
  RETURNING id
), joined AS (
  INSERT INTO organization_members (organization_id, user_id, role, created_at, updated_at, created_by, updated_by)
  SELECT made.id, person.id, 'OWNER', now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC', 'grant-license.sh', 'grant-license.sh'
  FROM made, person
)
UPDATE organizations o
SET name = :'name', plan = :'plan', seats = :seats,
    paid_until = (now() AT TIME ZONE 'UTC') + make_interval(days => :days),
    updated_at = now() AT TIME ZONE 'UTC', updated_by = 'grant-license.sh'
FROM owned WHERE o.id = owned.id;
SQL
    echo "[grant-license] $name: $plan, $seats seat(s), for $days day(s), owned by $email"
    ;;
  add)
    [ $# -eq 3 ] || [ $# -eq 4 ] || usage
    member="$2"; owner="$3"; role="${4:-MEMBER}"
    case "$role" in MEMBER|ADMIN) ;; *) echo "[grant-license] the role is MEMBER or ADMIN" >&2; exit 2 ;; esac
    require_person "$member"
    require_person "$owner"
    # Refused when the team has no seat left: the seats are what the team pays for.
    result="$(psql_run -tA -v member="$member" -v owner="$owner" -v role="$role" <<'SQL'
WITH team AS (
  SELECT o.id, o.seats, (SELECT count(*) FROM organization_members m WHERE m.organization_id = o.id) AS taken
  FROM organizations o JOIN organization_members own ON own.organization_id = o.id AND own.role = 'OWNER'
  JOIN users u ON u.id = own.user_id
  WHERE lower(u.email) = lower(:'owner')
), added AS (
  INSERT INTO organization_members (organization_id, user_id, role, created_at, updated_at, created_by, updated_by)
  SELECT team.id, u.id, :'role', now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC', 'grant-license.sh', 'grant-license.sh'
  FROM team, users u
  WHERE lower(u.email) = lower(:'member') AND u.is_active AND team.taken < team.seats
  ON CONFLICT (user_id) DO NOTHING
  RETURNING 1
)
SELECT CASE
  WHEN NOT EXISTS (SELECT 1 FROM team) THEN 'no-team'
  WHEN EXISTS (SELECT 1 FROM added) THEN 'added'
  WHEN EXISTS (SELECT 1 FROM organization_members m JOIN users u ON u.id = m.user_id
               WHERE lower(u.email) = lower(:'member')) THEN 'elsewhere'
  WHEN (SELECT taken >= seats FROM team) THEN 'full'
  ELSE 'elsewhere'
END;
SQL
)"
    case "$result" in
      added) echo "[grant-license] $member joins the team of $owner as $role" ;;
      no-team) echo "[grant-license] $owner owns no team: grant one first" >&2; exit 1 ;;
      full) echo "[grant-license] the team of $owner has no seat left: grant more seats first" >&2; exit 1 ;;
      *) echo "[grant-license] $member is already in a team: remove them from it first" >&2; exit 1 ;;
    esac
    ;;
  remove)
    [ $# -eq 2 ] || usage
    psql_run -v email="$2" <<'SQL'
DELETE FROM organization_members m USING users u
WHERE m.user_id = u.id AND lower(u.email) = lower(:'email') AND m.role <> 'OWNER';
SQL
    echo "[grant-license] $2 left their team, if they were in one (an owner stays: change the team's plan instead)"
    ;;
  show)
    psql_run <<'SQL'
SELECT o.name AS team, o.plan, o.seats, to_char(o.paid_until, 'YYYY-MM-DD HH24:MI') AS "until (UTC)",
       coalesce(o.subscription_status, '') AS stripe, u.email AS person, m.role
FROM organizations o
JOIN organization_members m ON m.organization_id = o.id
JOIN users u ON u.id = m.user_id
ORDER BY o.name, m.role, u.email;
SQL
    ;;
  *) usage ;;
esac
