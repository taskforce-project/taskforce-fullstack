// The first sign-in through GitHub or Google, tried in a throwaway Keycloak that ops/check-first-login.sh starts and
// configures with ops/kc-setup.sh. The rule it holds:
// - a provider never creates an account: without an account of the same address, Keycloak says so, leads back to
//   the app's sign-in and creates nothing. The realm file holds it alone, and a provider added later follows it;
// - an identity from a provider never joins an existing account by itself: Keycloak asks, sends an email to the
//   account's address, and only the link in that email joins them. A provider that vouches for its addresses, as
//   Google does, changes nothing to that;
// - without that email, nothing is joined and no session opens;
// - someone already linked signs in as before, without any page.
// GitHub, a provider like Google, and the mail server are fakes served by this file. Node.js 20 or later, no package.
//
//   node ops/check-first-login.mjs imported   the realm as its file makes it, before kc-setup.sh
//   node ops/check-first-login.mjs first      the first sign-ins, after kc-setup.sh
//   node ops/check-first-login.mjs again      the same people, once kc-setup.sh has run again
//   node ops/check-first-login.mjs settings   the settings of the realm REALM
import http from 'node:http';
import net from 'node:net';
import { randomBytes } from 'node:crypto';

const env = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing (ops/check-first-login.sh sets it)`);
  return value;
};
const KC = env('KC_URL');
const REALM = env('REALM');
const CLIENT_SECRET = env('CLIENT_SECRET');
const APP_URL = env('APP_URL');
const ADMIN_USER = env('KC_ADMIN_USER');
const ADMIN_PASSWORD = env('KC_ADMIN_PASSWORD');
const GITHUB_SECRET = env('GITHUB_SECRET');
const TRUSTED_SECRET = env('TRUSTED_SECRET');
const FAKE_BIND = env('FAKE_BIND');
const FAKE_PORT = Number(env('FAKE_PORT'));
const SMTP_PORT = Number(env('SMTP_PORT'));
const FAKE_HOST = env('FAKE_HOST');
const REDIRECT_URI = `${APP_URL}/auth/callback`;
const DOMAIN = 'example.test';

// GitHub's people. Each gives its address only through /user/emails, as primary and not verified at GitHub.
const GITHUB = {
  dave: { id: 1001, login: 'dave-gh', name: 'Dave Newcomer', email: `dave@${DOMAIN}` },
  carol: { id: 1002, login: 'carol-gh', name: 'Carol Existing', email: `carol@${DOMAIN}` },
  eve: { id: 1003, login: 'eve-gh', name: 'Eve Nomail', email: `eve.refused@${DOMAIN}` },
  gina: { id: 1004, login: 'gina-gh', name: 'Gina Nomail', email: `gina.refused@${DOMAIN}` },
  // An address that carries markup: the page shows it as text, and nothing of it becomes part of the page.
  oscar: { id: 1005, login: 'oscar-gh', name: 'Oscar Markup', email: `o"><svg onload=alert(1)><b>x</b>@${DOMAIN}` },
};
// The provider that vouches for its addresses (email_verified), as Google does.
const TRUSTED = {
  frank: { sub: 'trusted-frank', name: 'Frank Existing', email: `frank@${DOMAIN}` },
  henry: { sub: 'trusted-henry', name: 'Henry Newcomer', email: `henry@${DOMAIN}` },
  ivan: { sub: 'trusted-ivan', name: 'Ivan Newcomer', email: `ivan@${DOMAIN}` },
};
// The accounts that exist before any provider, as the service creates them: address confirmed, with a password.
const ACCOUNTS = ['carol', 'eve.refused', 'frank'].map((name) => `${name}@${DOMAIN}`);

let failures = 0;
// One line per check: what a page said stays on its line.
const line = (what) => String(what).replace(/[\r\n]+/g, ' ');
const ok = (what) => console.log(`ok    ${line(what)}`);
const wrong = (what) => {
  console.log(`FAIL  ${line(what)}`);
  failures += 1;
};
const check = (what, condition, detail = '') => (condition ? ok(what) : wrong(detail ? `${what}: ${detail}` : what));

// ---------------------------------------------------------------- the fakes
const codes = new Map();
const mails = [];

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const readBody = (req) =>
  new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(new URLSearchParams(data)));
  });
const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

const fake = http.createServer(async (req, res) => {
  // Keycloak keeps no connection open to a fake that the next phase replaces.
  res.setHeader("connection", "close");
  const url = new URL(req.url, `http://${req.headers.host}`);
  const bearer = (req.headers.authorization || '').replace(/^(Bearer|token) /i, '');
  // The browser leaves for the provider: the person who signs in there is named by `as`.
  if (url.pathname === '/login/oauth/authorize' || url.pathname === '/trusted/authorize') {
    const code = randomBytes(12).toString('hex');
    codes.set(code, { as: url.searchParams.get('as'), nonce: url.searchParams.get('nonce') });
    const back = new URL(url.searchParams.get('redirect_uri'));
    back.searchParams.set('code', code);
    back.searchParams.set('state', url.searchParams.get('state'));
    res.writeHead(302, { location: back.toString() });
    return res.end();
  }
  if (url.pathname === '/login/oauth/access_token' && req.method === 'POST') {
    const form = await readBody(req);
    if (form.get('client_secret') !== GITHUB_SECRET) return json(res, 401, { error: 'incorrect_client_credentials' });
    const grant = codes.get(form.get('code'));
    if (!grant) return json(res, 400, { error: 'bad_verification_code' });
    return json(res, 200, { access_token: `gh-${grant.as}`, token_type: 'bearer', scope: 'user:email,read:user' });
  }
  if (url.pathname === '/api/user' || url.pathname === '/api/user/emails') {
    const person = GITHUB[bearer.replace(/^gh-/, '')];
    if (!person) return json(res, 401, { message: 'Bad credentials' });
    if (url.pathname === '/api/user') {
      return json(res, 200, { id: person.id, login: person.login, name: person.name, email: null });
    }
    return json(res, 200, [{ email: person.email, primary: true, verified: false, visibility: null }]);
  }
  if (url.pathname === '/trusted/token' && req.method === 'POST') {
    const form = await readBody(req);
    if (form.get('client_secret') !== TRUSTED_SECRET) return json(res, 401, { error: 'invalid_client' });
    const grant = codes.get(form.get('code'));
    const person = grant && TRUSTED[grant.as];
    if (!person) return json(res, 400, { error: 'invalid_grant' });
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: `http://${FAKE_HOST}:${FAKE_PORT}/trusted`,
      aud: 'trusted-client',
      sub: person.sub,
      iat: now,
      exp: now + 300,
      nonce: grant.nonce,
      email: person.email,
      email_verified: true,
      name: person.name,
    };
    // Keycloak is told not to check the signature (validateSignature=false): this is a fake.
    const idToken = `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url(claims)}.c2lnbmF0dXJl`;
    return json(res, 200, { access_token: `trusted-${grant.as}`, token_type: 'Bearer', expires_in: 300, id_token: idToken });
  }
  json(res, 404, { error: 'not found' });
});

// A mail server that keeps what it receives and refuses the addresses that contain ".refused".
const smtp = net.createServer((socket) => {
  socket.setEncoding('utf8');
  let buffer = '';
  let data = null;
  let to = '';
  socket.write('220 fake ESMTP\r\n');
  socket.on('data', (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\r\n')) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (data !== null) {
        if (line === '.') {
          mails.push({ to, body: data.join('\r\n') });
          data = null;
          socket.write('250 kept\r\n');
        } else data.push(line.startsWith('..') ? line.slice(1) : line);
        continue;
      }
      const verb = line.slice(0, 4).toUpperCase();
      if (verb === 'EHLO' || verb === 'HELO') socket.write('250 fake\r\n');
      else if (verb === 'MAIL') socket.write('250 ok\r\n');
      else if (verb === 'RCPT') {
        to = (line.match(/<([^>]*)>/) || [])[1] || '';
        socket.write(to.includes('.refused') ? '550 no such mailbox\r\n' : '250 ok\r\n');
      } else if (verb === 'DATA') {
        data = [];
        socket.write('354 go on\r\n');
      } else if (verb === 'QUIT') {
        socket.end('221 bye\r\n');
      } else socket.write('250 ok\r\n');
    }
  });
  socket.on('error', () => {});
});

// ---------------------------------------------------------------- a browser
const decode = (text) =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
// The words of a page, to compare with what Keycloak should say: tags become spaces, and scripts and styles are left out.
// It reads the page once, tag by tag, and never builds HTML.
const textOf = (html) => {
  const lower = html.toLowerCase();
  const words = [];
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf('<', at);
    if (open < 0) {
      words.push(html.slice(at));
      break;
    }
    words.push(html.slice(at, open), ' ');
    const close = html.indexOf('>', open);
    if (close < 0) break;
    const name = /^<([a-z]+)/.exec(lower.slice(open, open + 10))?.[1];
    at = close + 1;
    if (name === 'script' || name === 'style') {
      const end = lower.indexOf(`</${name}`, at);
      const after = end < 0 ? -1 : html.indexOf('>', end);
      at = after < 0 ? html.length : after + 1;
    }
  }
  return decode(words.join('')).replace(/\s+/g, ' ');
};

class Browser {
  constructor(name, lang = 'en') {
    this.name = name;
    this.lang = lang;
    this.cookies = new Map();
  }

  keep(res) {
    for (const cookie of res.headers.getSetCookie()) {
      const [pair, ...attributes] = cookie.split(';');
      const at = pair.indexOf('=');
      const name = pair.slice(0, at).trim();
      const gone = attributes.some((a) => /^\s*max-age=0\s*$/i.test(a) || /^\s*expires=.*19[0-9]{2}/i.test(a));
      if (gone) this.cookies.delete(name);
      else this.cookies.set(name, pair.slice(at + 1).trim());
    }
  }

  // Goes to an address and follows the redirections. Ends at the app with a code, or on a page.
  async open(address, init = {}, as = null) {
    let url = address;
    let options = init;
    for (let hop = 0; hop < 20; hop += 1) {
      if (url.startsWith(APP_URL)) return { code: new URL(url).searchParams.get('code'), url };
      const target = new URL(url);
      // The browser reaches the fakes on this machine, Keycloak through the name it has for them.
      if (target.hostname === FAKE_HOST) target.hostname = '127.0.0.1';
      if (as && /\/(login\/oauth|trusted)\/authorize$/.test(target.pathname)) target.searchParams.set('as', as);
      const res = await fetch(target, {
        ...options,
        redirect: 'manual',
        headers: { ...(options.headers || {}), 'accept-language': this.lang, cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
      });
      this.keep(res);
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        url = new URL(location, target).toString();
        options = {};
        continue;
      }
      const html = await res.text();
      // The text of the page's content, after the realm's header and language menu.
      const content = html.split('id="kc-content"')[1] ?? html;
      return { status: res.status, html, text: textOf(`<div${content}`), url: target.toString() };
    }
    throw new Error(`${this.name}: too many redirections from ${address}`);
  }

  signIn(idp, as) {
    const start = new URL(`${KC}/realms/${REALM}/protocol/openid-connect/auth`);
    start.search = new URLSearchParams({
      client_id: 'taskforce-api',
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: 'openid email profile',
      state: randomBytes(8).toString('hex'),
      kc_idp_hint: idp,
    }).toString();
    return this.open(start.toString(), {}, as);
  }

  // Sends the page's form, with the button named by `fields`.
  submit(page, fields) {
    const action = (page.html.match(/<form[^>]*\saction="([^"]+)"/i) || [])[1];
    if (!action) throw new Error(`${this.name}: no form on ${page.url}`);
    return this.open(new URL(decode(action), page.url).toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    });
  }

  // Follows the page's link whose text matches.
  follow(page, words) {
    for (const [, href, label] of page.html.matchAll(/<a[^>]*\shref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      if (words.test(textOf(label))) return this.open(new URL(decode(href), page.url).toString());
    }
    throw new Error(`${this.name}: no link ${words} on ${page.url}`);
  }
}

// ---------------------------------------------------------------- Keycloak, as the service sees it
let adminToken = null;
async function admin(path, init = {}) {
  if (!adminToken) {
    const res = await fetch(`${KC}/realms/master/protocol/openid-connect/token`, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: ADMIN_USER, password: ADMIN_PASSWORD }),
    });
    adminToken = (await res.json()).access_token;
  }
  const res = await fetch(`${KC}/admin/realms/${REALM}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json', ...(init.headers || {}) },
  });
  if (!res.ok) throw new Error(`${init.method || 'GET'} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 || res.status === 201 ? null : res.json();
}
const userOf = async (email) => (await admin(`/users?email=${encodeURIComponent(email)}&exact=true`))[0] || null;
const linksOf = async (email) => {
  const user = await userOf(email);
  return user ? (await admin(`/users/${user.id}/federated-identity`)).map((link) => link.identityProvider) : [];
};

// What the service does with the code: the tokens, then the profile.
async function profileFor(code) {
  const res = await fetch(`${KC}/realms/${REALM}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      client_id: 'taskforce-api',
      client_secret: CLIENT_SECRET,
    }),
  });
  const tokens = await res.json();
  if (!tokens.access_token) throw new Error(`no tokens for the code: ${JSON.stringify(tokens)}`);
  const info = await fetch(`${KC}/realms/${REALM}/protocol/openid-connect/userinfo`, {
    headers: { authorization: `Bearer ${tokens.access_token}` },
  });
  return info.json();
}

// The link of the last email sent to an address, quoted-printable undone.
function mailLink(to) {
  const mail = mails.filter((m) => m.to === to).at(-1);
  if (!mail) return null;
  const body = mail.body.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  const link = body.match(/https?:\/\/[^\s"<>]*\/login-actions\/action-token\?[^\s"<>]+/);
  return link ? decode(link[0]) : null;
}

const FLOW = 'taskforce first broker login';
const NO_ACCOUNT = (email) => `No TaskForce account uses ${email} yet. Create an account with this address, then sign in with GitHub or Google.`;
const NO_ACCOUNT_FR = (email) => `Aucun compte TaskForce n'utilise encore ${email}. Créez un compte avec cette adresse, puis connectez-vous avec GitHub ou Google.`;
const isConfirm = (page) => page.html && /value="linkAccount"/.test(page.html);
const isLinkSent = (page) => page.text && /instructions to link/i.test(page.text);
const isSendError = (page) => page.text && /failed to send email/i.test(page.text);
const isRefused = (page, email, says = NO_ACCOUNT) => Boolean(page.text && page.text.includes(says(email)));
const backLink = (page) => {
  const href = page.html && (page.html.match(/<a[^>]*id="backToApplication"[^>]*href="([^"]+)"/) || [])[1];
  return href ? decode(href) : null;
};
const backText = (page) => {
  const inner = page.html && (page.html.match(/<a[^>]*id="backToApplication"[^>]*>([\s\S]*?)<\/a>/) || [])[1];
  return inner ? decode(inner.replace(/<[^>]*>/g, '')).trim() : null;
};
// A tag or a handler written by the address itself, not by the page.
const markupFromAddress = (page) => Boolean(page.html && (/<svg[\s>]/i.test(page.html) || /<[^>]*\bonload\s*=/i.test(page.html)
  || /<b>x<\/b>/.test(page.html)));
const seen = (page) => (page.code ? 'a session' : `the page "${(page.text || '').trim().slice(0, 140)}"`);

// An account as the service creates it, once its address is proved by its code: confirmed, with a password.
async function createAccount(email) {
  if (await userOf(email)) return;
  await admin('/users', {
    method: 'POST',
    body: JSON.stringify({
      username: email,
      email,
      emailVerified: true,
      enabled: true,
      firstName: 'Existing',
      lastName: 'Account',
      credentials: [{ type: 'password', value: randomBytes(18).toString('base64url'), temporary: false }],
    }),
  });
}

// ---------------------------------------------------------------- the rule in Keycloak's settings
// What the realm holds by itself: its file alone, before kc-setup.sh, and after it.
async function realmRule(label, name = 'TaskForce') {
  const realm = await admin('');
  check(`${label}: the realm's first sign-in is ${FLOW}`, realm.firstBrokerLoginFlow === FLOW, realm.firstBrokerLoginFlow);
  check(`its pages and emails name it "${name}"`, realm.displayName === name, `displayName=${realm.displayName}`);
  check('Keycloak\'s own sign-up page is closed: people sign up through TaskForce', realm.registrationAllowed === false,
    `registrationAllowed=${realm.registrationAllowed}`);
  const providers = await admin('/identity-provider/instances');
  const elsewhere = providers.filter((p) => (p.firstBrokerLoginFlowAlias || realm.firstBrokerLoginFlow) !== FLOW);
  check('every provider of the realm goes through it', elsewhere.length === 0,
    elsewhere.map((p) => `${p.alias}: ${p.firstBrokerLoginFlowAlias}`).join(', '));
  const steps = await admin(`/authentication/flows/${encodeURIComponent(FLOW)}/executions`);
  const at = (match) => steps.findIndex(match);
  const step = (match) => steps[at(match)] || {};
  const detect = at((s) => s.providerId === 'idp-detect-existing-broker-user');
  const handle = at((s) => / Handle Existing Account$/.test(s.displayName || ''));
  check('no provider creates an account', step((s) => s.providerId === 'idp-create-user-if-unique').requirement === 'DISABLED');
  check('it needs an account of the same address first',
    detect >= 0 && steps[detect].requirement === 'REQUIRED' && handle > detect && steps[handle].requirement === 'REQUIRED');
  check('it asks before joining that account', step((s) => s.providerId === 'idp-confirm-link').requirement === 'REQUIRED');
  check('then needs the email or the account\'s own password',
    step((s) => / Account verification options$/.test(s.displayName || '')).requirement === 'REQUIRED' &&
      step((s) => s.providerId === 'idp-email-verification').requirement === 'ALTERNATIVE');
  check('and shows no profile page', step((s) => s.providerId === 'idp-review-profile').requirement === 'DISABLED');
  const flows = await admin('/authentication/flows');
  const joining = [];
  for (const top of flows) {
    for (const s of await admin(`/authentication/flows/${encodeURIComponent(top.alias)}/executions`)) {
      if (s.providerId === 'idp-auto-link' && s.requirement !== 'DISABLED') joining.push(top.alias);
    }
  }
  check('no flow of the realm joins an account by itself', joining.length === 0, joining.join(', '));
  const actions = await admin('/authentication/required-actions');
  const on = actions.filter((a) => ['CONFIGURE_TOTP', 'webauthn-register', 'UPDATE_PASSWORD'].includes(a.alias) && a.enabled);
  check('Keycloak asks for no code, passkey or password of its own', on.length === 0, on.map((a) => a.alias).join(', '));
  check('it still confirms addresses', actions.some((a) => a.alias === 'VERIFY_EMAIL' && a.enabled));
  const [client] = await admin('/clients?clientId=taskforce-api');
  check('its pages lead back to the app\'s sign-in', client && client.baseUrl === `${APP_URL}/auth/login`, client && client.baseUrl);
}

async function providerRule(githubName = 'GitHub') {
  const github = await admin('/identity-provider/instances/github');
  check('GitHub: its address is not taken as confirmed', github.trustEmail === false, `trustEmail=${github.trustEmail}`);
  check(`  and its pages and emails name it "${githubName}"`, github.displayName === githubName, `displayName=${github.displayName}`);
  const google = await admin('/identity-provider/instances/google');
  check('Google: on the same first sign-in', (google.firstBrokerLoginFlowAlias || FLOW) === FLOW, google.firstBrokerLoginFlowAlias);
  check('  and named "Google"', google.displayName === 'Google', `displayName=${google.displayName}`);
}

// ---------------------------------------------------------------- the people
// Someone without an account: Keycloak says so, leads back to the app, and creates nothing.
async function noAccount(idp, as, email, label) {
  const page = await new Browser(as).signIn(idp, as);
  check(`${label}: Keycloak says no account uses this address, and names it`, isRefused(page, email) && !page.code, seen(page));
  check('  and leads back to the app\'s sign-in', backLink(page) === `${APP_URL}/auth/login`, String(backLink(page)));
  check('  through "Back to TaskForce"', backText(page) === 'Back to TaskForce', String(backText(page)));
  check('  and creates no account', !(await userOf(email)));
}

// The same page for a browser set to French: one language, the address named.
async function noAccountInFrench() {
  const page = await new Browser('dave', 'fr').signIn('github', 'dave');
  check('In French: the page says it in French', isRefused(page, GITHUB.dave.email, NO_ACCOUNT_FR), seen(page));
  check('  through "Revenir à TaskForce"', backText(page) === 'Revenir à TaskForce', String(backText(page)));
}

// An address that carries markup: refused like any other, and none of its markup reaches the page.
async function markupAddress() {
  const page = await new Browser('oscar').signIn('github', 'oscar');
  check('An address that carries markup: refused, the address shown as it is written', isRefused(page, GITHUB.oscar.email) && !page.code,
    seen(page));
  check('  and none of its markup becomes part of the page', !markupFromAddress(page), seen(page));
}

// The same person once the account exists: GitHub joins it through the email.
async function accountFirstThenGitHub() {
  await createAccount(GITHUB.dave.email);
  const browser = new Browser('dave');
  const first = await browser.signIn('github', 'dave');
  check('once the account is created, GitHub asks to join it', isConfirm(first) && !first.code, seen(first));
  if (!isConfirm(first)) return;
  const sent = await browser.submit(first, { submitAction: 'linkAccount' });
  check('  and sends an email to its address', isLinkSent(sent) && !sent.code, seen(sent));
  const link = mailLink(GITHUB.dave.email);
  if (!link) return wrong('  the email arrives');
  const after = await browser.open(link);
  check('  its link joins them and opens the session', Boolean(after.code), seen(after));
  if (!after.code) return;
  const profile = await profileFor(after.code);
  const dave = await userOf(GITHUB.dave.email);
  check('  on that account', profile.sub === dave.id && (await linksOf(GITHUB.dave.email)).includes('github'));
}

async function existingAccountThroughGitHub() {
  const browser = new Browser('carol');
  const first = await browser.signIn('github', 'carol');
  check('the address of an existing account, from GitHub: Keycloak asks first', isConfirm(first) && !first.code, seen(first));
  if (!isConfirm(first)) return;
  check('without offering another profile', !/value="updateProfile"/.test(first.html));
  const sent = await browser.submit(first, { submitAction: 'linkAccount' });
  check('then sends an email to the account\'s address', isLinkSent(sent) && !sent.code, seen(sent));
  check('nothing is joined before that email', !(await linksOf(GITHUB.carol.email)).includes('github'));
  const again = await new Browser('someone else').signIn('github', 'carol');
  check('another try from scratch asks again, without a session', isConfirm(again) && !again.code, seen(again));
  const link = mailLink(GITHUB.carol.email);
  check('the email arrives, with its link', Boolean(link));
  if (!link) return;
  const after = await browser.open(link);
  check('its link joins them and opens the session', Boolean(after.code), seen(after));
  if (!after.code) return;
  const profile = await profileFor(after.code);
  const carol = await userOf(GITHUB.carol.email);
  check('on the existing account', profile.sub === carol.id && (await linksOf(GITHUB.carol.email)).includes('github'));
}

async function existingAccountThroughTrustedProvider() {
  const browser = new Browser('frank');
  const first = await browser.signIn('google', 'frank');
  check('a provider that vouches for its addresses, as Google does: Keycloak asks too', isConfirm(first) && !first.code, seen(first));
  if (!isConfirm(first)) return;
  const sent = await browser.submit(first, { submitAction: 'linkAccount' });
  check('and sends the email', isLinkSent(sent) && !sent.code, seen(sent));
  const link = mailLink(TRUSTED.frank.email);
  if (!link) return wrong('the email arrives');
  // The email opened in another browser, as from a phone.
  const phone = new Browser('phone');
  let elsewhere = await phone.open(link);
  console.log(`      (elsewhere: ${seen(elsewhere)})`);
  if (!elsewhere.code && elsewhere.html && /proceed/i.test(elsewhere.text)) {
    elsewhere = await phone.follow(elsewhere, /proceed|here/i);
    console.log(`      (then: ${seen(elsewhere)})`);
  }
  check('its link opened elsewhere opens no session there', !elsewhere.code, seen(elsewhere));
  const done = await browser.follow(sent, /here/i);
  check('the first browser then continues to the session', Boolean(done.code), seen(done));
  if (done.code) {
    const profile = await profileFor(done.code);
    const frank = await userOf(TRUSTED.frank.email);
    check('on the existing account', profile.sub === frank.id);
  }
}

async function noEmail() {
  const eve = new Browser('eve');
  const first = await eve.signIn('github', 'eve');
  if (!isConfirm(first)) return wrong(`an existing account whose email cannot leave: ${seen(first)}`);
  const sent = await eve.submit(first, { submitAction: 'linkAccount' });
  check('an existing account whose email cannot leave: Keycloak says it failed', isSendError(sent) && !sent.code, seen(sent));
  check('and joins nothing', !(await linksOf(GITHUB.eve.email)).includes('github'));
}

async function alreadyLinked() {
  for (const [idp, as, email] of [['github', 'dave', GITHUB.dave.email], ['github', 'carol', GITHUB.carol.email], ['google', 'frank', TRUSTED.frank.email]]) {
    const page = await new Browser(as).signIn(idp, as);
    check(`${as}, already linked: straight to the session, without any page`, Boolean(page.code), seen(page));
    if (page.code) {
      const profile = await profileFor(page.code);
      check(`  with the same confirmed address`, profile.email === email && profile.email_verified === true);
    }
  }
}

// ---------------------------------------------------------------- run
const phase = process.argv[2];
await new Promise((resolve) => fake.listen(FAKE_PORT, FAKE_BIND, resolve));
await new Promise((resolve) => smtp.listen(SMTP_PORT, FAKE_BIND, resolve));
try {
  if (phase === 'imported') {
    await realmRule('the realm file alone');
    await noAccount('google', 'henry', TRUSTED.henry.email, 'Google without an account');
  } else if (phase === 'first') {
    await realmRule('after kc-setup.sh');
    await providerRule();
    for (const email of ACCOUNTS) await createAccount(email);
    await noAccount('github', 'dave', GITHUB.dave.email, 'GitHub without an account');
    await noAccount('github', 'gina', GITHUB.gina.email, 'GitHub without an account, whose email cannot leave');
    await noAccountInFrench();
    await markupAddress();
    await accountFirstThenGitHub();
    await existingAccountThroughGitHub();
    await existingAccountThroughTrustedProvider();
    await noEmail();
  } else if (phase === 'again') {
    // Names an administrator chose stay.
    await realmRule('after kc-setup.sh again', 'Acme sign-in');
    await providerRule('GitHub Enterprise');
    await alreadyLinked();
    await noAccount('later', 'ivan', TRUSTED.ivan.email, 'a provider added by hand on Keycloak\'s own flow, without an account');
  } else if (phase === 'settings') {
    await realmRule(`the realm ${REALM}`);
  } else {
    throw new Error('usage: node ops/check-first-login.mjs imported|first|again|settings');
  }
} catch (error) {
  wrong(error.stack || String(error));
} finally {
  fake.close();
  smtp.close();
}
if (failures > 0) {
  console.log(`${failures} check(s) failed`);
  process.exit(1);
}
