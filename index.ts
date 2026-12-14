// Supabase Edge Function entry point. Deploy with:  supabase functions deploy wallet-api --no-verify-jwt
// (--no-verify-jwt is needed because Safaricom's callbacks carry no Supabase token; every other call
//  is protected by the wallet's own session token, and the callbacks by a secret in their URL.)
import { createHandler } from "./handler.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

async function rpc(fn: string, p: unknown) {
  const r = await fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ p }),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`database call ${fn} failed: ${j?.message ?? r.status}`);
  return j;
}

// the shared Acacia login functions take their own named arguments
async function rpcRaw(fn: string, args: Record<string, unknown>) {
  const r = await fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

Deno.serve(createHandler({ rpc, rpcRaw, fetch, env: (k) => Deno.env.get(k) }));
