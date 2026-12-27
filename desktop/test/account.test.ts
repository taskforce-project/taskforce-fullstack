import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

type AccountModule = typeof import("../src/account");

/** Faux service de comptes : l'API de la webapp, telle que l'app desktop l'appelle. */
interface Call {
  path: string;
  body: Record<string, unknown>;
}

/** Une réponse du faux service : un statut et un corps JSON, ou la main sur la réponse HTTP elle-même. */
type Answer = { status: number; body: unknown } | ((res: ServerResponse) => void);

let api: Server;
let calls: Call[] = [];
let respond: (call: Call) => Answer = () => ({ status: 500, body: {} });
let account: AccountModule;

const ADA = { subject: "kc-ada", email: "ada@example.com", givenName: "Ada", familyName: "Lovelace" };

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    req.on("end", () => resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {}));
  });
}

before(async () => {
  api = createServer(async (req, res) => {
    const call = { path: req.url ?? "", body: await readBody(req) };
    calls.push(call);
    const answer = respond(call);
    if (typeof answer === "function") return answer(res);
    res.writeHead(answer.status, { "Content-Type": "application/json" }).end(JSON.stringify(answer.body));
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const port = (api.address() as { port: number }).port;
  process.env.TF_DESKTOP_API_URL = `http://127.0.0.1:${port}/`;
  process.env.TF_DESKTOP_WEB_URL = "https://app.example.test";
  account = await import("../src/account");
});

after(() => {
  api.closeAllConnections();
  api.close();
});

beforeEach(() => {
  calls = [];
  respond = () => ({ status: 500, body: {} });
});

describe("pkce", () => {
  it("derives the S256 challenge from a fresh verifier", () => {
    const first = account.pkce();
    const second = account.pkce();

    assert.match(first.verifier, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(first.challenge, createHash("sha256").update(first.verifier).digest("base64url"));
    assert.notEqual(first.verifier, second.verifier);
  });
});

describe("addresses", () => {
  it("reads the web app and its API from the environment, without a trailing slash", () => {
    assert.equal(account.WEB_URL, "https://app.example.test");
    assert.match(account.API_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(account.ACCOUNT_SERVER, account.API_URL);
    assert.equal(account.accountPageUrl(), "https://app.example.test/account");
  });
});

describe("readAccount", () => {
  it("reads the account, tied to the account service that returned it", () => {
    assert.deepEqual(account.readAccount(ADA, "https://api.example.test"), { issuer: "https://api.example.test", ...ADA, avatarUrl: null });
  });

  const refused: [string, unknown][] = [
    ["no address", { ...ADA, email: "" }],
    ["no subject", { ...ADA, subject: undefined }],
    ["nothing", null],
  ];
  for (const [name, value] of refused) {
    it(`refuses an account with ${name}`, () => {
      assert.throws(() => account.readAccount(value), /no address/);
    });
  }

  it("keeps the account's settings from the web, and ignores anything else in their place", () => {
    const profile = { jobTitle: "Engineering lead", onboardingCompleted: true };
    assert.deepEqual(account.readAccount({ ...ADA, profile }).profile, profile);
    assert.equal(account.readAccount({ ...ADA, profile: "lead" }).profile, undefined);
    assert.equal(account.readAccount({ ...ADA, profile: [1] }).profile, undefined);
    assert.equal("profile" in account.readAccount(ADA), false);
  });

  it("keeps the address of the account's photo, and null without one", () => {
    assert.equal(account.readAccount({ ...ADA, avatarUrl: "/api/files/avatars/7" }).avatarUrl, "/api/files/avatars/7");
    assert.equal(account.readAccount({ ...ADA, avatarUrl: 7 }).avatarUrl, null);
    assert.equal(account.readAccount(ADA).avatarUrl, null);
  });

  it("keeps an account without a name", () => {
    assert.equal(account.readAccount({ subject: "kc-1", email: "x@example.com" }).givenName, "");
  });
});

describe("deviceName", () => {
  const cases: [string, NodeJS.Platform, string][] = [
    ["PIERRE-PC", "win32", "PIERRE-PC (Windows)"],
    ["ada-laptop", "linux", "ada-laptop (Linux)"],
    ["Ada's MacBook", "darwin", "Adas MacBook (macOS)"],
    ["", "win32", "Windows"],
  ];
  for (const [host, platform, expected] of cases) {
    it(`names ${JSON.stringify(host)} on ${platform}`, () => assert.equal(account.deviceName(host, platform), expected));
  }
});

describe("signIn", () => {
  /** Faux navigateur : vérifie la page de la webapp, puis rejoue le retour vers l'app. */
  function browser(answer: (page: URL) => string) {
    const pages: URL[] = [];
    const open = async (url: string) => {
      const page = new URL(url);
      pages.push(page);
      const back = new URL(answer(page));
      setImmediate(() => void fetch(back).catch(() => undefined));
    };
    return { open, pages };
  }

  it("opens the web app's sign-in page, then exchanges the code with its PKCE verifier", async () => {
    let challenge = "";
    respond = (call) => {
      const verifier = String(call.body.codeVerifier);
      const ok = createHash("sha256").update(verifier).digest("base64url") === challenge && call.body.code === "the-code";
      return ok
        ? { status: 200, body: { data: { token: "tfa_session", expiresAt: "2027-01-17T20:00:00", account: ADA } } }
        : { status: 400, body: { message: "The sign-in expired or is invalid: start again from the app" } };
    };
    const { open, pages } = browser((page) => {
      challenge = page.searchParams.get("code_challenge") ?? "";
      return `${page.searchParams.get("redirect_uri")}?code=the-code&state=${page.searchParams.get("state")}`;
    });

    const result = await account.signIn(open);

    assert.equal(pages[0]?.origin + pages[0]?.pathname, "https://app.example.test/auth/desktop");
    assert.equal(pages[0]?.searchParams.get("code_challenge_method"), "S256");
    assert.equal(pages[0]?.searchParams.get("signup"), null);
    assert.match(pages[0]?.searchParams.get("redirect_uri") ?? "", /^http:\/\/127\.0\.0\.1:4781[2-5]\/callback$/);
    assert.equal(result.sessionToken, "tfa_session");
    assert.deepEqual(result.account, { issuer: account.ACCOUNT_SERVER, ...ADA, avatarUrl: null });
    assert.equal(calls[0]?.path, "/api/auth/desktop/token");
    assert.equal(calls[0]?.body.redirectUri, pages[0]?.searchParams.get("redirect_uri"));
    assert.equal(typeof calls[0]?.body.deviceName, "string");
  });

  it("refuses a request it cannot read while it waits, and still takes the return", async () => {
    respond = () => ({ status: 200, body: { data: { token: "tfa_session", account: ADA } } });
    const refused: number[] = [];
    const open = async (url: string) => {
      const page = new URL(url);
      const back = new URL(page.searchParams.get("redirect_uri") ?? "");
      setImmediate(() => {
        // Une page quelconque fait d'abord envoyer `GET //[` au port du retour, puis le vrai retour arrive.
        const req = request({ host: "127.0.0.1", port: Number(back.port), path: "//[" }, (res) => {
          refused.push(res.statusCode ?? 0);
          res.resume();
          void fetch(`${back.href}?code=c&state=${page.searchParams.get("state")}`).catch(() => undefined);
        });
        req.setTimeout(2_000, () => req.destroy());
        req.on("error", () => undefined);
        req.end();
      });
    };

    const result = await account.signIn(open);

    assert.deepEqual(refused, [404]);
    assert.equal(result.sessionToken, "tfa_session");
  });

  it("asks the web app for its sign-up page when creating an account", async () => {
    respond = () => ({ status: 200, body: { data: { token: "tfa_new", account: ADA } } });
    const { open, pages } = browser((page) => `${page.searchParams.get("redirect_uri")}?code=c&state=${page.searchParams.get("state")}`);

    await account.signIn(open, true);

    assert.equal(pages[0]?.searchParams.get("signup"), "1");
  });

  it("refuses a return that doesn't carry the app's state", async () => {
    const { open } = browser((page) => `${page.searchParams.get("redirect_uri")}?code=c&state=forged`);

    await assert.rejects(account.signIn(open), /didn't finish/);
    assert.equal(calls.length, 0);
  });

  it("says when the person cancelled", async () => {
    const { open } = browser((page) => `${page.searchParams.get("redirect_uri")}?error=access_denied&state=${page.searchParams.get("state")}`);

    await assert.rejects(account.signIn(open), /cancelled/);
  });

  it("fails when the account service doesn't open a session", async () => {
    respond = () => ({ status: 400, body: { message: "The sign-in expired or is invalid: start again from the app" } });
    const { open } = browser((page) => `${page.searchParams.get("redirect_uri")}?code=c&state=${page.searchParams.get("state")}`);

    await assert.rejects(account.signIn(open), /expired or is invalid/);
  });

  it("stops when the browser can't be opened", async () => {
    await assert.rejects(account.signIn(() => Promise.reject(new Error("no browser"))), /no browser/);
  });
});

describe("session", () => {
  it("reads the account again at launch", async () => {
    respond = () => ({ status: 200, body: { data: { token: null, account: { ...ADA, givenName: "Augusta" } } } });

    const fresh = await account.refresh("tfa_session");

    assert.equal(fresh.givenName, "Augusta");
    assert.deepEqual(calls[0], { path: "/api/auth/desktop/session", body: { token: "tfa_session" } });
  });

  it("tells when the session ended online", async () => {
    respond = () => ({ status: 401, body: { message: "The session ended: sign in again." } });

    await assert.rejects(account.refresh("tfa_session"), account.SessionEndedError);
    // Sans phrase du service, la sienne, entière, avec son point.
    respond = () => ({ status: 401, body: {} });
    await assert.rejects(account.refresh("tfa_session"),
      (error: unknown) => error instanceof account.SessionEndedError && error.message === "The session ended: sign in again.");
  });

  it("asks for the license of the account, signed for this computer's session", async () => {
    const envelope = { payload: "e30=", payloadType: "application/vnd.taskforce.license+json", signatures: [] };
    respond = () => ({ status: 200, body: { data: { license: envelope } } });

    assert.deepEqual(await account.license("tfa_session"), { license: envelope, ended: null });
    assert.deepEqual(calls[0], { path: "/api/auth/desktop/license", body: { token: "tfa_session" } });
  });

  it("reads no license for an account without an active team, and tells when the session ended", async () => {
    respond = () => ({ status: 200, body: { data: { license: null } } });
    assert.deepEqual(await account.license("tfa_session"), { license: null, ended: null });
    // L'équipe a fini son offre : le service dit quand, la coque le garde avec la trace.
    respond = () => ({ status: 200, body: { data: { license: null, ended: "2027-01-31T00:00:00Z" } } });
    assert.deepEqual(await account.license("tfa_session"), { license: null, ended: "2027-01-31T00:00:00Z" });
    respond = () => ({ status: 200, body: { data: { license: null, ended: 7 } } });
    assert.deepEqual(await account.license("tfa_session"), { license: null, ended: null });

    respond = () => ({ status: 401, body: { message: "The session ended: sign in again." } });
    await assert.rejects(account.license("tfa_session"), account.SessionEndedError);
  });

  it("keeps the stored license when the service has no key to sign one (503)", async () => {
    const { renewLicense } = await import("../src/license");
    const dir = mkdtempSync(join(tmpdir(), "tf-license-503-"));
    try {
      const file = join(dir, "license.json");
      writeFileSync(file, '{"payload":"kept"}');
      respond = () => ({ status: 503, body: { success: false, message: "Licenses are not available on this service" } });

      assert.equal(await renewLicense(file, () => account.license("tfa_session"), ""), "unreachable");
      assert.equal(readFileSync(file, "utf8"), '{"payload":"kept"}');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("asks for the seat prices without a session, and passes on only prices of the right shape", async () => {
    const prices = { currency: "eur", monthly: 1200, yearly: 12000, vat: "ADDED" };
    respond = () => ({ status: 200, body: { data: prices } });
    assert.deepEqual(await account.billingPrices(), prices);
    assert.equal(calls[0].path, "/api/auth/desktop/billing/prices");
    assert.deepEqual(calls[0].body, {});

    respond = () => ({ status: 200, body: { data: { currency: "eur", monthly: 1200, yearly: 12000 } } });
    assert.deepEqual(await account.billingPrices(), { currency: "eur", monthly: 1200, yearly: 12000, vat: null });
    respond = () => ({ status: 503, body: { success: false, message: "The prices are not available right now" } });
    assert.equal(await account.billingPrices(), null);
    respond = () => (res) => res.writeHead(200, { "Content-Type": "application/json" }).end("not json");
    assert.equal(await account.billingPrices(), null);

    for (const odd of [
      null, "12", { ...prices, currency: "EUR" }, { ...prices, currency: "euro" }, { ...prices, monthly: 0 },
      { ...prices, yearly: 12.5 }, { ...prices, monthly: "1200" }, { ...prices, vat: "SOMETIMES" },
    ]) {
      assert.equal(account.readPrices(odd), null, JSON.stringify(odd));
    }
  });

  it("closes the session on sign-out", async () => {
    respond = () => ({ status: 200, body: { data: null } });

    await account.revoke("tfa_session");

    assert.deepEqual(calls[0], { path: "/api/auth/desktop/revoke", body: { token: "tfa_session" } });
  });

  it("reports an unavailable account service", async () => {
    respond = () => ({ status: 503, body: {} });

    await assert.rejects(account.refresh("tfa_session"), /answered 503/);
  });
});

describe("a license answer that is not the service's", () => {
  // Le début d'une vraie réponse : le statut et les en-têtes, puis la moitié du corps.
  const half = (res: ServerResponse) => {
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "400" });
    res.write('{"success":true,"data":{"license":{"payload":"eyJ2Ijo');
  };
  const raw = (status: number, type: string, body: string) => (res: ServerResponse) =>
    void res.writeHead(status, { "Content-Type": type }).end(body);
  const answers: [string, (res: ServerResponse) => void][] = [
    ["200, then the connection drops in the body", (res) => {
      half(res);
      setTimeout(() => res.socket?.destroy(), 50);
    }],
    ["200, then the body stalls past the time allowed", (res) => {
      half(res);
      setTimeout(() => res.socket?.destroy(), 2_000);
    }],
    ["200 with an HTML page", raw(200, "text/html", "<html><body>Sign in to the network</body></html>")],
    ["200 with {}", raw(200, "application/json", "{}")],
    ["200 with data but no license field", raw(200, "application/json", '{"success":true,"data":{}}')],
    ["204 without a body", (res) => void res.writeHead(204).end()],
  ];

  /** Le compte relu et sa licence demandée, comme la coque le fait chaque jour, avec la licence que le poste avait. */
  async function renewWith(answer: (res: ServerResponse) => void) {
    const { refreshWithLicense, renewLicense } = await import("../src/license");
    respond = (call) => (call.path === "/api/auth/desktop/session" ? { status: 200, body: { data: { account: ADA } } } : answer);
    const dir = mkdtempSync(join(tmpdir(), "tf-license-answer-"));
    try {
      const file = join(dir, "license.json");
      writeFileSync(file, '{"payload":"the license this computer has"}');
      const started = Date.now();
      const state = await refreshWithLicense(
        () => account.refresh("tfa_session"),
        () => {},
        () => renewLicense(file, () => account.license("tfa_session", 300), ""),
      );
      return {
        state,
        took: Date.now() - started,
        kept: existsSync(file) ? readFileSync(file, "utf8") : null,
        trace: existsSync(join(dir, "license-ended.json")),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  for (const [name, answer] of answers) {
    it(`keeps the license and counts a failure: ${name}`, async () => {
      const seen = await renewWith(answer);

      assert.equal(seen.state, "offline");
      assert.equal(seen.kept, '{"payload":"the license this computer has"}');
      assert.equal(seen.trace, false);
      // Un corps bloqué finit au délai, pas à la fin de la connexion.
      assert.ok(seen.took < 1_500, `took ${seen.took} ms`);
    });
  }

  it("keeps the session and the license when the service asks to wait (429), and says it apart from offline", async () => {
    const limited = raw(429, "application/json", '{"error":"Too Many Requests","retryAfterSeconds":30}');
    const seen = await renewWith(limited);
    assert.equal(seen.state, "limited");
    assert.equal(seen.kept, '{"payload":"the license this computer has"}');
    assert.equal(seen.trace, false);

    respond = () => limited;
    await assert.rejects(account.refresh("tfa_session"), account.RateLimitedError);
    await assert.rejects(account.license("tfa_session"), account.RateLimitedError);
  });

  it("puts the license aside on the service's own answer for an account without a team, and only on it", async () => {
    const seen = await renewWith(raw(200, "application/json", '{"success":true,"data":{"license":null}}'));

    assert.equal(seen.state, "valid");
    assert.equal(seen.trace, true);
  });

  it("refuses an unreadable answer on the other routes too, and still takes a sign-out without a body", async () => {
    respond = () => raw(200, "text/html", "<html></html>");
    await assert.rejects(account.refresh("tfa_session"), /answer could not be read/);
    respond = () => raw(200, "application/json", "{}");
    await assert.rejects(account.refresh("tfa_session"), /no address/);
    respond = () => (res) => void res.writeHead(204).end();
    await account.revoke("tfa_session");
  });
});

describe("signInError", () => {
  const cases: [string, RegExp][] = [
    ["Sign-in was cancelled", /cancelled/],
    ["fetch failed", /couldn't reach/],
    ["The TaskForce account service answered 502", /couldn't reach/],
    ["The sign-in expired or is invalid: start again from the app", /took too long/],
    ["something else", /didn't finish/],
  ];
  for (const [message, expected] of cases) {
    it(`explains ${JSON.stringify(message)}`, () => assert.match(account.signInError(message), expected));
  }
});
