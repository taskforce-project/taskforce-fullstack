#!/usr/bin/env bash
# The first sign-in through GitHub or Google, on a throwaway Keycloak at the version of the online service
# (docker-compose.cloud.yml), with the taskforce-prod realm and the sign-in pages of the repository. ops/kc-setup.sh
# configures it as it does the service, then ops/check-first-login.mjs signs people in through a fake GitHub, a fake
# provider that vouches for its addresses as Google does, and a fake mail server. The rule it holds:
# - a provider never creates an account: the realm file holds it alone, kc-setup.sh keeps it, a provider added later by
#   hand follows it, and a realm installed before this flow is brought to it by kc-setup.sh;
# - an identity from a provider never joins an existing account by itself: only the account's password, typed in the
#   browser that signs in, joins them, and no email does;
# - kc-setup.sh brings back a step deleted by hand and turns off any step that creates or joins an account;
# - someone already linked signs in as before, also after kc-setup.sh has run again without the providers' secrets.
# The CI runs it (.github/workflows/keycloak-first-login.yml). By hand, from the root of the repository, with Docker and
# Node.js 20 or later (it uses the ports 18650 to 18652 of this machine):
#   bash ops/check-first-login.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="$(grep -m 1 -o 'quay\.io/keycloak/keycloak:[^[:space:]]*' "$ROOT/docker-compose.cloud.yml" || true)"
if [ -z "$IMAGE" ]; then
  echo "No Keycloak image in docker-compose.cloud.yml" >&2
  exit 1
fi
# Docker paths: on Windows (Git Bash), the drive letter form.
host_path() { if command -v cygpath > /dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
secret() { node -e "process.stdout.write(require('crypto').randomBytes(18).toString('hex'))"; }

NAME="tf-first-login-$$"
export KC_PORT="${KC_PORT:-18650}" FAKE_PORT="${FAKE_PORT:-18651}" SMTP_PORT="${SMTP_PORT:-18652}"
export KC_URL="http://127.0.0.1:$KC_PORT" REALM=taskforce-prod APP_URL=http://app.example.test
export KC_ADMIN_USER=admin KC_ADMIN_PASSWORD CLIENT_SECRET GITHUB_SECRET TRUSTED_SECRET
KC_ADMIN_PASSWORD="$(secret)" CLIENT_SECRET="$(secret)" GITHUB_SECRET="$(secret)" TRUSTED_SECRET="$(secret)"
# Keycloak reaches the fakes on this machine through host.docker.internal: Docker Desktop has it, Linux gets it here.
export FAKE_HOST=host.docker.internal FAKE_BIND=127.0.0.1
ADD_HOST=()
if [ "$(uname -s)" = Linux ]; then
  ADD_HOST=(--add-host host.docker.internal:host-gateway)
  FAKE_BIND=0.0.0.0
fi

cleanup() { docker stop "$NAME" > /dev/null 2>&1 || true; }
trap cleanup EXIT

echo "Keycloak: $IMAGE"
docker run -d --rm --name "$NAME" "${ADD_HOST[@]}" -p "127.0.0.1:$KC_PORT:8080" \
  -e KC_BOOTSTRAP_ADMIN_USERNAME="$KC_ADMIN_USER" -e KC_BOOTSTRAP_ADMIN_PASSWORD="$KC_ADMIN_PASSWORD" \
  -e FRONTEND_URL="$APP_URL" -e API_URL=http://api.example.test -e KEYCLOAK_CLIENT_SECRET="$CLIENT_SECRET" \
  -e MAIL_USERNAME=unused -e MAIL_PASSWORD=unused \
  -v "$(host_path "$ROOT/keycloak/realms/prod"):/opt/keycloak/data/import:ro" \
  -v "$(host_path "$ROOT/keycloak/themes/taskforce"):/opt/keycloak/themes/taskforce:ro" \
  "$IMAGE" start-dev --import-realm > /dev/null
for _ in $(seq 1 90); do
  curl -sf "$KC_URL/realms/$REALM/.well-known/openid-configuration" > /dev/null 2>&1 && break
  sleep 2
done
curl -sf "$KC_URL/realms/$REALM/.well-known/openid-configuration" > /dev/null || { docker logs "$NAME" | tail -n 30; exit 1; }

K() { docker exec "$NAME" /opt/keycloak/bin/kcadm.sh "$@"; }
docker exec "$NAME" bash -c '/opt/keycloak/bin/kcadm.sh config credentials --server http://localhost:8080 --realm master \
  --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD"' > /dev/null 2>&1
# The realm sends its emails to the fake. A Google provider is already there, as on the service, without a flow of its
# own: it follows the realm's. kc-setup.sh cannot send the real one elsewhere, so this one is an OpenID provider of the
# fakes, which vouches for its addresses as Google does.
K update "realms/$REALM" -s smtpServer.host="$FAKE_HOST" -s smtpServer.port="$SMTP_PORT" \
  -s smtpServer.starttls=false -s smtpServer.auth=false -s smtpServer.ssl=false
K create identity-provider/instances -r "$REALM" -s alias=google -s providerId=oidc -s enabled=true -s trustEmail=true \
  -s config.authorizationUrl="http://$FAKE_HOST:$FAKE_PORT/trusted/authorize" \
  -s config.tokenUrl="http://$FAKE_HOST:$FAKE_PORT/trusted/token" \
  -s config.clientId=trusted-client -s config.clientSecret="$TRUSTED_SECRET" -s config.clientAuthMethod=client_secret_post \
  -s config.validateSignature=false -s 'config.defaultScope=openid email profile' > /dev/null 2>&1

FAILED=0
echo "--- the three realm files"
# The self-hosted and development realms carry the same first sign-in as the online one, list Keycloak's actions
# (a realm file without that list gets them all), keep Keycloak's sign-up page closed, and lead back to their app.
node -e '
  const fs = require("fs"), path = require("path");
  const read = (file) => JSON.parse(fs.readFileSync(path.join(process.argv[1], "keycloak", "realms", file), "utf8"));
  const prod = read("prod/taskforce-prod-realm.json");
  const flow = (r) => JSON.stringify([r.firstBrokerLoginFlow, r.authenticationFlows, r.authenticatorConfig]);
  let wrong = 0;
  for (const [file, back] of [["selfhost/taskforce-realm.json", "${TF_APP_URL}/auth/login"], ["dev/taskforce-dev-realm.json", "http://localhost:3000/auth/login"]]) {
    const realm = read(file);
    const on = (realm.requiredActions || []).filter((a) => ["CONFIGURE_TOTP", "webauthn-register", "UPDATE_PASSWORD"].includes(a.alias) && a.enabled);
    const client = realm.clients.find((c) => c.clientId === "taskforce-api");
    const ok = flow(realm) === flow(prod) && Array.isArray(realm.requiredActions) && on.length === 0 &&
      realm.registrationAllowed === false && client.baseUrl === back && realm.displayName === "TaskForce";
    console.log((ok ? "ok    " : "FAIL  ") + file + ": the same first sign-in, none of those actions of Keycloak, no sign-up page of its own, the way back to its app, named TaskForce");
    if (!ok) wrong += 1;
  }
  const named = prod.displayName === "TaskForce" && !/Taskforce/.test(prod.displayNameHtml || "");
  console.log((named ? "ok    " : "FAIL  ") + "prod/taskforce-prod-realm.json: named TaskForce");
  if (!named) wrong += 1;
  process.exit(wrong ? 1 : 0);
' "$(host_path "$ROOT")" || FAILED=1

echo "--- the realm as its file makes it"
node "$(host_path "$ROOT/ops/check-first-login.mjs")" imported || FAILED=1

echo "--- ops/kc-setup.sh, with the secrets of a new GitHub application"
KC_CONTAINER="$NAME" GITHUB_IDP_CLIENT_ID=check-github GITHUB_IDP_CLIENT_SECRET="$GITHUB_SECRET" bash "$ROOT/ops/kc-setup.sh"
# GitHub is the fake too.
K update identity-provider/instances/github -r "$REALM" \
  -s config.baseUrl="http://$FAKE_HOST:$FAKE_PORT" -s config.apiUrl="http://$FAKE_HOST:$FAKE_PORT/api"

echo "--- the first sign-ins"
node "$(host_path "$ROOT/ops/check-first-login.mjs")" first || FAILED=1

# A provider added by hand, on the flow Keycloak offers for it: kc-setup.sh brings it to the realm's.
K create identity-provider/instances -r "$REALM" -s alias=later -s providerId=oidc -s enabled=true -s trustEmail=true \
  -s 'firstBrokerLoginFlowAlias=first broker login' \
  -s config.authorizationUrl="http://$FAKE_HOST:$FAKE_PORT/trusted/authorize" \
  -s config.tokenUrl="http://$FAKE_HOST:$FAKE_PORT/trusted/token" \
  -s config.clientId=trusted-client -s config.clientSecret="$TRUSTED_SECRET" -s config.clientAuthMethod=client_secret_post \
  -s config.validateSignature=false -s 'config.defaultScope=openid email profile' > /dev/null 2>&1

# The flow changed by hand: the password subflow deleted with its step, account creation and the email step turned back
# on, and a second account creation step added as required. kc-setup.sh brings them back to the rule.
FLOW_STEPS="authentication/flows/taskforce%20first%20broker%20login/executions"
step_id() { K get "$FLOW_STEPS" -r "$REALM" --fields id,providerId --format csv --noquotes | tr -d '\r' | awk -F, -v p="$1" '$2==p{print $1}'; }
REAUTH="$(K get "$FLOW_STEPS" -r "$REALM" --fields id,displayName --format csv --noquotes | tr -d '\r' \
  | awk -F, '$2 ~ /Verify Existing Account by Re-authentication$/{print $1}')"
K delete "authentication/executions/$REAUTH" -r "$REALM" > /dev/null
for p in idp-create-user-if-unique idp-email-verification; do
  K update "$FLOW_STEPS" -r "$REALM" -b "{\"id\":\"$(step_id $p)\",\"requirement\":\"ALTERNATIVE\"}" > /dev/null
done
SECOND="$(K create "authentication/flows/taskforce%20first%20broker%20login%20User%20creation%20or%20linking/executions/execution" \
  -r "$REALM" -b '{"provider":"idp-create-user-if-unique"}' -i | tr -d '\r')"
K update "$FLOW_STEPS" -r "$REALM" -b "{\"id\":\"$SECOND\",\"requirement\":\"REQUIRED\",\"priority\":15}" > /dev/null
CHANGED="$(K get "$FLOW_STEPS" -r "$REALM" --fields providerId,requirement --format csv --noquotes | tr -d '\r' \
  | awk -F, '($1=="idp-create-user-if-unique" || $1=="idp-email-verification") && $2!="DISABLED"' | wc -l | tr -d ' ')"
if [ "$CHANGED" = 3 ] && [ -z "$(step_id idp-username-password-form)" ]; then
  echo "ok    the flow changed by hand before kc-setup.sh runs again"
else
  echo "FAIL  the flow could not be changed by hand"; FAILED=1
fi

# Names an administrator chose: kc-setup.sh keeps them.
K update "realms/$REALM" -s 'displayName=Acme sign-in' > /dev/null
K update identity-provider/instances/github -r "$REALM" -s 'displayName=GitHub Enterprise' > /dev/null

echo "--- ops/kc-setup.sh again, without any secret"
KC_CONTAINER="$NAME" bash "$ROOT/ops/kc-setup.sh"

echo "--- the same people"
node "$(host_path "$ROOT/ops/check-first-login.mjs")" again || FAILED=1

echo "--- a realm installed before this flow, then ops/kc-setup.sh"
# The same realm without what its file now carries (the flow, its binding, the actions, the way back), with Keycloak's
# sign-up page open, and the copy of Keycloak's flow as an earlier kc-setup.sh left it: each step changed by its
# requirement alone.
INSTALLED=taskforce-installed
node -e '
  const fs = require("fs");
  const values = { FRONTEND_URL: process.env.APP_URL, API_URL: "http://api.example.test", KEYCLOAK_CLIENT_SECRET: process.env.CLIENT_SECRET };
  const text = fs.readFileSync(process.argv[1], "utf8").replace(/\$\{([A-Z_]+)(:[^}]*)?\}/g, (m, k) => values[k] ?? "unused");
  const realm = JSON.parse(text);
  realm.realm = process.argv[2];
  for (const key of ["firstBrokerLoginFlow", "authenticationFlows", "authenticatorConfig", "requiredActions", "users"]) delete realm[key];
  for (const client of realm.clients) delete client.baseUrl;
  realm.registrationAllowed = true;
  realm.displayName = "Taskforce Production";
  process.stdout.write(JSON.stringify(realm));
' "$(host_path "$ROOT/keycloak/realms/prod/taskforce-prod-realm.json")" "$INSTALLED" \
  | docker exec -i "$NAME" /opt/keycloak/bin/kcadm.sh create realms -f - > /dev/null
OLD="taskforce first broker login"
K create 'authentication/flows/first%20broker%20login/copy' -r "$INSTALLED" -b "{\"newName\":\"$OLD\"}" > /dev/null 2>&1
earlier() {
  local id
  id="$(K get "authentication/flows/$(printf '%s' "$OLD" | sed 's/ /%20/g')/executions" -r "$INSTALLED" --fields id,providerId,displayName \
    --format csv --noquotes | tr -d '\r' | awk -F, -v v="$1" '($2==v || ($2=="" && substr($3, length($3)-length(v)+1)==v)) && !f{print $1; f=1}')"
  K update "authentication/flows/$(printf '%s' "$OLD" | sed 's/ /%20/g')/executions" -r "$INSTALLED" \
    -b "{\"id\":\"$id\",\"requirement\":\"$2\"}" > /dev/null
}
earlier idp-review-profile DISABLED
earlier idp-confirm-link REQUIRED
earlier "Account verification options" REQUIRED
earlier idp-email-verification ALTERNATIVE
KC_CONTAINER="$NAME" KC_REALM="$INSTALLED" bash "$ROOT/ops/kc-setup.sh"
REALM="$INSTALLED" node "$(host_path "$ROOT/ops/check-first-login.mjs")" settings || FAILED=1

if [ "$FAILED" -ne 0 ]; then
  echo "The first sign-in does not hold its rule." >&2
  exit 1
fi
echo "The first sign-in holds its rule."
