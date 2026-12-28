import type { NextConfig } from "next";
import { readFileSync } from "node:fs";

// Version affichée de l'app (ex. « v0.18.0 »), à la place du SHA de commit opaque. Injectée via `env`
// ci-dessous → inlinée client+serveur. Distincte de NEXT_PUBLIC_APP_VERSION (SHA posé par l'auto-deploy VM),
// gardé au survol.
// - Sur le web : la version PRODUIT unique, `frontend/product-version.json` (`version`), bumpée au release via
//   `scripts/bump-product-version.mjs` ; la CI crée le tag `taskforce-v<version>`. Repli sur le tag frontend
//   (package.json) si le fichier manque.
// - Dans l'app desktop (`NEXT_PUBLIC_DESKTOP=true`) : la version de l'app installée, celle que montrent son
//   installeur, ses mises à jour et le site (`desktop/package.json`, construit avec elle par desktop-release.yml).
//   Repli sur la version produit si le fichier manque.
function readProductVersion(): string {
  try {
    return (JSON.parse(readFileSync("./product-version.json", "utf8")) as { version: string }).version;
  } catch {
    return (JSON.parse(readFileSync("./package.json", "utf8")) as { version: string }).version;
  }
}
function readDesktopVersion(): string | null {
  try {
    return (JSON.parse(readFileSync("../desktop/package.json", "utf8")) as { version: string }).version;
  } catch {
    return null;
  }
}
const APP_SEMVER = (process.env.NEXT_PUBLIC_DESKTOP === "true" && readDesktopVersion()) || readProductVersion();

// CSP adaptée App Router Next.js :
// - unsafe-inline requis pour Tailwind (styles inline) et Next.js hydration
// - unsafe-eval requis en dev (hot-reload) - à retirer si nonce mis en place en production
// Domaine de base unique (miroir de `lib/config/urls.ts` - la config Next ne peut pas importer ce
// module au chargement) : en prod on ne fixe que `NEXT_PUBLIC_BASE_DOMAIN` et on dérive api.<base> /
// files.<base>. Une variable `NEXT_PUBLIC_*` explicite l'emporte toujours.
const BASE_DOMAIN = (process.env.NEXT_PUBLIC_BASE_DOMAIN ?? "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
const fromBase = (subdomainPrefix: string) => (BASE_DOMAIN ? `https://${subdomainPrefix}${BASE_DOMAIN}` : "");
const API_ORIGIN = process.env.NEXT_PUBLIC_API_URL || fromBase("api.") || "http://localhost:8080";
// Origine du stockage objet (MinIO/S3) telle que le NAVIGATEUR la joint. Les pièces jointes sont
// servies par URL présignée : l'hôte fait partie de la signature, le navigateur charge donc
// directement depuis cette origine - sans elle dans img-src/connect-src, la CSP bloque la requête
// (vignette cassée, `TypeError: Failed to fetch`) alors que le backend et MinIO sont sains.
// `https:` dans img-src ne couvre pas un MinIO local en http:// → il faut l'origine explicite.
const STORAGE_ORIGIN = process.env.NEXT_PUBLIC_STORAGE_URL || fromBase("files.") || "http://localhost:9000";

const IS_PROD = process.env.NODE_ENV === "production";

// Origine WebSocket du temps réel (STOMP/SockJS), DÉRIVÉE de l'API au lieu d'être écrite en dur.
// Auparavant la CSP listait `ws://localhost:8080 wss://localhost:8080` : en production, la
// connexion vers le vrai hôte d'API était donc bloquée par la CSP et le temps réel tombait
// silencieusement - un bug qui ne pouvait pas se voir en développement.
const WS_ORIGIN = API_ORIGIN.replace(/^http/, "ws");

// Origine unique de Cloudflare Turnstile. Le widget charge un script depuis ce domaine et rend son
// défi dans une iframe servie par le même : sans l'autoriser explicitement, la CSP le bloque et
// l'échec est TOTALEMENT SILENCIEUX côté produit - le conteneur reste vide, `window.turnstile` reste
// indéfini, aucune erreur n'apparaît dans le parcours utilisateur. Constaté le 24/07/2026.
//
// Autorisée en permanence, et non conditionnée à la présence d'une clé : la CSP est figée dans la
// configuration alors que la clé de site vient de l'API à l'exécution. Les lier ferait dépendre un
// en-tête de sécurité d'un état qu'il ne peut pas connaître. Le coût est une origine nommée, précise,
// utilisée par ce seul widget - pas un joker.
const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

// Cloudflare Web Analytics : le proxy Cloudflare injecte automatiquement `beacon.min.js` (servi par
// static.cloudflareinsights.com) sur les pages passant par le tunnel, et le beacon POSTe les mesures
// RUM vers cloudflareinsights.com. Sans ces deux origines dans la CSP, le script est bloqué et une
// erreur apparaît en console de production - alors qu'aucun code applicatif ne charge ce script.
//
// Pas sur les pages du compte (`NEXT_PUBLIC_ACCOUNT_ONLY=true`, lib/account-only.ts) : leur politique de confidentialité dit
// qu'elles ne portent aucune mesure d'audience (accountPrivacy, lib/constants_en.ts). Le script injecté y reste bloqué.
const ACCOUNT_ONLY = process.env.NEXT_PUBLIC_ACCOUNT_ONLY === "true";
const CF_BEACON_SCRIPT = ACCOUNT_ONLY ? "" : "https://static.cloudflareinsights.com";
const CF_BEACON_CONNECT = ACCOUNT_ONLY ? "" : "https://cloudflareinsights.com";

// Avatars des fournisseurs de connexion externe (photo de profil GitHub / Google). Quand une
// personne se connecte par GitHub ou Google, `completeOAuthLogin` (backend) enregistre l'URL de sa
// photo, hébergée sur ces CDN. Sans ces origines explicites dans img-src, la CSP de production (sans
// le joker `https:`) la bloquerait → repli silencieux sur l'identicon généré. Le sous-domaine Google
// varie (lh3, lh4…) d'où le joker de sous-domaine ; GitHub sert ses avatars depuis un hôte unique.
const OAUTH_AVATAR_ORIGINS = "https://avatars.githubusercontent.com https://*.googleusercontent.com";

// Le sélecteur de Google Drive (Google Picker, TF-J2-14) : le script de Google, puis le sélecteur dans une iframe de
// Google. Avec la portée drive.file, il est la seule porte vers les fichiers de la personne : TaskForce ne voit que ce
// qu'elle y choisit.
const GOOGLE_PICKER_SCRIPT = "https://apis.google.com";
const GOOGLE_PICKER_FRAMES = "https://docs.google.com https://drive.google.com";

const cspHeader = [
  "default-src 'self'",
  // `unsafe-eval` n'est requis QUE par le rechargement à chaud du serveur de développement.
  // L'embarquer en production élargissait la surface XSS sans aucune contrepartie.
  `script-src 'self' 'unsafe-inline' ${TURNSTILE_ORIGIN} ${CF_BEACON_SCRIPT} ${GOOGLE_PICKER_SCRIPT}${IS_PROD ? "" : " 'unsafe-eval'"}`,
  // Sans `frame-src`, `default-src 'self'` s'applique aux iframes et le défi Turnstile ne s'affiche
  // pas. La directive n'existait pas : elle est ajoutée ici, restreinte à ses origines.
  `frame-src 'self' ${TURNSTILE_ORIGIN} ${GOOGLE_PICKER_FRAMES}`,
  // `unsafe-inline` sur les styles reste nécessaire : Tailwind et l'hydratation de Next.js
  // injectent des styles en ligne. Le lever suppose de passer aux nonces.
  "style-src 'self' 'unsafe-inline'",
  // Turnstile émet aussi des requêtes vers son origine depuis l'iframe (défi, télémétrie).
  `connect-src 'self' ${API_ORIGIN} ${STORAGE_ORIGIN} ${WS_ORIGIN} ${TURNSTILE_ORIGIN} ${CF_BEACON_CONNECT}`,
  // `https:` était un joker autorisant les images de N'IMPORTE quelle origine HTTPS. Il n'a de
  // raison d'être qu'en développement, où MinIO est en http:// ; en production les deux origines
  // utiles sont explicites.
  `img-src 'self' data: blob: ${API_ORIGIN} ${STORAGE_ORIGIN} ${OAUTH_AVATAR_ORIGINS}${IS_PROD ? "" : " https:"}`,
  "font-src 'self' data:",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "upgrade-insecure-requests",
].join("; ");

// App desktop (`NEXT_PUBLIC_DESKTOP=true`) : l'interface et l'API partagent l'origine de la fenêtre, le proxy local
// de la coque sur 127.0.0.1, en HTTP, sur un port choisi au lancement. Ni Turnstile, ni Cloudflare, ni stockage objet :
// la politique se réduit à cette origine. `upgrade-insecure-requests` et HSTS n'ont pas de sens sur la boucle locale.
const IS_DESKTOP = process.env.NEXT_PUBLIC_DESKTOP === "true";

const desktopCspHeader = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' ${GOOGLE_PICKER_SCRIPT}${IS_PROD ? "" : " 'unsafe-eval'"}`,
  `frame-src 'self' ${GOOGLE_PICKER_FRAMES}`,
  "style-src 'self' 'unsafe-inline'",
  // Temps réel : `'self'` couvre aussi le WebSocket de la même origine en CSP 3 ; la boucle locale est écrite en plus,
  // son port n'étant connu qu'au lancement.
  "connect-src 'self' ws://127.0.0.1:*",
  `img-src 'self' data: blob: ${OAUTH_AVATAR_ORIGINS}`,
  "font-src 'self' data:",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "X-DNS-Prefetch-Control",      value: "on" },
  ...(IS_DESKTOP ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains; preload" }]),
  { key: "X-Content-Type-Options",      value: "nosniff" },
  { key: "X-Frame-Options",             value: "DENY" },
  { key: "X-XSS-Protection",            value: "0" }, // désactivé - la CSP prend le relais
  { key: "Referrer-Policy",             value: "strict-origin-when-cross-origin" },
  // Isole le contexte de navigation : une fenêtre ouverte depuis un autre site ne peut plus
  // manipuler celle-ci via `window.opener` (ZAP le signalait manquant).
  // COEP n'est délibérément PAS posé : `require-corp` bloquerait les vignettes servies par MinIO,
  // qui ne renvoie pas d'en-tête Cross-Origin-Resource-Policy.
  { key: "Cross-Origin-Opener-Policy",  value: "same-origin" },
  { key: "Permissions-Policy",          value: "camera=(), microphone=(self), geolocation=(), payment=(), usb=()" },
  { key: "Content-Security-Policy",     value: IS_DESKTOP ? desktopCspHeader : cspHeader },
];

const nextConfig: NextConfig = {
  output: 'standalone', // Pour Docker
  // Supprime l'en-tête `X-Powered-By: Next.js`, qui annonce la technologie et sa présence sur
  // chaque réponse (ZAP : 5 occurrences). Aucune valeur fonctionnelle, uniquement du renseignement
  // offert à un attaquant.
  poweredByHeader: false,
  // Expose la version sémantique (package.json) au bundle, lue par le footer.
  env: {
    NEXT_PUBLIC_APP_SEMVER: APP_SEMVER,
  },
  // Next 16 : Turbopack est le bundler par défaut (build + dev).
  // Config vide lève le conflit « webpack config sans turbopack config »
  turbopack: {},
  // App desktop : images servies telles quelles, sans cache sur disque. L'optimisation écrit son cache dans
  // `.next/cache`, à côté du serveur, or la version Microsoft Store l'installe dans un dossier en lecture seule (EPERM
  // à chaque image) ; sur la boucle locale, elle n'apporte rien. Sans cache sur disque, une adresse /_next/image restée
  // dans une page ouverte ne tente plus de créer ce dossier.
  ...(IS_DESKTOP ? { images: { unoptimized: true, maximumDiskCacheSize: 0 } } : {}),
  experimental: {
    // Tree-shaking ciblé des gros barrels (icônes / anim / charts) → moins de JS d'hydratation.
    optimizePackageImports: ["lucide-react", "recharts", "framer-motion", "date-fns"],
  },
  transpilePackages: [
    "@assistant-ui/react",
    "@assistant-ui/core",
    "@assistant-ui/store",
    "@assistant-ui/tap",
    "assistant-stream",
    "assistant-cloud",
  ],
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
  async redirects() {
    const legacyRoutes = [
      "dashboard", "inbox", "my-work", "projects", "members",
      "teams", "messages", "discussions", "analytics",
      "settings", "help", "roadmap", "cycles", "issues", "profile",
    ]
    // App desktop : la connexion, l'inscription et les invitations se passent hors de l'interface (coque, compte en
    // ligne), et les pages de membres et d'équipes n'y existent pas (on y travaille seul avec ses agents). Un lien
    // resté vers l'une d'elles ramène à l'app. Le retour de Stripe aussi : il s'ouvre dans le navigateur, sur le service
    // en ligne.
    const desktopAbsent = IS_DESKTOP
      ? [
          "/auth/:path*",
          "/billing/:path*",
          "/invitations/:path*",
          "/:workspace/members/:path*",
          "/:workspace/projects/:id/teams",
        ]
      : []
    return [
      ...legacyRoutes.map((path) => `/${path}`),
      ...desktopAbsent,
    ].map((source) => ({
      source,
      destination: "/",
      permanent: false,
    }))
  },
};

export default nextConfig;
