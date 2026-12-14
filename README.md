# Acacia Pay Wallet

Multi-currency wallet: send, request, convert, deposit, withdraw and reports, with live M-Pesa.
Installable on phone and desktop (PWA). One repo holds the app and its secure backend.

```
index.html, sw.js, manifest.webmanifest, acacia-cloud.js, icons   the app (static files, served as the site)
supabase/migrations/   database: ledger tables and rules (run once)
supabase/functions/    wallet-api: the only door to the ledger, plus M-Pesa
supabase/README.md     deployment details and the full list of security rules
tests/                 automated tests (npm test)
```

The app holds no money and no secrets. Balances, PINs and payments live in Supabase behind `wallet-api`.

## Set up

1. **Database:** Supabase dashboard, SQL Editor, paste `supabase/migrations/20261214000000_wallet_schema.sql`, Run.
2. **Secrets and function** (from this folder):
   ```bash
   supabase login
   supabase link --project-ref xglsampckermarjpczdf
   supabase secrets set WALLET_PEPPER=<random 64> WALLET_CB_SECRET=<another random 64> \
     WALLET_ALLOWED_ORIGINS=https://YOURNAME.github.io MPESA_ENV=sandbox \
     MPESA_CONSUMER_KEY=... MPESA_CONSUMER_SECRET=... MPESA_SHORTCODE=... MPESA_PASSKEY=... \
     MPESA_INITIATOR_NAME=... MPESA_SECURITY_CREDENTIAL=...
   supabase functions deploy wallet-api --no-verify-jwt
   ```
3. **Site:** GitHub, Settings, Pages, deploy from branch `main`, folder `/ (root)`.

Never commit secrets: they live only in `supabase secrets`. See `supabase/README.md` for everything else.
