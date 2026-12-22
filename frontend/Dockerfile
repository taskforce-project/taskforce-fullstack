# ===============================
# DOCKERFILE NEXT.JS - MULTI-STAGE
# Compatible DEV et PROD
# ===============================

# ================================
# Stage 1: Dependencies
# ================================
FROM node:20-alpine AS deps

WORKDIR /app

# Copier package files pour cache des dépendances
COPY package.json package-lock.json* ./

# Installer les dépendances
RUN npm ci

# ================================
# Stage 2: Builder
# ================================
FROM node:20-alpine AS builder

WORKDIR /app

# Copier les dépendances depuis deps
COPY --from=deps /app/node_modules ./node_modules

# Copier le code source
COPY . .

# Variables d'environnement de build
ENV NEXT_TELEMETRY_DISABLED=1

# ── Origines publiques, figées au BUILD ──────────────────────────────────────
# Next.js remplace les `process.env.NEXT_PUBLIC_*` par leur valeur littérale pendant `next build` :
# elles finissent dans le bundle envoyé au navigateur. Les poser à l'exécution (`environment:` du
# compose) n'a donc AUCUN effet sur le code client — l'application déployée retomberait sur les
# valeurs par défaut `localhost` de `next.config.ts`, injoignables depuis le poste d'un utilisateur.
# Elles doivent être passées en `build.args`. Consommées par : next.config.ts (CSP `connect-src` /
# `img-src`), lib/config/api-routes.ts et lib/api/client.ts.
ARG NEXT_PUBLIC_API_URL=http://localhost:8080
ARG NEXT_PUBLIC_API_URL_SSR=http://backend:8080
ARG NEXT_PUBLIC_STORAGE_URL=http://localhost:9000
ARG NEXT_PUBLIC_SITE_URL=http://localhost:4321
# Domaine de base unique dont `lib/config/urls.ts` dérive api.<base> / files.<base> / <base> quand les
# URLs explicites ci-dessus ne sont pas fournies. Vide par défaut → repli localhost en dev.
ARG NEXT_PUBLIC_BASE_DOMAIN=
# Connexion sociale : PROVIDERS = boutons AFFICHÉS ; READY = fournisseurs réellement CÂBLÉS côté
# serveur (IdP Keycloak). READY vide → boutons « bientôt disponible » (honnête, aucune erreur).
# Passer READY=github une fois l'IdP GitHub configuré dans le realm — cf. components/auth/auth-social-buttons.tsx.
ARG NEXT_PUBLIC_AUTH_SOCIAL_PROVIDERS=github,google
ARG NEXT_PUBLIC_AUTH_SOCIAL_READY=
# Version affichée dans le footer : SHA court du commit déployé, posé par l'auto-deploy VM au build
# (défaut « dev » en local) → on LIT dans l'app quelle version tourne, sans SSH.
ARG NEXT_PUBLIC_APP_VERSION=dev
# Analytics produit (PostHog UE, derrière le consentement). Vide par défaut : une instance auto-hébergée
# n'envoie rien tant qu'elle ne fournit pas sa propre clé de projet.
ARG NEXT_PUBLIC_POSTHOG_KEY=
# Instance auto-hébergée (docker-compose.yml de la racine) : pages légales neutres, l'administrateur de l'instance
# en répond. Vide = pages du service hébergé.
ARG NEXT_PUBLIC_SELF_HOSTED=
# Le service en ligne de l'app desktop (docker-compose.cloud.yml) : seulement les pages du compte (lib/account-only.ts).
ARG NEXT_PUBLIC_ACCOUNT_ONLY=
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL_SSR=$NEXT_PUBLIC_API_URL_SSR
ENV NEXT_PUBLIC_STORAGE_URL=$NEXT_PUBLIC_STORAGE_URL
ENV NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL
ENV NEXT_PUBLIC_BASE_DOMAIN=$NEXT_PUBLIC_BASE_DOMAIN
ENV NEXT_PUBLIC_AUTH_SOCIAL_PROVIDERS=$NEXT_PUBLIC_AUTH_SOCIAL_PROVIDERS
ENV NEXT_PUBLIC_AUTH_SOCIAL_READY=$NEXT_PUBLIC_AUTH_SOCIAL_READY
ENV NEXT_PUBLIC_APP_VERSION=$NEXT_PUBLIC_APP_VERSION
ENV NEXT_PUBLIC_POSTHOG_KEY=$NEXT_PUBLIC_POSTHOG_KEY
ENV NEXT_PUBLIC_SELF_HOSTED=$NEXT_PUBLIC_SELF_HOSTED
ENV NEXT_PUBLIC_ACCOUNT_ONLY=$NEXT_PUBLIC_ACCOUNT_ONLY

# Build de l'application Next.js
RUN npm run build

# ================================
# Stage 3: Runner (Production)
# ================================
FROM node:20-alpine AS runner

WORKDIR /app

# Variables d'environnement
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# Créer un utilisateur non-root pour la sécurité
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

# ── Retrait du CLI npm de l'image d'exécution (audit Trivy du 22/07/2026) ────
# L'image `node:*-alpine` embarque npm et ses ~600 dépendances internes. Le build `standalone` de
# Next.js démarre avec `node server.js` : npm n'est JAMAIS utilisé à l'exécution, mais ses paquets
# sont scannés et remontent des CVE. Sur cette image : la SEULE CRITICAL (`tar`) et 13 des 27 HIGH
# venaient de /usr/local/lib/node_modules/npm — aucune du code applicatif.
# Les supprimer réduit la surface d'attaque réelle : plus de gestionnaire de paquets disponible pour
# un attaquant ayant obtenu l'exécution de code dans le conteneur.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

# Copier les fichiers nécessaires
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Utiliser l'utilisateur non-root
USER nextjs

# Exposer le port
EXPOSE 3000

# Variables d'environnement par défaut
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

# Healthcheck
HEALTHCHECK --interval=30s --timeout=3s --start-period=40s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/api/health', (r) => {process.exit(r.statusCode === 200 ? 0 : 1)})" || exit 1

# Commande de démarrage
CMD ["node", "server.js"]
