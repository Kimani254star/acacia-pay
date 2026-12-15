// Acacia Pay Wallet API. The only door to the wallet ledger.
// Browser -> this function (checks the session) -> database functions (run with the service_role key).
// The browser never receives or sends a balance; it can only ask for an action and read the result.

export interface Deps {
  rpc: (fn: string, p: unknown) => Promise<any>;
  // calls a platform function with its own named arguments (used for the shared Acacia login: acx_login / acx_logout)
  rpcRaw?: (fn: string, args: Record<string, unknown>) => Promise<{ status: number; body: any }>;
  fetch: typeof fetch;
  env: (k: string) => string | undefined;
}

type Json = Record<string, any>;
const enc = new TextEncoder();

const hex = (b: ArrayBuffer | Uint8Array) =>
  Array.from(b instanceof Uint8Array ? b : new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("");
async function sha256(s: string) { return hex(await crypto.subtle.digest("SHA-256", enc.encode(s))); }
async function hmacHex(key: string, msg: string) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}
function safeEqual(a: string, b: string) {
  const x = enc.encode(a), y = enc.encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

const MESSAGES: Record<string, string> = {
  unauthorized: "Please log in again.",
  forbidden: "Only company administrators can do this.",
  bad_request: "That request was not valid.",
  bad_amount: "Enter a valid amount.",
  bad_rail: "That payment method is not available.",
  mpesa_kes_whole_only: "M-Pesa works in Kenya shillings, whole shillings only, up to KES 250,000.",
  insufficient_funds: "Insufficient balance for this payment.",
  rates_stale: "Exchange rates are not available right now. Try again in a minute.",
  rates_unavailable: "Could not load exchange rates. Try again in a minute.",
  daily_limit: "This would go over the daily limit for money leaving the wallet.",
  pin_required: "Enter your 4-digit Security PIN.",
  pin_setup_required: "Create a 4-digit Security PIN to approve this payment.",
  bad_pin: "Incorrect PIN.",
  pin_locked: "Too many wrong PINs. Try again in 15 minutes.",
  second_approver_required: "A different administrator must confirm this one. It cannot be confirmed by the person who created it.",
  not_found: "Transaction not found.",
  not_manual: "This transaction is confirmed automatically.",
  too_large: "Too much data.",
  rate_limited: "Too many attempts. Try again in 15 minutes.",
  mpesa_unavailable: "M-Pesa is not available right now. Nothing was charged.",
  server_config: "The wallet server is not fully set up yet.",
};

export function createHandler(d: Deps) {
  const env = d.env;
  // accepts "https://site.app", "https://site.app/" or a full page address; only the origin part is used
  const allowed = (env("WALLET_ALLOWED_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
    try { return new URL(s).origin; } catch { return s.replace(/\/+$/, ""); }
  });

  function cors(req: Request): Record<string, string> {
    const origin = req.headers.get("origin") ?? "";
    const allow = allowed.length === 0 ? "*" : allowed.includes(origin) ? origin : allowed[0];
    return {
      "Access-Control-Allow-Origin": allow,
      "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin",
    };
  }
  const reply = (req: Request, status: number, body: Json) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors(req), "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  const fail = (req: Request, code: string, status = 400, extra: Json = {}) =>
    reply(req, status, { error: code, message: MESSAGES[code] ?? code, ...extra });

  // ---------------------------------------------------------------- Daraja (M-Pesa)
  const mpesaBase = () => env("MPESA_ENV") === "production" ? "https://api.safaricom.co.ke" : "https://sandbox.safaricom.co.ke";
  const eatStamp = () => new Date(Date.now() + 3 * 3600_000).toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const cbBase = () => `${env("SUPABASE_URL")}/functions/v1/wallet-api/cb/${env("WALLET_CB_SECRET")}`;
  const mpesaReady = () => !!(env("MPESA_CONSUMER_KEY") && env("MPESA_CONSUMER_SECRET") && env("MPESA_SHORTCODE") &&
    env("MPESA_PASSKEY") && env("WALLET_CB_SECRET") && env("SUPABASE_URL"));
  const b2cReady = () => !!(mpesaReady() && env("MPESA_INITIATOR_NAME") && env("MPESA_SECURITY_CREDENTIAL"));

  let tokenCache: { v: string; exp: number } | null = null;
  async function darajaToken(): Promise<string> {
    if (tokenCache && tokenCache.exp > Date.now() + 30_000) return tokenCache.v;
    const r = await d.fetch(`${mpesaBase()}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: "Basic " + btoa(`${env("MPESA_CONSUMER_KEY")}:${env("MPESA_CONSUMER_SECRET")}`) },
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw Object.assign(new Error("M-Pesa login failed"), { definite: r.status < 500 });
    tokenCache = { v: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3000) * 1000 };
    return j.access_token;
  }
  // definite=true means Safaricom said no (nothing was started). definite=false means unknown outcome.
  async function darajaPost(path: string, body: Json): Promise<Json> {
    let token: string;
    try { token = await darajaToken(); } catch (e) { throw Object.assign(e as Error, { definite: (e as any).definite ?? false }); }
    let r: Response;
    try {
      r = await d.fetch(mpesaBase() + path, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch { throw Object.assign(new Error("Could not reach Safaricom"), { definite: false }); }
    const j = await r.json().catch(() => ({}));
    if (r.status >= 500) throw Object.assign(new Error(j.errorMessage || "Safaricom error"), { definite: false });
    if (!r.ok) throw Object.assign(new Error(j.errorMessage || j.ResponseDescription || "Safaricom declined the request"), { definite: true, body: j });
    return j;
  }
  async function stkPush(phone: string, amount: number, ref: string) {
    const ts = eatStamp(), sc = env("MPESA_SHORTCODE")!;
    const j = await darajaPost("/mpesa/stkpush/v1/processrequest", {
      BusinessShortCode: sc,
      Password: btoa(sc + env("MPESA_PASSKEY") + ts),
      Timestamp: ts,
      TransactionType: env("MPESA_TXN_TYPE") || "CustomerPayBillOnline",
      Amount: amount, PartyA: phone, PartyB: env("MPESA_PARTYB") || sc, PhoneNumber: phone,
      CallBackURL: `${cbBase()}/stk`, AccountReference: ref.slice(0, 12), TransactionDesc: "Wallet top-up",
    });
    if (String(j.ResponseCode) !== "0" || !j.CheckoutRequestID) {
      throw Object.assign(new Error(j.ResponseDescription || "Safaricom declined the request"), { definite: true });
    }
    return j;
  }
  async function stkQuery(checkoutId: string): Promise<"paid" | "failed" | "pending"> {
    const ts = eatStamp(), sc = env("MPESA_SHORTCODE")!;
    try {
      const j = await darajaPost("/mpesa/stkpushquery/v1/query", {
        BusinessShortCode: sc, Password: btoa(sc + env("MPESA_PASSKEY") + ts), Timestamp: ts, CheckoutRequestID: checkoutId,
      });
      if (j.ResultCode === undefined) return "pending";
      return String(j.ResultCode) === "0" ? "paid" : "failed";
    } catch (e: any) {
      // Safaricom answers "still being processed" with an error body, which is not a result yet
      return "pending";
    }
  }
  async function b2cPay(phone: string, amount: number, originatorId: string, txId: string, remarks: string) {
    const j = await darajaPost(env("MPESA_B2C_PATH") || "/mpesa/b2c/v1/paymentrequest", {
      OriginatorConversationID: originatorId,
      InitiatorName: env("MPESA_INITIATOR_NAME"),
      SecurityCredential: env("MPESA_SECURITY_CREDENTIAL"),
      CommandID: env("MPESA_B2C_COMMAND") || "BusinessPayment",
      Amount: amount, PartyA: env("MPESA_B2C_SHORTCODE") || env("MPESA_SHORTCODE"), PartyB: phone,
      Remarks: remarks.slice(0, 100) || "Wallet payout",
      QueueTimeOutURL: `${cbBase()}/b2c-timeout`, ResultURL: `${cbBase()}/b2c-result`, Occasion: txId,
    });
    if (String(j.ResponseCode) !== "0") {
      throw Object.assign(new Error(j.ResponseDescription || "Safaricom declined the payout"), { definite: true });
    }
    return j;
  }

  // ---------------------------------------------------------------- exchange rates (server side only)
  async function refreshRates(): Promise<boolean> {
    try {
      const r = await d.fetch("https://open.er-api.com/v6/latest/USD");
      const j = await r.json();
      if (j.result !== "success" || !j.rates) return false;
      const res = await d.rpc("wallet_rates_set", { EUR: j.rates.EUR, KES: j.rates.KES });
      return !res.error;
    } catch { return false; }
  }
  const ratesFresh = (st: Json) => !!st.rates?.updatedAt && Date.now() - new Date(st.rates.updatedAt).getTime() < 6 * 3600_000;

  // run a money action; if the only problem is stale rates, load rates once and retry
  async function withRates(fn: () => Promise<Json>): Promise<Json> {
    let res = await fn();
    if (res?.error === "rates_stale") {
      if (await refreshRates()) res = await fn(); else res = { error: "rates_unavailable" };
    }
    return res;
  }

  // same company matching as the POS: by name, by company id, or by an earlier company name
  function companyMatches(row: Json, company: string): boolean {
    const n = company.trim().toLowerCase();
    if (!n) return true;
    const x = row?.data ?? {};
    const low = (v: unknown) => String(v ?? "").toLowerCase();
    if (low(x.companyName) === n || low(x.companyId) === n || low(row?.company_id) === n) return true;
    return Array.isArray(x.previousCompanyNames) && x.previousCompanyNames.some((v: unknown) => low(v) === n);
  }

  // ---------------------------------------------------------------- validation
  const CCY = ["USD", "EUR", "KES"];
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  function phone254(v: unknown): string {
    let p = String(v ?? "").replace(/[\s\-()]/g, "").replace(/^\+/, "");
    if (/^0\d{9}$/.test(p)) p = "254" + p.slice(1);
    else if (/^[17]\d{8}$/.test(p)) p = "254" + p;
    return /^254[17]\d{8}$/.test(p) ? p : "";
  }
  function amountOf(v: unknown): number | null {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) && n > 0 && n <= 10_000_000 ? Math.round(n * 100) / 100 : null;
  }
  const pinOk = (v: unknown) => typeof v === "string" && /^\d{4}$/.test(v);
  const pepper = () => env("WALLET_PEPPER") ?? "";
  const pinHmac = (company: string, pin: string) => hmacHex(pepper(), `pin:${company}:${pin}`);

  function cleanDetails(method: string, raw: Json | undefined): { details: Json | null; error?: string } {
    const r = raw ?? {};
    if (method === "MPESA") {
      const phone = phone254(r.phone);
      return phone ? { details: { phone } } : { details: null, error: "Enter a valid Safaricom number, e.g. 0712345678." };
    }
    if (method === "BANK") {
      const bankName = str(r.bankName, 80), accountNumber = str(r.accountNumber, 24);
      if (!bankName) return { details: null, error: "Enter the bank name." };
      if (!/^[A-Za-z0-9-]{4,24}$/.test(accountNumber)) return { details: null, error: "Enter a valid bank account number." };
      return { details: { bankName, accountNumber } };
    }
    if (method === "CARD") {
      const holderName = str(r.holderName, 80), last4 = str(r.last4, 4), phone = str(r.phone, 20), email = str(r.email, 120);
      if (holderName.split(/\s+/).filter(Boolean).length < 2) return { details: null, error: "Enter the card holder's full name." };
      if (!/^\d{4}$/.test(last4)) return { details: null, error: "Enter the last 4 digits of the card." };
      if (!/^\+?\d{9,15}$/.test(phone.replace(/[\s-]/g, ""))) return { details: null, error: "Enter the phone number linked to the card." };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { details: null, error: "Enter a valid card holder email." };
      return { details: { holderName, last4, phone, email } };
    }
    return { details: null };
  }
  const describe = (m: string, x: Json | null) =>
    !x ? "" : m === "MPESA" ? `M-Pesa • ${x.phone}` : m === "BANK" ? `${x.bankName} • Acct ${x.accountNumber}`
      : m === "CARD" ? `Card •••• ${x.last4} • ${x.holderName}` : "";

  // ---------------------------------------------------------------- callbacks from Safaricom
  async function handleCallback(req: Request, kind: string): Promise<Response> {
    const ok = () => new Response(JSON.stringify({ ResultCode: 0, ResultDesc: "Accepted" }), { headers: { "Content-Type": "application/json" } });
    const ips = (env("MPESA_CALLBACK_IPS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (ips.length) {
      const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
      if (!ips.includes(ip)) return new Response("Not found", { status: 404 });
    }
    let body: Json = {};
    try { body = await req.json(); } catch { return ok(); }

    if (kind === "stk") {
      const cb = body?.Body?.stkCallback;
      if (!cb?.CheckoutRequestID) return ok();
      const items: Json[] = cb.CallbackMetadata?.Item ?? [];
      const get = (n: string) => items.find((i) => i.Name === n)?.Value;
      await d.rpc("wallet_settle_push", {
        checkout_id: String(cb.CheckoutRequestID),
        success: Number(cb.ResultCode) === 0,
        amount: get("Amount") ?? null,
        receipt: get("MpesaReceiptNumber") ?? null,
        phone: get("PhoneNumber") != null ? String(get("PhoneNumber")) : null,
        reason: cb.ResultDesc ?? null,
      });
    } else if (kind === "b2c-result") {
      const r = body?.Result;
      if (!r?.OriginatorConversationID) return ok();
      await d.rpc("wallet_settle_b2c", {
        originator_id: String(r.OriginatorConversationID),
        success: Number(r.ResultCode) === 0,
        receipt: r.TransactionID ?? null,
        reason: r.ResultDesc ?? null,
      });
    } else if (kind === "b2c-timeout") {
      // outcome unknown: keep the payout Processing (money stays held) and leave a note for a human
      await d.rpc("wallet_event", { kind: "b2c_timeout", detail: body });
    }
    return ok();
  }

  // ---------------------------------------------------------------- main handler
  const lastQuery = new Map<string, number>();

  return async function handle(req: Request): Promise<Response> {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
    const url = new URL(req.url);

    const cb = url.pathname.match(/\/cb\/([^/]+)\/(stk|b2c-result|b2c-timeout)$/);
    if (cb) {
      const secret = env("WALLET_CB_SECRET") ?? "";
      if (!secret || !safeEqual(cb[1], secret) || req.method !== "POST") return new Response("Not found", { status: 404 });
      return handleCallback(req, cb[2]);
    }

    if (req.method !== "POST") return fail(req, "bad_request", 405);
    if (!pepper()) return fail(req, "server_config", 500);
    if (Number(req.headers.get("content-length") ?? 0) > 200_000) return fail(req, "too_large", 413);
    let b: Json;
    try { b = await req.json(); } catch { return fail(req, "bad_request"); }
    if (!b || typeof b !== "object") return fail(req, "bad_request");
    const action = String(b.action ?? "");
    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";

    // ---- login (no session yet)
    if (action === "login") {
      const email = str(b.email, 200).toLowerCase(), password = typeof b.password === "string" ? b.password.slice(0, 200) : "";
      const company = str(b.company, 200);
      if (!email || !password) return fail(req, "bad_request");
      const emailKey = `em:${email}`, ipKey = `ip:${ip}`;
      const l1 = await d.rpc("wallet_login_check", { key: emailKey, limit: 6 });
      const l2 = await d.rpc("wallet_login_check", { key: ipKey, limit: 40 });
      if (l1.locked || l2.locked) return fail(req, "rate_limited", 429);

      // 1) the shared Acacia login: the same server-side password check Books and POS use
      let good: Json[] | null = null;
      if (d.rpcRaw) {
        try {
          const res = await d.rpcRaw("acx_login", { p_email: email, p_password: password, p_company: null });
          if (res.status === 200 && Array.isArray(res.body)) {
            const rows = res.body as Json[];
            // the session it opened is not needed here (the wallet has its own), so close it straight away
            for (const r of rows) {
              if (/^[0-9a-f]{64}$/.test(String(r?.session ?? ""))) {
                try { await d.rpcRaw("acx_logout", { p_token: r.session }); } catch { /* best effort */ }
              }
            }
            good = rows.filter((r) => companyMatches(r, company)).map((r) => {
              const x = r.data ?? {};
              return {
                company_id: String(r.company_id ?? x.companyId ?? ""), company_name: String(x.companyName ?? ""),
                name: String(x.name ?? x.fullName ?? x.username ?? email.split("@")[0]), role: String(x.role ?? "admin"),
              };
            }).filter((a) => a.company_id);
          }
        } catch { /* fall back to the stored-hash check below */ }
      }
      // 2) if acx_login is not installed or not reachable, check the stored salted hash (same scheme the apps use)
      if (good === null) {
        const cand = await d.rpc("wallet_login_candidates", { email, company });
        if (cand.error) return fail(req, "server_config", 500);
        good = [];
        for (const c of cand.candidates as Json[]) {
          if (!c.hash || !c.salt) continue;
          if (safeEqual(await sha256(`${c.salt}:${password}`), String(c.hash))) good.push(c);
        }
      }
      if (good.length === 0) {
        await d.rpc("wallet_login_fail", { key: emailKey });
        await d.rpc("wallet_login_fail", { key: ipKey });
        return fail(req, "bad_login", 401, { message: "That email, company and password combination was not found." });
      }
      if (good.length > 1) {
        return fail(req, "ambiguous", 409, { message: "This login belongs to more than one company. Type the company ID (like ACC-123) in the Company field." });
      }
      const acc = good[0];
      const gate = await d.rpc("wallet_company_gate", { company_id: acc.company_id, email });
      if (gate.blocked) return fail(req, "blocked", 403, { message: gate.blocked });

      const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
      const token = hex(tokenBytes);
      const role = /^admin/i.test(String(acc.role)) ? "Administrator" : String(acc.role || "user");
      await d.rpc("wallet_session_create", { token_hash: await sha256(token), company_id: acc.company_id, email, name: acc.name, role });
      await d.rpc("wallet_login_clear", { key: emailKey });
      await d.rpc("wallet_event", { company_id: acc.company_id, email, kind: "login", detail: { ip } });
      return reply(req, 200, { token, user: { email, name: acc.name, companyId: acc.company_id, companyName: acc.company_name, role } });
    }

    // ---- everything else needs a valid session
    const auth = req.headers.get("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!/^[a-f0-9]{64}$/.test(token)) return fail(req, "unauthorized", 401);
    const me = await d.rpc("wallet_session_get", { token_hash: await sha256(token) });
    if (me.error) return fail(req, "unauthorized", 401);
    const ctx = { company_id: me.company_id as string, email: me.email as string, role: me.role as string };
    const idem = str(b.idem, 64) || null;

    const result = (res: Json, extra: Json = {}) =>
      res?.error ? fail(req, res.error, res.error === "forbidden" ? 403 : 400, res) : reply(req, 200, { ...res, ...extra });

    switch (action) {
      case "logout":
        await d.rpc("wallet_session_revoke", { token_hash: await sha256(token) });
        return reply(req, 200, { ok: true });

      case "state": {
        let st = await d.rpc("wallet_state", { company_id: ctx.company_id });
        if (!ratesFresh(st)) { if (await refreshRates()) st = await d.rpc("wallet_state", { company_id: ctx.company_id }); }
        // a missed callback must not leave a payment hanging: ask Safaricom directly about old Pending top-ups
        if (mpesaReady()) {
          const pend: Json[] = await d.rpc("wallet_pending_pushes", { company_id: ctx.company_id });
          let changed = false;
          for (const t of pend.slice(0, 5)) {
            if ((lastQuery.get(t.checkout_id) ?? 0) > Date.now() - 20_000) continue;
            lastQuery.set(t.checkout_id, Date.now());
            const out = await stkQuery(t.checkout_id);
            if (out === "pending") continue;
            await d.rpc("wallet_settle_push", {
              checkout_id: t.checkout_id, success: out === "paid", amount: t.amount, receipt: null,
              reason: out === "paid" ? null : "The M-Pesa prompt was cancelled or timed out",
            });
            changed = true;
          }
          if (changed) st = await d.rpc("wallet_state", { company_id: ctx.company_id });
        }
        return reply(req, 200, { ...st, me: { email: ctx.email, name: me.name, role: ctx.role, companyId: ctx.company_id } });
      }

      case "prefs": {
        if (!/^admin/i.test(ctx.role)) return fail(req, "forbidden", 403);
        const p = (b.prefs ?? {}) as Json;
        const prefs: Json = {};
        if (Array.isArray(p.contacts)) prefs.contacts = p.contacts.slice(0, 300).map((x: unknown) => str(x, 200)).filter(Boolean);
        if (Array.isArray(p.linkedMethods)) {
          prefs.linkedMethods = p.linkedMethods.slice(0, 50).map((m: Json) => ({
            id: str(m?.id, 60), type: str(m?.type, 30), provider: str(m?.provider, 80), identifier: str(m?.identifier, 80),
            region: str(m?.region, 40), isDefault: m?.isDefault === true, label: str(m?.label, 80), addedAt: str(m?.addedAt, 40),
          })).filter((m: Json) => m.id);
        }
        if (p.user && typeof p.user === "object") prefs.user = { name: str(p.user.name, 80), handle: str(p.user.handle, 60) };
        if (Array.isArray(p.frozenCardKeys)) prefs.frozenCardKeys = p.frozenCardKeys.slice(0, 20).map((x: unknown) => str(x, 40));
        if (CCY.includes(p.displayCurrency)) prefs.displayCurrency = p.displayCurrency;
        return result(await d.rpc("wallet_prefs_save", { company_id: ctx.company_id, prefs }));
      }

      case "deposit": {
        const ccy = str(b.currency, 3), amount = amountOf(b.amount), method = str(b.method, 10);
        if (!CCY.includes(ccy) || amount === null) return fail(req, "bad_amount");
        if (method === "MPESA") {
          if (!mpesaReady()) return fail(req, "mpesa_unavailable", 503);
          const phone = phone254(b.phone);
          if (!phone) return fail(req, "bad_request", 400, { message: "Enter a valid Safaricom number, e.g. 0712345678." });
          const begun = await withRates(() => d.rpc("wallet_deposit_begin", {
            ...ctx, currency: ccy, amount, rail: "MPESA_PUSH", label: `M-Pesa • ${phone}`, payout_method: "MPESA",
            payout_details: { phone }, note: `M-Pesa top-up of ${amount} ${ccy}: waiting for the PIN on ${phone}`, idem_key: idem,
          }));
          if (begun.error || begun.replay) return result(begun);
          try {
            const j = await stkPush(phone, begun.tx.amount, begun.tx.id);
            await d.rpc("wallet_tx_set_provider", { tx_id: begun.tx.id, provider: { checkout_id: j.CheckoutRequestID, merchant_id: j.MerchantRequestID, phone } });
          } catch (e: any) {
            await d.rpc("wallet_tx_fail", { tx_id: begun.tx.id, reason: `M-Pesa did not accept the request: ${e.message}`, by: "system" });
            return fail(req, "mpesa_unavailable", 502, { message: `M-Pesa could not send the prompt: ${e.message}. Nothing was charged.` });
          }
          return reply(req, 200, { ok: true, txId: begun.tx.id });
        }
        if (method !== "MANUAL") return fail(req, "bad_request");
        const pm = str(b.payout_method, 10), det = cleanDetails(pm, b.payout_details);
        if (det.error) return fail(req, "bad_request", 400, { message: det.error });
        const label = pm !== "SAVED" && det.details ? describe(pm, det.details) : str(b.label, 200) || "Deposit";
        const res = await withRates(() => d.rpc("wallet_deposit_begin", {
          ...ctx, currency: ccy, amount, rail: "MANUAL", label, payout_method: pm !== "SAVED" ? pm : null,
          payout_details: det.details, note: `Deposit of ${amount} ${ccy}: awaiting confirmation that the money arrived`, idem_key: idem,
        }));
        return result(res, { txId: res.tx?.id });
      }

      case "send":
      case "withdraw": {
        const isSend = action === "send";
        const ccy = str(b.currency, 3), amount = amountOf(b.amount);
        if (!CCY.includes(ccy) || amount === null) return fail(req, "bad_amount");
        const method = isSend ? str(b.payout_method, 10) : (b.method === "MPESA" ? "MPESA" : "MANUAL");
        if (isSend && !["ACACIA", "MPESA", "BANK", "CARD"].includes(method)) return fail(req, "bad_request");
        const det = cleanDetails(method, isSend ? b.payout_details : { phone: b.phone });
        if (det.error) return fail(req, "bad_request", 400, { message: det.error });
        const counterparty = str(isSend ? b.recipient : b.label, 200);
        if (!counterparty) return fail(req, "bad_request", 400, { message: isSend ? "Enter a recipient." : "Choose a method." });
        const viaMpesa = method === "MPESA";
        if (viaMpesa && !b2cReady()) return fail(req, "mpesa_unavailable", 503);

        let pin_hmac: string | null = null, new_pin_hmac: string | null = null;
        if (b.pin !== undefined && b.pin !== null && b.pin !== "") {
          if (!pinOk(b.pin)) return fail(req, "bad_pin", 400, { remaining: null });
          pin_hmac = await pinHmac(ctx.company_id, b.pin);
        }
        if (b.new_pin !== undefined && b.new_pin !== null && b.new_pin !== "") {
          if (!pinOk(b.new_pin)) return fail(req, "bad_request", 400, { message: "The PIN must be 4 digits." });
          new_pin_hmac = await pinHmac(ctx.company_id, b.new_pin);
        }
        const originator = viaMpesa ? crypto.randomUUID() : null;
        const begun = await withRates(() => d.rpc("wallet_payout_begin", {
          ...ctx, type: isSend ? "SENT" : "WITHDRAW", rail: viaMpesa ? "MPESA_B2C" : "MANUAL", currency: ccy, amount,
          counterparty, payout_method: method === "ACACIA" || !isSend && method === "MANUAL" ? null : method, payout_details: det.details,
          funding_label: `${ccy} Wallet Balance`, note: str(b.note, 500) || (isSend ? "Transfer" : "Withdrawal"),
          provider: originator ? { originator_id: originator } : {}, idem_key: idem, pin_hmac, new_pin_hmac,
        }));
        if (begun.error || begun.replay) return result(begun);
        const tx = begun.tx;
        if (!viaMpesa) return reply(req, 200, { ok: true, txId: tx.id });

        try {
          await b2cPay(det.details!.phone, tx.amount, originator!, tx.id, `${counterparty} ${str(b.note, 60)}`.trim());
        } catch (e: any) {
          if (e.definite) {
            await d.rpc("wallet_tx_fail", { tx_id: tx.id, reason: `M-Pesa declined the payment: ${e.message}`, by: "system" });
            return fail(req, "mpesa_unavailable", 502, { message: `M-Pesa declined the payment: ${e.message}. Your wallet was refunded.` });
          }
          // outcome unknown: money stays held as Processing until Safaricom's result arrives. Never resend.
          return reply(req, 200, { ok: true, txId: tx.id, unconfirmed: true,
            message: "Could not confirm the M-Pesa payment yet. It stays Processing and updates by itself. Do not send it again." });
        }
        return reply(req, 200, { ok: true, txId: tx.id });
      }

      case "convert": {
        const amount = amountOf(b.amount);
        if (amount === null) return fail(req, "bad_amount");
        const res = await withRates(() => d.rpc("wallet_convert", { ...ctx, from: str(b.from, 3), to: str(b.to, 3), amount, idem_key: idem }));
        return result(res, { txId: res.tx?.id });
      }

      case "request": {
        const ccy = str(b.currency, 3), amount = amountOf(b.amount);
        if (!CCY.includes(ccy) || amount === null) return fail(req, "bad_amount");
        const counterparty = str(b.counterparty, 200);
        if (!counterparty) return fail(req, "bad_request", 400, { message: "Enter who the request is for." });
        const res = await withRates(() => d.rpc("wallet_request_create", { ...ctx, currency: ccy, amount, counterparty, note: str(b.note, 500) || "Payment request", idem_key: idem }));
        return result(res, { txId: res.tx?.id });
      }

      case "resolve": {
        const outcome = b.outcome === "paid" ? "paid" : b.outcome === "failed" ? "failed" : "";
        if (!outcome) return fail(req, "bad_request");
        return result(await d.rpc("wallet_manual_resolve", { ...ctx, tx_id: str(b.tx_id, 20), outcome }));
      }

      case "pin": {
        if (!pinOk(b.new_pin)) return fail(req, "bad_request", 400, { message: "The PIN must be 4 digits." });
        const old = b.old_pin ? (pinOk(b.old_pin) ? await pinHmac(ctx.company_id, b.old_pin) : "x") : null;
        return result(await d.rpc("wallet_pin_set", { ...ctx, old_pin_hmac: old, new_pin_hmac: await pinHmac(ctx.company_id, b.new_pin) }));
      }

      default:
        return fail(req, "bad_request");
    }
  };
}
