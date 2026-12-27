#!/usr/bin/env bash
# =============================================================================
# Configuration IDEMPOTENTE de la connexion par GitHub et Google (realm taskforce-prod)
# =============================================================================
# La règle :
# - une identité GitHub ou Google ne rejoint jamais seule un compte existant de même adresse. Keycloak le demande,
#   puis envoie un e-mail à l'adresse du compte, et seul le lien de cet e-mail les joint (sans serveur d'e-mails,
#   c'est le mot de passe du compte qui les joint) ;
# - l'adresse que donne GitHub n'est pas tenue pour confirmée : un compte créé par GitHub la confirme par e-mail.
#   Google dit lui-même si son adresse est confirmée (`email_verified`), et Keycloak le lit ;
# - une personne déjà liée se connecte comme avant, sans aucune page de Keycloak.
# Essayé sur un Keycloak jetable avec de faux fournisseurs : ops/check-first-login.sh (CI : Keycloak - First sign-in).
#
# POURQUOI CE SCRIPT : ces réglages ne vivent PAS dans keycloak/realms/prod/*.json. Le realm n'est importé qu'au 1er
# démarrage de Keycloak, et les identifiants des fournisseurs sont des secrets. Ils sont gardés dans la base de
# Keycloak (incluse dans les sauvegardes). Ce script est la source de vérité reproductible : sûr à relancer.
#
# LES SECRETS, seulement pour créer un fournisseur ou changer ses identifiants, par variable d'environnement, sans
# les écrire dans l'historique :
#   read -rp 'GitHub client ID: ' GITHUB_IDP_CLIENT_ID; read -rsp 'GitHub client secret: ' GITHUB_IDP_CLIENT_SECRET; echo
#   export GITHUB_IDP_CLIENT_ID GITHUB_IDP_CLIENT_SECRET        (de même GOOGLE_IDP_CLIENT_ID et GOOGLE_IDP_CLIENT_SECRET)
# Sans eux, un fournisseur déjà là garde ses identifiants et reçoit la règle ; un fournisseur absent est laissé absent.
#
# L'ADMINISTRATEUR de Keycloak : celui du conteneur (KC_BOOTSTRAP_ADMIN_*, docker-compose.cloud.yml), rien à taper.
# Avec ENV_FILE, ceux de ce fichier (KEYCLOAK_ADMIN_USERNAME, KEYCLOAK_ADMIN_PASSWORD).
#
# USAGE, sur le serveur du service en ligne, depuis le dossier du dépôt :
#   bash ops/kc-setup.sh
# (KC_CONTAINER et KC_REALM pour un autre conteneur ou un autre realm.)
# =============================================================================
set -euo pipefail

REALM="${KC_REALM:-taskforce-prod}"
KC="${KC_CONTAINER:-taskforce-keycloak-cloud}"
ENV_FILE="${ENV_FILE:-}"
FLOW_NAME="taskforce first broker login"

K(){ docker exec "$KC" /opt/keycloak/bin/kcadm.sh "$@"; }
enc(){ printf '%s' "$1" | sed 's/ /%20/g'; }

# ---- Authentification admin ----
if [ -n "$ENV_FILE" ]; then
  ADMIN_PW="$(grep -E '^KEYCLOAK_ADMIN_PASSWORD=' "$ENV_FILE" | cut -d= -f2-)"
  ADMIN_USER="$(grep -E '^KEYCLOAK_ADMIN_USERNAME=' "$ENV_FILE" | cut -d= -f2-)"
  K config credentials --server http://localhost:8080 --realm master --user "${ADMIN_USER:-admin}" --password "$ADMIN_PW" >/dev/null
else
  docker exec "$KC" bash -c '/opt/keycloak/bin/kcadm.sh config credentials --server http://localhost:8080 --realm master \
    --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD"' >/dev/null 2>&1
fi
echo "[kc-setup] connecté au realm master"

# ---- Realm : anglais par défaut (les rares pages KC restent en EN) ----
K update "realms/$REALM" -s defaultLocale=en >/dev/null && echo "[kc-setup] realm defaultLocale=en"

# Les étapes d'un flow, une par ligne : id,providerId,displayName,requirement (providerId vide pour un sous-flow).
steps(){ K get "authentication/flows/$(enc "$1")/executions" -r "$REALM" --fields id,providerId,displayName,requirement \
  --format csv --noquotes | tr -d '\r'; }
set_req(){ K update "authentication/flows/$(enc "$1")/executions" -r "$REALM" -b "{\"id\":\"$2\",\"requirement\":\"$3\"}" >/dev/null; }

# set_step <flow> <provider|name> <valeur> <exigence> : l'étape de ce fournisseur, ou le sous-flow dont le nom finit
# ainsi (dans une copie, Keycloak préfixe les sous-flows du nom de la copie). awk lit tout, sans `exit` : un tube
# fermé avant la fin ferait échouer le script (pipefail).
set_step(){
  local flow="$1" by="$2" value="$3" want="$4" id
  if [ "$by" = provider ]; then
    id="$(steps "$flow" | awk -F, -v v="$value" '$2==v && !f{print $1; f=1}')"
  else
    id="$(steps "$flow" | awk -F, -v v="$value" '$2=="" && substr($3, length($3)-length(v)+1)==v && !f{print $1; f=1}')"
  fi
  if [ -z "$id" ]; then echo "[kc-setup] étape '$value' introuvable dans '$flow'" >&2; exit 1; fi
  set_req "$flow" "$id" "$want"
  echo "  - $want : $value"
}

# ---- Le premier passage : une copie modifiable du flow intégré « first broker login » ----
# (on NE PEUT PAS éditer le flow intégré, on le copie.) La copie garde la confirmation de Keycloak : « Confirm link
# existing account » demande, puis « Account verification options » : l'e-mail à l'adresse du compte (« Verify
# existing account by Email »), ou, quand le realm n'a pas de serveur d'e-mails, le mot de passe du compte. Seule
# « Review Profile » est éteinte : un compte neuf n'a aucune page de Keycloak à remplir, l'app demande son nom.
if ! K get "authentication/flows/$(enc "$FLOW_NAME")/executions" -r "$REALM" >/dev/null 2>&1; then
  echo "[kc-setup] flow '$FLOW_NAME' : création (copie de 'first broker login')"
  K create 'authentication/flows/first%20broker%20login/copy' -r "$REALM" -b "{\"newName\":\"$FLOW_NAME\"}" >/dev/null
else
  echo "[kc-setup] flow '$FLOW_NAME' : déjà présent (réglages réappliqués)"
fi
set_step "$FLOW_NAME" provider idp-review-profile DISABLED
set_step "$FLOW_NAME" provider idp-confirm-link REQUIRED
set_step "$FLOW_NAME" name "Account verification options" REQUIRED
set_step "$FLOW_NAME" provider idp-email-verification ALTERNATIVE

# ---- Aucun flow du realm ne joint un compte de lui-même ----
# L'étape « Automatically set existing user » (idp-auto-link) est éteinte partout où elle se trouve. Rien n'est effacé.
K get authentication/flows -r "$REALM" --fields alias --format csv --noquotes | tr -d '\r' | while IFS= read -r flow; do
  [ -n "$flow" ] || continue
  steps "$flow" | awk -F, '$2=="idp-auto-link" && $4!="DISABLED"{print $1}' | while IFS= read -r id; do
    set_req "$flow" "$id" DISABLED
    echo "[kc-setup] flow '$flow' : idp-auto-link DISABLED"
  done
done

# ---- IdP (create-or-update, idempotent) ----
# ensure_idp <alias> <provider> <scope> <trustEmail> <client id> <secret>
ensure_idp(){
  local alias="$1" provider="$2" scope="$3" trust="$4" cid="$5" secret="$6" action
  local rule=(-s "trustEmail=$trust" -s "firstBrokerLoginFlowAlias=$FLOW_NAME")
  local exists=false
  if K get "identity-provider/instances/$alias" -r "$REALM" >/dev/null 2>&1; then exists=true; fi
  if [ -n "$cid" ] && [ -n "$secret" ]; then
    local base=(-s "providerId=$provider" -s enabled=true -s storeToken=false "${rule[@]}" \
          -s "config.clientId=$cid" -s "config.clientSecret=$secret" -s "config.defaultScope=$scope")
    if $exists; then
      K update "identity-provider/instances/$alias" -r "$REALM" "${base[@]}" >/dev/null; action=update
    else
      K create identity-provider/instances -r "$REALM" -s "alias=$alias" "${base[@]}" >/dev/null; action=create
    fi
  elif $exists; then
    # kcadm relit le fournisseur et ne change que ces champs : ses identifiants restent ceux de Keycloak.
    K update "identity-provider/instances/$alias" -r "$REALM" "${rule[@]}" >/dev/null; action="update, identifiants gardés"
  else
    echo "[kc-setup] IdP '$alias' : absent, et sans identifiants : ignoré"; return
  fi
  echo "[kc-setup] IdP '$alias' ($provider) : $action, trustEmail=$trust, flow '$FLOW_NAME'"
}
ensure_idp github github "user:email read:user" false "${GITHUB_IDP_CLIENT_ID:-}" "${GITHUB_IDP_CLIENT_SECRET:-}"
ensure_idp google google "openid profile email" true "${GOOGLE_IDP_CLIENT_ID:-}" "${GOOGLE_IDP_CLIENT_SECRET:-}"

echo "[kc-setup] terminé. Les fournisseurs du realm (alias, trustEmail, flow du premier passage) :"
K get identity-provider/instances -r "$REALM" --fields alias,trustEmail,firstBrokerLoginFlowAlias --format csv --noquotes \
  | tr -d '\r' | sed 's/^/  /'
echo "Callbacks à déclarer côté fournisseur :"
echo "  GitHub : https://auth.taskforce-project.fr/realms/$REALM/broker/github/endpoint"
echo "  Google : https://auth.taskforce-project.fr/realms/$REALM/broker/google/endpoint"
