#!/usr/bin/env bash
# The first sign-in through GitHub or Google, on a throwaway Keycloak at the version of the online service
# (docker-compose.cloud.yml), with the taskforce-prod realm and the sign-in pages of the repository. ops/kc-setup.sh
# configures it as it does the service, then ops/check-first-login.mjs signs people in through a fake GitHub, a fake
# provider that vouches for its addresses as Google does, and a fake mail server. The rule it holds:
# - an identity from a provider never joins an existing account by itself: only the link of an email sent to the
#   account's address joins them;
# - the address GitHub gives is not taken as confirmed;
# - someone already linked signs in as before, also after kc-setup.sh has run again without the providers' secrets.
# The CI runs it (.github/workflows/keycloak-first-login.yml). By hand, from the root of the repository, with Docker and
# Node.js 20 or later (it uses the ports 18650 to 18652 of this machine):
#   bash ops/check-first-login.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="$(sed -n 's#^[[:space:]]*image:[[:space:]]*\(quay.io/keycloak/keycloak:[^[:space:]]*\).*#\1#p' "$ROOT/docker-compose.cloud.yml" | head -n 1)"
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
# The realm sends its emails to the fake. A Google provider is already there, as on the service, on the flow Keycloak
# gives by default: kc-setup.sh cannot send the real one elsewhere, so this one is an OpenID provider of the fakes,
# which vouches for its addresses as Google does.
K update "realms/$REALM" -s smtpServer.host="$FAKE_HOST" -s smtpServer.port="$SMTP_PORT" \
  -s smtpServer.starttls=false -s smtpServer.auth=false -s smtpServer.ssl=false
K create identity-provider/instances -r "$REALM" -s alias=google -s providerId=oidc -s enabled=true -s trustEmail=true \
  -s config.authorizationUrl="http://$FAKE_HOST:$FAKE_PORT/trusted/authorize" \
  -s config.tokenUrl="http://$FAKE_HOST:$FAKE_PORT/trusted/token" \
  -s config.clientId=trusted-client -s config.clientSecret="$TRUSTED_SECRET" -s config.clientAuthMethod=client_secret_post \
  -s config.validateSignature=false -s 'config.defaultScope=openid email profile' > /dev/null 2>&1

echo "--- ops/kc-setup.sh, with the secrets of a new GitHub application"
KC_CONTAINER="$NAME" GITHUB_IDP_CLIENT_ID=check-github GITHUB_IDP_CLIENT_SECRET="$GITHUB_SECRET" bash "$ROOT/ops/kc-setup.sh"
# GitHub is the fake too.
K update identity-provider/instances/github -r "$REALM" \
  -s config.baseUrl="http://$FAKE_HOST:$FAKE_PORT" -s config.apiUrl="http://$FAKE_HOST:$FAKE_PORT/api"

echo "--- the first sign-ins"
FAILED=0
node "$(host_path "$ROOT/ops/check-first-login.mjs")" first || FAILED=1

echo "--- ops/kc-setup.sh again, without any secret"
KC_CONTAINER="$NAME" bash "$ROOT/ops/kc-setup.sh"

echo "--- the same people"
node "$(host_path "$ROOT/ops/check-first-login.mjs")" again || FAILED=1

if [ "$FAILED" -ne 0 ]; then
  echo "The first sign-in does not hold its rule." >&2
  exit 1
fi
echo "The first sign-in holds its rule."
