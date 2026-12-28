#!/usr/bin/env bash
# =============================================================================
# Configuration IDEMPOTENTE de la connexion par GitHub et Google (realm taskforce-prod)
# =============================================================================
# La règle :
# - un fournisseur ne crée jamais de compte. On s'inscrit dans l'app, par son adresse et un code ; une identité GitHub
#   ou Google sans compte de même adresse est refusée, avec le message du thème taskforce et le retour vers l'app ;
# - une identité GitHub ou Google ne rejoint jamais seule un compte existant de même adresse. Keycloak le demande, puis
#   demande le mot de passe de ce compte, dans le navigateur qui veut le lien ; aucun e-mail ne les joint. « Forgot
#   password? » de cette page mène à celui de TaskForce ;
# - le realm et chacun de ses fournisseurs passent par ce flow, y compris un fournisseur ajouté plus tard ;
# - la page d'inscription de Keycloak reste fermée : on s'inscrit par TaskForce ;
# - ses pages et ses e-mails disent « TaskForce », « GitHub » et « Google », sauf un nom qu'un administrateur a choisi ;
# - une personne déjà liée se connecte comme avant, sans aucune page de Keycloak.
# Essayé sur un Keycloak jetable avec de faux fournisseurs : ops/check-first-login.sh (CI : Keycloak - First sign-in).
#
# POURQUOI CE SCRIPT : le JSON du realm (keycloak/realms/*) porte le flow, mais il n'est importé qu'au 1er démarrage
# de Keycloak, et les identifiants des fournisseurs sont des secrets. Les réglages sont gardés dans la base de Keycloak
# (incluse dans les sauvegardes). Ce script les pose sur un realm déjà installé : sûr à relancer.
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
# (KC_CONTAINER et KC_REALM pour un autre conteneur ou un autre realm ; APP_URL pour l'adresse de l'app, sinon celle
# que le conteneur de Keycloak connaît, FRONTEND_URL ou TF_APP_URL.) Une instance auto-hébergée, par exemple :
#   KC_CONTAINER=taskforce-keycloak-1 KC_REALM=taskforce bash ops/kc-setup.sh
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

# Les étapes d'un flow, une par ligne : id,providerId,displayName,requirement,priority (providerId vide pour un
# sous-flow).
steps(){ K get "authentication/flows/$(enc "$1")/executions" -r "$REALM" --fields id,providerId,displayName,requirement,priority \
  --format csv --noquotes | tr -d '\r'; }
# set_req <flow> <id> <exigence> [priorité] : Keycloak prend aussi la priorité de la requête, 0 si elle n'y est pas, et
# deux étapes de même priorité passent dans un ordre quelconque. Sans priorité donnée, l'étape garde la sienne.
set_req(){
  local prio="${4:-}"
  [ -n "$prio" ] || prio="$(steps "$1" | awk -F, -v i="$2" '$1==i{print $5}')"
  K update "authentication/flows/$(enc "$1")/executions" -r "$REALM" \
    -b "{\"id\":\"$2\",\"requirement\":\"$3\",\"priority\":${prio:-0}}" >/dev/null
}

# set_step <flow> <provider|name> <valeur> <exigence> [priorité] : l'étape de ce fournisseur, ou le sous-flow dont le
# nom finit ainsi (dans une copie, Keycloak préfixe les sous-flows du nom de la copie). awk lit tout, sans `exit` : un
# tube fermé avant la fin ferait échouer le script (pipefail).
set_step(){
  local flow="$1" by="$2" value="$3" want="$4" prio="${5:-}" id
  if [ "$by" = provider ]; then
    id="$(steps "$flow" | awk -F, -v v="$value" '$2==v && !f{print $1; f=1}')"
  else
    id="$(steps "$flow" | awk -F, -v v="$value" '$2=="" && substr($3, length($3)-length(v)+1)==v && !f{print $1; f=1}')"
  fi
  if [ -z "$id" ]; then echo "[kc-setup] étape '$value' introuvable dans '$flow'" >&2; exit 1; fi
  set_req "$flow" "$id" "$want" "$prio"
  echo "  - $want : $value"
}

# ---- Le premier passage : une copie modifiable du flow intégré « first broker login » ----
# (on NE PEUT PAS éditer le flow intégré, on le copie.) Dans « User creation or linking », « Create User If Unique »
# est éteinte et « Detect existing broker user » exige un compte de même adresse : sans lui, Keycloak s'arrête sur
# son message federatedIdentityUnavailableMessage (thème taskforce) et ne crée rien. Avec lui, « Confirm link existing
# account » demande, puis « Account verification options » ne garde que le mot de passe du compte (« Verify Existing
# Account by Re-authentication »), demandé dans le navigateur qui veut le lien : l'e-mail (« Verify existing account by
# Email ») reste éteint. « Review Profile » est éteinte : aucune page de Keycloak à remplir. Le JSON du realm porte le
# même flow, sous le même nom.
if ! K get "authentication/flows/$(enc "$FLOW_NAME")/executions" -r "$REALM" >/dev/null 2>&1; then
  echo "[kc-setup] flow '$FLOW_NAME' : création (copie de 'first broker login')"
  if ! K create 'authentication/flows/first%20broker%20login/copy' -r "$REALM" -b "{\"newName\":\"$FLOW_NAME\"}" >/dev/null 2>&1; then
    # Keycloak nomme les sous-flows d'une copie d'après elle (« $FLOW_NAME Account verification options »...) : un flow
    # qui les porte déjà sous un autre nom empêche la copie. C'est le plus souvent celle-ci, renommée.
    holder="$(K get authentication/flows -r "$REALM" --fields alias --format csv --noquotes | tr -d '\r' | while IFS= read -r flow; do
      [ -n "$flow" ] || continue
      if steps "$flow" | awk -F, -v p="$FLOW_NAME " '$2=="" && index($3, p)==1{found=1} END{exit !found}'; then echo "$flow"; fi
    done)"
    holder="${holder%%$'\n'*}"
    if [ -n "$holder" ]; then
      echo "[kc-setup] ERREUR : le flow '$holder' porte déjà les sous-flows de '$FLOW_NAME', sans doute parce que c'est lui, renommé. Rendez-lui le nom '$FLOW_NAME' (Authentication, ce flow, Action, Edit info), puis relancez. Rien d'autre n'a changé." >&2
    else
      echo "[kc-setup] ERREUR : Keycloak refuse de copier 'first broker login' sous le nom '$FLOW_NAME' (voir les journaux de Keycloak). Rien d'autre n'a changé." >&2
    fi
    exit 1
  fi
else
  echo "[kc-setup] flow '$FLOW_NAME' : déjà présent (réglages réappliqués)"
fi

# Une étape qui doit servir et que quelqu'un a effacée à la main revient, dans son sous-flow : la détection, la
# question, le mot de passe, et les sous-flows qui les portent. Chaque étape reçoit ensuite sa place (priorité) : la
# détection avant « Handle Existing Account », la question avant la vérification. Une étape éteinte qui manque ne
# manque à rien.
has_step(){ steps "$FLOW_NAME" | awk -F, -v v="$1" '$2==v{f=1} END{exit !f}'; }
has_flow(){ steps "$FLOW_NAME" | awk -F, -v v="$FLOW_NAME $1" '$2=="" && $3==v{f=1} END{exit !f}'; }
ensure_flow(){ # ensure_flow <sous-flow parent, "" pour le flow lui-même> <nom>
  has_flow "$2" && return 0
  local parent="$FLOW_NAME${1:+ $1}"
  K create "authentication/flows/$(enc "$parent")/executions/flow" -r "$REALM" \
    -b "{\"alias\":\"$FLOW_NAME $2\",\"type\":\"basic-flow\",\"provider\":\"registration-page-form\",\"description\":\"\"}" >/dev/null 2>&1
  echo "  + $2 (remis)"
}
ensure_step(){ # ensure_step <sous-flow> <fournisseur>
  has_step "$2" && return 0
  K create "authentication/flows/$(enc "$FLOW_NAME $1")/executions/execution" -r "$REALM" -b "{\"provider\":\"$2\"}" >/dev/null 2>&1
  echo "  + $2 (remis)"
}
off_step(){ # off_step <fournisseur> <priorité> : éteinte si elle est là
  has_step "$1" || return 0
  set_step "$FLOW_NAME" provider "$1" DISABLED "$2"
}
ensure_flow "" "User creation or linking"
ensure_step "User creation or linking" idp-detect-existing-broker-user
ensure_flow "User creation or linking" "Handle Existing Account"
ensure_step "Handle Existing Account" idp-confirm-link
ensure_flow "Handle Existing Account" "Account verification options"
ensure_flow "Account verification options" "Verify Existing Account by Re-authentication"
ensure_step "Verify Existing Account by Re-authentication" idp-username-password-form
off_step idp-review-profile 10
off_step idp-create-user-if-unique 10
set_step "$FLOW_NAME" name "User creation or linking" REQUIRED 20
set_step "$FLOW_NAME" provider idp-detect-existing-broker-user REQUIRED 20
set_step "$FLOW_NAME" name "Handle Existing Account" REQUIRED 30
set_step "$FLOW_NAME" provider idp-confirm-link REQUIRED 10
set_step "$FLOW_NAME" name "Account verification options" REQUIRED 20
off_step idp-email-verification 10
set_step "$FLOW_NAME" name "Verify Existing Account by Re-authentication" REQUIRED 20
set_step "$FLOW_NAME" provider idp-username-password-form REQUIRED 10
# L'ordre lu dans Keycloak : une étape qui ne viendrait pas à sa place est une erreur.
ORDER="$(steps "$FLOW_NAME" | awk -F, '
  $2=="idp-detect-existing-broker-user"{d=NR} $2=="" && $3 ~ /Handle Existing Account$/{h=NR}
  $2=="idp-confirm-link"{c=NR} $2=="" && $3 ~ /Account verification options$/{v=NR}
  END{print (d && h && c && v && d<h && c<v) ? "ok" : "ko"}')"
if [ "$ORDER" != ok ]; then echo "[kc-setup] ERREUR : les étapes de '$FLOW_NAME' ne sont pas dans l'ordre attendu" >&2; exit 1; fi
# Le lien par e-mail ne reste actif nulle part dans ce flow.
if steps "$FLOW_NAME" | awk -F, '$2=="idp-email-verification" && $4!="DISABLED"{f=1} END{exit !f}'; then
  echo "[kc-setup] ERREUR : l'étape « Verify existing account by Email » reste active dans '$FLOW_NAME'" >&2; exit 1
fi

# ---- Aucun flow du realm ne joint ni ne crée un compte de lui-même ----
# « Automatically set existing user » (idp-auto-link) et « Create User If Unique » sont éteintes partout où elles se
# trouvent, hors des flows intégrés de Keycloak, que Keycloak garde tels quels et que rien n'utilise (le realm et
# chaque fournisseur passent par ce flow, vérifié plus bas). Rien n'est effacé. Une étape qui reste active arrête tout.
K get authentication/flows -r "$REALM" --fields alias,builtIn --format csv --noquotes | tr -d '\r' | while IFS=, read -r flow builtin; do
  [ -n "$flow" ] && [ "$builtin" != true ] || continue
  steps "$flow" | awk -F, '($2=="idp-auto-link" || $2=="idp-create-user-if-unique") && $4!="DISABLED"{print $1","$2}' \
    | while IFS=, read -r id provider; do
      set_req "$flow" "$id" DISABLED
      echo "[kc-setup] flow '$flow' : $provider DISABLED"
    done
done
LEFT="$(K get authentication/flows -r "$REALM" --fields alias,builtIn --format csv --noquotes | tr -d '\r' | while IFS=, read -r flow builtin; do
  [ -n "$flow" ] && [ "$builtin" != true ] || continue
  if steps "$flow" | awk -F, '($2=="idp-auto-link" || $2=="idp-create-user-if-unique") && $4!="DISABLED"{f=1} END{exit !f}'; then
    echo "$flow"
  fi
done)"
if [ -n "$LEFT" ]; then
  echo "[kc-setup] ERREUR : une étape qui joint ou crée un compte reste active dans : $LEFT" >&2; exit 1
fi

# ---- Le realm passe par ce flow : un fournisseur ajouté plus tard le suit aussi ----
K update "realms/$REALM" -s "firstBrokerLoginFlow=$FLOW_NAME" >/dev/null
echo "[kc-setup] realm firstBrokerLoginFlow='$FLOW_NAME'"

# ---- La page d'inscription de Keycloak reste fermée : TaskForce a la sienne, par l'adresse et un code ----
if [ "$(K get "realms/$REALM" --fields registrationAllowed --format csv --noquotes | tr -d '\r')" != false ]; then
  K update "realms/$REALM" -s registrationAllowed=false >/dev/null
  echo "[kc-setup] la page d'inscription de Keycloak était ouverte : fermée (on s'inscrit par TaskForce)"
else
  echo "[kc-setup] la page d'inscription de Keycloak : fermée"
fi

# ---- Le nom que ses pages et ses e-mails donnent au realm : « TaskForce », sauf un nom choisi par un administrateur ----
# Seuls un nom vide et les anciens noms des fichiers de realm sont remplacés.
SHOWN="$(K get "realms/$REALM" --fields displayName --format csv --noquotes | tr -d '\r')"
case "$SHOWN" in
  ""|"Taskforce"|"Taskforce Production"|"Taskforce Development")
    K update "realms/$REALM" -s displayName=TaskForce >/dev/null
    echo "[kc-setup] nom du realm : « TaskForce » (était « $SHOWN »)" ;;
  TaskForce) echo "[kc-setup] nom du realm : « TaskForce »" ;;
  *) echo "[kc-setup] nom du realm : « $SHOWN », gardé" ;;
esac
OLD_HTML='<div class="kc-logo-text"><span>Taskforce</span></div>'
if [ "$(K get "realms/$REALM" --fields displayNameHtml --format csv --noquotes | tr -d '\r')" = "$OLD_HTML" ]; then
  K update "realms/$REALM" -s 'displayNameHtml=<div class="kc-logo-text"><span>TaskForce</span></div>' >/dev/null
fi

# ---- Les actions de Keycloak que TaskForce n'utilise pas sont éteintes ----
# Les codes à usage unique, les passkeys et les codes de secours vivent dans TaskForce, et le mot de passe s'y change :
# Keycloak n'en demande aucun. GitHub et Google se relient au premier passage, jamais par l'action « idp_link ».
# VERIFY_EMAIL reste : c'est par elle que Keycloak tient une adresse pour confirmée.
for action in CONFIGURE_TOTP webauthn-register webauthn-register-passwordless CONFIGURE_RECOVERY_AUTHN_CODES UPDATE_PASSWORD \
    idp_link; do
  if K get "authentication/required-actions/$action" -r "$REALM" >/dev/null 2>&1; then
    K update "authentication/required-actions/$action" -r "$REALM" -s enabled=false >/dev/null
    echo "[kc-setup] action requise '$action' : éteinte"
  fi
done

# ---- Le retour vers l'app, sur la page où Keycloak refuse une identité sans compte ----
# La page d'erreur de Keycloak offre « Back to Application » vers l'adresse de base du client (baseUrl).
if [ -z "${APP_URL:-}" ]; then
  APP_URL="$(docker exec "$KC" printenv FRONTEND_URL 2>/dev/null | tr -d '\r' || true)"
  [ -n "$APP_URL" ] || APP_URL="$(docker exec "$KC" printenv TF_APP_URL 2>/dev/null | tr -d '\r' || true)"
fi
CLIENT_ID="$(K get clients -r "$REALM" -q clientId=taskforce-api --fields id --format csv --noquotes | tr -d '\r' | head -n 1)"
if [ -n "$APP_URL" ] && [ -n "$CLIENT_ID" ]; then
  K update "clients/$CLIENT_ID" -r "$REALM" -s "baseUrl=$APP_URL/auth/login" >/dev/null
  echo "[kc-setup] client taskforce-api : retour vers $APP_URL/auth/login"
else
  echo "[kc-setup] attention : ni APP_URL ni l'adresse de l'app dans le conteneur, la page de refus n'aura pas de lien vers l'app" >&2
fi

# ---- IdP (create-or-update, idempotent) ----
# ensure_idp <alias> <provider> <scope> <trustEmail> <client id> <secret> <nom affiché>
ensure_idp(){
  local alias="$1" provider="$2" scope="$3" trust="$4" cid="$5" secret="$6" name="$7" action
  local rule=(-s "trustEmail=$trust" -s "firstBrokerLoginFlowAlias=$FLOW_NAME")
  local exists=false
  if K get "identity-provider/instances/$alias" -r "$REALM" >/dev/null 2>&1; then exists=true; fi
  # Sans nom, Keycloak écrit l'alias avec une capitale (« Github ») : le nom s'écrit, sauf celui qu'un administrateur a choisi.
  if ! $exists || [ -z "$(K get "identity-provider/instances/$alias" -r "$REALM" --fields displayName --format csv --noquotes \
      | tr -d '\r')" ]; then
    rule+=(-s "displayName=$name")
  fi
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
ensure_idp github github "user:email read:user" false "${GITHUB_IDP_CLIENT_ID:-}" "${GITHUB_IDP_CLIENT_SECRET:-}" GitHub
ensure_idp google google "openid profile email" true "${GOOGLE_IDP_CLIENT_ID:-}" "${GOOGLE_IDP_CLIENT_SECRET:-}" Google

# ---- Chaque fournisseur du realm passe par ce flow, ceux qu'on ajoute à la main compris ----
K get identity-provider/instances -r "$REALM" --fields alias,firstBrokerLoginFlowAlias --format csv --noquotes | tr -d '\r' \
  | awk -F, -v f="$FLOW_NAME" 'NF && $2!=f{print $1}' | while IFS= read -r alias; do
  K update "identity-provider/instances/$alias" -r "$REALM" -s "firstBrokerLoginFlowAlias=$FLOW_NAME" >/dev/null
  echo "[kc-setup] IdP '$alias' : flow '$FLOW_NAME'"
done
OFF="$(K get identity-provider/instances -r "$REALM" --fields alias,firstBrokerLoginFlowAlias --format csv --noquotes \
  | tr -d '\r' | awk -F, -v f="$FLOW_NAME" 'NF && $2!=f{printf "%s ", $1}')"
BOUND="$(K get "realms/$REALM" --fields firstBrokerLoginFlow --format csv --noquotes | tr -d '\r')"
if [ -n "$OFF" ] || [ "$BOUND" != "$FLOW_NAME" ]; then
  echo "[kc-setup] ERREUR : le realm ('$BOUND') ou ces fournisseurs ne passent pas par '$FLOW_NAME' : $OFF" >&2; exit 1
fi

echo "[kc-setup] terminé. Les fournisseurs du realm (alias, trustEmail, flow du premier passage) :"
K get identity-provider/instances -r "$REALM" --fields alias,trustEmail,firstBrokerLoginFlowAlias --format csv --noquotes \
  | tr -d '\r' | sed 's/^/  /'
echo "Callbacks à déclarer côté fournisseur :"
echo "  GitHub : https://auth.taskforce-project.fr/realms/$REALM/broker/github/endpoint"
echo "  Google : https://auth.taskforce-project.fr/realms/$REALM/broker/google/endpoint"
