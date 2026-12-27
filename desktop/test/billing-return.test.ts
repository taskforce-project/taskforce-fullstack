import { strict as assert } from "node:assert";
import { request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "node:test";

import { BillingReturn, RETURN_PATH, RETURN_PORTS } from "../src/billing-return";
import { freePort } from "../src/net";

/** Une demande au retour, comme le navigateur la ferait, ou autrement : la méthode, le chemin, l'en-tête Host. */
function ask(port: number, path: string, method = "GET", host = `127.0.0.1:${port}`): Promise<{
  status: number;
  body: string;
  headers: IncomingHttpHeaders;
}> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers: { host } }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    // Une demande restée sans réponse échoue, au lieu de tenir l'essai jusqu'à son délai.
    req.setTimeout(2_000, () => req.destroy(new Error("no answer")));
    req.on("error", reject);
    req.end();
  });
}

/** Deux ports libres de la machine, à la place de ceux de l'app : un essai ne prend pas ceux d'une app qui tourne. */
async function ports(): Promise<number[]> {
  const first = await freePort();
  let second = await freePort();
  while (second === first) second = await freePort();
  return [first, second];
}

/** Les retours ouverts par un essai, fermés après lui même s'il échoue : un port resté ouvert tiendrait l'essai en vie. */
const opened: BillingReturn[] = [];
function made(back: BillingReturn): BillingReturn {
  opened.push(back);
  return back;
}

describe("the way back from a Stripe page", () => {
  afterEach(async () => {
    await Promise.all(opened.splice(0).map((back) => back.close()));
  });

  it("listens on the ports the service accepts, apart from the sign-in and tool ones", () => {
    assert.deepEqual(RETURN_PORTS, [47820, 47821, 47822, 47823]);
  });

  it("brings the app back for a GET on the exact path, with its Host and its key, as often as followed", async () => {
    let returns = 0;
    const back = made(new BillingReturn(() => returns++, await ports()));
    const way = await back.open();
    assert.ok(way);
    assert.match(way.key, /^[A-Za-z0-9_-]{43}$/);

    const page = await ask(way.port, `${RETURN_PATH}?key=${way.key}`);
    assert.equal(page.status, 200);
    assert.match(page.body, /You're back in TaskForce/);
    assert.doesNotMatch(page.body, new RegExp(way.key));
    // La clé quitte aussi la barre d'adresse de cette page-ci.
    assert.match(page.body, /history\.replaceState\(null, "", location\.pathname\)/);
    assert.equal(returns, 1);
    // Le même lien sert encore pendant l'heure ; l'interface garde son écart entre deux relectures.
    assert.equal((await ask(way.port, `${RETURN_PATH}?key=${way.key}`)).status, 200);
    assert.equal(returns, 2);
  });

  it("refuses an empty key, and the right key less its last character", async () => {
    let returns = 0;
    const back = made(new BillingReturn(() => returns++, await ports()));
    const way = await back.open();
    assert.ok(way);

    assert.equal((await ask(way.port, `${RETURN_PATH}?key=`)).status, 404);
    assert.equal((await ask(way.port, `${RETURN_PATH}?key=${way.key.slice(0, -1)}`)).status, 404);
    assert.equal((await ask(way.port, `${RETURN_PATH}?key=${way.key}x`)).status, 404);
    assert.equal(returns, 0);
  });

  it("listens on the loopback address only, not on the other networks of the computer", async () => {
    const back = made(new BillingReturn(() => undefined, await ports()));
    assert.ok(await back.open());

    const server = (back as unknown as { server: Server | null }).server;
    assert.equal((server?.address() as AddressInfo | null)?.address, "127.0.0.1");
  });

  it("asks the browser to keep neither its page nor the address it came from", async () => {
    const back = made(new BillingReturn(() => undefined, await ports()));
    const way = await back.open();
    assert.ok(way);

    const page = await ask(way.port, `${RETURN_PATH}?key=${way.key}`);
    assert.equal(page.headers["cache-control"], "no-store");
    assert.equal(page.headers["referrer-policy"], "no-referrer");
    const expired = await ask(way.port, RETURN_PATH);
    assert.equal(expired.headers["cache-control"], "no-store");
  });

  it("answers anything else with a 404, and does nothing", async () => {
    let returns = 0;
    const back = made(new BillingReturn(() => returns++, await ports()));
    const way = await back.open();
    assert.ok(way);
    const other = way.key.slice(0, -1) + (way.key.endsWith("A") ? "B" : "A");

    const refused = [
      await ask(way.port, `${RETURN_PATH}?key=${other}`),
      await ask(way.port, `${RETURN_PATH}?key=${way.key.slice(1)}`),
      await ask(way.port, RETURN_PATH),
      await ask(way.port, `${RETURN_PATH}/?key=${way.key}`),
      await ask(way.port, `/billing/RETURN?key=${way.key}`),
      await ask(way.port, `${RETURN_PATH}?key=${way.key}`, "POST"),
      await ask(way.port, `${RETURN_PATH}?key=${way.key}`, "HEAD"),
      // Une page qui ferait passer une autre adresse pour la boucle locale (DNS rebinding), ou un autre nom de la machine.
      await ask(way.port, `${RETURN_PATH}?key=${way.key}`, "GET", `evil.example:${way.port}`),
      await ask(way.port, `${RETURN_PATH}?key=${way.key}`, "GET", `localhost:${way.port}`),
      await ask(way.port, `${RETURN_PATH}?key=${way.key}`, "GET", "127.0.0.1"),
    ];

    assert.deepEqual(refused.map((answer) => answer.status), refused.map(() => 404));
    assert.equal(returns, 0);
  });

  it("tells a link that no longer works to go back to the app, the same page for any wrong key", async () => {
    let returns = 0;
    const back = made(new BillingReturn(() => returns++, await ports()));
    const way = await back.open();
    assert.ok(way);
    const other = way.key.slice(0, -1) + (way.key.endsWith("A") ? "B" : "A");

    const answers = [
      await ask(way.port, `${RETURN_PATH}?key=${other}`),
      await ask(way.port, `${RETURN_PATH}?key=${way.key.slice(0, -1)}`),
      await ask(way.port, RETURN_PATH),
    ];

    assert.deepEqual(answers.map((answer) => answer.status), [404, 404, 404]);
    assert.match(answers[0]?.body ?? "", /This link no longer works/);
    assert.match(answers[0]?.body ?? "", /Go back to TaskForce, then choose “Check for changes” in Settings, Account to see your plan\./);
    assert.equal(new Set(answers.map((answer) => answer.body)).size, 1);
    assert.equal(returns, 0);
  });

  it("refuses a request it cannot read, without throwing in the shell", async () => {
    let returns = 0;
    const back = made(new BillingReturn(() => returns++, await ports()));
    const way = await back.open();
    assert.ok(way);

    // Une page quelconque peut faire envoyer `GET //[` au port : l'adresse ne se lit pas.
    assert.equal((await ask(way.port, "//[")).status, 404);
    assert.equal((await ask(way.port, `//[${RETURN_PATH}?key=${way.key}`)).status, 404);
    assert.equal(returns, 0);
    // Le retour sert encore.
    assert.equal((await ask(way.port, `${RETURN_PATH}?key=${way.key}`)).status, 200);
  });

  it("stops at the next page, and after its time: the old key no longer brings anything back", async () => {
    let returns = 0;
    const free = await ports();
    const back = made(new BillingReturn(() => returns++, free, 200));
    const first = await back.open();
    assert.ok(first);
    const second = await back.open();
    assert.ok(second);
    assert.notEqual(second.key, first.key);

    assert.equal((await ask(second.port, `${RETURN_PATH}?key=${first.key}`)).status, 404);
    assert.equal(returns, 0);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await assert.rejects(ask(second.port, `${RETURN_PATH}?key=${second.key}`));
    assert.equal(returns, 0);
  });

  it("opens two pages asked together one after the other, and leaves nothing listening once closed", async () => {
    let returns = 0;
    const free = await ports();
    const back = made(new BillingReturn(() => returns++, free));

    const [first, second] = await Promise.all([back.open(), back.open()]);
    assert.ok(first);
    assert.ok(second);
    assert.equal((await ask(second.port, `${RETURN_PATH}?key=${second.key}`)).status, 200);
    assert.equal(returns, 1);

    await back.close();
    for (const port of free) await assert.rejects(ask(port, `${RETURN_PATH}?key=${second.key}`));
  });

  it("opens no way back when its ports are all taken: the page opens without the button", async () => {
    const [port] = await ports();
    const holder = made(new BillingReturn(() => undefined, [port]));
    assert.ok(await holder.open());

    const back = made(new BillingReturn(() => undefined, [port]));
    assert.equal(await back.open(), null);
  });
});
