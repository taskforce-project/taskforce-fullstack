import { strict as assert } from "node:assert";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";

type AccountModule = typeof import("../src/account");

/** Faux service de comptes : les routes du paiement de l'équipe, telles que l'app desktop les appelle. Stripe n'est pas appelé. */
interface Call {
  path: string;
  body: Record<string, unknown>;
}

let api: Server;
let calls: Call[] = [];
let respond: (call: Call) => { status: number; body: unknown } = () => ({ status: 500, body: {} });
let account: AccountModule;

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

describe("readCheckoutChoice", () => {
  it("keeps a period, the seats, and a team name without its spaces", () => {
    assert.deepEqual(account.readCheckoutChoice({ interval: "MONTH", seats: 2 }), { interval: "MONTH", seats: 2 });
    assert.deepEqual(account.readCheckoutChoice({ interval: "YEAR", seats: 9999, team: "  Engines " }), {
      interval: "YEAR",
      seats: 9999,
      team: "Engines",
    });
    assert.deepEqual(account.readCheckoutChoice({ interval: "YEAR", seats: 5, team: "   " }), { interval: "YEAR", seats: 5 });
  });

  for (const value of [
    null,
    "MONTH",
    { seats: 2 },
    { interval: "WEEK", seats: 2 },
    { interval: "MONTH", seats: 1 },
    { interval: "MONTH", seats: 10000 },
    { interval: "MONTH", seats: 2.5 },
    { interval: "MONTH", seats: "2" },
    { interval: "MONTH", seats: 2, team: 7 },
    { interval: "MONTH", seats: 2, team: "x".repeat(121) },
  ]) {
    it(`refuses ${JSON.stringify(value)}`, () => assert.equal(account.readCheckoutChoice(value), null));
  }
});

describe("billingError", () => {
  it("says a lost connection, a page that did not open, and the service's own refusal", () => {
    assert.match(account.billingError("fetch failed"), /couldn't reach your account/);
    assert.match(account.billingError("The operation was aborted due to timeout"), /couldn't reach your account/);
    assert.match(account.billingError("The TaskForce account service answered 500"), /didn't open/);
    assert.match(account.billingError("The TaskForce account service answered without a Stripe page"), /didn't open/);
    // Le portail est la page de l'abonnement, pas celle du paiement.
    assert.equal(account.billingError("The TaskForce account service answered 502", "checkout"),
      "The payment page didn't open. Try again in a moment.");
    assert.equal(account.billingError("The TaskForce account service answered 502", "portal"),
      "The subscription page didn't open. Try again in a moment.");
    assert.equal(account.billingError("fetch failed", "portal"),
      "TaskForce couldn't reach your account. Check your connection and try again.");
    assert.equal(account.billingError("Only the team's owner pays for it"), "Only the team's owner pays for it");
  });
});

describe("the team's Stripe pages", () => {
  it("asks for the payment page of the team, with the choice and this computer's session", async () => {
    respond = () => ({ status: 200, body: { data: { url: "https://checkout.stripe.com/c/pay/cs_test_1" } } });

    assert.equal(
      await account.checkout("tfa_session", { interval: "YEAR", seats: 3, team: "Engines" }),
      "https://checkout.stripe.com/c/pay/cs_test_1",
    );
    assert.deepEqual(calls[0], {
      path: "/api/auth/desktop/billing/checkout",
      body: { token: "tfa_session", interval: "YEAR", seats: 3, team: "Engines" },
    });

    await account.checkout("tfa_session", { interval: "MONTH", seats: 2 });
    assert.deepEqual(calls[1]?.body, { token: "tfa_session", interval: "MONTH", seats: 2 });
  });

  it("asks for the billing portal of the team", async () => {
    respond = () => ({ status: 200, body: { data: { url: "https://billing.stripe.com/p/session/test_1" } } });

    assert.equal(await account.billingPortal("tfa_session"), "https://billing.stripe.com/p/session/test_1");
    assert.deepEqual(calls[0], { path: "/api/auth/desktop/billing/portal", body: { token: "tfa_session" } });
  });

  it("gives the service the way back to the app, port and key, for both pages", async () => {
    respond = (call) => ({ status: 200, body: { data: { url: call.path.endsWith("portal")
      ? "https://billing.stripe.com/p/session/test_1" : "https://checkout.stripe.com/c/pay/cs_test_1" } } });
    const back = { port: 47821, key: "k".repeat(43) };

    await account.checkout("tfa_session", { interval: "MONTH", seats: 2 }, back);
    await account.billingPortal("tfa_session", back);

    assert.deepEqual(calls[0]?.body, { token: "tfa_session", interval: "MONTH", seats: 2, returnPort: 47821, returnKey: back.key });
    assert.deepEqual(calls[1]?.body, { token: "tfa_session", returnPort: 47821, returnKey: back.key });
  });

  it("opens no page but Stripe's, in https", async () => {
    for (const url of [
      "http://checkout.stripe.com/c/pay/cs_test_1",
      "https://checkout.stripe.com.example.com/c/pay",
      "https://example.com/?next=https://checkout.stripe.com",
      "https://user:pass@checkout.stripe.com/c/pay",
      // Chez Stripe aussi, mais pas l'une de ses deux pages : un sous-domaine, un autre de ses sites.
      "https://pay.checkout.stripe.com/c/pay/cs_test_1",
      "https://dashboard.stripe.com/test/payments",
      "file:///C:/Windows/notepad.exe",
      "not a url",
    ]) {
      respond = () => ({ status: 200, body: { data: { url } } });
      await assert.rejects(account.checkout("tfa_session", { interval: "MONTH", seats: 2 }), /without a Stripe page/, url);
    }
    for (const data of [null, {}, { url: 7 }, "https://checkout.stripe.com/c/pay"]) {
      respond = () => ({ status: 200, body: { data } });
      await assert.rejects(account.billingPortal("tfa_session"), /without a Stripe page/, JSON.stringify(data));
    }
  });

  it("tells the service's refusal, and when the session ended", async () => {
    respond = () => ({ status: 409, body: { success: false, message: "This team pays already: manage its subscription" } });
    await assert.rejects(account.checkout("tfa_session", { interval: "MONTH", seats: 2 }), /pays already/);

    // La raison nommée passe avec le refus ; une raison qui n'en a pas la forme ne passe pas.
    respond = () => ({ status: 409, body: { success: false, message: "Your payment went through",
      data: { url: null, refusal: "PAYMENT_PENDING" } } });
    await assert.rejects(account.checkout("tfa_session", { interval: "MONTH", seats: 2 }),
      (error: unknown) => error instanceof account.ServiceRefusal && error.refusal === "PAYMENT_PENDING"
        && error.message === "Your payment went through");
    for (const data of [null, "PAYMENT_PENDING", { refusal: 7 }, { refusal: "<script>" }, { refusal: "X".repeat(41) }]) {
      respond = () => ({ status: 409, body: { message: "no", data } });
      await assert.rejects(account.checkout("tfa_session", { interval: "MONTH", seats: 2 }),
        (error: unknown) => error instanceof account.ServiceRefusal && error.refusal === undefined, JSON.stringify(data));
    }

    respond = () => ({ status: 401, body: { message: "The session ended: sign in again." } });
    await assert.rejects(account.billingPortal("tfa_session"), account.SessionEndedError);
  });
});
