# Acacia Pay Wallet

Multi-currency wallet: send, request, convert, deposit, withdraw and reports, with live M-Pesa.
Installable on phone and desktop (PWA). It uses the same Supabase project (`xglsampckermarjpczdf`) and the same Acacia account as Acacia Books and Acacia POS:
sign in with your Books email (or username), company and password. New companies are created in Books.
The app holds no money and no secrets: balances, PINs and payments
live in Supabase behind the `wallet-api` function.

All files sit in one folder:

| Files | What they are |
|---|---|
| `index.html`, `sw.js`, `manifest.webmanifest`, icons and logo | the app (GitHub Pages serves these) |
| `wallet_schema.sql` | the database: ledger tables and rules. Run once on Supabase |
| `index.ts`, `handler.ts` | the `wallet-api` server function (deploy to Supabase, not a website file) |
| `sql.test.js`, `api.test.ts`, `fullstack.test.mjs`, `package.json` | automated tests |

## Set up

1. **Database.** Supabase dashboard, SQL Editor, paste all of `wallet_schema.sql`, Run.
2. **Secrets.** Make two random strings (`openssl rand -hex 32`), then:
   ```bash
   supabase login
   supabase link --project-ref xglsampckermarjpczdf
   supabase secrets set WALLET_PEPPER=<random 64> WALLET_CB_SECRET=<another random 64> \
     WALLET_ALLOWED_ORIGINS=https://YOURNAME.github.io MPESA_ENV=sandbox \
     MPESA_CONSUMER_KEY=... MPESA_CONSUMER_SECRET=... MPESA_SHORTCODE=... MPESA_PASSKEY=... \
     MPESA_INITIATOR_NAME=... MPESA_SECURITY_CREDENTIAL=...
   ```
   Keep `WALLET_PEPPER` safe. If it changes, every PIN stops working.
3. **Deploy the function.** The Supabase tool wants a folder, so copy the two files into one first
   (the `supabase/` folder is git-ignored, so it never gets committed):
   ```bash
   mkdir -p supabase/functions/wallet-api
   cp index.ts handler.ts supabase/functions/wallet-api/
   supabase functions deploy wallet-api --no-verify-jwt
   ```
4. **Site.** GitHub, Settings, Pages, deploy from branch `main`, folder `/ (root)`.
5. Test in the sandbox first, then set `MPESA_ENV=production` with live keys and try KES 10.

Never commit secrets. They live only in `supabase secrets`.

## What is enforced on the server (the browser cannot override any of it)

| Rule | Where |
|---|---|
| Login is checked on the server; 6 wrong passwords per email / 40 per IP locks for 15 min | `wallet-api` |
| Session tokens are random, stored only as a hash, expire after 7 idle days / 30 days total | database |
| Every action is tied to the logged-in company and role; only administrators move money | database |
| Balances cannot go below zero; the ledger is append-only and reconciles to balances | database |
| M-Pesa top-ups are credited only by Safaricom's callback (or a status query to Safaricom), once, and only if the amount matches | `wallet_settle_push` |
| Failed or declined payouts are refunded exactly once; an unknown outcome keeps the money held | `wallet_settle_b2c` |
| Payments above $100 need the PIN (checked with a server-side secret; 5 wrong tries lock for 15 min) | database |
| At most $5,000 can leave the wallet in any 24 hours | database |
| Exchange rates come only from the server (live rates, refused if older than 24 h) | database |
| Anything that would ADD money by hand (confirming a bank or card deposit, refunding a failed manual payout) needs a different administrator than the one who created it | `wallet_manual_resolve` |
| Retrying a request (double click, lost connection) can never pay twice | idempotency keys |

Change the limits per company in SQL, for example:
`update wallet_settings set daily_out_limit_usd = 20000, pin_threshold_usd = 250 where company_id = 'ACC-123';`

## Operations

* **Check the books** at any time: `select wallet_integrity();` must return `[]`.
* **Audit trail:** `select * from wallet_events order by at desc;` (logins, blocked self-approvals, amount mismatches,
  M-Pesa timeouts that need a human look).
* **A payout stuck on Processing** after a Safaricom timeout keeps the money held on purpose. Check the transaction in
  your Daraja portal, then settle it in SQL with `select wallet_settle_b2c(jsonb_build_object('originator_id','<id>','success',true,'receipt','<M-Pesa code>'));`
  (or `'success',false` to refund).
* **Bank and card** have no gateway yet, so they are recorded and confirmed by a second administrator.
  A company with a single administrator cannot confirm its own bank deposits; add a second admin in Books.

## Not covered by this change (please read)

* The older Acacia Pay (payout) app's functions **`mpesa` and `mpesa-pay` are still open to anyone who knows a company
  id**, and `mpesa-pay` can send money from your M-Pesa float. This wallet no longer uses them, but they remain a live
  risk. Require a login or a secret in them, or retire them.
* The shared Acacia tables **`app_accounts`** (password hashes and salts) and **`acacia_app_data`** are readable and
  writable with the public key, for every Acacia app. That predates this wallet and affects Books and the other apps
  too; the wallet's money is not stored there, but passwords hashes are exposed until those tables are locked and
  login moves server-side for all apps.
* Passwords are SHA-256 with a salt (the platform's existing scheme), which is fast to guess offline if hashes leak.
* Not tested against live Safaricom: the M-Pesa calls follow the Daraja API and are tested against a mock, so run the
  sandbox first.

## Tests

`npm install && npm test` (needs Node 22 and Deno). They run the real SQL on a real Postgres engine
(PGlite), the real Edge Function code in Deno, and the real browser app in jsdom, with Safaricom mocked.
