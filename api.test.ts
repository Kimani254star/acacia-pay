import { PGlite } from "npm:@electric-sql/pglite";
import { createHandler } from "./handler.ts";

const db = new PGlite();
await db.exec(`create table app_accounts(login_id text, username text, company_id text, data jsonb);`);
await db.exec(Deno.readTextFileSync("./wallet_schema.sql"));
const enc = new TextEncoder();
const sha = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))).map((b) => b.toString(16).padStart(2, "0")).join("");
async function addAcct(email: string, company: string, cid: string, role: string, pw: string, name: string) {
  const salt = "salt-" + email;
  await db.query("insert into app_accounts values ($1,$2,$3,$4::jsonb)", [email, name, cid, JSON.stringify({ companyName: company, fullName: name, role, passwordSalt: salt, passwordHash: await sha(`${salt}:${pw}`) })]);
}
await addAcct("a@acme.com", "Acme Ltd", "ACC-1", "admin", "pw-A-123", "Amy Admin");
await addAcct("b@acme.com", "Acme Ltd", "ACC-1", "admin", "pw-B-123", "Ben Admin");
await addAcct("v@acme.com", "Acme Ltd", "ACC-1", "user", "pw-V-123", "Vic Viewer");
await addAcct("z@other.com", "Other Co", "ACC-2", "admin", "pw-Z-123", "Zed");
await addAcct("dup@x.com", "Co One", "ACC-3", "admin", "same-pw", "Dup");
await addAcct("dup@x.com", "Co Two", "ACC-4", "admin", "same-pw", "Dup");

const env: Record<string, string> = {
  WALLET_PEPPER: "pepper-secret", WALLET_CB_SECRET: "cbsecret123", SUPABASE_URL: "https://x.supabase.co",
  MPESA_CONSUMER_KEY: "ck", MPESA_CONSUMER_SECRET: "cs", MPESA_SHORTCODE: "174379", MPESA_PASSKEY: "pk",
  MPESA_INITIATOR_NAME: "init", MPESA_SECURITY_CREDENTIAL: "cred", WALLET_ALLOWED_ORIGINS: "https://wallet.example.com",
};
const calls: { url: string; body: any }[] = [];
const M = { stk: "ok" as string, b2c: "ok" as string, query: "pending" as string, rates: true };
const fakeFetch = async (input: any, init?: any): Promise<Response> => {
  const url = String(input), body = init?.body ? JSON.parse(init.body) : null;
  const J = (o: any, status = 200) => new Response(JSON.stringify(o), { status });
  if (url.includes("open.er-api.com")) return M.rates ? J({ result: "success", rates: { EUR: 0.9, KES: 130 } }) : J({}, 500);
  if (url.includes("oauth/v1/generate")) return J({ access_token: "tok", expires_in: "3599" });
  calls.push({ url, body });
  if (url.includes("stkpushquery")) return M.query === "pending" ? J({ errorCode: "500.001.1001", errorMessage: "being processed" }, 500) : J({ ResultCode: M.query === "paid" ? "0" : "1032", ResultDesc: "x" });
  if (url.includes("stkpush")) {
    if (M.stk === "net") throw new Error("net");
    if (M.stk === "reject") return J({ errorCode: "400.002.02", errorMessage: "Bad Request - Invalid PhoneNumber" }, 400);
    return J({ MerchantRequestID: "m1", CheckoutRequestID: "ws_CO_" + body.AccountReference, ResponseCode: "0", ResponseDescription: "ok" });
  }
  if (url.includes("b2c")) {
    if (M.b2c === "net") throw new Error("net");
    if (M.b2c === "5xx") return J({ errorMessage: "boom" }, 503);
    if (M.b2c === "reject") return J({ errorCode: "401.002.01", errorMessage: "Invalid initiator" }, 400);
    return J({ ConversationID: "c1", OriginatorConversationID: body.OriginatorConversationID, ResponseCode: "0", ResponseDescription: "accepted" });
  }
  return J({}, 404);
};
const rpc = async (fn: string, p: unknown) => (await db.query(`select ${fn}($1::jsonb) r`, [JSON.stringify(p)])).rows[0] ? ((await db.query(`select ${fn}($1::jsonb) r`, [JSON.stringify(p)])).rows[0] as any).r : null;
// single execution version (the line above would run twice)
const rpc1 = async (fn: string, p: unknown) => ((await db.query(`select ${fn}($1::jsonb) r`, [JSON.stringify(p)])).rows[0] as any).r;
const handler = createHandler({ rpc: rpc1, fetch: fakeFetch as any, env: (k) => env[k] });

let pass = 0, failN = 0;
const check = (n: string, c: boolean, x?: unknown) => { if (c) { pass++; console.log("PASS  " + n); } else { failN++; console.log("FAIL  " + n + "  " + JSON.stringify(x)); } };
const post = async (body: any, token?: string, headers: Record<string, string> = {}) => {
  const r = await handler(new Request("https://x.supabase.co/functions/v1/wallet-api", { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...headers }, body: JSON.stringify(body) }));
  return { status: r.status, j: await r.json().catch(() => null), headers: r.headers };
};
const login = async (email: string, password: string, company = "Acme Ltd") => post({ action: "login", email, password, company });
const cb = async (path: string, body: any, secret = "cbsecret123") => handler(new Request(`https://x.supabase.co/functions/v1/wallet-api/cb/${secret}/${path}`, { method: "POST", body: JSON.stringify(body) }));

// ---------------- auth
let r = await post({ action: "state" });
check("no token -> 401", r.status === 401);
r = await post({ action: "state" }, "f".repeat(64));
check("made-up token -> 401", r.status === 401);
r = await login("a@acme.com", "wrong");
check("wrong password -> 401 generic", r.status === 401 && !r.j.token, r);
r = await login("nobody@acme.com", "x");
check("unknown email -> same 401 message", r.status === 401 && r.j.message.includes("not found"));
r = await login("dup@x.com", "same-pw", "");
check("same login in two companies -> asks for company id", r.status === 409, r);
r = await login("dup@x.com", "same-pw", "ACC-4");
check("company id disambiguates", r.status === 200 && r.j.user.companyId === "ACC-4");
for (let i = 0; i < 6; i++) await login("z@other.com", "bad", "Other Co");
r = await login("z@other.com", "pw-Z-123", "Other Co");
check("6 wrong passwords lock the account (even right password refused)", r.status === 429, r);
const A = (await login("a@acme.com", "pw-A-123")).j, B = (await login("b@acme.com", "pw-B-123")).j, V = (await login("v@acme.com", "pw-V-123")).j;
check("admins log in; token is 64 hex and only its hash is stored", /^[a-f0-9]{64}$/.test(A.token) && (await db.query("select count(*)::int c from wallet_sessions where token_hash=$1", [A.token])).rows[0].c === 0);
check("viewer role mapped to non-admin", V.user.role === "user" && A.user.role === "Administrator");

r = await post({ action: "state" }, A.token);
check("state loads, rates fetched server-side", r.status === 200 && r.j.rates.KES === 130 && r.j.balances.KES === 0, r.j.rates);
check("CORS restricted to configured origin", r.headers.get("access-control-allow-origin") === "https://wallet.example.com");

// ---------------- M-Pesa deposit
r = await post({ action: "deposit", method: "MPESA", currency: "USD", amount: 5, phone: "0712345678" }, A.token);
check("M-Pesa deposit in USD refused", r.status === 400 && r.j.error === "mpesa_kes_whole_only", r);
r = await post({ action: "deposit", method: "MPESA", currency: "KES", amount: 500, phone: "0612345678" }, A.token);
check("non-Safaricom number refused", r.status === 400);
r = await post({ action: "deposit", method: "MPESA", currency: "KES", amount: 500, phone: "0712345678" }, V.token);
check("viewer cannot deposit", r.status === 403, r);
M.stk = "reject";
r = await post({ action: "deposit", method: "MPESA", currency: "KES", amount: 500, phone: "0712345678" }, A.token);
check("Safaricom rejects STK -> error, tx Failed, nothing credited", r.status === 502 && (await db.query("select status from wallet_tx order by created_at desc limit 1")).rows[0].status === "Failed");
M.stk = "ok";
r = await post({ action: "deposit", method: "MPESA", currency: "KES", amount: 500, phone: "0712345678", idem: "d1" }, A.token);
const dep = r.j.txId;
const stk = calls.filter((c) => c.url.includes("stkpush/v1")).pop()!.body;
check("STK push sent with normalized phone, amount, callback URL w/ secret", stk.PhoneNumber === "254712345678" && stk.Amount === 500 && stk.CallBackURL === "https://x.supabase.co/functions/v1/wallet-api/cb/cbsecret123/stk" && stk.BusinessShortCode === "174379", stk);
const pushesBefore = calls.filter((c) => c.url.includes("stkpush/v1")).length;
r = await post({ action: "deposit", method: "MPESA", currency: "KES", amount: 500, phone: "0712345678", idem: "d1" }, A.token);
check("double click with same idem key sends NO second prompt", r.j.replay === true && calls.filter((c) => c.url.includes("stkpush/v1")).length === pushesBefore, r.j);
let st = (await post({ action: "state" }, A.token)).j;
check("deposit Pending, balance zero", st.transactions[0].status === "Pending" && st.balances.KES === 0);

// forged / wrong callbacks
let c = await cb("stk", { Body: { stkCallback: { CheckoutRequestID: "ws_CO_" + dep, ResultCode: 0, CallbackMetadata: { Item: [{ Name: "Amount", Value: 500 }, { Name: "MpesaReceiptNumber", Value: "FAKE" }] } } } }, "wrongsecret");
check("callback with wrong secret -> 404, nothing credited", c.status === 404 && (await post({ action: "state" }, A.token)).j.balances.KES === 0);
const fakeBody = (amount: number) => ({ Body: { stkCallback: { MerchantRequestID: "m1", CheckoutRequestID: "ws_CO_" + dep, ResultCode: 0, ResultDesc: "ok", CallbackMetadata: { Item: [{ Name: "Amount", Value: amount }, { Name: "MpesaReceiptNumber", Value: "QWE123" }, { Name: "PhoneNumber", Value: 254712345678 }] } } } });
c = await cb("stk", fakeBody(1));
st = (await post({ action: "state" }, A.token)).j;
check("callback with wrong amount is not credited", st.balances.KES === 0 && st.transactions[0].status === "Failed", st.transactions[0]);

// fresh deposit, genuine callback
M.stk = "ok";
r = await post({ action: "deposit", method: "MPESA", currency: "KES", amount: 500, phone: "0712345678" }, A.token);
const dep2 = r.j.txId;
const good = { Body: { stkCallback: { MerchantRequestID: "m1", CheckoutRequestID: "ws_CO_" + dep2, ResultCode: 0, ResultDesc: "ok", CallbackMetadata: { Item: [{ Name: "Amount", Value: 500 }, { Name: "MpesaReceiptNumber", Value: "QWE123" }, { Name: "PhoneNumber", Value: 254712345678 }] } } } };
c = await cb("stk", good); await cb("stk", good); await cb("stk", good);
st = (await post({ action: "state" }, A.token)).j;
check("genuine callback credits once (3 deliveries)", st.balances.KES === 500 && st.transactions[0].mpesaReceipt === "QWE123", st.balances);
check("Safaricom gets a 200 accepted reply", c.status === 200);

// missed callback -> STK query path
r = await post({ action: "deposit", method: "MPESA", currency: "KES", amount: 700, phone: "0712345678" }, A.token);
const dep3 = r.j.txId;
await db.query("update wallet_tx set created_at = now() - interval '2 minutes' where id=$1", [dep3]);
M.query = "pending";
st = (await post({ action: "state" }, A.token)).j;
check("still pending while Safaricom says processing", st.balances.KES === 500);
M.query = "paid";
await db.query("select 1");
// bypass the 20s in-memory throttle by waiting via a different checkout is not possible; set time offset
await new Promise((res) => setTimeout(res, 20100));
st = (await post({ action: "state" }, A.token)).j;
check("missed callback resolved by asking Safaricom (credited once)", st.balances.KES === 1200, st.balances);

// ---------------- B2C send
const send = (extra: any, tok = A.token) => post({ action: "send", recipient: "Amina", currency: "KES", amount: 1000, payout_method: "MPESA", payout_details: { phone: "0722000111" }, ...extra }, tok);
r = await send({ currency: "USD", amount: 5 });
check("M-Pesa send in USD refused", r.status === 400);
r = await send({ amount: 99999 });
check("overdraw refused before any M-Pesa call", r.j.error === "insufficient_funds" && !calls.some((x) => x.url.includes("b2c")));
r = await send({}, V.token);
check("viewer cannot send", r.status === 403);
r = await send({ idem: "s1" });
const b2c = calls.filter((x) => x.url.includes("b2c")).pop()!.body;
const sendTx = r.j.txId;
check("B2C requested with phone, amount and result URLs", b2c.PartyB === "254722000111" && b2c.Amount === 1000 && b2c.ResultURL.endsWith("/cb/cbsecret123/b2c-result") && b2c.InitiatorName === "init" && b2c.CommandID === "BusinessPayment", b2c);
st = (await post({ action: "state" }, A.token)).j;
check("wallet debited at once, tx Processing", st.balances.KES === 200 && st.transactions[0].status === "Processing");
const orig = b2c.OriginatorConversationID;
await cb("b2c-result", { Result: { ResultCode: 0, ResultDesc: "ok", OriginatorConversationID: orig, ConversationID: "c1", TransactionID: "OXY123" } });
st = (await post({ action: "state" }, A.token)).j;
check("B2C success callback completes it", st.transactions[0].status === "Completed" && st.transactions[0].mpesaReceipt === "OXY123" && st.balances.KES === 200);
await cb("b2c-result", { Result: { ResultCode: 2001, ResultDesc: "fail", OriginatorConversationID: orig } });
check("late failure cannot reverse a completed payout", (await post({ action: "state" }, A.token)).j.balances.KES === 200);

M.b2c = "reject";
r = await send({ amount: 100 });
st = (await post({ action: "state" }, A.token)).j;
check("Safaricom rejects payout -> refunded at once", r.status === 502 && st.balances.KES === 200 && st.transactions[0].status === "Failed");
M.b2c = "net";
r = await send({ amount: 100 });
st = (await post({ action: "state" }, A.token)).j;
check("network drop -> stays Processing, money held, told not to resend", r.status === 200 && r.j.unconfirmed === true && st.balances.KES === 100 && st.transactions[0].status === "Processing", r.j);
const orig2 = (await db.query("select provider->>'originator_id' o from wallet_tx order by created_at desc limit 1")).rows[0].o as string;
await cb("b2c-result", { Result: { ResultCode: 2001, ResultDesc: "declined", OriginatorConversationID: orig2 } });
st = (await post({ action: "state" }, A.token)).j;
check("later failed result refunds that held payout", st.balances.KES === 200 && st.transactions[0].status === "Failed");
M.b2c = "ok";
await cb("b2c-timeout", { Result: { OriginatorConversationID: "x" } });
check("B2C timeout callback accepted and logged", (await db.query("select count(*)::int c from wallet_events where kind='b2c_timeout'")).rows[0].c === 1);

// ---------------- PIN (100 USD = 13,000 KES). top up via manual, 2nd admin
r = await post({ action: "deposit", method: "MANUAL", currency: "KES", amount: 100000, payout_method: "BANK", payout_details: { bankName: "Equity", accountNumber: "0123456789" } }, A.token);
const bank = r.j.txId;
check("bank deposit is Pending, label built from details", r.status === 200 && (await post({ action: "state" }, A.token)).j.transactions[0].counterparty.includes("Equity"));
r = await post({ action: "resolve", tx_id: bank, outcome: "paid" }, A.token);
check("creator cannot confirm own deposit", r.status === 400 && r.j.error === "second_approver_required" && (await post({ action: "state" }, A.token)).j.balances.KES === 200);
r = await post({ action: "resolve", tx_id: bank, outcome: "paid" }, V.token);
check("viewer cannot confirm", r.status === 403);
r = await post({ action: "resolve", tx_id: bank, outcome: "paid" }, B.token);
check("second admin confirms -> credited", r.status === 200 && (await post({ action: "state" }, A.token)).j.balances.KES === 100200);
r = await send({ amount: 20000 });
check("high-value send asks to create a PIN", r.j.error === "pin_setup_required", r.j);
r = await send({ amount: 20000, new_pin: "12" });
check("bad PIN format refused", r.status === 400);
r = await send({ amount: 20000, new_pin: "4821" });
check("PIN created and send goes through", r.status === 200 && (await post({ action: "state" }, A.token)).j.balances.KES === 80200, r.j);
check("PIN stored as HMAC, not the digits", !JSON.stringify((await db.query("select * from wallet_settings")).rows).includes("4821"));
r = await send({ amount: 20000 });
check("next high-value send needs the PIN", r.j.error === "pin_required");
r = await send({ amount: 20000, pin: "0000" });
check("wrong PIN rejected with attempts left", r.j.error === "bad_pin" && r.j.remaining === 4, r.j);
r = await send({ amount: 20000, pin: "4821" });
check("right PIN works", r.status === 200);
r = await post({ action: "pin", old_pin: "1111", new_pin: "9999" }, A.token);
check("changing PIN needs the old one", r.j.error === "bad_pin");
r = await post({ action: "pin", old_pin: "4821", new_pin: "9999" }, A.token);
check("PIN changed with old PIN", r.status === 200);
r = await send({ amount: 20000, pin: "4821" });
check("old PIN no longer works", r.j.error === "bad_pin");

// ---------------- convert, request, prefs, logout
r = await post({ action: "convert", from: "KES", to: "USD", amount: 13000 }, A.token);
check("convert at server rate", r.status === 200 && (await post({ action: "state" }, A.token)).j.balances.USD === 100);
r = await post({ action: "convert", from: "KES", to: "USD", amount: 13000, rate: 1 }, A.token);
check("client-supplied rate is ignored", (await post({ action: "state" }, A.token)).j.balances.USD === 200);
r = await post({ action: "prefs", prefs: { contacts: ["Amina", 5, ""], user: { name: "Amy", handle: "@amy" }, balances: { KES: 1e9 }, displayCurrency: "KES", linkedMethods: [{ id: "m1", type: "M-Pesa", provider: "Safaricom", identifier: "0712" }] } }, A.token);
st = (await post({ action: "state" }, A.token)).j;
check("prefs saved but cannot smuggle balances", st.prefs.contacts.length === 1 && st.prefs.balances === undefined && st.balances.KES !== 1e9 && st.prefs.displayCurrency === "KES");
r = await post({ action: "request", counterparty: "Client Ltd", currency: "USD", amount: 25 }, A.token);
check("payment request is only a Pending record", r.status === 200 && (await post({ action: "state" }, A.token)).j.balances.USD === 200);
const z = (await post({ action: "login", email: "z@other.com", password: "pw-Z-123", company: "Other Co" }));
await db.query("delete from wallet_login_attempts");
const Z = (await login("z@other.com", "pw-Z-123", "Other Co")).j;
st = (await post({ action: "state" }, Z.token)).j;
check("another company sees none of it", st.balances.KES === 0 && st.transactions.length === 0);
r = await post({ action: "resolve", tx_id: bank, outcome: "failed" }, Z.token);
check("another company cannot touch a transaction by id", r.j.error === "not_found");

r = await post({ action: "logout" }, A.token);
r = await post({ action: "state" }, A.token);
check("logout revokes the session", r.status === 401);
r = await handler(new Request("https://x.supabase.co/functions/v1/wallet-api", { method: "GET" }));
check("GET refused", r.status === 400 || r.status === 405);


// ---------------- shared Acacia login (acx_login), as used by Books and POS
{
  const logouts: string[] = [];
  const plat: Record<string, any[]> = {
    "p@plat.com|good-pass": [{ company_id: "ACC-9", data: { companyName: "Plat Co", companyId: "ACC-9", fullName: "Pat Platform", role: "admin", previousCompanyNames: ["Old Plat"] }, session: "a".repeat(64) }],
    "multi@x.com|same": [
      { company_id: "ACC-7", data: { companyName: "Seven", fullName: "M", role: "admin" }, session: "b".repeat(64) },
      { company_id: "ACC-8", data: { companyName: "Eight", fullName: "M", role: "user" }, session: "c".repeat(64) }],
  };
  const rpcRaw = async (fn: string, args: any) => {
    if (fn === "acx_logout") { logouts.push(args.p_token); return { status: 200, body: null }; }
    if (fn === "acx_login") {
      const rows = plat[`${args.p_email}|${args.p_password}`];
      return { status: 200, body: rows ?? [] };
    }
    return { status: 404, body: null };
  };
  const h2 = createHandler({ rpc: rpc1, rpcRaw, fetch: fakeFetch as any, env: (k) => env[k] });
  const p2 = async (body: any) => { const r = await h2(new Request("https://x.supabase.co/functions/v1/wallet-api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })); return { status: r.status, j: await r.json() }; };

  let q = await p2({ action: "login", email: "p@plat.com", password: "good-pass", company: "Plat Co" });
  check("platform login (acx_login) signs in a user that has no stored hash", q.status === 200 && q.j.user.companyId === "ACC-9" && q.j.user.name === "Pat Platform" && q.j.user.role === "Administrator", q.j);
  check("the platform session it opened is closed again", logouts.includes("a".repeat(64)));
  q = await p2({ action: "login", email: "p@plat.com", password: "good-pass", company: "Old Plat" });
  check("an earlier company name still matches", q.status === 200 && q.j.user.companyId === "ACC-9");
  q = await p2({ action: "login", email: "p@plat.com", password: "good-pass", company: "Nope Inc" });
  check("wrong company -> refused", q.status === 401);
  q = await p2({ action: "login", email: "p@plat.com", password: "wrong" });
  check("platform says no -> refused (no fallback to old hashes)", q.status === 401);
  q = await p2({ action: "login", email: "a@acme.com", password: "pw-A-123", company: "Acme Ltd" });
  check("platform says no to a stored-hash user -> still refused (server decides)", q.status === 401);
  q = await p2({ action: "login", email: "multi@x.com", password: "same" });
  check("one login in two companies asks for the company", q.status === 409);
  q = await p2({ action: "login", email: "multi@x.com", password: "same", company: "ACC-8" });
  check("company id picks the right one, and non-admin role is kept", q.status === 200 && q.j.user.companyId === "ACC-8" && q.j.user.role === "user");
  // username login falls back to the hash path through the same candidate lookup
  const h3 = createHandler({ rpc: rpc1, rpcRaw: async () => ({ status: 404, body: null }), fetch: fakeFetch as any, env: (k) => env[k] });
  await db.query("insert into app_accounts values ($1,$2,$3,$4::jsonb)", ["u@acme.com", "uname", "ACC-1", JSON.stringify({ companyName: "Acme Ltd", fullName: "User Name", role: "admin", passwordSalt: "su", passwordHash: await sha("su:pw-U-123") })]);
  const r3 = await h3(new Request("https://x.supabase.co/functions/v1/wallet-api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "login", email: "uname", password: "pw-U-123", company: "Acme Ltd" }) }));
  const j3 = await r3.json();
  check("acx_login missing -> falls back to stored hash, and a username works like in POS", r3.status === 200 && j3.user.companyId === "ACC-1", j3);
}

const integ = (await db.query("select wallet_integrity() r")).rows[0] as any;
check("ledger reconciles with balances after all of that", integ.r.length === 0, integ.r);
console.log(`\n${pass} passed, ${failN} failed`);
Deno.exit(failN ? 1 : 0);
