/* M-Pesa (Daraja) top-ups. The wallet is credited only after Safaricom reports success. Keys live in the Supabase function. */
(function(){
const API='https://xglsampckermarjpczdf.supabase.co/functions/v1/mpesa';
const PAY_API='https://xglsampckermarjpczdf.supabase.co/functions/v1/mpesa-pay';
let ph='',amt='',busy=false;
async function call(body){const r=await fetch(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.assign({company:U().companyId},body))});
  const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||j.message||'M-Pesa service not available ('+r.status+')');return j}
/* Daraja payouts: B2C to a phone number, B2B to a Paybill (tax goes to KRA 572572 with the tax receipt number as account). The result comes back from Safaricom to the mpesa-pay function. */
async function call2(body){const r=await fetch(PAY_API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.assign({company:U().companyId},body))});
  const j=await r.json().catch(()=>({}));if(!r.ok||j.ok===false)throw new Error(j.error||j.message||'M-Pesa payment service not available ('+r.status+')');return j}
window.mpPay=async function(t){const kes=Math.round(+t.payAmount||0),isP=t.method==='Paybill';
  if(t.payCurrency!=='KES'||kes<1)throw new Error('M-Pesa pays whole Kenya shillings only.');
  const j=await call2(isP?{action:'b2b',ref:t.id,amount:kes,paybill:t.pd.Paybill,account:t.pd.Account||t.ref,remarks:(t.name+' '+(t.ref||'')).slice(0,100)}
    :{action:'b2c',ref:t.id,amount:kes,phone:t.pd.Phone,remarks:(t.name+' '+(t.ref||'')).slice(0,100)});
  t.daraja=1;t.conv=j.conv||'';save()};
window.mpKeep=()=>{ph=$('mpPh').value;amt=$('mpAmt').value};
window.mpTop=async function(btn){mpKeep();const phone=phone254(ph),a=num(amt);
  if(!/^254[17]\d{8}$/.test(phone))return alert('Enter a Safaricom number, e.g. 0712345678.');
  if(!(a>=1)||a!==Math.floor(a))return alert('Enter whole shillings, 1 or more.');
  const w=conv(a,'KES');if(w==null)return alert('No exchange rate for KES yet. Check your connection.');
  btn.disabled=true;btn.textContent='Sending prompt…';
  try{const id=uid('ACP-'),j=await call({action:'push',phone,amount:a,ref:id});
    S.txns.push({id,type:'topup',status:'pending',amount:w,srcAmt:a,srcCur:'KES',rate:rateTo('KES'),fee:0,bank:'M-Pesa '+phone,date:Date.now(),checkout:j.checkout});
    save();ph=amt='';go('topup');alert('Check your phone and enter your M-Pesa PIN.')}
  catch(e){alert(e.message);btn.disabled=false;btn.textContent='Send M-Pesa prompt'}};
async function check(){if(busy||!U()||!S||!navigator.onLine)return;busy=true;
  try{for(const x of S.txns.filter(t=>t.daraja&&t.status==='processing')){
    const j=await call2({action:'status',ref:x.id});if(j.state==='pending')continue;
    const t=S.txns.find(y=>y.id===x.id);if(!t||t.status!=='processing')continue;
    t.status=j.state==='paid'?'completed':'failed';if(j.receipt)t.mpesaReceipt=j.receipt;save();if(!typing())go(page);
    if(j.state!=='paid')alert('M-Pesa payment to '+t.name+' failed: '+(j.message||'not completed')+'. The money is back in your wallet.')}}catch(e){console.warn('M-Pesa pay check:',e.message)}
  try{for(const x of S.txns.filter(t=>t.checkout&&t.status==='pending')){
    const j=await call({action:'status',checkout:x.checkout});if(j.state==='pending')continue;
    const t=S.txns.find(y=>y.id===x.id);if(!t||t.status!=='pending')continue;
    t.status=j.state==='paid'?'completed':'failed';save();if(!typing())go(page);
    if(j.state!=='paid')alert('M-Pesa top-up not completed: '+(j.message||'cancelled'))}}
  catch(e){console.warn('M-Pesa check:',e.message)}finally{busy=false}}
setInterval(check,8000);
const view=VIEWS.topup;
VIEWS.topup=function(){return `<div class="note"><b>Top up by M-Pesa</b><label>Safaricom number<input id="mpPh" inputmode="tel" value="${esc(ph)}" oninput="mpKeep()"></label><label>Amount (KES)<input id="mpAmt" inputmode="numeric" value="${esc(amt)}" oninput="mpKeep()"></label><button class="btn g" onclick="mpTop(this)">Send M-Pesa prompt</button></div>`+view.apply(this,arguments)};
const manual=window.confirmTop;
window.confirmTop=id=>{const t=S.txns.find(x=>x.id===id);if(t&&t.checkout)return alert('M-Pesa top-ups confirm themselves.');manual(id)};
})();
