-- =====================================================================================
-- Acacia Pay Wallet: SERVER-SIDE LEDGER
-- Run this once in the Supabase SQL editor (same project as Books).
--
-- Security model
--   * Balances and transactions live ONLY in these tables. The browser can never write them.
--   * Every table has row level security switched on with no policies, and all access is revoked
--     from the public keys (anon / authenticated). The only caller is the Edge Function "wallet-api",
--     which uses the service_role key (a secret that never reaches a browser).
--   * Every money movement is one atomic database function: it checks the balance with a row lock,
--     writes an append-only ledger entry and updates the balance in the same transaction.
--   * Balances cannot go below zero (check constraint), the ledger cannot be edited or deleted.
-- Safe to run more than once.
-- =====================================================================================

create table if not exists wallet_sessions (
  token_hash text primary key,                 -- SHA-256 of the session token (the token itself is never stored)
  company_id text not null,
  email      text not null,
  name       text,
  role       text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen  timestamptz not null default now()
);
create index if not exists wallet_sessions_company on wallet_sessions(company_id);

create table if not exists wallet_login_attempts (
  key text not null,
  at  timestamptz not null default now()
);
create index if not exists wallet_login_attempts_key on wallet_login_attempts(key, at);

create table if not exists wallet_balances (
  company_id text not null,
  currency   text not null check (currency in ('USD','EUR','KES')),
  amount     numeric(18,2) not null default 0 check (amount >= 0),
  primary key (company_id, currency)
);

create table if not exists wallet_tx (
  id               text primary key,
  company_id       text not null,
  type             text not null check (type in ('DEPOSIT','WITHDRAW','SENT','RECEIVED','CONVERTED')),
  subtype          text,
  status           text not null check (status in ('Pending','Processing','Completed','Failed')),
  counterparty     text not null,
  amount           numeric(18,2) not null check (amount > 0),
  currency         text not null check (currency in ('USD','EUR','KES')),
  converted_amount   numeric(18,2),
  converted_currency text,
  usd_equivalent   numeric(18,2) not null,
  funding_source   text,
  payout_method    text,
  payout_details   jsonb,
  wallet_debited   boolean not null default false,
  rail             text not null check (rail in ('MPESA_PUSH','MPESA_B2C','MANUAL','INTERNAL')),
  provider         jsonb not null default '{}'::jsonb,   -- M-Pesa checkout / conversation ids
  mpesa_receipt    text,
  fail_reason      text,
  note             text,
  created_by       text not null,
  settled_by       text,
  idem_key         text,
  created_at       timestamptz not null default now(),
  settled_at       timestamptz
);
create unique index if not exists wallet_tx_idem on wallet_tx(company_id, idem_key) where idem_key is not null;
create unique index if not exists wallet_tx_checkout on wallet_tx((provider->>'checkout_id')) where provider ? 'checkout_id';
create unique index if not exists wallet_tx_originator on wallet_tx((provider->>'originator_id')) where provider ? 'originator_id';
create index if not exists wallet_tx_company_time on wallet_tx(company_id, created_at desc);

create table if not exists wallet_ledger (
  id            bigserial primary key,
  company_id    text not null,
  tx_id         text not null,
  currency      text not null,
  delta         numeric(18,2) not null,
  balance_after numeric(18,2) not null,
  reason        text not null,
  created_at    timestamptz not null default now()
);
create index if not exists wallet_ledger_company on wallet_ledger(company_id, created_at desc);

create or replace function wallet_ledger_immutable() returns trigger language plpgsql as $$
begin
  raise exception 'wallet_ledger is append-only';
end $$;
drop trigger if exists wallet_ledger_no_change on wallet_ledger;
create trigger wallet_ledger_no_change before update or delete on wallet_ledger
  for each row execute function wallet_ledger_immutable();

create table if not exists wallet_settings (
  company_id          text primary key,
  pin_hmac            text,                              -- keyed hash of the PIN (key = server secret), never the PIN
  pin_fails           int  not null default 0,
  pin_locked_until    timestamptz,
  pin_threshold_usd   numeric not null default 100,      -- sends/withdrawals above this need the PIN
  daily_out_limit_usd numeric not null default 5000,     -- most that can leave the wallet in any 24 hours
  prefs               jsonb not null default '{}'::jsonb, -- contacts, linked methods, profile (no money data)
  prefs_updated       timestamptz
);

create table if not exists wallet_rates (
  currency   text primary key,
  per_usd    numeric not null check (per_usd > 0),       -- units of this currency per 1 USD
  updated_at timestamptz not null
);
insert into wallet_rates(currency, per_usd, updated_at) values
  ('USD', 1, now()),
  ('EUR', 0.92, '-infinity'),     -- placeholders: money moves are blocked until the function loads live rates
  ('KES', 129, '-infinity')
on conflict (currency) do nothing;

create table if not exists wallet_events (
  id         bigserial primary key,
  company_id text,
  email      text,
  kind       text not null,
  detail     jsonb,
  at         timestamptz not null default now()
);

-- ------------------------------------------------------------------------------------
-- Lock the tables: row level security on, no policies, nothing granted to the public keys
-- ------------------------------------------------------------------------------------
alter table wallet_sessions       enable row level security;
alter table wallet_login_attempts enable row level security;
alter table wallet_balances       enable row level security;
alter table wallet_tx             enable row level security;
alter table wallet_ledger         enable row level security;
alter table wallet_settings       enable row level security;
alter table wallet_rates          enable row level security;
alter table wallet_events         enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on wallet_sessions, wallet_login_attempts, wallet_balances, wallet_tx, wallet_ledger,
                  wallet_settings, wallet_rates, wallet_events from anon, authenticated;
    revoke all on all sequences in schema public from anon, authenticated;   -- only touches sequences the roles hold; re-grant yours if you use any from the browser
  end if;
end $$;

-- ------------------------------------------------------------------------------------
-- Helpers
-- ------------------------------------------------------------------------------------
create or replace function wallet_new_id() returns text language plpgsql as $$
declare v text;
begin
  loop
    select 'AP-' || string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1), '')
      into v from generate_series(1, 8);
    exit when not exists (select 1 from wallet_tx where id = v);
  end loop;
  return v;
end $$;

-- units of a currency per 1 USD, or NULL when the rate is missing or older than 24 hours
create or replace function wallet_rate_of(p_ccy text) returns numeric language plpgsql stable as $$
declare r numeric;
begin
  if p_ccy = 'USD' then return 1; end if;
  select per_usd into r from wallet_rates where currency = p_ccy and updated_at > now() - interval '24 hours';
  return r;
end $$;

create or replace function wallet_is_admin(p_role text) returns boolean language sql immutable as $$
  select lower(coalesce(p_role, '')) like 'admin%'
$$;

create or replace function wallet_log(p_company text, p_email text, p_kind text, p_detail jsonb default null) returns void
language sql as $$
  insert into wallet_events(company_id, email, kind, detail) values (p_company, p_email, p_kind, p_detail)
$$;

-- the one place a balance changes: row lock + balance update + append-only ledger line
create or replace function wallet_apply(p_company text, p_tx text, p_ccy text, p_delta numeric, p_reason text) returns numeric
language plpgsql as $$
declare bal numeric;
begin
  insert into wallet_balances(company_id, currency, amount) values (p_company, p_ccy, 0) on conflict do nothing;
  update wallet_balances set amount = amount + p_delta
   where company_id = p_company and currency = p_ccy
   returning amount into bal;
  insert into wallet_ledger(company_id, tx_id, currency, delta, balance_after, reason)
  values (p_company, p_tx, p_ccy, p_delta, bal, p_reason);
  return bal;
end $$;

create or replace function wallet_tx_json(t wallet_tx) returns jsonb language sql stable as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', t.id, 'type', t.type, 'subtype', t.subtype, 'status', t.status,
    'counterparty', t.counterparty, 'amount', t.amount, 'currency', t.currency,
    'convertedAmount', t.converted_amount, 'convertedCurrency', t.converted_currency,
    'usdEquivalent', t.usd_equivalent, 'fundingSource', t.funding_source,
    'payoutMethod', t.payout_method, 'payoutDetails', t.payout_details,
    'walletDebited', t.wallet_debited, 'rail', t.rail, 'note', t.note,
    'mpesaReceipt', t.mpesa_receipt, 'failReason', t.fail_reason,
    'createdBy', t.created_by, 'settledBy', t.settled_by, 'settledAt', t.settled_at,
    'timestamp', t.created_at))
$$;

-- Checks the PIN with lockout (5 wrong tries = 15 minutes). Returns NULL when fine, or an error object.
-- Failures are RETURNED, not raised, so the failed-attempt counter is saved.
create or replace function wallet_pin_check(p_company text, p_pin_hmac text, p_new_pin_hmac text) returns jsonb
language plpgsql as $$
declare s wallet_settings;
begin
  insert into wallet_settings(company_id) values (p_company) on conflict do nothing;
  select * into s from wallet_settings where company_id = p_company for update;
  if s.pin_locked_until is not null and s.pin_locked_until > now() then
    return jsonb_build_object('error', 'pin_locked', 'until', s.pin_locked_until);
  end if;
  if s.pin_hmac is null then
    if p_new_pin_hmac is null then return jsonb_build_object('error', 'pin_setup_required'); end if;
    update wallet_settings set pin_hmac = p_new_pin_hmac, pin_fails = 0, pin_locked_until = null where company_id = p_company;
    return null;
  end if;
  if p_pin_hmac is null then return jsonb_build_object('error', 'pin_required'); end if;
  if p_pin_hmac <> s.pin_hmac then
    if s.pin_fails + 1 >= 5 then
      update wallet_settings set pin_fails = 0, pin_locked_until = now() + interval '15 minutes' where company_id = p_company;
      return jsonb_build_object('error', 'pin_locked', 'until', now() + interval '15 minutes');
    end if;
    update wallet_settings set pin_fails = pin_fails + 1 where company_id = p_company;
    return jsonb_build_object('error', 'bad_pin', 'remaining', 5 - (s.pin_fails + 1));
  end if;
  update wallet_settings set pin_fails = 0 where company_id = p_company and pin_fails <> 0;
  return null;
end $$;

-- ------------------------------------------------------------------------------------
-- Login support (the password check itself happens in the Edge Function)
-- ------------------------------------------------------------------------------------
create or replace function wallet_login_check(p jsonb) returns jsonb language plpgsql as $$
declare n int;
begin
  select count(*) into n from wallet_login_attempts
   where key = p->>'key' and at > now() - interval '15 minutes';
  return jsonb_build_object('locked', n >= (p->>'limit')::int);
end $$;

create or replace function wallet_login_fail(p jsonb) returns jsonb language plpgsql as $$
begin
  delete from wallet_login_attempts where at < now() - interval '1 day';
  insert into wallet_login_attempts(key) values (p->>'key');
  return jsonb_build_object('ok', true);
end $$;

create or replace function wallet_login_clear(p jsonb) returns jsonb language plpgsql as $$
begin
  delete from wallet_login_attempts where key = p->>'key';
  return jsonb_build_object('ok', true);
end $$;

-- accounts whose login id (email) matches, optionally narrowed by company name / id
create or replace function wallet_login_candidates(p jsonb) returns jsonb language plpgsql as $$
declare res jsonb;
begin
  if to_regclass('public.app_accounts') is null then
    return jsonb_build_object('error', 'accounts_table_missing');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'company_id', a.company_id,
      'company_name', coalesce(a.data->>'companyName', ''),
      'name', coalesce(a.data->>'name', a.data->>'fullName', a.data->>'username', a.username, split_part(a.login_id, '@', 1)),
      'role', coalesce(a.data->>'role', 'admin'),
      'hash', a.data->>'passwordHash',
      'salt', a.data->>'passwordSalt')), '[]'::jsonb)
    into res
    from app_accounts a
   where (lower(a.login_id) = lower(p->>'email') or lower(coalesce(a.username, '')) = lower(p->>'email'))
     and (coalesce(p->>'company', '') = ''
          or lower(coalesce(a.data->>'companyName', '')) = lower(p->>'company')
          or lower(coalesce(a.data->>'companyId', '')) = lower(p->>'company')
          or lower(a.company_id) = lower(p->>'company')
          or exists (select 1 from jsonb_array_elements_text(coalesce(a.data->'previousCompanyNames', '[]'::jsonb)) x
                      where lower(x) = lower(p->>'company')));
  return jsonb_build_object('candidates', res);
end $$;

-- blocks deleted or suspended companies (same rules as the other Acacia apps)
create or replace function wallet_company_gate(p jsonb) returns jsonb language plpgsql as $$
declare st text; msg text;
begin
  if to_regprocedure('acx_account_state(text,text)') is not null then
    begin
      execute 'select acx_account_state($1, $2)' into st using lower(p->>'company_id'), lower(p->>'email');
      if st = 'deleted' then return jsonb_build_object('blocked', 'This account was removed by Acacia support.'); end if;
    exception when others then null;
    end;
  end if;
  if to_regclass('public.acacia_company_status') is not null then
    begin
      execute 'select status from acacia_company_status where company_id = $1' into st using p->>'company_id';
      if st = 'pending' then
        return jsonb_build_object('blocked', 'Your company is waiting for approval by Acacia support.');
      elsif st is not null and st <> 'active' then
        return jsonb_build_object('blocked', 'Your company account is "' || st || '". Please contact Acacia support.');
      end if;
    exception when others then null;
    end;
  end if;
  return jsonb_build_object('blocked', null);
end $$;

create or replace function wallet_session_create(p jsonb) returns jsonb language plpgsql as $$
begin
  delete from wallet_sessions where expires_at < now() or last_seen < now() - interval '7 days';
  insert into wallet_sessions(token_hash, company_id, email, name, role, expires_at)
  values (p->>'token_hash', p->>'company_id', lower(p->>'email'), p->>'name', p->>'role',
          now() + interval '30 days');
  return jsonb_build_object('ok', true);
end $$;

-- valid = not past 30 days from login and used within the last 7 days
create or replace function wallet_session_get(p jsonb) returns jsonb language plpgsql as $$
declare s wallet_sessions;
begin
  select * into s from wallet_sessions
   where token_hash = p->>'token_hash' and expires_at > now() and last_seen > now() - interval '7 days';
  if not found then return jsonb_build_object('error', 'unauthorized'); end if;
  update wallet_sessions set last_seen = now() where token_hash = s.token_hash and last_seen < now() - interval '1 minute';
  return jsonb_build_object('company_id', s.company_id, 'email', s.email, 'name', s.name, 'role', s.role);
end $$;

create or replace function wallet_session_revoke(p jsonb) returns jsonb language plpgsql as $$
begin
  delete from wallet_sessions where token_hash = p->>'token_hash';
  return jsonb_build_object('ok', true);
end $$;

-- ------------------------------------------------------------------------------------
-- State + preferences
-- ------------------------------------------------------------------------------------
create or replace function wallet_state(p jsonb) returns jsonb language plpgsql as $$
declare c text := p->>'company_id'; s wallet_settings; bal jsonb; txs jsonb; eur numeric; kes numeric; stamp timestamptz;
begin
  insert into wallet_settings(company_id) values (c) on conflict do nothing;
  select * into s from wallet_settings where company_id = c;
  select jsonb_build_object(
           'USD', coalesce((select amount from wallet_balances where company_id = c and currency = 'USD'), 0),
           'EUR', coalesce((select amount from wallet_balances where company_id = c and currency = 'EUR'), 0),
           'KES', coalesce((select amount from wallet_balances where company_id = c and currency = 'KES'), 0))
    into bal;
  select coalesce(jsonb_agg(wallet_tx_json(t) order by t.created_at desc), '[]'::jsonb)
    into txs from (select * from wallet_tx where company_id = c order by created_at desc limit 500) t;
  eur := wallet_rate_of('EUR'); kes := wallet_rate_of('KES');
  select min(updated_at) into stamp from wallet_rates where currency in ('EUR', 'KES');
  return jsonb_build_object(
    'balances', bal, 'transactions', txs, 'prefs', s.prefs,
    'pinSet', s.pin_hmac is not null,
    'pinThresholdUsd', s.pin_threshold_usd, 'dailyLimitUsd', s.daily_out_limit_usd,
    'rates', jsonb_build_object('EUR', eur, 'KES', kes, 'updatedAt', case when stamp = '-infinity' then null else stamp end),
    'serverTime', now());
end $$;

create or replace function wallet_prefs_save(p jsonb) returns jsonb language plpgsql as $$
begin
  if length(p->>'prefs') > 200000 then return jsonb_build_object('error', 'too_large'); end if;
  insert into wallet_settings(company_id, prefs, prefs_updated) values (p->>'company_id', p->'prefs', now())
  on conflict (company_id) do update set prefs = excluded.prefs, prefs_updated = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function wallet_rates_set(p jsonb) returns jsonb language plpgsql as $$
declare eur numeric := (p->>'EUR')::numeric; kes numeric := (p->>'KES')::numeric;
begin
  if eur is null or kes is null or eur < 0.3 or eur > 3 or kes < 20 or kes > 1000 then
    return jsonb_build_object('error', 'rates_out_of_range');
  end if;
  insert into wallet_rates(currency, per_usd, updated_at) values ('EUR', eur, now()), ('KES', kes, now())
  on conflict (currency) do update set per_usd = excluded.per_usd, updated_at = excluded.updated_at;
  return jsonb_build_object('ok', true);
end $$;

-- ------------------------------------------------------------------------------------
-- Money movements
-- ------------------------------------------------------------------------------------
-- A deposit never changes a balance by itself. It is created Pending and is credited only by
-- wallet_settle_push (M-Pesa callback from Safaricom) or wallet_manual_resolve (second admin).
create or replace function wallet_deposit_begin(p jsonb) returns jsonb language plpgsql as $$
declare c text := p->>'company_id'; ccy text := p->>'currency'; amt numeric := round((p->>'amount')::numeric, 2);
        rail text := p->>'rail'; rate numeric; t wallet_tx; id text;
begin
  if not wallet_is_admin(p->>'role') then return jsonb_build_object('error', 'forbidden'); end if;
  if ccy not in ('USD','EUR','KES') or amt is null or amt <= 0 or amt > 10000000 then return jsonb_build_object('error', 'bad_amount'); end if;
  if rail not in ('MPESA_PUSH','MANUAL') then return jsonb_build_object('error', 'bad_rail'); end if;
  if rail = 'MPESA_PUSH' and (ccy <> 'KES' or amt <> trunc(amt) or amt > 250000) then
    return jsonb_build_object('error', 'mpesa_kes_whole_only');
  end if;
  if p->>'idem_key' is not null then
    select * into t from wallet_tx where company_id = c and idem_key = p->>'idem_key';
    if found then return jsonb_build_object('ok', true, 'replay', true, 'tx', wallet_tx_json(t)); end if;
  end if;
  rate := wallet_rate_of(ccy);
  if rate is null then return jsonb_build_object('error', 'rates_stale'); end if;
  id := wallet_new_id();
  insert into wallet_tx(id, company_id, type, subtype, status, counterparty, amount, currency, usd_equivalent,
                        funding_source, payout_method, payout_details, wallet_debited, rail, provider, note, created_by, idem_key)
  values (id, c, 'DEPOSIT', 'TOP_UP', 'Pending', left(coalesce(p->>'label', 'Deposit'), 200), amt, ccy, round(amt / rate, 2),
          left(coalesce(p->>'label', 'Deposit'), 200), p->>'payout_method', p->'payout_details', false, rail,
          coalesce(p->'provider', '{}'::jsonb), left(p->>'note', 500), lower(p->>'email'), p->>'idem_key')
  returning * into t;
  return jsonb_build_object('ok', true, 'tx', wallet_tx_json(t));
end $$;

-- Money out (send or withdraw): checks limits and PIN, takes the money out of the wallet at once,
-- and leaves the transaction Processing until the payout is confirmed or refunded.
create or replace function wallet_payout_begin(p jsonb) returns jsonb language plpgsql as $$
declare c text := p->>'company_id'; ccy text := p->>'currency'; amt numeric := round((p->>'amount')::numeric, 2);
        ty text := p->>'type'; rail text := p->>'rail'; rate numeric; usd numeric; used numeric; s wallet_settings;
        pinerr jsonb; t wallet_tx; id text;
begin
  if not wallet_is_admin(p->>'role') then return jsonb_build_object('error', 'forbidden'); end if;
  if ty not in ('SENT','WITHDRAW') or rail not in ('MPESA_B2C','MANUAL') then return jsonb_build_object('error', 'bad_request'); end if;
  if ccy not in ('USD','EUR','KES') or amt is null or amt <= 0 or amt > 10000000 then return jsonb_build_object('error', 'bad_amount'); end if;
  if rail = 'MPESA_B2C' and (ccy <> 'KES' or amt <> trunc(amt) or amt > 250000) then
    return jsonb_build_object('error', 'mpesa_kes_whole_only');
  end if;
  if p->>'idem_key' is not null then
    select * into t from wallet_tx where company_id = c and idem_key = p->>'idem_key';
    if found then return jsonb_build_object('ok', true, 'replay', true, 'tx', wallet_tx_json(t)); end if;
  end if;
  rate := wallet_rate_of(ccy);
  if rate is null then return jsonb_build_object('error', 'rates_stale'); end if;
  usd := round(amt / rate, 2);

  insert into wallet_settings(company_id) values (c) on conflict do nothing;
  select * into s from wallet_settings where company_id = c;
  select coalesce(sum(usd_equivalent), 0) into used from wallet_tx
   where company_id = c and type in ('SENT','WITHDRAW') and status in ('Processing','Completed')
     and wallet_debited and created_at > now() - interval '24 hours';
  if used + usd > s.daily_out_limit_usd then
    return jsonb_build_object('error', 'daily_limit', 'limitUsd', s.daily_out_limit_usd, 'usedUsd', used);
  end if;

  if coalesce((select amount from wallet_balances where company_id = c and currency = ccy), 0) < amt then
    return jsonb_build_object('error', 'insufficient_funds');
  end if;

  if usd > s.pin_threshold_usd then
    pinerr := wallet_pin_check(c, p->>'pin_hmac', p->>'new_pin_hmac');
    if pinerr is not null then return pinerr; end if;
  end if;

  id := wallet_new_id();
  begin
    perform wallet_apply(c, id, ccy, -amt, lower(ty));
  exception when check_violation then
    return jsonb_build_object('error', 'insufficient_funds');
  end;
  insert into wallet_tx(id, company_id, type, subtype, status, counterparty, amount, currency, usd_equivalent,
                        funding_source, payout_method, payout_details, wallet_debited, rail, provider, note, created_by, idem_key)
  values (id, c, ty, case when ty = 'SENT' then 'TRANSFER' else 'PAYOUT' end, 'Processing',
          left(coalesce(p->>'counterparty', 'Payout'), 200), amt, ccy, usd,
          left(coalesce(p->>'funding_label', ccy || ' Wallet Balance'), 200), p->>'payout_method', p->'payout_details', true, rail,
          coalesce(p->'provider', '{}'::jsonb), left(p->>'note', 500), lower(p->>'email'), p->>'idem_key')
  returning * into t;
  return jsonb_build_object('ok', true, 'tx', wallet_tx_json(t));
end $$;

create or replace function wallet_tx_set_provider(p jsonb) returns jsonb language plpgsql as $$
begin
  update wallet_tx set provider = provider || coalesce(p->'provider', '{}'::jsonb)
   where id = p->>'tx_id' and status in ('Pending', 'Processing');
  return jsonb_build_object('ok', true);
end $$;

-- closes a transaction as failed; money that was held out of the wallet goes back, exactly once
create or replace function wallet_tx_fail(p jsonb) returns jsonb language plpgsql as $$
declare t wallet_tx;
begin
  select * into t from wallet_tx where id = p->>'tx_id' for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if t.status not in ('Pending', 'Processing') then return jsonb_build_object('ok', true, 'replay', true, 'tx', wallet_tx_json(t)); end if;
  if t.wallet_debited then perform wallet_apply(t.company_id, t.id, t.currency, t.amount, 'refund'); end if;
  update wallet_tx set status = 'Failed', fail_reason = left(coalesce(p->>'reason', 'Failed'), 300),
                       settled_at = now(), settled_by = p->>'by'
   where id = t.id returning * into t;
  return jsonb_build_object('ok', true, 'tx', wallet_tx_json(t));
end $$;

-- Safaricom STK callback. This is the ONLY way an M-Pesa deposit gets credited.
create or replace function wallet_settle_push(p jsonb) returns jsonb language plpgsql as $$
declare t wallet_tx; paid numeric := nullif(p->>'amount', '')::numeric;
begin
  select * into t from wallet_tx where provider->>'checkout_id' = p->>'checkout_id' and rail = 'MPESA_PUSH' for update;
  if not found then
    perform wallet_log(null, null, 'push_unknown_checkout', p);
    return jsonb_build_object('error', 'unknown_checkout');
  end if;
  if t.status <> 'Pending' then return jsonb_build_object('ok', true, 'replay', true, 'tx', wallet_tx_json(t)); end if;

  if coalesce((p->>'success')::boolean, false) then
    if paid is distinct from t.amount or t.currency <> 'KES' then
      update wallet_tx set status = 'Failed', settled_at = now(),
             fail_reason = 'Amount mismatch (paid ' || coalesce(paid::text, '?') || ', expected ' || t.amount || '). Contact support.'
       where id = t.id returning * into t;
      perform wallet_log(t.company_id, null, 'push_amount_mismatch', p);
      return jsonb_build_object('ok', true, 'tx', wallet_tx_json(t));
    end if;
    perform wallet_apply(t.company_id, t.id, t.currency, t.amount, 'mpesa_deposit');
    update wallet_tx set status = 'Completed', mpesa_receipt = left(p->>'receipt', 60), settled_at = now()
     where id = t.id returning * into t;
  else
    update wallet_tx set status = 'Failed', settled_at = now(), fail_reason = left(coalesce(p->>'reason', 'Not completed'), 300)
     where id = t.id returning * into t;
  end if;
  return jsonb_build_object('ok', true, 'tx', wallet_tx_json(t));
end $$;

-- Safaricom B2C result callback: confirms the payout, or refunds the wallet
create or replace function wallet_settle_b2c(p jsonb) returns jsonb language plpgsql as $$
declare t wallet_tx;
begin
  select * into t from wallet_tx where provider->>'originator_id' = p->>'originator_id' and rail = 'MPESA_B2C' for update;
  if not found then
    perform wallet_log(null, null, 'b2c_unknown_originator', p);
    return jsonb_build_object('error', 'unknown_originator');
  end if;
  if t.status <> 'Processing' then return jsonb_build_object('ok', true, 'replay', true, 'tx', wallet_tx_json(t)); end if;
  if coalesce((p->>'success')::boolean, false) then
    update wallet_tx set status = 'Completed', mpesa_receipt = left(p->>'receipt', 60), settled_at = now()
     where id = t.id returning * into t;
    return jsonb_build_object('ok', true, 'tx', wallet_tx_json(t));
  end if;
  return wallet_tx_fail(jsonb_build_object('tx_id', t.id, 'reason', coalesce(p->>'reason', 'Payout failed'), 'by', 'safaricom'));
end $$;

create or replace function wallet_pending_pushes(p jsonb) returns jsonb language plpgsql as $$
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'checkout_id', provider->>'checkout_id', 'amount', amount))
                     from wallet_tx
                    where company_id = p->>'company_id' and rail = 'MPESA_PUSH' and status = 'Pending'
                      and provider ? 'checkout_id' and created_at < now() - interval '40 seconds'), '[]'::jsonb);
end $$;

create or replace function wallet_convert(p jsonb) returns jsonb language plpgsql as $$
declare c text := p->>'company_id'; f text := p->>'from'; g text := p->>'to'; amt numeric := round((p->>'amount')::numeric, 2);
        rf numeric; rt numeric; got numeric; id text; t wallet_tx;
begin
  if not wallet_is_admin(p->>'role') then return jsonb_build_object('error', 'forbidden'); end if;
  if f not in ('USD','EUR','KES') or g not in ('USD','EUR','KES') or f = g or amt is null or amt <= 0 or amt > 10000000 then
    return jsonb_build_object('error', 'bad_request');
  end if;
  if p->>'idem_key' is not null then
    select * into t from wallet_tx where company_id = c and idem_key = p->>'idem_key';
    if found then return jsonb_build_object('ok', true, 'replay', true, 'tx', wallet_tx_json(t)); end if;
  end if;
  rf := wallet_rate_of(f); rt := wallet_rate_of(g);
  if rf is null or rt is null then return jsonb_build_object('error', 'rates_stale'); end if;
  got := round(amt / rf * rt, 2);
  if got <= 0 then return jsonb_build_object('error', 'bad_amount'); end if;
  id := wallet_new_id();
  begin
    perform wallet_apply(c, id, f, -amt, 'convert_out');
  exception when check_violation then
    return jsonb_build_object('error', 'insufficient_funds');
  end;
  perform wallet_apply(c, id, g, got, 'convert_in');
  insert into wallet_tx(id, company_id, type, subtype, status, counterparty, amount, currency, converted_amount, converted_currency,
                        usd_equivalent, funding_source, wallet_debited, rail, note, created_by, idem_key, settled_at)
  values (id, c, 'CONVERTED', 'FX_SWAP', 'Completed', f || ' → ' || g || ' Wallet', amt, f, got, g, round(amt / rf, 2),
          f || ' Wallet Balance', true, 'INTERNAL', 'Converted ' || amt || ' ' || f || ' to ' || got || ' ' || g,
          lower(p->>'email'), p->>'idem_key', now())
  returning * into t;
  return jsonb_build_object('ok', true, 'tx', wallet_tx_json(t));
end $$;

-- a payment request is only a Pending record; it credits nothing until a second admin confirms receipt
create or replace function wallet_request_create(p jsonb) returns jsonb language plpgsql as $$
declare c text := p->>'company_id'; ccy text := p->>'currency'; amt numeric := round((p->>'amount')::numeric, 2);
        rate numeric; t wallet_tx;
begin
  if not wallet_is_admin(p->>'role') then return jsonb_build_object('error', 'forbidden'); end if;
  if ccy not in ('USD','EUR','KES') or amt is null or amt <= 0 or amt > 10000000 then return jsonb_build_object('error', 'bad_amount'); end if;
  if p->>'idem_key' is not null then
    select * into t from wallet_tx where company_id = c and idem_key = p->>'idem_key';
    if found then return jsonb_build_object('ok', true, 'replay', true, 'tx', wallet_tx_json(t)); end if;
  end if;
  rate := wallet_rate_of(ccy);
  if rate is null then return jsonb_build_object('error', 'rates_stale'); end if;
  insert into wallet_tx(id, company_id, type, subtype, status, counterparty, amount, currency, usd_equivalent, funding_source,
                        wallet_debited, rail, note, created_by, idem_key)
  values (wallet_new_id(), c, 'RECEIVED', 'REQUEST', 'Pending', left(coalesce(p->>'counterparty', 'Request'), 200), amt, ccy,
          round(amt / rate, 2), 'Payment request', false, 'MANUAL', left(p->>'note', 500), lower(p->>'email'), p->>'idem_key')
  returning * into t;
  return jsonb_build_object('ok', true, 'tx', wallet_tx_json(t));
end $$;

-- Manual rails (bank, card, requests). Four-eyes rule: whatever would ADD money to the wallet
-- (crediting a deposit, or refunding a failed payout) must be confirmed by a different admin than the creator.
create or replace function wallet_manual_resolve(p jsonb) returns jsonb language plpgsql as $$
declare t wallet_tx; me text := lower(p->>'email'); outcome text := p->>'outcome'; incoming boolean;
begin
  if not wallet_is_admin(p->>'role') then return jsonb_build_object('error', 'forbidden'); end if;
  if outcome not in ('paid', 'failed') then return jsonb_build_object('error', 'bad_request'); end if;
  select * into t from wallet_tx where id = p->>'tx_id' and company_id = p->>'company_id' for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if t.rail <> 'MANUAL' then return jsonb_build_object('error', 'not_manual'); end if;
  if t.status not in ('Pending', 'Processing') then return jsonb_build_object('ok', true, 'replay', true, 'tx', wallet_tx_json(t)); end if;
  incoming := t.type in ('DEPOSIT', 'RECEIVED');

  if (incoming and outcome = 'paid') or (not incoming and outcome = 'failed' and t.wallet_debited) then
    if me = t.created_by then
      perform wallet_log(t.company_id, me, 'self_confirm_blocked', jsonb_build_object('tx', t.id, 'outcome', outcome));
      return jsonb_build_object('error', 'second_approver_required');
    end if;
  end if;

  if outcome = 'paid' then
    if incoming then perform wallet_apply(t.company_id, t.id, t.currency, t.amount, 'manual_deposit'); end if;
    update wallet_tx set status = 'Completed', settled_at = now(), settled_by = me where id = t.id returning * into t;
  else
    if not incoming and t.wallet_debited then perform wallet_apply(t.company_id, t.id, t.currency, t.amount, 'refund'); end if;
    update wallet_tx set status = 'Failed', settled_at = now(), settled_by = me,
           fail_reason = case when incoming then 'Marked as not received' else 'Marked as failed' end
     where id = t.id returning * into t;
  end if;
  perform wallet_log(t.company_id, me, 'manual_' || outcome, jsonb_build_object('tx', t.id));
  return jsonb_build_object('ok', true, 'tx', wallet_tx_json(t));
end $$;

-- lets the Edge Function write an audit line (a login, or a B2C timeout that needs a human look)
create or replace function wallet_event(p jsonb) returns jsonb language plpgsql as $$
begin
  perform wallet_log(p->>'company_id', p->>'email', left(coalesce(p->>'kind', 'event'), 60), p->'detail');
  return jsonb_build_object('ok', true);
end $$;

create or replace function wallet_pin_set(p jsonb) returns jsonb language plpgsql as $$
declare c text := p->>'company_id'; s wallet_settings; err jsonb;
begin
  if not wallet_is_admin(p->>'role') then return jsonb_build_object('error', 'forbidden'); end if;
  insert into wallet_settings(company_id) values (c) on conflict do nothing;
  select * into s from wallet_settings where company_id = c;
  if s.pin_hmac is not null then
    err := wallet_pin_check(c, p->>'old_pin_hmac', null);
    if err is not null then return err; end if;
  end if;
  update wallet_settings set pin_hmac = p->>'new_pin_hmac', pin_fails = 0, pin_locked_until = null where company_id = c;
  perform wallet_log(c, p->>'email', 'pin_changed', null);
  return jsonb_build_object('ok', true);
end $$;

-- Reconciliation: every balance must equal the sum of its ledger lines. Returns problems only.
create or replace function wallet_integrity() returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('company_id', b.company_id, 'currency', b.currency,
                                               'balance', b.amount, 'ledger', coalesce(l.s, 0))), '[]'::jsonb)
    from wallet_balances b
    left join (select company_id, currency, sum(delta) s from wallet_ledger group by 1, 2) l
           on l.company_id = b.company_id and l.currency = b.currency
   where b.amount <> coalesce(l.s, 0)
$$;

-- ------------------------------------------------------------------------------------
-- Only the Edge Function (service_role) may run these. The public keys cannot.
-- ------------------------------------------------------------------------------------
do $$
declare f record;
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname like 'wallet\_%'
    loop
      execute format('revoke all on function %s from public, anon, authenticated', f.sig);
      execute format('grant execute on function %s to service_role', f.sig);
    end loop;
    grant all on wallet_sessions, wallet_login_attempts, wallet_balances, wallet_tx, wallet_ledger,
                 wallet_settings, wallet_rates, wallet_events to service_role;
    grant usage, select on all sequences in schema public to service_role;
  end if;
end $$;
