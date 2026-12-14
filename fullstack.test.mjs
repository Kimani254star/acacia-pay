import {JSDOM} from 'jsdom';
import fs from 'fs';
import nodeCrypto from 'crypto';
import {PGlite} from '@electric-sql/pglite';
import {createHandler} from '../supabase/functions/wallet-api/handler.ts';

const base='../';
let html=fs.readFileSync(base+'index.html','utf8').replace(/<script src="https:[^>]*><\/script>/g,'').replace(/<link[^>]*href="https:[^>]*>/g,'').replace('<script>\n        tailwind.config','<script>\n        window.tailwind={};tailwind.config');
html=html.replace('<script src="acacia-cloud.js"></script>','<script>'+fs.readFileSync(base+'acacia-cloud.js','utf8')+'</script>');

// ---- real database + real server code
const db=new PGlite();
await db.exec(`create table app_accounts(login_id text, username text, company_id text, data jsonb);`);
await db.exec(fs.readFileSync('../supabase/migrations/20261214000000_wallet_schema.sql','utf8'));
const sha=s=>nodeCrypto.createHash('sha256').update(s).digest('hex');
for (const [email,role,pw,name] of [['a@acme.com','admin','pw-A-123','Amy Admin'],['b@acme.com','admin','pw-B-123','Ben Admin']]) {
  await db.query('insert into app_accounts values ($1,$2,$3,$4::jsonb)',[email,name,'ACC-1',JSON.stringify({companyName:'Acme Ltd',fullName:name,role,passwordSalt:'s',passwordHash:sha('s:'+pw)})]);
}
const env={WALLET_PEPPER:'pep',WALLET_CB_SECRET:'cbs',SUPABASE_URL:'https://xglsampckermarjpczdf.supabase.co',MPESA_CONSUMER_KEY:'k',MPESA_CONSUMER_SECRET:'s',MPESA_SHORTCODE:'174379',MPESA_PASSKEY:'p',MPESA_INITIATOR_NAME:'i',MPESA_SECURITY_CREDENTIAL:'c'};
const M={b2c:'ok'}; const darajaCalls=[];
const external=async(input,init)=>{
  const url=String(input),body=init?.body?JSON.parse(init.body):null;const J=(o,s=200)=>new Response(JSON.stringify(o),{status:s});
  if(url.includes('open.er-api.com')) return J({result:'success',rates:{EUR:0.9,KES:130}});
  if(url.includes('oauth/v1/generate')) return J({access_token:'t',expires_in:'3599'});
  darajaCalls.push({url,body});
  if(url.includes('stkpushquery')) return J({errorCode:'500.001.1001'},500);
  if(url.includes('stkpush')) return J({MerchantRequestID:'m',CheckoutRequestID:'ws_CO_'+body.AccountReference,ResponseCode:'0'});
  if(url.includes('b2c')) return M.b2c==='ok'?J({ResponseCode:'0',OriginatorConversationID:body.OriginatorConversationID}):J({errorMessage:'Invalid initiator'},400);
  return J({},404);
};
const rpc=async(fn,p)=>(await db.query(`select ${fn}($1::jsonb) r`,[JSON.stringify(p)])).rows[0].r;
const handler=createHandler({rpc,fetch:external,env:k=>env[k]});
const serverCalls=[];
const browserFetch=async(url,opt={})=>{
  const u=String(url);
  if(u.includes('/functions/v1/wallet-api')){ serverCalls.push(JSON.parse(opt.body||'{}')); return handler(new Request(u,{method:opt.method||'POST',headers:opt.headers,body:opt.body})); }
  return new Response('{}',{status:404});
};

const wait=ms=>new Promise(r=>setTimeout(r,ms));
let ok=true;const check=(n,c,x)=>{console.log((c?'PASS':'FAIL')+'  '+n+(c?'':'  '+JSON.stringify(x)));if(!c)ok=false};

async function openApp(){
  const w=new JSDOM(html,{runScripts:'dangerously',url:'https://wallet.test/',pretendToBeVisual:true,beforeParse(w){w.fetch=browserFetch;Object.defineProperty(w,'crypto',{value:nodeCrypto.webcrypto});w.TextEncoder=TextEncoder;w.alert=()=>{};}}).window;
  w.addEventListener('error',e=>{ if(!/tailwind/.test(e.message)) console.log('PAGE ERR',e.message);});
  await wait(500);return w;
}
const vis=(w,id)=>!w.document.getElementById(id).classList.contains('hidden');
async function login(w,email,pw){
  const d=w.document;d.getElementById('siEmail').value=email;d.getElementById('siCompany').value='Acme Ltd';d.getElementById('siPass').value=pw;
  d.getElementById('siForm').dispatchEvent(new w.Event('submit',{cancelable:true,bubbles:true}));await wait(900);
}
const E=(w,x)=>w.eval(x);
const sub=async(w,fn)=>{await w[fn]({preventDefault(){}});await wait(500)};
const dbBal=async()=>{const r=await db.query("select currency,amount::float a from wallet_balances where company_id='ACC-1'");return Object.fromEntries(r.rows.map(x=>[x.currency,x.a]))};

// ===== 1. login
let w=await openApp();
check('no token: login screen shown, app hidden behind it', vis(w,'authScreen')&&!vis(w,'bootLoader'));
await login(w,'a@acme.com','wrong');
check('wrong password -> error, still logged out', !w.document.getElementById('siErr').classList.contains('hidden')&&!w.localStorage.getItem('acx_wallet_token'));
await login(w,'a@acme.com','pw-A-123');
check('login ok: app shown, token stored, server state loaded', !vis(w,'authScreen')&&/^[a-f0-9]{64}$/.test(w.localStorage.getItem('acx_wallet_token'))&&E(w,'appState.balances.KES')===0);
check('no password or money kept in browser storage', !JSON.stringify({...w.localStorage}).includes('pw-A-123'));

// ===== 2. M-Pesa deposit through the real form
w.navigateTo('wallet');
const d=w.document;
d.getElementById('wfCurrency').value='KES';d.getElementById('wfPayoutMethod').value='MPESA';w.updatePayoutFields('wf');d.getElementById('wfMpesaPhone').value='0712345678';d.getElementById('wfAmount').value='13500';
await sub(w,'handleWalletFundsSubmit');
let tx=E(w,'appState.transactions[0]');
check('deposit appears as Pending, balance still 0 (server + browser)', tx&&tx.status==='Pending'&&E(w,'appState.balances.KES')===0&&(await dbBal()).KES===undefined);
check('STK push went to Safaricom with the right phone/amount', darajaCalls.some(c=>c.url.includes('stkpush/v1')&&c.body.PhoneNumber==='254712345678'&&c.body.Amount===13500));

// forged callback attempts
let r=await handler(new Request(`${env.SUPABASE_URL}/functions/v1/wallet-api/cb/guess/stk`,{method:'POST',body:JSON.stringify({Body:{stkCallback:{CheckoutRequestID:'ws_CO_'+tx.id,ResultCode:0,CallbackMetadata:{Item:[{Name:'Amount',Value:13500}]}}}})}));
check('callback with a guessed secret is rejected', r.status===404&&(await dbBal()).KES===undefined);
// genuine Safaricom callback
await handler(new Request(`${env.SUPABASE_URL}/functions/v1/wallet-api/cb/cbs/stk`,{method:'POST',body:JSON.stringify({Body:{stkCallback:{CheckoutRequestID:'ws_CO_'+tx.id,ResultCode:0,ResultDesc:'ok',CallbackMetadata:{Item:[{Name:'Amount',Value:13500},{Name:'MpesaReceiptNumber',Value:'RCP1'},{Name:'PhoneNumber',Value:254712345678}]}}}})}));
await w.refreshState(true);await wait(300);
check('after Safaricom confirms, browser shows KES 13,500 and receipt', E(w,'appState.balances.KES')===13500&&E(w,'appState.transactions[0].mpesaReceipt')==='RCP1'&&(await dbBal()).KES===13500);

// ===== 3. TAMPERING: edit balance in the browser, then try to spend it
E(w,'appState.balances.KES = 99999999; appState.balances.USD = 99999999;');
w.navigateTo('send-request');
d.getElementById('srRecipient').value='Thief';d.getElementById('srCurrency').value='KES';d.getElementById('srAmount').value='5000000';d.getElementById('srPayoutMethod').value='MPESA';w.updatePayoutFields('sr');d.getElementById('srMpesaPhone').value='0722000111';
const b2cBefore=darajaCalls.filter(c=>c.url.includes('b2c')).length;
await sub(w,'handleSendRequestSubmit');await wait(300);
check('spend attempt on a forged balance is refused by the server', (await dbBal()).KES===13500&&darajaCalls.filter(c=>c.url.includes('b2c')).length===b2cBefore);
await w.refreshState();
check('forged balance is overwritten by the real one on refresh', E(w,'appState.balances.KES')===13500&&E(w,'appState.balances.USD')===0);

// direct API abuse: no token, stolen-looking token, crafted bodies
const raw=(body,tok)=>handler(new Request(`${env.SUPABASE_URL}/functions/v1/wallet-api`,{method:'POST',headers:{'content-type':'application/json',...(tok?{authorization:'Bearer '+tok}:{})},body:JSON.stringify(body)}));
check('API without a token is refused', (await raw({action:'state'})).status===401);
check('API with a guessed token is refused', (await raw({action:'deposit',method:'MANUAL',currency:'USD',amount:1e6},'a'.repeat(64))).status===401);
const tok=w.localStorage.getItem('acx_wallet_token');
let rr=await raw({action:'resolve',tx_id:'AP-NOPE',outcome:'paid'},tok);
check('cannot confirm a transaction that does not exist', rr.status===400);
rr=await raw({action:'send',recipient:'x',currency:'KES',amount:-5,payout_method:'BANK',payout_details:{bankName:'KCB',accountNumber:'12345678'}},tok);
check('negative amount refused', rr.status===400);
rr=await raw({action:'convert',from:'KES',to:'USD',amount:100,rate:1e9,toAmount:1e9},tok);
const cj=await rr.json();
check('client-supplied rate/result ignored (100 KES -> 0.77 USD)', rr.status===200&&Math.abs(((await dbBal()).USD||0)-0.77)<0.001, await dbBal());

// ===== 4. M-Pesa payout from the UI, with PIN for a high-value one
d.getElementById('srAmount').value='5000';d.getElementById('srRecipient').value='Amina';
await sub(w,'handleSendRequestSubmit');
const b2c=darajaCalls.filter(c=>c.url.includes('b2c')).pop();
check('small payout: B2C sent, wallet debited, Processing', b2c&&b2c.body.Amount===5000&&b2c.body.PartyB==='254722000111'&&(await dbBal()).KES===8400&&E(w,'appState.transactions[0].status')==='Processing');
await handler(new Request(`${env.SUPABASE_URL}/functions/v1/wallet-api/cb/cbs/b2c-result`,{method:'POST',body:JSON.stringify({Result:{ResultCode:0,OriginatorConversationID:b2c.body.OriginatorConversationID,TransactionID:'B2CX'}})}));
await w.refreshState(true);
check('payout Completed after Safaricom result', E(w,'appState.transactions[0].status')==='Completed');

d.getElementById('srAmount').value='9000'; // > $100 at 130/USD = $69? make it larger via top-up first
// top up with a second admin so we can test the PIN path
d.getElementById('wfPayoutMethod'); w.navigateTo('wallet');
d.getElementById('wfCurrency').value='KES';d.getElementById('wfPayoutMethod').value='BANK';w.updatePayoutFields('wf');d.getElementById('wfBankName').value='Equity';d.getElementById('wfBankAccount').value='0123456789';d.getElementById('wfAmount').value='100000';
await sub(w,'handleWalletFundsSubmit');
const bankTx=E(w,'appState.transactions[0]');
check('bank deposit is Pending and not credited', bankTx.status==='Pending'&&(await dbBal()).KES===8400);
// same admin tries to confirm own deposit through the receipt button
await w.resolveManualTx(bankTx.id,'paid');await wait(400);
check('creator cannot confirm their own deposit', (await dbBal()).KES===8400&&E(w,'appState.transactions[0].status')==='Pending');
// second admin in another browser
const w2=await openApp();await login(w2,'b@acme.com','pw-B-123');
check('second admin sees the same wallet', E(w2,'appState.transactions.length')>=3&&E(w2,'appState.balances.KES')===8400);
await w2.resolveManualTx(bankTx.id,'paid');await wait(500);
check('second admin confirms -> credited', (await dbBal()).KES===108400);
await w.refreshState();
check('first admin browser updates', E(w,'appState.balances.KES')===108400);

// high-value send -> PIN modal, create PIN, then goes through
w.navigateTo('send-request');
d.getElementById('srRecipient').value='Amina';d.getElementById('srCurrency').value='KES';d.getElementById('srAmount').value='20000';d.getElementById('srPayoutMethod').value='MPESA';w.updatePayoutFields('sr');d.getElementById('srMpesaPhone').value='0722000111';
await sub(w,'handleSendRequestSubmit');
check('high-value send opens the PIN modal (nothing sent yet)', vis(w,'pinVerifyModal')&&(await dbBal()).KES===108400);
d.getElementById('pinVerifyInput').value='4821';
await sub(w,'handlePinVerifySubmit');await wait(300);
check('PIN created on the server, payout sent, modal closed', !vis(w,'pinVerifyModal')&&(await dbBal()).KES===88400&&E(w,'appState.pinSet')===true);
check('PIN is not stored in the browser or database in clear', !JSON.stringify({...w.localStorage}).includes('4821')&&!JSON.stringify((await db.query('select * from wallet_settings')).rows).includes('4821'));
d.getElementById('srAmount').value='20000';d.getElementById('srRecipient').value='Amina';
await sub(w,'handleSendRequestSubmit');
d.getElementById('pinVerifyInput').value='0000';await sub(w,'handlePinVerifySubmit');
check('wrong PIN: modal stays, error shows attempts left, nothing sent', vis(w,'pinVerifyModal')&&/tries left/.test(d.getElementById('pinVerifyError').textContent)&&(await dbBal()).KES===88400, d.getElementById('pinVerifyError').textContent);
d.getElementById('pinVerifyInput').value='4821';await sub(w,'handlePinVerifySubmit');await wait(300);
check('right PIN completes the payment', (await dbBal()).KES===68400&&!vis(w,'pinVerifyModal'));

// Safaricom rejects payout -> immediate refund
M.b2c='reject';
w.navigateTo('send-request');d.getElementById('srCurrency').value='KES';d.getElementById('srPayoutMethod').value='MPESA';w.updatePayoutFields('sr');d.getElementById('srMpesaPhone').value='0722000111';
d.getElementById('srAmount').value='1000';d.getElementById('srRecipient').value='Amina';
await sub(w,'handleSendRequestSubmit');
check('Safaricom rejection refunds immediately', (await dbBal()).KES===68400&&(await (async()=>{await wait(500);return E(w,'appState.transactions[0].status')})())==='Failed');
M.b2c='ok';

// ===== 5. convert, reports, reset
w.navigateTo('convert-fx');
d.getElementById('fxFromCcy').value='KES';d.getElementById('fxToCcy').value='USD';d.getElementById('fxFromAmount').value='13000';
await sub(w,'handleConvertFxSubmit');
check('convert applied with server rate (13,000 KES = $100)', Math.abs((await dbBal()).USD-100.77)<0.01&&E(w,'appState.transactions[0].convertedAmount')===100);
w.navigateTo('reports');
const rep=d.getElementById('reportsTableContainer').textContent;
check('Reports show server transactions incl. Failed/Processing/Completed', /Completed/.test(rep)&&/Failed/.test(rep));
const before=(await db.query('select count(*)::int c from wallet_tx')).rows[0].c;
E(w,"appState.contacts=['Amina']");w.saveState();await wait(1200);
const balBefore=E(w,'appState.balances.KES');
await w.refreshNow();await wait(400);
check('Refresh deletes nothing: transactions, balances and contacts all still there', (await db.query('select count(*)::int c from wallet_tx')).rows[0].c===before&&E(w,'appState.balances.KES')===balBefore&&E(w,'appState.contacts')[0]==='Amina'&&E(w,'appState.transactions.length')===before);
check('no reset code left in the page', typeof w.confirmResetAllData==='undefined'&&!w.document.getElementById('resetModal'));
{ // a stale/forged view is replaced by the server copy on Refresh
  E(w,'appState.balances.KES = 1; appState.transactions = []');await w.refreshNow();await wait(300);
  check('Refresh restores the real data after local tampering', E(w,'appState.balances.KES')===balBefore&&E(w,'appState.transactions.length')===before);
}

// ===== 6. prefs sync across devices, logout
await w2.refreshState();
check('contacts saved on the server and visible on the other device', E(w2,'appState.contacts')[0]==='Amina');
await w.signOut?.();
const integ=(await db.query('select wallet_integrity() r')).rows[0].r;
check('ledger reconciles with balances after the whole run', integ.length===0, integ);
check('no money fields were ever sent from the browser', !serverCalls.some(c=>'balances' in c||'balance' in c||'transactions' in c));
console.log(ok?'\nALL FULL-STACK TESTS PASSED':'\nSOME FAILED');process.exit(ok?0:1);
