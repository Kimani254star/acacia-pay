const {PGlite}=require('@electric-sql/pglite');const fs=require('fs');
(async()=>{
  const db=new PGlite();
  await db.exec(`create table app_accounts(login_id text, username text, company_id text, data jsonb);`);
  await db.exec(fs.readFileSync('../supabase/migrations/20261214000000_wallet_schema.sql','utf8'));
  console.log('schema loaded OK');
  const q=async(fn,p)=>(await db.query(`select ${fn}($1::jsonb) r`,[JSON.stringify(p)])).rows[0].r;
  let ok=true;const check=(n,c,extra)=>{console.log((c?'PASS':'FAIL')+'  '+n+(c?'':'  '+JSON.stringify(extra)));if(!c)ok=false};
  const admin={company_id:'ACC-1',email:'a@x.com',role:'Administrator'}, admin2={company_id:'ACC-1',email:'b@x.com',role:'Administrator'}, viewer={company_id:'ACC-1',email:'v@x.com',role:'user'};
  const bal=async()=>(await q('wallet_state',{company_id:'ACC-1'})).balances;
  const other=async()=>(await q('wallet_state',{company_id:'ACC-2'})).balances;

  // rates stale -> blocked
  let r=await q('wallet_deposit_begin',{...admin,currency:'KES',amount:100,rail:'MANUAL',label:'Bank'});
  check('stale rates block money moves', r.error==='rates_stale',r);
  await q('wallet_rates_set',{EUR:0.9,KES:130});
  check('out-of-range rates rejected', (await q('wallet_rates_set',{EUR:9,KES:130})).error==='rates_out_of_range');

  // deposits: Pending, no credit
  r=await q('wallet_deposit_begin',{...admin,currency:'KES',amount:13000,rail:'MANUAL',label:'Equity Bank'});
  check('manual deposit is Pending with no credit', r.tx.status==='Pending' && (await bal()).KES==0, r);
  const dep=r.tx.id;
  check('viewer cannot deposit', (await q('wallet_deposit_begin',{...viewer,currency:'KES',amount:5,rail:'MANUAL'})).error==='forbidden');
  check('same admin cannot self-confirm a credit', (await q('wallet_manual_resolve',{...admin,tx_id:dep,outcome:'paid'})).error==='second_approver_required');
  check('balance still zero', (await bal()).KES==0);
  check('other company cannot touch it', (await q('wallet_manual_resolve',{...admin2,company_id:'ACC-2',tx_id:dep,outcome:'paid'})).error==='not_found');
  r=await q('wallet_manual_resolve',{...admin2,tx_id:dep,outcome:'paid'});
  check('second admin confirms -> credited', r.tx.status==='Completed' && (await bal()).KES==13000, r);
  r=await q('wallet_manual_resolve',{...admin2,tx_id:dep,outcome:'paid'});
  check('confirming twice does not double credit', r.replay && (await bal()).KES==13000);

  // idempotency
  const a1=await q('wallet_deposit_begin',{...admin,currency:'USD',amount:50,rail:'MANUAL',idem_key:'k1'});
  const a2=await q('wallet_deposit_begin',{...admin,currency:'USD',amount:50,rail:'MANUAL',idem_key:'k1'});
  check('idempotency key returns same tx', a2.replay && a2.tx.id===a1.tx.id);

  // M-Pesa push
  r=await q('wallet_deposit_begin',{...admin,currency:'USD',amount:10,rail:'MPESA_PUSH'});
  check('M-Pesa deposit must be KES', r.error==='mpesa_kes_whole_only');
  r=await q('wallet_deposit_begin',{...admin,currency:'KES',amount:500,rail:'MPESA_PUSH',label:'M-Pesa 254712345678',payout_method:'MPESA',payout_details:{phone:'254712345678'}});
  const push=r.tx.id;await q('wallet_tx_set_provider',{tx_id:push,provider:{checkout_id:'ws_CO_1',phone:'254712345678'}});
  r=await q('wallet_settle_push',{checkout_id:'ws_CO_1',success:true,amount:499,receipt:'R1'});
  check('amount mismatch is NOT credited', r.tx.status==='Failed' && (await bal()).KES==13000, r);
  r=await q('wallet_deposit_begin',{...admin,currency:'KES',amount:500,rail:'MPESA_PUSH'});
  await q('wallet_tx_set_provider',{tx_id:r.tx.id,provider:{checkout_id:'ws_CO_2'}});
  check('unknown checkout ignored', (await q('wallet_settle_push',{checkout_id:'nope',success:true,amount:500})).error==='unknown_checkout');
  r=await q('wallet_settle_push',{checkout_id:'ws_CO_2',success:true,amount:500,receipt:'RCP2'});
  check('callback credits exactly once', r.tx.status==='Completed' && r.tx.mpesaReceipt==='RCP2' && (await bal()).KES==13500, r);
  await q('wallet_settle_push',{checkout_id:'ws_CO_2',success:true,amount:500,receipt:'RCP2'});
  check('replayed callback does not double credit', (await bal()).KES==13500);

  // payouts
  r=await q('wallet_payout_begin',{...admin,type:'SENT',rail:'MPESA_B2C',currency:'KES',amount:2000.5,counterparty:'Amina'});
  check('M-Pesa payout whole shillings only', r.error==='mpesa_kes_whole_only');
  r=await q('wallet_payout_begin',{...admin,type:'SENT',rail:'MPESA_B2C',currency:'KES',amount:99999,counterparty:'Amina'});
  check('cannot overdraw', r.error==='insufficient_funds' && (await bal()).KES==13500, r);
  r=await q('wallet_payout_begin',{...admin,type:'SENT',rail:'MPESA_B2C',currency:'KES',amount:1000,counterparty:'Amina',payout_method:'MPESA',payout_details:{phone:'254722000111'}});
  check('payout below PIN threshold debits at once', r.tx.status==='Processing' && (await bal()).KES==12500, r);
  const po=r.tx.id;await q('wallet_tx_set_provider',{tx_id:po,provider:{originator_id:'OC-1'}});
  r=await q('wallet_settle_b2c',{originator_id:'OC-1',success:false,reason:'Declined'});
  check('failed payout refunded', r.tx.status==='Failed' && (await bal()).KES==13500, r);
  await q('wallet_settle_b2c',{originator_id:'OC-1',success:false});
  check('no double refund on replay', (await bal()).KES==13500);
  r=await q('wallet_payout_begin',{...admin,type:'SENT',rail:'MPESA_B2C',currency:'KES',amount:1000,counterparty:'Amina'});
  await q('wallet_tx_set_provider',{tx_id:r.tx.id,provider:{originator_id:'OC-2'}});
  r=await q('wallet_settle_b2c',{originator_id:'OC-2',success:true,receipt:'B2CR'});
  check('successful payout completes, stays debited', r.tx.status==='Completed' && (await bal()).KES==12500);
  await q('wallet_settle_b2c',{originator_id:'OC-2',success:false});
  check('late failure cannot reverse a completed payout', (await bal()).KES==12500);

  // PIN: 100 USD = 13000 KES
  const d0=await q('wallet_deposit_begin',{...admin,currency:'KES',amount:100000,rail:'MANUAL'});await q('wallet_manual_resolve',{...admin2,tx_id:d0.tx.id,outcome:'paid'});
  const kb=(await bal()).KES;
  r=await q('wallet_payout_begin',{...admin,type:'SENT',rail:'MANUAL',currency:'KES',amount:20000,counterparty:'Bob'});
  check('big send needs a PIN set up first', r.error==='pin_setup_required' && (await bal()).KES===kb, r);
  r=await q('wallet_payout_begin',{...admin,type:'SENT',rail:'MANUAL',currency:'KES',amount:14000,counterparty:'Bob',new_pin_hmac:'H1'});
  check('first big send creates the PIN and goes through', r.tx && r.tx.status==='Processing' && (await bal()).KES===kb-14000, r);
  check('PIN stored', (await q('wallet_state',{company_id:'ACC-1'})).pinSet===true);
  const big=r.tx;
  r=await q('wallet_payout_begin',{...admin,type:'SENT',rail:'MANUAL',currency:'KES',amount:14000,counterparty:'Bob'});
  check('missing PIN rejected', r.error==='pin_required', r);
  // top up so we can test PIN failures
  for(let i=1;i<=4;i++){r=await q('wallet_payout_begin',{...admin,type:'SENT',rail:'MANUAL',currency:'KES',amount:14000,counterparty:'Bob',pin_hmac:'WRONG'});check('wrong PIN #'+i+' rejected, '+(5-i)+' left',r.error==='bad_pin'&&r.remaining===5-i,r)}
  r=await q('wallet_payout_begin',{...admin,type:'SENT',rail:'MANUAL',currency:'KES',amount:14000,counterparty:'Bob',pin_hmac:'WRONG'});
  check('5th wrong PIN locks', r.error==='pin_locked', r);
  r=await q('wallet_payout_begin',{...admin,type:'SENT',rail:'MANUAL',currency:'KES',amount:14000,counterparty:'Bob',pin_hmac:'H1'});
  check('even the right PIN is refused while locked', r.error==='pin_locked', r);
  await db.query("update wallet_settings set pin_locked_until = now() - interval '1 minute' where company_id='ACC-1'");
  const before=(await bal()).KES;
  r=await q('wallet_payout_begin',{...admin,type:'SENT',rail:'MANUAL',currency:'KES',amount:14000,counterparty:'Bob',pin_hmac:'H1'});
  check('right PIN works after lock expires', r.tx && (await bal()).KES===before-14000, r);

  // daily limit (5000 USD = 650000 KES)
  r=await q('wallet_payout_begin',{...admin,type:'WITHDRAW',rail:'MANUAL',currency:'USD',amount:1,counterparty:'x'});
  check('insufficient USD', r.error==='insufficient_funds');
  await db.query("update wallet_settings set daily_out_limit_usd = 100 where company_id='ACC-1'");
  r=await q('wallet_payout_begin',{...admin,type:'SENT',rail:'MANUAL',currency:'KES',amount:1000,counterparty:'x'});
  check('daily outflow limit enforced', r.error==='daily_limit', r);
  await db.query("update wallet_settings set daily_out_limit_usd = 5000 where company_id='ACC-1'");

  // manual outgoing: refund needs 2nd admin
  r=await q('wallet_payout_begin',{...admin,type:'SENT',rail:'MANUAL',currency:'KES',amount:1000,counterparty:'Carl'});
  const mo=r.tx.id, b0=(await bal()).KES;
  check('self-refund blocked', (await q('wallet_manual_resolve',{...admin,tx_id:mo,outcome:'failed'})).error==='second_approver_required' && (await bal()).KES===b0);
  check('creator may mark own payout paid', (await q('wallet_manual_resolve',{...admin,tx_id:mo,outcome:'paid'})).tx.status==='Completed' && (await bal()).KES===b0);
  r=await q('wallet_payout_begin',{...admin,type:'SENT',rail:'MANUAL',currency:'KES',amount:1000,counterparty:'Dan'});
  r=await q('wallet_manual_resolve',{...admin2,tx_id:r.tx.id,outcome:'failed'});
  check('second admin refund restores balance once', r.tx.status==='Failed' && (await bal()).KES===b0);

  // convert with server rates
  const k=(await bal()).KES;
  r=await q('wallet_convert',{...admin,from:'KES',to:'USD',amount:13000});
  check('convert uses server rate (13000 KES = 100 USD)', r.tx.convertedAmount===100 && (await bal()).USD>=100 && (await bal()).KES===k-13000, r);
  check('convert cannot overdraw', (await q('wallet_convert',{...admin,from:'EUR',to:'USD',amount:5})).error==='insufficient_funds');

  // request
  r=await q('wallet_request_create',{...admin,currency:'USD',amount:25,counterparty:'Client Ltd'});
  check('request credits nothing', r.tx.status==='Pending' && r.tx.rail==='MANUAL');

  // isolation + integrity
  {const o=await other();check('other company balances untouched', o.USD===0&&o.EUR===0&&o.KES===0, o);}
  const integ=(await db.query('select wallet_integrity() r')).rows[0].r;
  check('integrity report is empty', integ.length===0, integ);
  let blocked=false;try{await db.query("update wallet_ledger set delta=999 where id=1")}catch(e){blocked=/append-only/.test(e.message)}
  check('ledger cannot be edited', blocked);
  blocked=false;try{await db.query("delete from wallet_ledger")}catch(e){blocked=/append-only/.test(e.message)}
  check('ledger cannot be deleted', blocked);
  blocked=false;try{await db.query("update wallet_balances set amount=-5 where company_id='ACC-1' and currency='USD'")}catch(e){blocked=true}
  check('negative balance rejected by the database', blocked);

  // sessions + login support
  await q('wallet_session_create',{token_hash:'abc',company_id:'ACC-1',email:'A@x.com',name:'A',role:'Administrator'});
  check('session valid', (await q('wallet_session_get',{token_hash:'abc'})).company_id==='ACC-1');
  check('unknown token rejected', (await q('wallet_session_get',{token_hash:'zzz'})).error==='unauthorized');
  await db.query("update wallet_sessions set last_seen = now() - interval '8 days'");
  check('idle session (8 days) rejected', (await q('wallet_session_get',{token_hash:'abc'})).error==='unauthorized');
  await db.query("insert into app_accounts values ('a@x.com','a','ACC-1','{\"companyName\":\"Acme\",\"passwordHash\":\"h\",\"passwordSalt\":\"s\",\"role\":\"admin\"}')");
  const cand=await q('wallet_login_candidates',{email:'A@X.com',company:'acme'});
  check('login candidates found by email + company name', cand.candidates.length===1 && cand.candidates[0].company_id==='ACC-1');
  check('wrong company name -> none', (await q('wallet_login_candidates',{email:'a@x.com',company:'other'})).candidates.length===0);
  for(let i=0;i<6;i++) await q('wallet_login_fail',{key:'em:a@x.com'});
  check('login throttle locks after 6 failures', (await q('wallet_login_check',{key:'em:a@x.com',limit:6})).locked===true);
  await q('wallet_login_clear',{key:'em:a@x.com'});
  check('throttle cleared on success', (await q('wallet_login_check',{key:'em:a@x.com',limit:6})).locked===false);
  check('gate passes when status tables absent', (await q('wallet_company_gate',{company_id:'ACC-1',email:'a@x.com'})).blocked===null);
  console.log(ok?'\nALL SQL TESTS PASSED':'\nSOME SQL TESTS FAILED');process.exit(ok?0:1);
})().catch(e=>{console.error('ERROR',e.message);process.exit(2)});
