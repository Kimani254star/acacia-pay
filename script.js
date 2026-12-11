/* Acacia Pay - wallet: top up from your bank, pay clients. Same Acacia login and Supabase project as Books/Inventory
   (data syncs per company through acacia-cloud.js). With a Server endpoint set in Settings, payments are sent to your
   backend (Pesapal / M-Pesa Daraja / bank); without one they wait as "processing" until marked paid. */
const $=id=>document.getElementById(id),SESSION_KEY='acacia_session';
AcaciaCloud.init({app:'pay',dataKey:c=>'acx_pay_local_'+c});
let S=null,page='dash';
const U=()=>{try{return JSON.parse(localStorage.getItem(SESSION_KEY)||'null')}catch{return null}};
const dkey=()=>'acx_pay_local_'+U().companyId;
const blank=()=>({clients:[],txns:[],set:{cur:'KES',curChosen:false,feePct:0,feeFlat:35,feeV:2,endpoint:'',acctName:U().companyName||'',bank:'Equity Bank',acctNo:'',branch:'',booksBank:''},books:{banks:[],exp:[],tax:[],at:0,base:'KES'},fx:{base:'',at:0,api:{},manual:{}}});
const save=()=>localStorage.setItem(dkey(),JSON.stringify(S));
function load(){try{S=JSON.parse(localStorage.getItem(dkey())||'null')}catch{S=null}if(!S){S=blank();save()}S.set=Object.assign(blank().set,S.set);if(S.set.feeV!==2){S.set.feePct=0;S.set.feeFlat=35;S.set.feeV=2}S.clients=S.clients||[];S.txns=S.txns||[];S.books=Object.assign({banks:[],exp:[],tax:[],at:0,base:'KES'},S.books);S.fx=Object.assign({base:'',at:0,api:{},manual:{}},S.fx);S.fx.manual=S.fx.manual||{}}
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const W=()=>(S&&S.set&&S.set.cur)||'KES';
const money=(n,c)=>(c||W())+' '+(+n||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
/* ---- currencies and exchange rates: wallet currency = Settings default; rates are picked online (open.er-api.com, same source as Books) ---- */
const COMMON=['KES','USD','EUR','GBP','UGX','TZS','RWF','ZAR','AED','INR','CNY','NGN'];
const cursInUse=()=>{const s=new Set(COMMON);s.add(W());(S.books.banks||[]).forEach(b=>b.currency&&s.add(b.currency));S.clients.forEach(c=>c.cur&&s.add(c.cur));[].concat(S.books.exp||[],S.books.tax||[]).forEach(x=>x.cur&&s.add(x.cur));if(S.books.base)s.add(S.books.base);return[...s]};
const rateTo=c=>{c=String(c||W()).toUpperCase();if(c===W())return 1;const m=+S.fx.manual[c];if(m>0)return m;const a=+S.fx.api[c];return S.fx.base===W()&&a>0?1/a:null};
const conv=(a,c)=>{const r=rateTo(c);return r==null?null:Math.round(a*r*100)/100};
const curSel=(id,cur,ex='')=>`<select id="${id}" ${ex}>${cursInUse().map(x=>`<option ${x===cur?'selected':''}>${x}</option>`).join('')}</select>`;
let fxBusy=false;
async function ensureRates(force){if(!S||fxBusy||!navigator.onLine)return;const w=W();if(!force&&S.fx.base===w&&Date.now()-S.fx.at<6*3600e3)return;fxBusy=true;
  try{const r=await fetch('https://open.er-api.com/v6/latest/'+encodeURIComponent(w));const j=await r.json();if(j&&j.result==='success'&&j.rates){S.fx.base=w;S.fx.api=j.rates;S.fx.at=Date.now();save();if(page==='set'&&!typing())go('set')}}catch(e){}finally{fxBusy=false}}
const uid=p=>p+Date.now().toString(36).toUpperCase()+Math.floor(Math.random()*99);
const num=v=>parseFloat(String(v??'').replace(/,/g,''))||0;
const fmtAmt=v=>{const n=num(v);return n?n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):''};
document.addEventListener('input',e=>{const el=e.target;if(!el.classList||!el.classList.contains('amt'))return;
  let v=el.value.replace(/[^\d.]/g,'');const dot=v.indexOf('.');if(dot>-1)v=v.slice(0,dot+1)+v.slice(dot+1).replace(/\./g,'').slice(0,2);
  const [i,d]=v.split('.');const g=(i||'').replace(/^0+(?=\d)/,'').replace(/\B(?=(\d{3})+(?!\d))/g,',');const out=d!==undefined?g+'.'+d:g;
  const pos=el.value.length-(el.selectionStart??el.value.length);el.value=out;const np=Math.max(0,out.length-pos);try{el.setSelectionRange(np,np)}catch{}});
document.addEventListener('focusout',e=>{const el=e.target;if(el.classList&&el.classList.contains('amt')&&el.value)el.value=fmtAmt(el.value)});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const BANKS=['Equity Bank','KCB Bank','Co-operative Bank','Absa Bank Kenya','NCBA Bank','Standard Chartered','I&M Bank','DTB Kenya','Stanbic Bank','Family Bank','Other bank'];
const METHODS=['M-Pesa','Bank account','Card'];
const modeOf=m=>/bank/i.test(m||'')?'Bank account':/card/i.test(m||'')?'Card':'M-Pesa';
const phone254=v=>{let d=String(v||'').replace(/[^\d]/g,'');if(/^0[17]\d{8}$/.test(d))d='254'+d.slice(1);else if(/^[17]\d{8}$/.test(d))d='254'+d;return /^254[17]\d{8}$/.test(d)?d:''};
const okMail=v=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v||'');
/* receiver details by mode of payment: M-Pesa = phone; Bank = account no, bank name, email; Card = last 4, email, phone */
function payFields(mode,pd,p){pd=pd||{};const i=(k,l,t='text',x='')=>`<label>${l}<input id="${p}${k}" type="${t}" value="${esc(pd[k]||'')}" ${x}></label>`;
  if(mode==='Bank account')return i('Bank','Receiver bank name','text','list="bankList"')+`<datalist id="bankList">${BANKS.map(b=>`<option value="${b}">`).join('')}</datalist>`+i('AccName','Account name')+i('Acc','Receiver account number','text','inputmode="numeric"')+i('Email','Receiver email','email');
  if(mode==='Card')return i('Last4','Card last four digits','text','inputmode="numeric" maxlength="4"')+i('Email','Email linked to the card','email')+i('Phone','Phone number linked to the card','tel');
  return i('Phone','M-Pesa number (07xx / 01xx)','tel')}
function readFields(mode,p){const v=k=>($(p+k)?.value||'').trim();let pd={mode};
  if(mode==='Bank account'){pd.Bank=v('Bank');pd.AccName=v('AccName');pd.Acc=v('Acc').replace(/\s/g,'');
    if(!pd.Bank)throw Error('Enter the receiver bank name.');if(!/^\d{6,20}$/.test(pd.Acc))throw Error('Enter a valid receiver account number (digits only).');if(!okMail(v('Email')))throw Error('Enter the receiver email.');pd.Email=v('Email');pd.sum=pd.Bank+' · '+pd.Acc}
  else if(mode==='Card'){pd.Last4=v('Last4');if(!/^\d{4}$/.test(pd.Last4))throw Error('Enter the last four digits of the card.');if(!okMail(v('Email')))throw Error('Enter the email linked to the card.');const ph=phone254(v('Phone'));if(!ph)throw Error('Enter the phone number linked to the card.');pd.Email=v('Email');pd.Phone=ph;pd.sum='Card ••'+pd.Last4}
  else{const ph=phone254(v('Phone'));if(!ph)throw Error('Enter a valid M-Pesa number, e.g. 0712345678.');pd.Phone=ph;pd.sum=ph}
  return pd}
const pdOf=c=>c.pd&&c.pd.mode===modeOf(c.method)?c.pd:(modeOf(c.method)==='M-Pesa'&&c.detail?{mode:'M-Pesa',Phone:phone254(c.detail)||c.detail}:{});
const hasPd=c=>{return !!(c.pd&&c.pd.sum)||(modeOf(c.method)==='M-Pesa'&&!!phone254(c.detail))};
const PAGES=[['dash','Dashboard'],['topup','Top up from bank'],['pay','Pay a vendor'],['due','Expenses & tax'],['clients','Vendors & payees'],['txns','Transactions'],['fees','Fees'],['set','Settings']];

const balance=()=>S.txns.reduce((b,t)=>t.status==='failed'?b:b+(t.type==='topup'?(t.status==='completed'?t.amount:0):-(t.amount+t.fee)),0);
const pending=()=>S.txns.filter(t=>t.type==='topup'&&t.status==='pending').reduce((a,t)=>a+t.amount,0);
const fee=a=>{const k=W()==='KES'?1:(rateTo('KES')||1);return Math.round((a*S.set.feePct/100+S.set.feeFlat*k)*100)/100};

/* ---- fees report: every wallet payment's charge, by month ---- */
let feeMonth='all';
const r2=n=>Math.round((+n||0)*100)/100;
const isFee=t=>t.type==='payment'&&t.status!=='failed'&&(+t.fee||0)>0;
const mk=t=>{const d=new Date(t.date);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')};
const mlabel=k=>new Date(+k.slice(0,4),+k.slice(5)-1,1).toLocaleString('en-KE',{month:'long',year:'numeric'});
const feeRows=()=>S.txns.filter(isFee).filter(t=>feeMonth==='all'||mk(t)===feeMonth).sort((a,b)=>a.date-b.date);
function dlCsv(name,r){const b=new Blob([r.map(x=>x.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\n')],{type:'text/csv'}),a=document.createElement('a');a.href=URL.createObjectURL(b);a.download=name;a.click()}
function feesCsv(){const rows=feeRows(),d=t=>{const x=new Date(t.date);return x.getFullYear()+'-'+String(x.getMonth()+1).padStart(2,'0')+'-'+String(x.getDate()).padStart(2,'0')};
  dlCsv('acacia-pay-fees-'+feeMonth+'.csv',[['Date','Ref','Payee','Type','Method','Status','Amount paid','Fee','Currency']].concat(rows.map(t=>[d(t),t.id,t.name,KINDS[t.kind]||'Vendor',t.method||'',t.status,r2(t.amount),r2(t.fee),W()]),[['Total','','','','','',r2(rows.reduce((a,t)=>a+t.amount,0)),r2(rows.reduce((a,t)=>a+t.fee,0)),W()]]))}
function feesMonthCsv(){const all=S.txns.filter(isFee),ms=[...new Set(all.map(mk))].sort();
  dlCsv('acacia-pay-fees-by-month.csv',[['Month','Payments','Paid out','Fees','Currency']].concat(ms.map(k=>{const r=all.filter(t=>mk(t)===k);return[k,r.length,r2(r.reduce((a,t)=>a+t.amount,0)),r2(r.reduce((a,t)=>a+t.fee,0)),W()]})))}

const gateway={configured:()=>!!S.set.endpoint,async send(t){
  const r=await fetch(S.set.endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.assign({company:U().companyId},t))});
  const j=await r.json().catch(()=>({}));if(!r.ok||!j.ok)throw new Error(j.error||'The payment provider declined the payment');return j}};
const authErr=(id,m)=>{const e=$(id);e.textContent=m;e.classList.remove('hidden')};
function prefill(){try{const q=new URLSearchParams(location.search),l=JSON.parse(localStorage.getItem('acx_pay_last')||'{}'),em=q.get('email')||l.email||'',co=q.get('company')||l.company||'';
  [['siEmail',em],['siCompany',co]].forEach(([id,v])=>{if(v&&$(id))$(id).value=v})}catch{}}
function tab(t){$('siForm').classList.toggle('hidden',t!=='in');$('suForm').classList.toggle('hidden',t==='in')}
async function doSignIn(e){e.preventDefault();$('siErr').classList.add('hidden');const co=$('siCompany').value.trim(),em=$('siEmail').value.trim().toLowerCase(),pw=$('siPass').value;
  if(!co||!em||!pw)return authErr('siErr','Enter your company name, email and password.');let u;
  try{u=await AcaciaCloud.signIn(em,pw,co)}catch(x){return authErr('siErr',x.code==='blocked'?x.message:'Could not reach Acacia. Check your connection.')}
  if(!u)return authErr('siErr','That email and password combination was not found.');
  try{localStorage.setItem('acx_pay_last',JSON.stringify({email:em,company:co}))}catch{}localStorage.setItem(SESSION_KEY,JSON.stringify({email:u.email,name:u.name,companyId:u.companyId,companyName:u.company}));boot()}
async function doSignUp(e){e.preventDefault();$('suErr').classList.add('hidden');const co=$('suCompany').value.trim(),em=$('suEmail').value.trim().toLowerCase(),pw=$('suPass').value,nm=$('suName').value.trim()||em;
  if(!co||!em)return authErr('suErr','Company name and email are required.');if(pw.length<6)return authErr('suErr','Password must be at least 6 characters.');let r;
  try{r=await AcaciaCloud.register({company:co,name:nm,email:em,password:pw})}catch(x){return authErr('suErr',x.code==='exists'?'This company already has an account with that email. Use Sign in.':(x.message||'Could not create the account.'))}
  if(r.blocked)return authErr('suErr','Account created. '+r.blocked);
  localStorage.setItem(SESSION_KEY,JSON.stringify({email:em,name:nm,companyId:r.companyId,companyName:co}));boot()}
function signOut(){AcaciaCloud.stop();localStorage.removeItem(SESSION_KEY);location.reload()}
function boot(){const u=U();window.addEventListener('online',()=>ensureRates());
  if(!u||!AcaciaCloud.isCloudId(u.companyId)){localStorage.removeItem(SESSION_KEY);$('auth').classList.remove('hidden');$('app').classList.add('hidden');return}
  $('auth').classList.add('hidden');$('app').classList.remove('hidden');$('coName').textContent=u.companyName+' · '+u.email;$('view').innerHTML='<p class="mut">Loading your workspace…</p>';
  AcaciaCloud.start({companyId:u.companyId,email:u.email,role:'admin'}).then(r=>{if(String(r).indexOf('blocked:')===0){alert(String(r).slice(8));return signOut()}}).catch(()=>{}).then(()=>{load();go(page);syncBooks().then(()=>go(page))})}
/* ---- Books sync: bank accounts + vendors come from the same company's Books data ---- */
/* an expense / tax payment that Books already paid from a real bank account is finished: it must not show in Pay (double payment).
   Only items with no paying account, or paid from the Acacia Pay wallet / system accounts, are still due here. */
const PAYKEY=/bank|acc|paid|pay|from|through|deposit|source|method/i,PAYSKIP=/payee|amount|total|balance|date|rate|qty|status|terms|reference|desc|vendor|supplier|categor/i;
/* Books may name the paying account in any field, so every field that looks like an account/bank/paid-from field is collected (nested ones too) */
function booksAcct(x){const out=[];const walk=(o,d)=>{if(!o||d>2)return;Object.keys(o).forEach(k=>{if(!PAYKEY.test(k)||PAYSKIP.test(k)&&!/acc|bank/i.test(k))return;let v=o[k];if(v&&typeof v==='object'){if(Array.isArray(v))v.forEach(y=>y&&typeof y==='object'?walk(y,d+1):(y!=null&&out.push(String(y).trim())));else{walk(v,d+1);['id','name','label'].forEach(q=>v[q]!=null&&out.push(String(v[q]).trim()))}return}if(v!=null&&String(v).trim()!=='')out.push(String(v).trim())})};walk(x,0);return out.filter(Boolean)}
function paidInBooks(f){f=f||[];if(!f.length)return false;const banks=S.books.banks||[];
  const hit=f.map(v=>banks.find(b=>(b.id&&b.id===v)||b.name===v||bankLabel(b)===v||(b.accountNumber&&b.accountNumber===v)));
  if(hit.some(b=>b&&sysBank(b)))return false;               /* paid from the wallet account: still to be sent from Pay */
  if(f.some(v=>/acacia\s*pay|wallet/i.test(v)))return false;
  return hit.some(b=>b&&!sysBank(b))||(hit.every(b=>!b)&&f.some(v=>!/^(undeposited|petty|system)/i.test(v)&&!/^(unpaid|none|n\/a|-)$/i.test(v)))}
const hiddenN=()=>[].concat(S.books.exp||[],S.books.tax||[]).filter(x=>paidInBooks(x.pf)).length;
const paidRefs=()=>new Set(S.txns.filter(t=>t.booksRef&&t.status!=='failed').map(t=>t.booksRef));
const due=(kind)=>{const p=paidRefs();return [].concat(kind==='tax'?[]:(S.books.exp||[]).map(x=>Object.assign({kind:'expense'},x)),kind==='expense'?[]:(S.books.tax||[]).map(x=>Object.assign({kind:'tax'},x))).filter(x=>!p.has(x.kind+':'+x.id)&&!paidInBooks(x.pf))};
const kindOf=c=>c.kind||'vendor';
const KINDS={vendor:'Vendor',expense:'Expense',tax:'Tax'};
const sysBank=b=>b.system||/^(undeposited funds|petty cash)$/i.test(b.name||'')||/acacia\s*pay/i.test(b.name||'')||String(b.accountNumber||'').toUpperCase()==='SYSTEM';
const bankLabel=b=>(b.name||'Bank')+(b.accountNumber?' · '+b.accountNumber:'');
const booksBanks=()=>(S.books.banks||[]).filter(b=>!sysBank(b));
let syncMsg='';
async function syncBooks(){let r;
  try{r=await AcaciaCloud.pullBooks()}catch(e){r=null}
  if(!r){syncMsg='Could not reach Books data. Showing the last copy.';return false}
  let added=0,upd=0,gone=0;
  if(r.has.banks){if(r.base)S.books.base=r.base;if(!S.set.curChosen&&S.books.base&&!S.txns.length)S.set.cur=S.books.base;
  S.books.banks=r.banks.map(b=>({id:String(b.id==null?'':b.id),balance:+b.balance||0,name:b.name||'',accountNumber:b.accountNumber||'',currency:String(b.currency||S.books.base||'KES').toUpperCase(),system:!!b.system}));
    const sel=booksBanks().find(b=>bankLabel(b)===S.set.booksBank);
    if(sel){S.set.bank=sel.name;S.set.acctNo=sel.accountNumber||S.set.acctNo}}
  if(r.has.suppliers){const seen=new Set();
    r.suppliers.forEach(v=>{if(!v||!v.name)return;const bid=v.id||('n:'+v.name.toLowerCase());seen.add(bid);
      let c=S.clients.find(x=>x.src==='books'&&x.booksId===bid)||S.clients.find(x=>!x.src&&x.name.toLowerCase()===v.name.toLowerCase());
      if(c){if(c.name!==v.name||(!c.edited&&v.phone&&c.detail!==v.phone))upd++;c.src='books';c.kind='vendor';c.cur=String(v.currency||S.books.base||'KES').toUpperCase();c.booksId=bid;c.name=v.name;c.email=v.primaryEmail||c.email||'';if(!c.edited&&v.phone)c.detail=v.phone}
      else{S.clients.push({id:uid('C'),name:v.name,method:'M-Pesa',detail:v.phone||'',email:v.primaryEmail||'',src:'books',kind:'vendor',cur:String(v.currency||S.books.base||'KES').toUpperCase(),booksId:bid});added++}});
    const used=new Set(S.txns.map(t=>t.clientId));
    S.clients=S.clients.filter(c=>{if(c.src==='books'&&!seen.has(c.booksId)&&!used.has(c.id)){gone++;return false}return true})}
  /* expenses and tax payments recorded in Books become payees (same as vendors) and "due" items */
  if(r.has.operationalCosts||r.has.taxPayments){const seenP=new Set();
    const ensure=(kind,name,key,cur)=>{if(!name)return;seenP.add(key);let c=S.clients.find(x=>x.src==='books'&&x.booksId===key);
      if(!c){c=S.clients.find(x=>!x.src&&x.kind===kind&&x.name.toLowerCase()===name.toLowerCase());if(c){c.src='books';c.booksId=key}}
      if(c){c.name=name;c.kind=kind;c.cur=cur}else{S.clients.push({id:uid('C'),name,kind,method:'M-Pesa',detail:'',src:'books',booksId:key,cur})}};
window.__booksRaw={exp:(r.operationalCosts||[]).slice(-4),tax:(r.taxPayments||[]).slice(-2),banks:(r.banks||[]).map(b=>({id:b.id,name:b.name,system:b.system}))};
    if(r.has.operationalCosts){S.books.exp=r.operationalCosts.filter(x=>x&&(+x.amount||0)>0).map(x=>{const payee=String(x.vendor||x.category||'Expenses').trim();return{id:String(x.id),date:x.date||'',desc:x.description||x.category||'Expense',payee,amount:+x.amount||0,cur:String(x.currency||S.books.base||'KES').toUpperCase(),pf:booksAcct(x)}});
      S.books.exp.forEach(x=>ensure('expense',x.payee,'exp:'+x.payee.toLowerCase(),x.cur))}
    if(r.has.taxPayments){S.books.tax=r.taxPayments.filter(x=>x&&(+x.amount||0)>0).map(x=>({id:String(x.id),date:x.date||'',desc:x.reference||x.type||'Tax',payee:'KRA – '+(x.type||'Tax'),amount:+x.amount||0,cur:String(x.currency||S.books.base||'KES').toUpperCase(),pf:booksAcct(x)}));
      S.books.tax.forEach(x=>ensure('tax',x.payee,'tax:'+x.payee.toLowerCase(),x.cur))}
    const used2=new Set(S.txns.map(t=>t.clientId));
    S.clients=S.clients.filter(c=>{if(c.src==='books'&&(c.kind==='expense'||c.kind==='tax')&&!seenP.has(c.booksId)&&!used2.has(c.id)){gone++;return false}return true})}
  S.books.at=Date.now();save();ensureRates();
  syncMsg=(r.has.banks||r.has.suppliers)?`Synced from Books at ${new Date().toLocaleTimeString('en-KE',{timeStyle:'short'})}: ${booksBanks().length} bank account(s), ${S.clients.filter(c=>c.src==='books'&&(c.kind||'vendor')==='vendor').length} vendor(s), ${due().length} expense/tax item(s) to pay`+(added||upd||gone?` (${added} new, ${upd} updated, ${gone} removed)`:''):'Books has no bank accounts or suppliers saved yet.';
  return true}
/* automatic sync: on sign-in, every 20 seconds while the tab is open, when you switch back to it, and when the connection returns.
   The screen only refreshes when Books data really changed and you are not in the middle of typing. */
const syncSig=()=>JSON.stringify([S.books.banks,S.books.exp,S.books.tax,S.clients.map(c=>c.id+c.name+(c.detail||''))]);
const syncBar=()=>`<div class="note" id="syncTxt">${esc(syncMsg||(S.books.at?'Synced from Books '+fmtD(S.books.at):'Syncing with Books…'))}</div>`;
const typing=()=>{const a=document.activeElement;return !$('modal').classList.contains('hidden')||(a&&/^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)&&a.type!=='checkbox')||(page==='pay'&&(num($('pA')?.value)||$('pR')?.value))||(page==='topup'&&num($('tAmt')?.value))};
let syncing=false;
async function autoSync(){const u=U();if(!u||!S||syncing||document.hidden||!navigator.onLine)return;syncing=true;
  try{const before=syncSig();await syncBooks();const t=$('syncTxt');if(t)t.textContent=syncMsg;if(before!==syncSig()&&!typing())go(page)}catch(e){}finally{syncing=false}}
setInterval(autoSync,20000);setInterval(()=>ensureRates(),600000);document.addEventListener('visibilitychange',autoSync);window.addEventListener('online',autoSync);
let lastSync=0;window.addEventListener('focus',()=>{const u=U();if(!u||Date.now()-lastSync<20000)return;lastSync=Date.now();autoSync()});
function go(p){page=p;$('nav').innerHTML=PAGES.map(([k,l])=>`<button class="${k===p?'on':''}" onclick="go('${k}')">${l}</button>`).join('');
  $('sbBal').textContent=money(balance());$('view').innerHTML=VIEWS[p]();(AFTER[p]||(()=>{}))()}
const badge=s=>`<span class="pill ${s}">${s}</span>`;
const fmtD=d=>new Date(d).toLocaleString('en-KE',{dateStyle:'medium',timeStyle:'short'});
const modal=h=>{$('mBody').innerHTML=h;$('modal').classList.remove('hidden')},closeM=()=>$('modal').classList.add('hidden');

function txTable(rows,act){return rows.length?`<table><tr><th>Date</th><th>Ref</th><th>Type</th><th>Details</th><th class="r">Amount</th><th>Status</th>${act?'<th></th>':''}</tr>${rows.map(t=>`<tr><td>${fmtD(t.date)}</td><td>${esc(t.id)}</td><td>${t.type==='topup'?'Top up':'Payment'}</td><td>${esc(t.type==='topup'?t.bank:t.name+' · '+t.method)}</td><td class="r">${t.type==='topup'?'+':'−'}${money(t.amount)}${t.srcCur&&t.srcCur!==W()?`<br><small>${money(t.srcAmt,t.srcCur)} @ ${(+t.rate).toFixed(4)}</small>`:''}${t.fee?`<br><small>fee ${money(t.fee)}</small>`:''}</td><td>${badge(t.status)}</td>${act?`<td>${t.type==='topup'&&t.status==='pending'?`<button class="btn s g" onclick="confirmTop('${t.id}')">Mark received</button>`:t.type==='payment'&&t.status==='processing'?`<button class="btn s g" onclick="markPaid('${t.id}')">Mark paid</button> <button class="btn s o" onclick="cancelPay('${t.id}')">Cancel</button>`:t.status==='completed'?`<button class="btn s o" onclick="receipt('${t.id}')">Receipt</button>`:''}</td>`:''}</tr>`).join('')}</table>`:'<p class="mut">Nothing here yet.</p>'}

const VIEWS={
dash(){const done=S.txns.filter(t=>t.status==='completed'),inn=done.filter(t=>t.type==='topup').reduce((a,t)=>a+t.amount,0),out=S.txns.filter(t=>t.type==='payment'&&t.status!=='failed').reduce((a,t)=>a+t.amount,0);
 return`<h2>Welcome, ${esc(U().name||'')}</h2><div class="grid"><div class="card kpi d"><small>Wallet balance</small><b>${money(balance())}</b></div><div class="card kpi"><small>Topped up</small><b>${money(inn)}</b></div><div class="card kpi"><small>Paid to vendors</small><b>${money(out)}</b></div><div class="card kpi"><small>Awaiting bank transfer</small><b>${money(pending())}</b></div></div>
 <div class="row"><button class="btn g" onclick="go('topup')">Top up from bank</button><button class="btn" onclick="go('pay')">Pay a vendor</button></div>
 <div class="card"><b>Recent activity</b>${txTable(S.txns.slice().reverse().slice(0,8))}</div>`+(gateway.configured()?'':'<p class="mut">No payment provider connected: payments wait as "processing" until you send them and click Mark paid. Connect a server endpoint in Settings to send them automatically.</p>')},
topup(){const s=S.set;return`<h2>Top up from your bank</h2>${syncBar()}<div class="grid"><div class="card"><label>Your bank<select id="tBank" onchange="tb()">${booksBanks().map(b=>`<option>${esc(bankLabel(b))}</option>`).join('')}<option value="__m">Add a bank manually…</option></select></label><input id="tBankM" class="hidden" placeholder="Bank name (and account no.)"><p class="mut" id="tBal"></p><label>Currency of the transfer ${curSel('tCur',W(),'onchange="tc()"')}</label><label>Amount<input id="tAmt" class="amt" inputmode="decimal" placeholder="0.00" oninput="tc()"></label><p class="mut" id="tConv"></p><button class="btn g" onclick="newTop()">Get transfer details</button></div>
 <div class="card"><b>Transfer to this account</b><p>${esc(s.acctName)}<br>${esc(s.bank)} · ${esc(s.acctNo||'(set collection account in Settings)')}<br>${esc(s.branch)}</p><p class="mut">Use the reference shown after you click. When your bank confirms, the funds are credited to the wallet.</p></div></div><div class="card"><b>Top-ups</b>${txTable(S.txns.filter(t=>t.type==='topup').reverse(),1)}</div>`},
due(){const rows=due().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
 return`<h2>Expenses & tax</h2>${syncBar()}<div class="note">Expenses and tax payments recorded in Books appear here. Pay them from your wallet; once paid they leave this list. Items already paid in Books from a bank account are not listed.${hiddenN()?` (${hiddenN()} hidden)`:''}</div><div class="row"><button class="btn s g" style="flex:0;white-space:nowrap" onclick="var t=document.getElementById('rawB');t.style.display=t.style.display==='block'?'none':'block';t.value=JSON.stringify(window.__booksRaw||'sync first',null,1);t.select()">Show Books data</button></div><textarea id="rawB" readonly style="display:none;width:100%;height:240px;font:11px monospace"></textarea><div class="card">${rows.length?`<table><tr><th>Date</th><th>Type</th><th>Payee</th><th>Description</th><th class="r">Amount</th><th></th></tr>${rows.map(x=>`<tr><td>${esc(x.date)}</td><td>${KINDS[x.kind]}</td><td>${esc(x.payee)}</td><td>${esc(x.desc)}</td><td class="r">${money(x.amount)}</td><td><button class="btn s g" onclick="payItem('${x.kind}','${esc(x.id)}')">Pay</button></td></tr>`).join('')}</table>`:'<p class="mut">Nothing waiting. Record an expense or a tax payment in Books and sync.</p>'}</div>`},
pay(){if(!S.clients.length)return`<h2>Pay</h2><div class="card"><p>No payees yet. Vendors, expenses and tax recorded in Books appear after a sync, or add one.</p><button class="btn" onclick="go('clients')">Payees</button></div>`;
 return`<h2>Pay</h2><div class="grid"><div class="card"><label>Pay a<select id="pK" onchange="pk()">${Object.keys(KINDS).map(k=>`<option value="${k}">${KINDS[k]}</option>`).join('')}</select></label><label>Payee<select id="pC" onchange="pm(1);pi()"></select></label><label id="pIw" class="hidden">Books item<select id="pI" onchange="pit()"></select></label><label>Currency to pay in ${curSel('pCur',W(),'onchange="pf()"')}</label><label>Amount<input id="pA" class="amt" inputmode="decimal" placeholder="0.00" oninput="pf()"></label><label>Mode of payment<select id="pM" onchange="pm()">${METHODS.map(m=>`<option>${m}</option>`).join('')}</select></label><div id="pF"></div><label>Reference / invoice<input id="pR"></label><label class="row" style="font-weight:500"><input id="pS" type="checkbox" checked style="width:auto;flex:0"> Remember these details for this payee</label><p id="pFee" class="mut"></p><button class="btn g" id="pBtn" onclick="askPay()">Pay</button></div><div class="card kpi d"><small>Wallet balance (available)</small><b>${money(balance())}</b></div></div>`},
clients(){return`<h2>Vendors & payees</h2>${syncBar()}<div class="card"><div class="row"><button class="btn" style="flex:0;white-space:nowrap" onclick="editClient('')">+ Add vendor</button></div>
 ${S.clients.length?`<table><tr><th>Name</th><th>Type</th><th>Mode</th><th>Details</th><th></th></tr>${S.clients.map(c=>`<tr><td>${esc(c.name)}${c.src==='books'?' <span class="pill completed">Books</span>':''}</td><td>${KINDS[kindOf(c)]}</td><td>${esc(modeOf(c.method))}</td><td>${hasPd(c)?esc((c.pd&&c.pd.sum)||c.detail):'<span class="err">Add payment details</span>'}</td><td><button class="btn s o" onclick="editClient('${c.id}')">Edit</button> ${c.src==='books'?'':`<button class="btn s o" onclick="delClient('${c.id}')">Remove</button>`}</td></tr>`).join('')}</table>`:'<p class="mut">Nothing yet. Vendors, expenses and tax payments from Books appear here automatically.</p>'}</div>`},
txns(){return`<h2>Transactions</h2><div class="row"><button class="btn o" style="flex:0" onclick="csv()">Export CSV</button></div><div class="card">${txTable(S.txns.slice().reverse(),1)}</div>`},
fees(){const all=S.txns.filter(isFee),months=[...new Set(all.map(mk))].sort().reverse();if(feeMonth!=='all'&&!months.includes(feeMonth))feeMonth='all';
 const sums=months.map(k=>{const r=all.filter(t=>mk(t)===k);return{k,n:r.length,paid:r2(r.reduce((a,t)=>a+t.amount,0)),fee:r2(r.reduce((a,t)=>a+t.fee,0))}}),rows=feeRows(),tot=r2(rows.reduce((a,t)=>a+t.fee,0));
 return`<h2>Fees</h2><div class="note">Charges taken from the wallet on each payment, in ${W()}. In Books, record each one (or one monthly total) as a <b>Bank charges</b> expense paid from your Acacia Pay Wallet account so it matches the statement. Cancelled and failed payments are left out because no fee is kept.</div>
 <div class="card" style="margin-bottom:14px"><b>By month</b>${sums.length?`<table><tr><th>Month</th><th class="r">Payments</th><th class="r">Paid out</th><th class="r">Fees</th></tr>${sums.map(x=>`<tr><td>${mlabel(x.k)}</td><td class="r">${x.n}</td><td class="r">${money(x.paid)}</td><td class="r"><b>${money(x.fee)}</b></td></tr>`).join('')}</table>`:'<p class="mut">No fees yet. They appear here once you make a payment.</p>'}</div>
 <div class="row"><label style="margin:0">Show<select onchange="feeMonth=this.value;go('fees')"><option value="all">All months</option>${months.map(k=>`<option value="${k}" ${k===feeMonth?'selected':''}>${mlabel(k)}</option>`).join('')}</select></label><button class="btn o" style="flex:0;white-space:nowrap" onclick="feesCsv()">Export fees CSV</button><button class="btn o" style="flex:0;white-space:nowrap" onclick="feesMonthCsv()">Export monthly totals</button></div>
 <div class="card"><b>${feeMonth==='all'?'All months':mlabel(feeMonth)}</b>${rows.length?`<table><tr><th>Date</th><th>Ref</th><th>Payee</th><th>Status</th><th class="r">Paid</th><th class="r">Fee</th></tr>${rows.map(t=>`<tr><td>${fmtD(t.date)}</td><td>${esc(t.id)}</td><td>${esc(t.name)}</td><td>${badge(t.status)}</td><td class="r">${money(t.amount)}</td><td class="r">${money(t.fee)}</td></tr>`).join('')}<tr><td colspan="5"><b>Total fees</b></td><td class="r"><b>${money(tot)}</b></td></tr></table>`:'<p class="mut">Nothing for this month.</p>'}</div>`},
set(){const s=S.set;const f=(k,l,t='text')=>`<label>${l}<input data-k="${k}" type="${t}" value="${esc(s[k])}"></label>`;
 return`<h2>Settings</h2><div class="note">To send payments automatically, point Server endpoint at your own backend that talks to your provider (Pesapal, M-Pesa Daraja or your bank). It receives the payment as JSON and must reply {"ok":true}. Keep provider keys on that server. Without an endpoint, payments stay "processing" until you mark them paid.</div><div class="card" style="margin-bottom:14px"><b>Currency</b><div class="grid" style="margin-top:8px"><label>Default currency (wallet)${curSel('sCur',W())}</label><p class="mut" style="align-self:end">Books base currency: <b>${esc(S.books.base||'KES')}</b>. Amounts in other currencies (bank accounts, vendors, expenses) are converted to the default currency at the rates below.</p></div>
 <table><tr><th>Currency</th><th>Rate picked online</th><th>Your own rate (optional)</th></tr>${cursInUse().filter(x=>x!==W()).map(x=>{const a=+S.fx.api[x],auto=S.fx.base===W()&&a>0?1/a:null;return`<tr><td>1 ${x} =</td><td>${auto?auto.toFixed(4)+' '+W():'<span class="mut">not loaded</span>'}</td><td><input data-fx="${x}" inputmode="decimal" placeholder="auto" value="${S.fx.manual[x]||''}"></td></tr>`}).join('')}</table>
 <p class="mut" style="margin-top:8px">${S.fx.at?'Rates updated '+fmtD(S.fx.at)+' from open.er-api.com, refreshed automatically.':'Rates not loaded yet (needs internet).'} Leave "Your own rate" empty to use the online rate. Changing the default currency converts the wallet balance and past transactions at the rate shown (1 new currency = how many of the current one). The fee is in KES and is converted if your default currency is different.</p></div><div class="grid"><div class="card"><b>Gateway</b>${f('endpoint','Server endpoint URL','url')}${f('feePct','Fee %','number')}${f('feeFlat','Flat fee (KES)','number')}</div><div class="card"><b>Collection account (where you send bank transfers)</b><label>Use a bank account from Books<select id="sBooksBank"><option value="">Enter manually</option>${booksBanks().map(b=>`<option ${bankLabel(b)===s.booksBank?'selected':''}>${esc(bankLabel(b))}</option>`).join('')}</select></label>${f('acctName','Account name')}${f('bank','Bank')}${f('acctNo','Account number')}${f('branch','Branch')}</div></div><button class="btn" onclick="saveSet()">Save settings</button><div data-acacia-appearance style="margin-top:22px"></div>`}};
const AFTER={set:()=>ensureRates(),pay:()=>{const pr=window._preset;window._preset=null;if(pr)$('pK').value=pr.kind;pk(pr);},topup:()=>tb?.()};
function pk(pr){const k=$('pK').value,list=S.clients.filter(c=>kindOf(c)===k);$('pC').innerHTML=list.length?list.map(c=>`<option value="${c.id}">${esc(c.name)}</option>`).join(''):'<option value="">(none yet)</option>';
  if(pr){const c=S.clients.find(x=>x.booksId&&x.name===pr.payee&&kindOf(x)===k);if(c)$('pC').value=c.id}
  pm(1);pi(pr)}
function pi(pr){const c=S.clients.find(x=>x.id===$('pC').value),k=$('pK').value,w=$('pIw');if(!w)return;const items=k==='vendor'||!c?[]:due(k).filter(x=>x.payee===c.name);
  w.classList.toggle('hidden',!items.length);$('pI').innerHTML='<option value="">— enter amount manually —</option>'+items.map(x=>`<option value="${esc(x.id)}">${esc(x.date)} · ${esc(x.desc)} · ${money(x.amount)}</option>`).join('');
  if(pr){$('pI').value=pr.id;pit()}else pf()}
function pit(){const k=$('pK').value,id=$('pI').value,x=due(k).find(y=>y.id===id);if(x){$('pA').value=fmtAmt(x.amount);$('pR').value=x.desc;if($('pCur'))$('pCur').value=x.cur||W()}pf()}
function payItem(kind,id){const x=due(kind).find(y=>y.id===id);if(!x)return;window._preset={kind,id,payee:x.payee};go('pay')}
function tb(){const el=$('tBal'),sel=$('tBank');if(!el||!sel)return;$('tBankM').classList.toggle('hidden',sel.value!=='__m');if(sel.value==='__m'){el.innerHTML='Type the bank you are sending from.';return}const b=booksBanks().find(x=>bankLabel(x)===sel.value);el.innerHTML=b?`Bank balance in Books: <b>${money(b.balance,b.currency)}</b>${b.currency!==W()&&conv(b.balance,b.currency)!=null?` (≈ ${money(conv(b.balance,b.currency))})`:''}`:'Pick one of your Books bank accounts to see its balance.';if(b&&b.currency&&$('tCur'))$('tCur').value=b.currency;tc()}
function tc(){const el=$('tConv');if(!el)return;const c=$('tCur').value,a=num($('tAmt').value);if(c===W()){el.textContent='';return}const r=rateTo(c);el.textContent=r==null?`No exchange rate for ${c} yet (needs internet, or set one in Settings).`:`1 ${c} = ${r.toFixed(4)} ${W()}`+(a?` · wallet receives ${money(a*r)}`:'')}

function pf(){if(!$('pFee'))return;const a=num($('pA')?.value),c=$('pCur').value,w=conv(a,c);
  if(w==null){$('pFee').textContent=`No exchange rate for ${c} yet (needs internet, or set one in Settings).`;return}
  $('pFee').innerHTML=(c!==W()&&a?`${money(a,c)} ≈ <b>${money(w)}</b> (1 ${c} = ${rateTo(c).toFixed(4)} ${W()})<br>`:'')+`Transaction fee ${money(fee(w))}`+(a?` · total from wallet <b>${money(w+fee(w))}</b>`:'')}
async function saveSet(){const nc=$('sCur').value,oc=S.set.cur;let changed=false;
  /* "your own rate" boxes are read first: they are relative to the current wallet currency */
  document.querySelectorAll('[data-fx]').forEach(e=>{const v=num(e.value);if(v>0)S.fx.manual[e.dataset.fx]=v;else delete S.fx.manual[e.dataset.fx]});
  if(nc!==oc){
    let r=null;/* r = wallet units per 1 new currency, so every amount is divided by r */
    if(S.txns.length){
      while(fxBusy)await sleep(200);
      if(rateTo(nc)==null)await ensureRates(true);
      r=rateTo(nc);
      if(!(r>0)){alert(`No exchange rate from ${oc} to ${nc} yet. Check your connection, or type your own rate for ${nc} in the table and save again.`);return go('set')}
      const before=balance();
      if(!confirm(`Convert your wallet from ${oc} to ${nc} at 1 ${nc} = ${r.toFixed(4)} ${oc}?\n\nBalance: ${money(before,oc)} becomes ${money(before/r,nc)}. All past transactions are converted the same way.`))return go('set');
      const q=n=>Math.round(n*1e6)/1e6;
      S.txns.forEach(t=>{t.amount=q(t.amount/r);t.fee=q((+t.fee||0)/r);if(+t.rate>0)t.rate=t.rate/r});
      S.set.curLog=(S.set.curLog||[]).concat({at:Date.now(),from:oc,to:nc,rate:r})}
    S.set.cur=nc;S.fx={base:'',at:0,api:{},manual:{}};changed=true}
  S.set.curChosen=true;
document.querySelectorAll('[data-k]').forEach(e=>{const k=e.dataset.k;S.set[k]=e.type==='number'?+e.value||0:e.value.trim()});
  S.set.booksBank=$('sBooksBank').value;const sel=booksBanks().find(b=>bankLabel(b)===S.set.booksBank);if(sel){S.set.bank=sel.name;S.set.acctNo=sel.accountNumber||S.set.acctNo}
save();if(changed)await ensureRates(true);go('set');alert('Saved')}
function editClient(id){const c=S.clients.find(x=>x.id===id)||{name:'',method:'M-Pesa'};const m=modeOf(c.method);
  modal(`<h2>${id?esc(c.name):'Add vendor'}</h2>${c.src==='books'?'<p class="mut">Name comes from Books. Set how you pay this vendor.</p>':`<label>Name<input id="eN" value="${esc(c.name)}"></label>`}<label>Mode of payment<select id="eM" onchange="document.getElementById('eF').innerHTML=payFields(this.value,{},'e')">${METHODS.map(x=>`<option ${x===m?'selected':''}>${x}</option>`).join('')}</select></label><div id="eF">${payFields(m,pdOf(c),'e')}</div><div class="row"><button class="btn o" onclick="closeM()">Cancel</button><button class="btn g" onclick="saveClient('${id}')">Save</button></div>`)}
function saveClient(id){let c=S.clients.find(x=>x.id===id),pd;const mode=$('eM').value;try{pd=readFields(mode,'e')}catch(e){return alert(e.message)}
  const n=$('eN')?.value.trim();if(!c){if(!n)return alert('Enter the vendor name.');c={id:uid('C'),name:n};S.clients.push(c)}else if(n)c.name=n;
  c.method=mode;c.pd=pd;c.detail=pd.sum;c.edited=true;save();closeM();go('clients')}
function delClient(id){if(confirm('Remove this client?')){S.clients=S.clients.filter(c=>c.id!==id);save();go('clients')}}
function newTop(){const a=num($('tAmt').value);if(!(a>0))return alert('Enter an amount.');const manual=$('tBank').value==='__m',bname=manual?$('tBankM').value.trim():$('tBank').value;if(!bname)return alert('Enter the bank name.');const cur=$('tCur').value,w=conv(a,cur);if(w==null)return alert(`No exchange rate for ${cur} yet. Check your connection, or enter a rate in Settings.`);const bk=manual?null:booksBanks().find(x=>bankLabel(x)===bname);if(bk&&bk.currency===cur&&a>bk.balance&&!confirm(`Books shows ${money(bk.balance,cur)} in ${bk.name}. Top up ${money(a,cur)} anyway?`))return;const t={id:uid('ACP-'),type:'topup',status:'pending',amount:w,srcAmt:a,srcCur:cur,rate:rateTo(cur),fee:0,bank:bname,date:Date.now()};S.txns.push(t);save();go('topup');
  modal(`<h2>Send ${money(a,cur)}</h2><p>Transfer from <b>${esc(t.bank)}</b> to:<br><b>${esc(S.set.acctName)}</b><br>${esc(S.set.bank)} ${esc(S.set.acctNo)}</p><p>Reference: <b>${t.id}</b></p><p class="mut">Funds show in your wallet (${money(w)}) once the transfer is confirmed.</p><button class="btn" onclick="closeM()">Done</button>`)}
function confirmTop(id){if(!confirm('Mark this transfer as received in the collection account?'))return;S.txns.find(t=>t.id===id).status='completed';save();go(page)}
function pm(fromVendor){const _c=S.clients.find(x=>x.id===$('pC')?.value);if(fromVendor&&_c&&$('pCur'))$('pCur').value=_c.cur||W();const c=S.clients.find(x=>x.id===$('pC')?.value);if(!c||!$('pM')){if($('pF'))$('pF').innerHTML='';return}if(fromVendor||!$('pM').dataset.init){$('pM').value=modeOf(c.method);$('pM').dataset.init=1}
  const mode=$('pM').value;$('pF').innerHTML=payFields(mode,mode===modeOf(c.method)?pdOf(c):{},'p')}
function askPay(){const a=num($('pA').value),cur=$('pCur').value,w=conv(a,cur),c=S.clients.find(x=>x.id===$('pC').value),mode=$('pM').value;let pd;if(!(a>0))return alert('Enter an amount.');if(w==null)return alert(`No exchange rate for ${cur} yet. Check your connection, or enter a rate in Settings.`);
  try{pd=readFields(mode,'p')}catch(e){return alert(e.message)}
  if(w+fee(w)>balance())return alert('Insufficient wallet balance. Top up from your bank first.');
  window._pay={a,cur,w,cid:c.id,pd,ref:$('pR').value.trim(),keep:$('pS').checked,item:$('pI')?.value?$('pK').value+':'+$('pI').value:''};
  modal(`<h2>Confirm payment</h2><p>Pay <b>${money(a,cur)}</b>${cur!==W()?` (${money(w)})`:''} to <b>${esc(c.name)}</b><br><small>${esc(mode)} · ${esc(pd.sum)}${pd.AccName?' · '+esc(pd.AccName):''}</small><br>Fee ${money(fee(w))} · total from wallet ${money(w+fee(w))}</p><label>Confirm with your Acacia password<input id="mPin" type="password"></label><div class="row"><button class="btn o" onclick="closeM()">Cancel</button><button class="btn g" onclick="doPay(this)">Pay now</button></div>`)}
async function doPay(btn){const pw=$('mPin').value,{a,cur,w,cid,pd,ref,keep,item}=window._pay||{};if(!pw)return alert('Enter your password.');btn.disabled=true;btn.textContent='Checking…';const u=U();
  let ok=null;try{ok=await AcaciaCloud.signIn(u.email,pw,u.companyName)}catch(e){}
  if(!ok){btn.disabled=false;btn.textContent='Pay now';return alert('Wrong password.')}
  if(w+fee(w)>balance()){closeM();return alert('Insufficient balance.')}
  const c=S.clients.find(x=>x.id===cid);if(keep){c.method=pd.mode;c.pd=pd;c.detail=pd.sum;c.edited=true;c.cur=cur}
  const t={id:uid('PAY-'),type:'payment',status:'processing',amount:w,srcAmt:a,srcCur:cur,payAmount:a,payCurrency:cur,rate:rateTo(cur),fee:fee(w),clientId:cid,name:c.name,kind:kindOf(c),booksRef:item||'',method:pd.mode,detail:pd.sum,pd,ref,by:u.email,date:Date.now()};S.txns.push(t);save();
  if(gateway.configured()){btn.textContent='Sending…';try{await gateway.send(t);t.status='completed'}catch(e){t.status='failed';alert(e.message)}save()}
  closeM();go('txns')}
function markPaid(id){if(!confirm('Confirm you have sent this payment to the client?'))return;S.txns.find(t=>t.id===id).status='completed';save();go(page)}
function cancelPay(id){if(!confirm('Cancel this payment and return the funds to the wallet?'))return;S.txns.find(t=>t.id===id).status='failed';save();go(page)}
function receipt(id){const t=S.txns.find(x=>x.id===id),w=window.open('','_blank');if(!w)return alert('Allow pop-ups to print.');
  w.document.write(`<body style="font:14px sans-serif;max-width:380px;margin:30px auto"><h2>${esc(U().companyName)} · Acacia Pay</h2><p>Receipt <b>${esc(t.id)}</b><br>${fmtD(t.date)}</p><p>${t.type==='topup'?'Top up from '+esc(t.bank):'Paid to '+esc(t.name)+' ('+esc(t.method)+' '+esc(t.detail)+')'}</p><p>Reference: ${esc(t.ref||'-')}</p><h3>${money(t.amount)}</h3>${t.fee?'<p>Fee '+money(t.fee)+'</p>':''}<p>Status: ${t.status}</p><script>print()<\/script>`);w.document.close()}
function csv(){const r=[['Date','Ref','Type','Details','Amount','Fee','Status']].concat(S.txns.map(t=>[new Date(t.date).toISOString(),t.id,t.type,t.type==='topup'?t.bank:t.name,t.amount,t.fee,t.status])),
  b=new Blob([r.map(x=>x.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\n')],{type:'text/csv'}),a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='acacia-pay-transactions.csv';a.click()}
document.addEventListener('DOMContentLoaded',()=>{prefill();boot()});
