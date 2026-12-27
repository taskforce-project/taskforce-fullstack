#!/usr/bin/env bash
# Does the online service hold what ops/cloud/README.md and the privacy policy say? The PostgreSQL, the Keycloak and the
# backend of docker-compose.cloud.yml, started with throwaway secrets in a compose project of their own:
#   - each database opens to its own user only, and to the administrator from its container only;
#   - the backend manages the accounts with its own account, which can do nothing else in Keycloak;
#   - a person signs up, signs in, connects a computer, gets the license of a team given by hand, signed for that
#     computer with the key of ops/cloud/license-key.sh, takes a copy of their data, chooses a new password, which signs
#     the computer out, and deletes their account, which erases their team: neither their e-mail address nor their IP
#     address is in the logs, and after the daily job nothing in the databases names them;
#   - the address of an unfinished sign-up is erased after 7 days, a team 90 days after the end of its plan, Keycloak's
#     events after 30, and every container's log has a maximum size;
#   - the daily dump is encrypted, the old ones are erased here and on the remotes, and a dump can be put back.
# The CI runs it (.github/workflows/cloud-service.yml). By hand, from the root of the repository, with Docker, openssl,
# age and rclone, on any machine but the server: bash ops/cloud/check-service.sh
#
#   CHECK_OVERRIDE  one more compose file, to try another image
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# One project per run: its volume has the secrets of that run.
PROJECT=taskforce-cloud-check-$$
POSTGRES=taskforce-postgres-cloud
KEYCLOAK=taskforce-keycloak-cloud
BACKEND=taskforce-backend-cloud
# Docker and bash read the same files, on Windows too.
export MSYS_NO_PATHCONV=1

if docker ps -a --format '{{.Names}}' | grep -qx "$POSTGRES"; then
  echo "This machine already has a $POSTGRES container: the check starts its own, under the same names" >&2
  exit 1
fi

# Throwaway secrets, configuration and dumps, left to the system's cleaning of its temporary folder.
WORK="$(mktemp -d)"
mkdir "$WORK/backups" "$WORK/remote"
native() { if command -v cygpath > /dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
draw() { openssl rand -hex 24; }
DB_PASSWORD="$(draw)"
KEYCLOAK_DB_PASSWORD="$(draw)"
cat > "$WORK/env" <<EOF
TF_CLOUD_TAG=check
DB_PASSWORD=$DB_PASSWORD
KEYCLOAK_DB_PASSWORD=$KEYCLOAK_DB_PASSWORD
KEYCLOAK_ADMIN_USERNAME=admin
KEYCLOAK_ADMIN_PASSWORD=$(draw)
KEYCLOAK_CLIENT_SECRET=$(draw)
TF_ENCRYPTION_KEY=$(openssl rand -base64 32)
TF_HUMAN_CHALLENGE_SECRET=$(draw)
MAIL_HOST=127.0.0.1
MAIL_PORT=9
CLOUDFLARE_TUNNEL_ID=check
TF_BACKUP_REMOTES="$WORK/remote"
EOF
cat > "$WORK/override.yml" <<'EOF'
services:
  keycloak:
    environment:
      # Its cleaning of old events, every 5 seconds instead of 15 minutes.
      KC_SPI_SCHEDULED__INTERVAL: "5"
  backend:
    environment:
      # There is no mail server here: the codes are read in the log.
      OTP_DEV_FALLBACK_LOG: "true"
      # The nightly erasing (RetentionScheduler), every 10 seconds.
      TASKFORCE_RETENTION_CRON: "*/10 * * * * *"
EOF

compose() {
  docker compose -p "$PROJECT" -f "$(native "$ROOT/docker-compose.cloud.yml")" -f "$(native "$WORK/override.yml")" \
    ${CHECK_OVERRIDE:+-f "$(native "$CHECK_OVERRIDE")"} --env-file "$(native "$WORK/env")" "$@"
}
stop() {
  status=$?
  if [ "$status" -ne 0 ]; then
    for name in "$POSTGRES" "$KEYCLOAK" "$BACKEND"; do
      echo "----- the end of $name's log"
      docker logs --tail 40 "$name" 2>&1 || true
    done
  fi
  compose down -v > /dev/null 2>&1 || true
}
trap stop EXIT

FAILURES=0
ok() { echo "ok    $1"; }
wrong() {
  echo "FAIL  $1"
  FAILURES=$((FAILURES + 1))
}
# expect <what is checked> <wanted> <got>
expect() { if [ "$2" = "$3" ]; then ok "$1"; else wrong "$1: expected '$2', got '$3'"; fi; }

wait_for() {
  for _ in $(seq 1 100); do
    case "$(docker inspect -f '{{.State.Health.Status}}' "$1" 2> /dev/null)" in healthy) return 0 ;; esac
    sleep 3
  done
  echo "$1 did not start" >&2
  return 1
}
# In the databases, as the administrator, from their container.
keycloak_db() { docker exec "$POSTGRES" psql -U postgres -d keycloak_prod -At -c "$1"; }
service_db() { docker exec "$POSTGRES" psql -U postgres -d taskforce -At -c "$1"; }
# From the network, with a password: who one is, or nothing.
connect() {
  docker exec -e PGPASSWORD="$2" "$POSTGRES" psql -h postgres -U "$1" -d "$3" -At \
    -c "select current_user || case when rolsuper then ', administrator' else '' end from pg_roles where rolname = current_user" \
    2> /dev/null || true
}
# The API, as Cloudflare calls it: a JSON answer, then its status on the last line.
PERSON=ada.lovelace@example.com
ADDRESS=203.0.113.7
api() {
  local method="$1" path="$2"
  shift 2
  docker exec "$BACKEND" curl -s -w '\n%{http_code}' -X "$method" -H 'Content-Type: application/json' \
    -H "CF-Connecting-IP: $ADDRESS" "$@" "http://localhost:8080$path" || true
}
status_of() { tail -n 1 <<< "$1"; }
field() { sed -n "s/.*\"$2\":\"\([^\"]*\)\".*/\1/p" <<< "$1" | head -n 1; }

echo "--- the license key"
# Drawn as on the server (ops/cloud/README.md, step 10), into this run's settings: a throwaway key.
if ENV_FILE="$WORK/env" bash "$ROOT/ops/cloud/license-key.sh" > "$WORK/license-key.log" 2>&1; then
  ok "the license key is drawn"
else
  wrong "the license key was not drawn: $(tail -n 1 "$WORK/license-key.log")"
fi
LICENSE_KEY_ID="$(sed -n 's/.*key id: //p' "$WORK/license-key.log")"
LICENSE_PUBLIC_KEY="$(tail -n 1 "$WORK/license-key.log")"
SIGNING_KEY="$(sed -n 's/^TF_LICENSE_SIGNING_KEY=//p' "$WORK/env")"
expect "the private key is in the settings, and not printed" "1 0" \
  "$(grep -c '^TF_LICENSE_SIGNING_KEY=.' "$WORK/env" || true) $(grep -cF "${SIGNING_KEY:-no key}" "$WORK/license-key.log" || true)"
if ENV_FILE="$WORK/env" bash "$ROOT/ops/cloud/license-key.sh" > /dev/null 2>&1; then
  wrong "it replaced a key that the apps trust"
else
  expect "a second key is refused, the first one stays" "$SIGNING_KEY" "$(sed -n 's/^TF_LICENSE_SIGNING_KEY=//p' "$WORK/env")"
fi
# Stopped while it writes the settings (here, awk fails): the file it was writing, which holds the key, goes too.
mkdir -p "$WORK/failing"
printf '#!/bin/sh\nexit 1\n' > "$WORK/failing/awk"
chmod +x "$WORK/failing/awk"
printf 'DB_USER=taskforce\n' > "$WORK/half.env"
if ENV_FILE="$WORK/half.env" PATH="$WORK/failing:$PATH" bash "$ROOT/ops/cloud/license-key.sh" > /dev/null 2>&1; then
  wrong "a key was drawn without its settings written"
else
  expect "a key that could not be written leaves nothing behind" "0 0" \
    "$(find "$WORK" -maxdepth 1 -name 'half.env.license-key.*' | wc -l | tr -d ' ') $(grep -c '^TF_LICENSE_SIGNING_KEY=' "$WORK/half.env" || true)"
fi
expect "git ignores the next key's settings, and the files the script writes" 3 \
  "$(git -C "$ROOT" check-ignore .env.cloud.next .env.cloud.license-key.42 .env.cloud.next.license-key.42 | wc -l | tr -d ' ')"

echo "--- the logs' size"
# Eight spaces: a service's own setting, not the shared block they all take it from.
expect "every container's log is bounded" "$(compose config --services | wc -l | tr -d ' ')" \
  "$(compose config | grep -c '^        max-size: 10m')"

echo "--- starting (a few minutes)"
compose up -d postgres keycloak backend
wait_for "$KEYCLOAK"
wait_for "$BACKEND"

echo "--- the databases"
expect "the service's user opens its database" taskforce "$(connect taskforce "$DB_PASSWORD" taskforce)"
expect "and not Keycloak's" "" "$(connect taskforce "$DB_PASSWORD" keycloak_prod)"
expect "Keycloak's user opens its database" keycloak "$(connect keycloak "$KEYCLOAK_DB_PASSWORD" keycloak_prod)"
expect "and not the service's" "" "$(connect keycloak "$KEYCLOAK_DB_PASSWORD" taskforce)"
expect "the administrator does not answer on the network" "" "$(connect postgres "$DB_PASSWORD" postgres)"
expect "Keycloak holds 10 connections at most" 10 \
  "$(docker exec "$KEYCLOAK" /opt/keycloak/bin/kc.sh show-config | sed -n 's/.*kc.db-pool-max-size = *\([0-9]*\).*/\1/p' | head -n 1)"

echo "--- the backend's account in Keycloak"
# shellcheck disable=SC2016 # read by the container's shell
KCADM='/opt/keycloak/bin/kcadm.sh config credentials --config /tmp/check.config --server http://localhost:8080 \
  --realm taskforce-prod --client taskforce-api --secret "$KEYCLOAK_CLIENT_SECRET" > /dev/null 2>&1; \
  /opt/keycloak/bin/kcadm.sh "$@" --config /tmp/check.config > /dev/null 2>&1 && echo allowed || echo refused'
keycloak_as_backend() { docker exec "$KEYCLOAK" bash -c "$KCADM" kcadm "$@"; }
expect "it reads the accounts" allowed "$(keycloak_as_backend get users -r taskforce-prod)"
expect "it cannot change the realm" refused "$(keycloak_as_backend update realms/taskforce-prod -s registrationAllowed=true)"
expect "it cannot create a client" refused "$(keycloak_as_backend create clients -r taskforce-prod -s clientId=other)"
expect "it cannot give itself another role" refused "$(keycloak_as_backend add-roles -r taskforce-prod \
  --uusername service-account-taskforce-api --cclientid realm-management --rolename realm-admin)"
expect "it cannot read the master realm" refused "$(keycloak_as_backend get users -r master)"

echo "--- Keycloak's own pages"
# The service resets a password with a code sent by e-mail: the realm serves no reset page of its own.
expect "Keycloak's own password reset is off" 400 "$(docker exec "$BACKEND" curl -s -o /dev/null -w '%{http_code}' \
  'http://keycloak:8080/realms/taskforce-prod/login-actions/reset-credentials?client_id=taskforce-api')"

echo "--- a person signs up, signs in and deletes their account"
FIRST_PASSWORD="$(draw)"
PASSWORD="$(draw)"
# sign_up <challenge> <password> asks for a code, confirm <code> <password> creates the account.
sign_up() {
  api POST /api/auth/register -d "{\"email\":\"$PERSON\",\"password\":\"$2\",\"firstName\":\"Ada\",\"lastName\":\"Lovelace\",\"challengeToken\":\"$1\"}"
}
confirm() {
  api POST /api/auth/verify-otp -d "{\"email\":\"$PERSON\",\"otpCode\":\"$1\",\"password\":\"$2\",\"firstName\":\"Ada\",\"lastName\":\"Lovelace\"}"
}
accounts() { keycloak_db "select count(*) from user_entity where username = '$PERSON'"; }
# The code of the last e-mail that could not leave.
last_code() { docker logs "$BACKEND" 2>&1 | sed -n 's/.*\[OTP dev-fallback\].* = \([0-9]\{6\}\) .*/\1/p' | tail -n 1; }
sign_in() { api POST /api/auth/login -d "{\"email\":\"$PERSON\",\"password\":\"$1\"}"; }
expect "no code without the sign-up challenge" 400 "$(status_of "$(sign_up '' "$FIRST_PASSWORD")")"
CHALLENGE="$(field "$(api GET /api/auth/challenge)" token)"
# The challenge refuses a form sent faster than a person.
sleep 5
expect "the sign-up is accepted" 201 "$(status_of "$(sign_up "$CHALLENGE" "$FIRST_PASSWORD")")"
FIRST_CODE="$(last_code)"
expect "no account before the code" 0 "$(accounts)"
expect "and no sign-in" 401 "$(status_of "$(sign_in "$FIRST_PASSWORD")")"
expect "signing up again, with another password, is accepted" 201 "$(status_of "$(sign_up "$CHALLENGE" "$PASSWORD")")"
expect "only the latest code works" 400 "$(status_of "$(confirm "$FIRST_CODE" "$PASSWORD")")"
expect "it creates the account" 200 "$(status_of "$(confirm "$(last_code)" "$PASSWORD")")"
expect "a single one" 1 "$(accounts)"
expect "with the password typed with the code" 401 "$(status_of "$(sign_in "$FIRST_PASSWORD")")"
SESSION="$(sign_in "$PASSWORD")"
expect "the person signs in" 200 "$(status_of "$SESSION")"
TOKEN="$(field "$SESSION" accessToken)"
expect "and reads their account" 200 "$(status_of "$(api GET /api/users/me -H "Authorization: Bearer $TOKEN")")"
# The desktop app: a code for its challenge (PKCE), then the code for a session.
VERIFIER="$(openssl rand -hex 32)"
PROOF="$(printf %s "$VERIFIER" | openssl dgst -sha256 -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=')"
RETURN=http://127.0.0.1:47812/callback
GRANT="$(field "$(api POST /api/users/me/desktop-sessions/authorize -H "Authorization: Bearer $TOKEN" \
  -d "{\"codeChallenge\":\"$PROOF\",\"redirectUri\":\"$RETURN\",\"state\":\"$(draw)\"}")" redirectUrl | sed 's/.*[?&]code=\([^&]*\).*/\1/')"
OPENED="$(api POST /api/auth/desktop/token \
  -d "{\"code\":\"$GRANT\",\"codeVerifier\":\"$VERIFIER\",\"redirectUri\":\"$RETURN\",\"deviceName\":\"Lovelace laptop\"}")"
expect "the desktop app opens its session" 200 "$(status_of "$OPENED")"
computer() { status_of "$(api POST /api/auth/desktop/session -d "{\"token\":\"$(field "$OPENED" token)\"}")"; }
expect "and reads the account with it" 200 "$(computer)"
# The license of their team (ops/cloud/README.md, step 10): none without a team; with a plan given by hand, a license
# signed for this computer with the key drawn above.
license() { api POST /api/auth/desktop/license -d "{\"token\":\"$(field "$OPENED" token)\"}"; }
NO_TEAM="$(license)"
expect "without a team, the computer gets no license" "200 1" "$(status_of "$NO_TEAM") $(grep -c '"license":null' <<< "$NO_TEAM" || true)"
grant() { ENV_FILE="$WORK/env" PG_CONTAINER="$POSTGRES" bash "$ROOT/ops/cloud/grant-license.sh" "$@"; }
# refused <what the check says> <words of the refusal> <arguments of grant-license.sh>: no team is given.
refused() {
  local says="$1" words="$2"
  shift 2
  if grant "$@" > "$WORK/grant.log" 2>&1; then wrong "$says: it was given"; else
    expect "$says" "1 0" "$(grep -c -- "$words" "$WORK/grant.log" || true) $(service_db "select count(*) from organizations")"
  fi
}
refused "a team has 2 seats at least, a trial too" '2 or more' grant "$PERSON" "Analytical Engines" TRIAL 1 30
refused "a team has a name" 'needs a name' grant "$PERSON" "  " TRIAL 2 30
refused "a plan is given for a year at most, renewed by granting it again" 'run grant again' \
  grant "$PERSON" "Analytical Engines" TRIAL 2 367
refused "the seats are a number of a few digits" '9999 at most' grant "$PERSON" "Analytical Engines" TRIAL 99999999999999999999 30
if grant grant "$PERSON" "Analytical Engines" TRIAL 2 30 > "$WORK/grant.log" 2>&1; then ok "a team plan is given by hand"; else
  wrong "the team plan was not given: $(tail -n 1 "$WORK/grant.log")"
fi
# A team that pays through Stripe is not changed by hand: the next webhook would undo it.
service_db "update organizations set subscription_status = 'past_due' where name = 'Analytical Engines'" > /dev/null
if grant grant "$PERSON" "Analytical Engines" GRANTED 3 30 > "$WORK/grant.log" 2>&1; then
  wrong "a team that pays through Stripe was changed by hand"
else
  expect "a team that pays through Stripe is not changed by hand" "1 TRIAL 2" \
    "$(grep -c 'pays through Stripe' "$WORK/grant.log" || true) $(service_db "select plan || ' ' || seats from organizations where name = 'Analytical Engines'")"
fi
service_db "update organizations set subscription_status = 'canceled' where name = 'Analytical Engines'" > /dev/null
if grant grant "$PERSON" "Analytical Engines" TRIAL 2 30 > "$WORK/grant.log" 2>&1; then
  ok "once its subscription has ended, a plan is given again"
else
  wrong "a team whose subscription ended was not given a plan: $(tail -n 1 "$WORK/grant.log")"
fi
# A person is in one team only: a member of a team is not given another one, and leaves the first with remove.
service_db "insert into users (keycloak_id, email) values ('colleague', 'colleague@example.com')" > /dev/null
grant add colleague@example.com "$PERSON" > "$WORK/grant.log" 2>&1 || wrong "the colleague did not join: $(tail -n 1 "$WORK/grant.log")"
if grant grant colleague@example.com "Difference Engines" TRIAL 2 30 > "$WORK/grant.log" 2>&1; then
  wrong "a member of a team was given another one"
else
  expect "a member of a team is not given another one, and is told which" "1 1" \
    "$(grep -c 'in the team Analytical Engines' "$WORK/grant.log" || true) $(service_db "select count(*) from organizations")"
fi
grant remove colleague@example.com > /dev/null 2>&1 || wrong "the colleague did not leave the team"
TEAM="$(license)"
LICENSE_TYPE=application/vnd.taskforce.license+json
expect "the computer gets its team's license" "200 $LICENSE_TYPE" "$(status_of "$TEAM") $(field "$TEAM" payloadType)"
expect "signed with the license key" "$LICENSE_KEY_ID" "$(field "$TEAM" keyid)"
field "$TEAM" payload | base64 -d > "$WORK/license.json"
claim() { field "$(cat "$WORK/license.json")" "$1"; }
expect "for this computer's session, and this team's plan" \
  "$(printf %s "$(field "$OPENED" token)" | sha256sum | cut -d' ' -f1) TRIAL 2 Analytical Engines" \
  "$(claim device) $(claim plan) $(sed -n 's/.*"seats":\([0-9]*\).*/\1/p' "$WORK/license.json") $(claim name)"
# DSSE: the signature covers the type and the payload (EvidenceSeal.pae), in Ed25519, as the desktop app checks it.
# OpenSSL reads an Ed25519 message whole, from a file: not from its standard input.
{ printf 'DSSEv1 %d %s %d ' "${#LICENSE_TYPE}" "$LICENSE_TYPE" "$(wc -c < "$WORK/license.json" | tr -d ' ')"; cat "$WORK/license.json"; } \
  > "$WORK/license.pae"
field "$TEAM" sig | base64 -d > "$WORK/license.sig"
printf %s "$LICENSE_PUBLIC_KEY" | base64 -d > "$WORK/license-public.der"
if openssl pkeyutl -verify -pubin -keyform DER -inkey "$(native "$WORK/license-public.der")" -rawin \
  -in "$(native "$WORK/license.pae")" -sigfile "$(native "$WORK/license.sig")" > /dev/null 2>&1; then
  ok "its signature holds with the public key that the apps carry"
else
  wrong "its signature does not hold with the public key that the script printed"
fi
COPY="$(api GET /api/gdpr/export -H "Authorization: Bearer $TOKEN")"
expect "the person's copy of their data has the computer" "Lovelace laptop" "$(grep -o 'Lovelace laptop' <<< "$COPY" | head -n 1)"
expect "and no secret" 0 "$(grep -ciE 'tfa_|hash|secret' <<< "$COPY" || true)"
expect "it has their team" "Analytical Engines" "$(grep -o 'Analytical Engines' <<< "$COPY" | head -n 1)"
# The password forgotten, somewhere else.
ADDRESS=203.0.113.8
expect "a new password is asked for" 200 "$(status_of "$(api POST /api/auth/forgot-password -d "{\"email\":\"$PERSON\"}")")"
PASSWORD="$(draw)"
expect "and chosen with the code" 200 "$(status_of "$(api POST /api/auth/reset-password \
  -d "{\"email\":\"$PERSON\",\"otpCode\":\"$(last_code)\",\"newPassword\":\"$PASSWORD\"}")")"
expect "it signs in" 200 "$(status_of "$(sign_in "$PASSWORD")")"
expect "the desktop app has to sign in again" 401 "$(computer)"
expect "and gets no license until then" 401 "$(status_of "$(license)")"
LAST=200
for _ in $(seq 1 12); do LAST="$(status_of "$(sign_in wrong)")"; done
expect "too many tries make them wait" 429 "$LAST"
ADDRESS=203.0.113.9
expect "and nobody else" 401 "$(status_of "$(sign_in wrong)")"
KNOWN="$(keycloak_db "select id from user_entity where username = '$PERSON'")"
expect "the account is deleted" 200 \
  "$(status_of "$(api DELETE '/api/gdpr/account?immediate=true' -H "Authorization: Bearer $TOKEN")")"
for _ in $(seq 1 10); do
  LEFT="$(keycloak_db "select count(*) from user_entity where id = '$KNOWN'")"
  [ "$LEFT" = 0 ] && break
  sleep 1
done
expect "in Keycloak too" "${KNOWN:+0}" "$LEFT"
expect "and their team, where they were alone" 0 "$(service_db "select count(*) from organizations where name = 'Analytical Engines'")"

echo "--- the sign-ups left unfinished"
service_db "insert into otp_verification (id, otp_code, otp_type, otp_status, email, attempts, max_attempts, expires_at, created_at)
  select gen_random_uuid(), '123456', 'EMAIL_VERIFICATION', 'PENDING', who || '@example.com', 0, 5, now() - age, now() - age
  from (values ('old', interval '8 days'), ('recent', interval '6 days')) as sign_ups (who, age)" > /dev/null
for _ in $(seq 1 30); do
  LEFT="$(service_db "select string_agg(email, ' ') from otp_verification where email in ('old@example.com', 'recent@example.com')")"
  [ "$LEFT" = recent@example.com ] && break
  sleep 2
done
expect "the address is erased after 7 days, not before" recent@example.com "$LEFT"

echo "--- the teams whose plan ended"
# Each with its owner, as grant-license.sh makes them; and one where nobody is left, whose plan has not ended.
service_db "insert into users (keycloak_id, email) values ('owner-91', 'owner-91@example.com'), ('owner-89', 'owner-89@example.com')" > /dev/null
service_db "with teams as (insert into organizations (uuid, name, plan, seats, paid_until, created_at, updated_at)
  select gen_random_uuid(), name, 'TRIAL', 2, now() - age, now() - age, now() - age
  from (values ('ended 91 days ago', interval '91 days'), ('ended 89 days ago', interval '89 days'),
    ('nobody left', interval '-30 days')) as teams (name, age)
  returning id, name)
  insert into organization_members (organization_id, user_id, role, created_at, updated_at)
  select teams.id, users.id, 'OWNER', now(), now() from teams
  join users on users.email = 'owner-' || split_part(teams.name, ' ', 2) || '@example.com'" > /dev/null
for _ in $(seq 1 30); do
  LEFT="$(service_db "select string_agg(name, ',') from organizations where name like 'ended %'")"
  [ "$LEFT" = 'ended 89 days ago' ] && break
  sleep 2
done
expect "a team is erased 90 days after the end of its plan, not before" 'ended 89 days ago' "$LEFT"
expect "and a team where nobody is left" 0 "$(service_db "select count(*) from organizations where name = 'nobody left'")"

echo "--- what the logs say of them"
for name in "$BACKEND" "$KEYCLOAK" "$POSTGRES"; do
  docker logs "$name" > "$WORK/$name.log" 2>&1
  expect "nothing that names them in $name's log" 0 "$(grep -ciE 'lovelace|203\.0\.113\.[78]' "$WORK/$name.log" || true)"
done
for hidden in '[e-mail]' 'ip=[ip]'; do
  if grep -qF "$hidden" "$WORK/$BACKEND.log"; then ok "the backend wrote $hidden instead"; else wrong "no $hidden in the backend's log"; fi
done

echo "--- Keycloak's events"
keycloak_db "insert into event_entity (id, event_time, realm_id, type) select 'old', (extract(epoch from now()) * 1000)::bigint - 31 * 86400000::bigint, id, 'LOGIN' from realm where name = 'taskforce-prod'" > /dev/null
keycloak_db "insert into event_entity (id, event_time, realm_id, type) select 'recent', (extract(epoch from now()) * 1000)::bigint - 29 * 86400000::bigint, id, 'LOGIN' from realm where name = 'taskforce-prod'" > /dev/null
for _ in $(seq 1 30); do
  OLD="$(keycloak_db "select string_agg(id, ',') from event_entity where id in ('old', 'recent')")"
  [ "$OLD" = recent ] && break
  sleep 2
done
expect "Keycloak erases an event after 30 days, not before" recent "$OLD"
about_them() {
  keycloak_db "select (select count(*) from event_entity where user_id = '$KNOWN') + (select count(*) from admin_event_entity where resource_path like 'users/$KNOWN%')"
}
if [ "$(about_them)" -gt 0 ]; then ok "its recent events still know the deleted person"; else wrong "no event of the person to erase"; fi
# The sign-in tried before the code: there was no account yet, and Keycloak keeps the address typed without one.
tried_before() {
  keycloak_db "select count(*) from event_entity as e where e.user_id is null and e::text ilike '%lovelace%'
    and e.realm_id = (select id from realm where name = 'taskforce-prod')"
}
if [ "$(tried_before)" -gt 0 ]; then ok "and the sign-in tried before the account"; else wrong "no sign-in tried before the account"; fi
# The backend signs them in without giving their address: Keycloak only has it when the browser goes through its pages,
# for GitHub and Google.
expect "without the IP address of someone who signs in with a password" 0 \
  "$(keycloak_db "select count(*) from event_entity where ip_address like '203.0.113.%'")"
expect "its events keep no copy of an account" 0 "$(keycloak_db "select count(*) from admin_event_entity where representation is not null")"

echo "--- the daily job"
daily() { ENV_FILE="$WORK/env" BACKUP_DIR="$WORK/backups" KEEP=2 bash "$ROOT/ops/cloud/backup.sh"; }
dumps() { find "$1" -name 'taskforce-cluster-*' | wc -l | tr -d ' '; }
if daily 2> /dev/null; then wrong "it accepted to work without a public key"; else expect "no public key: no dump" 0 "$(dumps "$WORK/backups")"; fi
expect "but its events no longer know them" 0 "$(about_them)"
expect "nor the sign-in tried before the account" 0 "$(tried_before)"
expect "and nothing in the databases names them any more" 0 \
  "$(docker exec "$POSTGRES" pg_dumpall -U postgres | grep -ciE 'lovelace|203\.0\.113\.[78]' || true)"
age-keygen -o "$WORK/private.key" 2> /dev/null
echo "TF_BACKUP_PUBLIC_KEYS=$(grep -v '^#' "$WORK/private.key")" >> "$WORK/env"
if REFUSAL="$(daily 2>&1)"; then wrong "it accepted a private key"; else
  expect "a private key by mistake: no dump" 0 "$(dumps "$WORK/backups")"
  expect "and the key is not printed" 0 "$(grep -c 'AGE-SECRET-KEY' <<< "$REFUSAL" || true)"
fi
echo "TF_BACKUP_PUBLIC_KEYS=$(age-keygen -y "$WORK/private.key")" >> "$WORK/env"
echo old > "$WORK/remote/taskforce-cluster-20260101-030000.sql.gz.age"
touch -d '36 days ago' "$WORK/remote/taskforce-cluster-20260101-030000.sql.gz.age"
echo recent > "$WORK/remote/taskforce-cluster-20260105-030000.sql.gz.age"
touch -d '34 days ago' "$WORK/remote/taskforce-cluster-20260105-030000.sql.gz.age"
for _ in 1 2 3; do
  if daily > "$WORK/daily.log" 2>&1; then :; else wrong "the daily job failed: $(tail -n 3 "$WORK/daily.log")"; fi
  sleep 1
done
expect "the machine keeps the latest dumps only" 2 "$(dumps "$WORK/backups")"
expect "a remote erases a dump after 35 days, not before" "taskforce-cluster-20260105-030000.sql.gz.age 4" \
  "$(cd "$WORK/remote" && ls taskforce-cluster-2026010* | tr '\n' ' ' | sed 's/ $//') $(dumps "$WORK/remote")"
DUMP="$(ls -1t "$WORK/backups"/taskforce-cluster-* | head -n 1)"
expect "a dump is encrypted" "age-encryption.org/v1" "$(head -n 1 "$DUMP" | tr -d '\0')"
expect "and nothing is left in clear next to it" 0 "$(find "$WORK/backups" -type f ! -name '*.sql.gz.age' | wc -l | tr -d ' ')"

echo "--- putting a dump back"
theme() { keycloak_db "select login_theme from realm where name = 'taskforce-prod'"; }
keycloak_db "update realm set login_theme = 'changed after the dump' where name = 'taskforce-prod'" > /dev/null
if age -d -i "$WORK/private.key" "$DUMP" | head -c 20000 | bash "$ROOT/ops/cloud/restore.sh" 2> /dev/null; then
  wrong "it accepted half a dump"
else
  expect "half a dump changes nothing" "changed after the dump" "$(theme)"
fi
if age -d -i "$WORK/private.key" "$DUMP" | bash "$ROOT/ops/cloud/restore.sh"; then ok "the whole dump is accepted"; else wrong "the dump was refused"; fi
expect "what changed after the dump is gone" taskforce "$(theme)"
wait_for "$KEYCLOAK"
wait_for "$BACKEND"
CHALLENGE="$(field "$(api GET /api/auth/challenge)" token)"
sleep 5
expect "the service accepts a sign-up again" 201 "$(status_of "$(sign_up "$CHALLENGE" "$PASSWORD")")"
expect "the databases are still closed to each other" "" "$(connect taskforce "$DB_PASSWORD" keycloak_prod)"

if [ "$FAILURES" -ne 0 ]; then
  echo "$FAILURES check(s) failed" >&2
  exit 1
fi
echo "The online service holds what it says."
