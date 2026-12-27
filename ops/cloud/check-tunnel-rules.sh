#!/usr/bin/env bash
# Les règles du tunnel (ops/cloud/cloudflared.yml), essayées par cloudflared lui-même, à la version que le service fait
# tourner (docker-compose.cloud.yml) : chaque adresse ci-dessous doit aller au service attendu, et les écritures détournées
# d'une adresse fermée (encodage, points, double barre) restent fermées (R159 sur #569, B2).
# La CI le lance (.github/workflows/cloud-tunnel.yml). À la main, depuis la racine du dépôt, avec Docker :
#   bash ops/cloud/check-tunnel-rules.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CONFIG="$ROOT/ops/cloud/cloudflared.yml"
IMAGE="$(sed -n 's#^[[:space:]]*image:[[:space:]]*\(cloudflare/cloudflared:[^[:space:]]*\).*#\1#p' "$ROOT/docker-compose.cloud.yml")"
if [ -z "$IMAGE" ]; then
  echo "No cloudflare/cloudflared image in docker-compose.cloud.yml" >&2
  exit 1
fi

cloudflared() {
  docker run --rm -v "$CONFIG:/etc/cloudflared/config.yml:ro" "$IMAGE" tunnel --config /etc/cloudflared/config.yml "$@"
}

echo "cloudflared: $IMAGE"
cloudflared ingress validate

FAILURES=0
expect() {
  local want="$1" url="$2" got
  got="$(cloudflared ingress rule "$url" 2>/dev/null | sed -n 's/^[[:space:]]*service:[[:space:]]*//p')"
  if [ "$got" = "$want" ]; then
    echo "ok    $want  <-  $url"
  else
    echo "FAIL  $url went to '${got:-nothing}', expected $want"
    FAILURES=$((FAILURES + 1))
  fi
}

APP=https://app.taskforce-project.fr
API=https://api.taskforce-project.fr
AUTH=https://auth.taskforce-project.fr
FRONTEND=http://frontend:3000
BACKEND=http://backend:8080
KEYCLOAK=http://keycloak:8080
CLOSED=http_status:404

# Les pages du compte et l'API.
expect "$FRONTEND" "$APP/auth/login"
expect "$FRONTEND" "$APP/"
expect "$BACKEND" "$API/api/auth/login"
expect "$BACKEND" "$API/readyz"

# Ce qu'un navigateur voit pendant une connexion par GitHub ou Google.
expect "$KEYCLOAK" "$AUTH/realms/taskforce-prod/protocol/openid-connect/auth?client_id=taskforce-api&kc_idp_hint=github"
expect "$KEYCLOAK" "$AUTH/realms/taskforce-prod/broker/github/endpoint?code=c&state=s"
expect "$KEYCLOAK" "$AUTH/realms/taskforce-prod/broker/google/endpoint?code=c&state=s"
expect "$KEYCLOAK" "$AUTH/realms/taskforce-prod/login-actions/first-broker-login?client_id=taskforce-api&tab_id=t"
# Le lien de l'e-mail qui confirme un premier passage, ou l'adresse d'un compte créé par GitHub.
expect "$KEYCLOAK" "$AUTH/realms/taskforce-prod/login-actions/action-token?key=k&client_id=taskforce-api&tab_id=t"
expect "$KEYCLOAK" "$AUTH/realms/taskforce-prod/.well-known/openid-configuration"
expect "$KEYCLOAK" "$AUTH/realms/taskforce-prod/protocol/openid-connect/certs"
expect "$KEYCLOAK" "$AUTH/resources/abc12/login/taskforce/css/login.css"

# Fermés : la console d'administration, le royaume master, la console de compte, le reste de Keycloak, les autres noms.
expect "$CLOSED" "$AUTH/"
expect "$CLOSED" "$AUTH/admin/"
expect "$CLOSED" "$AUTH/admin/master/console/"
expect "$CLOSED" "$AUTH/admin/realms/taskforce-prod/users"
expect "$CLOSED" "$AUTH/realms/master/"
expect "$CLOSED" "$AUTH/realms/master/protocol/openid-connect/token"
expect "$CLOSED" "$AUTH/realms/taskforce-prod"
expect "$CLOSED" "$AUTH/realms/taskforce-prod/"
expect "$CLOSED" "$AUTH/realms/taskforce-prod/account"
expect "$CLOSED" "$AUTH/realms/taskforce-prod/account/"
expect "$CLOSED" "$AUTH/realms/taskforce-prod/account/credentials"
expect "$CLOSED" "https://unknown.taskforce-project.fr/"

# Les mêmes adresses fermées, écrites autrement.
expect "$CLOSED" "$AUTH/realms/taskforce-prod/%61ccount"
expect "$CLOSED" "$AUTH/realms/taskforce-prod/../master/protocol/openid-connect/token"
expect "$CLOSED" "$AUTH/realms/taskforce-prod/%2e%2e/master/protocol/openid-connect/token"
expect "$CLOSED" "$AUTH/realms/taskforce-prod%2F..%2Fmaster/protocol/openid-connect/token"
expect "$CLOSED" "$AUTH/realms/taskforce-prod/./account"
expect "$CLOSED" "$AUTH/realms/taskforce-prod//account"
expect "$CLOSED" "$AUTH/realms/taskforce-prod/;x/../account"
expect "$CLOSED" "$AUTH/resources/../admin/master/console/"
expect "$CLOSED" "$AUTH/resources/%2e%2e/admin/master/console/"

if [ "$FAILURES" -ne 0 ]; then
  echo "$FAILURES address(es) reach the wrong service" >&2
  exit 1
fi
echo "The tunnel's rules hold."
