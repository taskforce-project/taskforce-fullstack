#!/usr/bin/env bash
# The key that signs the desktop app's licenses (ops/cloud/README.md, step 10). It is drawn here, on the service's
# machine, and never leaves it: the private key goes into .env.cloud (TF_LICENSE_SIGNING_KEY, PKCS#8 in base64) without
# being printed or passed on a command line, and the script prints the public key, which goes into the desktop app
# (desktop/src/license.ts, PRODUCTION_LICENSE_KEYS). An app only opens the licenses of the keys it carries.
#   bash ops/cloud/license-key.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
ENV_FILE="${ENV_FILE:-$REPO/.env.cloud}"

if [ ! -f "$ENV_FILE" ]; then
  echo "[license-key] $ENV_FILE is missing: create it from .env.cloud.example first" >&2
  exit 1
fi
if grep -Eq '^TF_LICENSE_SIGNING_KEY=.+' "$ENV_FILE"; then
  echo "[license-key] $ENV_FILE already has a license key: the apps that carry its public key would stop opening the" >&2
  echo "[license-key] licenses. To change keys, publish the next public key in the app first (README, step 10)." >&2
  exit 1
fi

# Ed25519, as the evidence seals: in the JDK and in OpenSSL 1.1.1 and later, without a dependency.
private_key="$(openssl genpkey -algorithm ed25519 -outform DER | base64 | tr -d '\n')"
public_key="$(printf '%s' "$private_key" | base64 -d | openssl pkey -inform DER -pubout -outform DER | base64 | tr -d '\n')"
key_id="sha256:$(printf '%s' "$public_key" | base64 -d | sha256sum | cut -d' ' -f1)"

# The variable may already be there, empty (.env.cloud.example): the key takes its line. The key goes to awk through
# its environment, not its arguments, which any process of the machine can read; the file is replaced in one move.
umask 077
next_file="$ENV_FILE.license-key.$$"
# Whatever stops the script, the file it was writing goes: it holds the private key.
trap 'rm -f "$next_file"' EXIT
LICENSE_KEY="$private_key" awk '
  /^TF_LICENSE_SIGNING_KEY=/ { print "TF_LICENSE_SIGNING_KEY=" ENVIRON["LICENSE_KEY"]; written = 1; next }
  { print }
  END { if (!written) { print ""; print "TF_LICENSE_SIGNING_KEY=" ENVIRON["LICENSE_KEY"] } }
' "$ENV_FILE" > "$next_file"
chmod 600 "$next_file"
mv "$next_file" "$ENV_FILE"

echo "[license-key] the private key is in $ENV_FILE; restart the backend: docker compose -f docker-compose.cloud.yml --env-file .env.cloud up -d backend"
echo "[license-key] key id: $key_id"
echo "[license-key] public key, for desktop/src/license.ts (PRODUCTION_LICENSE_KEYS):"
echo "$public_key"
