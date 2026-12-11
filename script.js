/* Acacia Pay - wallet: top up from your bank, pay clients. Same Acacia login and Supabase project as Books/Inventory
   (data syncs per company through acacia-cloud.js). With a Server endpoint set in Settings, payments are sent to your
   backend (Pesapal / M-Pesa Daraja / bank); without one they wait as "processing" until marked paid. */
const $=id=>document.getElementById(id),SESSION_KEY='acacia_session';
AcaciaCloud.init({app:'pay',dataKey:c=>'acx_pay_local_'+c});
let S=null,page='dash';
const U=()=>{try{return JSON.parse(localStorage.getItem(SESSION_KEY)||'null')}catch{return null}};
const dkey=()=>'acx_pay_local_'+U().companyId;
const blank=()=>({clients:[],txns:[],set:{feePct:0,feeFlat:35,feeV:2,endpoint:'',acctName:U().companyName||'',bank:'Equity Bank',acctNo:'',branch:'',booksBank:''},books:{banks:[],exp:[],tax:[],at:0}});
const save=()=>localStorage.setItem(dkey(),JSON.stringify(S));
function load(){try{S=JSON.parse(localStorage.getItem(dkey())||'null')}catch{S=null}if(!S){S=blank();save()}S.set=Object.assign(blank().set,S.set);if(S.set.feeV!==2){S.set.feePct=0;S.set.feeFlat=35;S.set.feeV=2}S.clients=S.clients||[];S.txns=S.txns||[];S.books=Object.assign({banks:[],exp:[],tax:[],at:0},S.books)}
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>'KES '+(+n||0).toLocaleString('en-KE',{minimumFractionDigits:2,maximumFractionDigits:2});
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
const PAGES=[['dash','Dashboard'],['topup','Top up from bank'],['pay','Pay a vendor'],['due','Expenses & tax'],['clients','Vendors & payees'],['txns','Transactions'],['set','Settings']];

const balance=()=>S.txns.reduce((b,t)=>t.status==='failed'?b:b+(t.type==='topup'?(t.status==='completed'?t.amount:0):-(t.amount+t.fee)),0);
const pending=()=>S.txns.filter(t=>t.type==='topup'&&t.status==='pending').reduce((a,t)=>a+t.amount,0);
const fee=a=>Math.round(a*S.set.feePct)/100+S.set.feeFlat;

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
function boot(){const u=U();
  if(!u||!AcaciaCloud.isCloudId(u.companyId)){localStorage.removeItem(SESSION_KEY);$('auth').classList.remove('hidden');$('app').classList.add('hidden');return}
  $('auth').classList.add('hidden');$('app').classList.remove('hidden');$('coName').textContent=u.companyName+' · '+u.email;$('view').innerHTML='<p class="mut">Loading your workspace…</p>';
  AcaciaCloud.start({companyId:u.companyId,email:u.email,role:'admin'}).then(r=>{if(String(r).indexOf('blocked:')===0){alert(String(r).slice(8));return signOut()}}).catch(()=>{}).then(()=>{load();go(page);syncBooks().then(()=>go(page))})}
/* ---- Books sync: bank accounts + vendors come from the same company's Books data ---- */
const paidRefs=()=>new Set(S.txns.filter(t=>t.booksRef&&t.status!=='failed').map(t=>t.booksRef));
const due=(kind)=>{const p=paidRefs();return [].concat(kind==='tax'?[]:(S.books.exp||[]).map(x=>Object.assign({kind:'expense'},x)),kind==='expense'?[]:(S.books.tax||[]).map(x=>Object.assign({kind:'tax'},x))).filter(x=>!p.has(x.kind+':'+x.id))};
const kindOf=c=>c.kind||'vendor';
const KINDS={vendor:'Vendor',expense:'Expense',tax:'Tax'};
const sysBank=b=>b.system||/^(undeposited funds|petty cash)$/i.test(b.name||'')||String(b.accountNumber||'').toUpperCase()==='SYSTEM';
const bankLabel=b=>(b.name||'Bank')+(b.accountNumber?' · '+b.accountNumber:'');
const booksBanks=()=>(S.books.banks||[]).filter(b=>!sysBank(b));
let syncMsg='';
async function syncBooks(){let r;
  try{r=await AcaciaCloud.pullBooks()}catch(e){r=null}
  if(!r){syncMsg='Could not reach Books data. Showing the last copy.';return false}
  let added=0,upd=0,gone=0;
  if(r.has.banks){S.books.banks=r.banks.map(b=>({balance:+b.balance||0,name:b.name||'',accountNumber:b.accountNumber||'',currency:b.currency||'KES',system:!!b.system}));
    const sel=booksBanks().find(b=>bankLabel(b)===S.set.booksBank);
    if(sel){S.set.bank=sel.name;S.set.acctNo=sel.accountNumber||S.set.acctNo}}
  if(r.has.suppliers){const seen=new Set();
    r.suppliers.forEach(v=>{if(!v||!v.name)return;const bid=v.id||('n:'+v.name.toLowerCase());seen.add(bid);
      let c=S.clients.find(x=>x.src==='books'&&x.booksId===bid)||S.clients.find(x=>!x.src&&x.name.toLowerCase()===v.name.toLowerCase());
      if(c){if(c.name!==v.name||(!c.edited&&v.phone&&c.detail!==v.phone))upd++;c.src='books';c.kind='vendor';c.booksId=bid;c.name=v.name;c.email=v.primaryEmail||c.email||'';if(!c.edited&&v.phone)c.detail=v.phone}
      else{S.clients.push({id:uid('C'),name:v.name,method:'M-Pesa',detail:v.phone||'',email:v.primaryEmail||'',src:'books',kind:'vendor',booksId:bid});added++}});
    const used=new Set(S.txns.map(t=>t.clientId));
    S.clients=S.clients.filter(c=>{if(c.src==='books'&&!seen.has(c.booksId)&&!used.has(c.id)){gone++;return false}return true})}
  /* expenses and tax payments recorded in Books become payees (same as vendors) and "due" items */
  if(r.has.operationalCosts||r.has.taxPayments){const seenP=new Set();
    const ensure=(kind,name,key)=>{if(!name)return;seenP.add(key);let c=S.clients.find(x=>x.src==='books'&&x.booksId===key);
      if(!c){c=S.clients.find(x=>!x.src&&x.kind===kind&&x.name.toLowerCase()===name.toLowerCase());if(c){c.src='books';c.booksId=key}}
      if(c){c.name=name;c.kind=kind}else{S.clients.push({id:uid('C'),name,kind,method:'M-Pesa',detail:'',src:'books',booksId:key})}};
    if(r.has.operationalCosts){S.books.exp=r.operationalCosts.filter(x=>x&&(+x.amount||0)>0).map(x=>{const payee=String(x.vendor||x.category||'Expenses').trim();return{id:String(x.id),date:x.date||'',desc:x.description||x.category||'Expense',payee,amount:+x.amount||0}});
      S.books.exp.forEach(x=>ensure('expense',x.payee,'exp:'+x.payee.toLowerCase()))}
    if(r.has.taxPayments){S.books.tax=r.taxPayments.filter(x=>x&&(+x.amount||0)>0).map(x=>({id:String(x.id),date:x.date||'',desc:x.reference||x.type||'Tax',payee:'KRA – '+(x.type||'Tax'),amount:+x.amount||0}));
      S.books.tax.forEach(x=>ensure('tax',x.payee,'tax:'+x.payee.toLowerCase()))}
    const used2=new Set(S.txns.map(t=>t.clientId));
    S.clients=S.clients.filter(c=>{if(c.src==='books'&&(c.kind==='expense'||c.kind==='tax')&&!seenP.has(c.booksId)&&!used2.has(c.id)){gone++;return false}return true})}
  S.books.at=Date.now();save();
  syncMsg=(r.has.banks||r.has.suppliers)?`Synced from Books at ${new Date().toLocaleTimeString('en-KE',{timeStyle:'short'})}: ${booksBanks().length} bank account(s), ${S.clients.filter(c=>c.src==='books'&&(c.kind||'vendor')==='vendor').length} vendor(s), ${due().length} expense/tax item(s) to pay`+(added||upd||gone?` (${added} new, ${upd} updated, ${gone} removed)`:''):'Books has no bank accounts or suppliers saved yet.';
  return true}
async function doSync(){syncMsg='Syncing…';go(page);await syncBooks();go(page)}
const syncBar=()=>`<div class="note" style="display:flex;gap:10px;align-items:center;justify-content:space-between"><span>${esc(syncMsg||(S.books.at?'Last synced from Books '+fmtD(S.books.at):'Not synced from Books yet'))}</span><button class="btn s g" onclick="doSync()">Sync from Books</button></div>`;
let lastSync=0;window.addEventListener('focus',()=>{const u=U();if(!u||Date.now()-lastSync<20000||!$('modal').classList.contains('hidden'))return;lastSync=Date.now();
  AcaciaCloud.start({companyId:u.companyId,email:u.email,role:'admin'}).then(()=>{load();go(page);return syncBooks().then(()=>go(page))}).catch(()=>{})});
function go(p){page=p;$('nav').innerHTML=PAGES.map(([k,l])=>`<button class="${k===p?'on':''}" onclick="go('${k}')">${l}</button>`).join('');
  $('sbBal').textContent=money(balance());$('view').innerHTML=VIEWS[p]();(AFTER[p]||(()=>{}))()}
const badge=s=>`<span class="pill ${s}">${s}</span>`;
const fmtD=d=>new Date(d).toLocaleString('en-KE',{dateStyle:'medium',timeStyle:'short'});
const modal=h=>{$('mBody').innerHTML=h;$('modal').classList.remove('hidden')},closeM=()=>$('modal').classList.add('hidden');

function txTable(rows,act){return rows.length?`<table><tr><th>Date</th><th>Ref</th><th>Type</th><th>Details</th><th class="r">Amount</th><th>Status</th>${act?'<th></th>':''}</tr>${rows.map(t=>`<tr><td>${fmtD(t.date)}</td><td>${esc(t.id)}</td><td>${t.type==='topup'?'Top up':'Payment'}</td><td>${esc(t.type==='topup'?t.bank:t.name+' · '+t.method)}</td><td class="r">${t.type==='topup'?'+':'−'}${money(t.amount)}${t.fee?`<br><small>fee ${money(t.fee)}</small>`:''}</td><td>${badge(t.status)}</td>${act?`<td>${t.type==='topup'&&t.status==='pending'?`<button class="btn s g" onclick="confirmTop('${t.id}')">Mark received</button>`:t.type==='payment'&&t.status==='processing'?`<button class="btn s g" onclick="markPaid('${t.id}')">Mark paid</button> <button class="btn s o" onclick="cancelPay('${t.id}')">Cancel</button>`:t.status==='completed'?`<button class="btn s o" onclick="receipt('${t.id}')">Receipt</button>`:''}</td>`:''}</tr>`).join('')}</table>`:'<p class="mut">Nothing here yet.</p>'}

const VIEWS={
dash(){const done=S.txns.filter(t=>t.status==='completed'),inn=done.filter(t=>t.type==='topup').reduce((a,t)=>a+t.amount,0),out=S.txns.filter(t=>t.type==='payment'&&t.status!=='failed').reduce((a,t)=>a+t.amount,0);
 return`<h2>Welcome, ${esc(U().name||'')}</h2><div class="grid"><div class="card kpi d"><small>Wallet balance</small><b>${money(balance())}</b></div><div class="card kpi"><small>Topped up</small><b>${money(inn)}</b></div><div class="card kpi"><small>Paid to vendors</small><b>${money(out)}</b></div><div class="card kpi"><small>Awaiting bank transfer</small><b>${money(pending())}</b></div></div>
 <div class="row"><button class="btn g" onclick="go('topup')">Top up from bank</button><button class="btn" onclick="go('pay')">Pay a vendor</button></div>
 <div class="card"><b>Recent activity</b>${txTable(S.txns.slice().reverse().slice(0,8))}</div>`+(gateway.configured()?'':'<p class="mut">No payment provider connected: payments wait as "processing" until you send them and click Mark paid. Connect a server endpoint in Settings to send them automatically.</p>')},
topup(){const s=S.set;return`<h2>Top up from your bank</h2>${syncBar()}<div class="grid"><div class="card"><label>Your bank<select id="tBank" onchange="tb()">${booksBanks().map(b=>`<option>${esc(bankLabel(b))}</option>`).join('')}<option value="__m">Add a bank manually…</option></select></label><input id="tBankM" class="hidden" placeholder="Bank name (and account no.)"><p class="mut" id="tBal"></p><label>Amount (KES)<input id="tAmt" class="amt" inputmode="decimal" placeholder="0.00"></label><button class="btn g" onclick="newTop()">Get transfer details</button></div>
 <div class="card"><b>Transfer to this account</b><p>${esc(s.acctName)}<br>${esc(s.bank)} · ${esc(s.acctNo||'(set collection account in Settings)')}<br>${esc(s.branch)}</p><p class="mut">Use the reference shown after you click. When your bank confirms, the funds are credited to the wallet.</p></div></div><div class="card"><b>Top-ups</b>${txTable(S.txns.filter(t=>t.type==='topup').reverse(),1)}</div>`},
due(){const rows=due().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
 return`<h2>Expenses & tax</h2>${syncBar()}<div class="note">Expenses and tax payments recorded in Books appear here. Pay them from your wallet; once paid they leave this list.</div><div class="card">${rows.length?`<table><tr><th>Date</th><th>Type</th><th>Payee</th><th>Description</th><th class="r">Amount</th><th></th></tr>${rows.map(x=>`<tr><td>${esc(x.date)}</td><td>${KINDS[x.kind]}</td><td>${esc(x.payee)}</td><td>${esc(x.desc)}</td><td class="r">${money(x.amount)}</td><td><button class="btn s g" onclick="payItem('${x.kind}','${esc(x.id)}')">Pay</button></td></tr>`).join('')}</table>`:'<p class="mut">Nothing waiting. Record an expense or a tax payment in Books and sync.</p>'}</div>`},
pay(){if(!S.clients.length)return`<h2>Pay</h2><div class="card"><p>No payees yet. Vendors, expenses and tax recorded in Books appear after a sync, or add one.</p><button class="btn" onclick="go('clients')">Payees</button></div>`;
 return`<h2>Pay</h2><div class="grid"><div class="card"><label>Pay a<select id="pK" onchange="pk()">${Object.keys(KINDS).map(k=>`<option value="${k}">${KINDS[k]}</option>`).join('')}</select></label><label>Payee<select id="pC" onchange="pm(1);pi()"></select></label><label id="pIw" class="hidden">Books item<select id="pI" onchange="pit()"></select></label><label>Amount (KES)<input id="pA" class="amt" inputmode="decimal" placeholder="0.00" oninput="pf()"></label><label>Mode of payment<select id="pM" onchange="pm()">${METHODS.map(m=>`<option>${m}</option>`).join('')}</select></label><div id="pF"></div><label>Reference / invoice<input id="pR"></label><label class="row" style="font-weight:500"><input id="pS" type="checkbox" checked style="width:auto;flex:0"> Remember these details for this payee</label><p id="pFee" class="mut"></p><button class="btn g" id="pBtn" onclick="askPay()">Pay</button></div><div class="card kpi d"><small>Wallet balance (available)</small><b>${money(balance())}</b></div></div>`},
clients(){return`<h2>Vendors & payees</h2>${syncBar()}<div class="card"><div class="row"><button class="btn" style="flex:0;white-space:nowrap" onclick="editClient('')">+ Add vendor</button></div>
 ${S.clients.length?`<table><tr><th>Name</th><th>Type</th><th>Mode</th><th>Details</th><th></th></tr>${S.clients.map(c=>`<tr><td>${esc(c.name)}${c.src==='books'?' <span class="pill completed">Books</span>':''}</td><td>${KINDS[kindOf(c)]}</td><td>${esc(modeOf(c.method))}</td><td>${hasPd(c)?esc((c.pd&&c.pd.sum)||c.detail):'<span class="err">Add payment details</span>'}</td><td><button class="btn s o" onclick="editClient('${c.id}')">Edit</button> ${c.src==='books'?'':`<button class="btn s o" onclick="delClient('${c.id}')">Remove</button>`}</td></tr>`).join('')}</table>`:'<p class="mut">Nothing yet. Vendors, expenses and tax payments from Books appear here automatically.</p>'}</div>`},
txns(){return`<h2>Transactions</h2><div class="row"><button class="btn o" style="flex:0" onclick="csv()">Export CSV</button></div><div class="card">${txTable(S.txns.slice().reverse(),1)}</div>`},
set(){const s=S.set;const f=(k,l,t='text')=>`<label>${l}<input data-k="${k}" type="${t}" value="${esc(s[k])}"></label>`;
 return`<h2>Settings</h2><div class="note">To send payments automatically, point Server endpoint at your own backend that talks to your provider (Pesapal, M-Pesa Daraja or your bank). It receives the payment as JSON and must reply {"ok":true}. Keep provider keys on that server. Without an endpoint, payments stay "processing" until you mark them paid.</div><div class="grid"><div class="card"><b>Gateway</b>${f('endpoint','Server endpoint URL','url')}${f('feePct','Fee %','number')}${f('feeFlat','Flat fee (KES)','number')}</div><div class="card"><b>Collection account (where you send bank transfers)</b><label>Use a bank account from Books<select id="sBooksBank"><option value="">Enter manually</option>${booksBanks().map(b=>`<option ${bankLabel(b)===s.booksBank?'selected':''}>${esc(bankLabel(b))}</option>`).join('')}</select></label>${f('acctName','Account name')}${f('bank','Bank')}${f('acctNo','Account number')}${f('branch','Branch')}</div></div><button class="btn" onclick="saveSet()">Save settings</button><div data-acacia-appearance style="margin-top:22px"></div>`}};
const AFTER={pay:()=>{const pr=window._preset;window._preset=null;if(pr)$('pK').value=pr.kind;pk(pr);},topup:()=>tb?.()};
function pk(pr){const k=$('pK').value,list=S.clients.filter(c=>kindOf(c)===k);$('pC').innerHTML=list.length?list.map(c=>`<option value="${c.id}">${esc(c.name)}</option>`).join(''):'<option value="">(none yet)</option>';
  if(pr){const c=S.clients.find(x=>x.booksId&&x.name===pr.payee&&kindOf(x)===k);if(c)$('pC').value=c.id}
  pm(1);pi(pr)}
function pi(pr){const c=S.clients.find(x=>x.id===$('pC').value),k=$('pK').value,w=$('pIw');if(!w)return;const items=k==='vendor'||!c?[]:due(k).filter(x=>x.payee===c.name);
  w.classList.toggle('hidden',!items.length);$('pI').innerHTML='<option value="">— enter amount manually —</option>'+items.map(x=>`<option value="${esc(x.id)}">${esc(x.date)} · ${esc(x.desc)} · ${money(x.amount)}</option>`).join('');
  if(pr){$('pI').value=pr.id;pit()}else pf()}
function pit(){const k=$('pK').value,id=$('pI').value,x=due(k).find(y=>y.id===id);if(x){$('pA').value=fmtAmt(x.amount);$('pR').value=x.desc}pf()}
function payItem(kind,id){const x=due(kind).find(y=>y.id===id);if(!x)return;window._preset={kind,id,payee:x.payee};go('pay')}
function tb(){const el=$('tBal'),sel=$('tBank');if(!el||!sel)return;$('tBankM').classList.toggle('hidden',sel.value!=='__m');if(sel.value==='__m'){el.innerHTML='Type the bank you are sending from.';return}const b=booksBanks().find(x=>bankLabel(x)===sel.value);el.innerHTML=b?`Bank balance in Books: <b>${money(b.balance)}</b>`:'Pick one of your Books bank accounts to see its balance.'}

function pf(){const a=num($('pA')?.value);if($('pFee'))$('pFee').textContent=`Transaction fee ${money(fee(a))}`+(a?` · total ${money(a+fee(a))}`:'')}
function saveSet(){document.querySelectorAll('[data-k]').forEach(e=>{const k=e.dataset.k;S.set[k]=e.type==='number'?+e.value||0:e.value.trim()});
  S.set.booksBank=$('sBooksBank').value;const sel=booksBanks().find(b=>bankLabel(b)===S.set.booksBank);if(sel){S.set.bank=sel.name;S.set.acctNo=sel.accountNumber||S.set.acctNo}
save();go('set');alert('Saved')}
function editClient(id){const c=S.clients.find(x=>x.id===id)||{name:'',method:'M-Pesa'};const m=modeOf(c.method);
  modal(`<h2>${id?esc(c.name):'Add vendor'}</h2>${c.src==='books'?'<p class="mut">Name comes from Books. Set how you pay this vendor.</p>':`<label>Name<input id="eN" value="${esc(c.name)}"></label>`}<label>Mode of payment<select id="eM" onchange="document.getElementById('eF').innerHTML=payFields(this.value,{},'e')">${METHODS.map(x=>`<option ${x===m?'selected':''}>${x}</option>`).join('')}</select></label><div id="eF">${payFields(m,pdOf(c),'e')}</div><div class="row"><button class="btn o" onclick="closeM()">Cancel</button><button class="btn g" onclick="saveClient('${id}')">Save</button></div>`)}
function saveClient(id){let c=S.clients.find(x=>x.id===id),pd;const mode=$('eM').value;try{pd=readFields(mode,'e')}catch(e){return alert(e.message)}
  const n=$('eN')?.value.trim();if(!c){if(!n)return alert('Enter the vendor name.');c={id:uid('C'),name:n};S.clients.push(c)}else if(n)c.name=n;
  c.method=mode;c.pd=pd;c.detail=pd.sum;c.edited=true;save();closeM();go('clients')}
function delClient(id){if(confirm('Remove this client?')){S.clients=S.clients.filter(c=>c.id!==id);save();go('clients')}}
function newTop(){const a=num($('tAmt').value);if(!(a>0))return alert('Enter an amount.');const manual=$('tBank').value==='__m',bname=manual?$('tBankM').value.trim():$('tBank').value;if(!bname)return alert('Enter the bank name.');const bk=manual?null:booksBanks().find(x=>bankLabel(x)===bname);if(bk&&a>bk.balance&&!confirm(`Books shows ${money(bk.balance)} in ${bk.name}. Top up ${money(a)} anyway?`))return;const t={id:uid('ACP-'),type:'topup',status:'pending',amount:a,fee:0,bank:bname,date:Date.now()};S.txns.push(t);save();go('topup');
  modal(`<h2>Send ${money(a)}</h2><p>Transfer from <b>${esc(t.bank)}</b> to:<br><b>${esc(S.set.acctName)}</b><br>${esc(S.set.bank)} ${esc(S.set.acctNo)}</p><p>Reference: <b>${t.id}</b></p><p class="mut">Funds show in your wallet once the transfer is confirmed.</p><button class="btn" onclick="closeM()">Done</button>`)}
function confirmTop(id){if(!confirm('Mark this transfer as received in the collection account?'))return;S.txns.find(t=>t.id===id).status='completed';save();go(page)}
function pm(fromVendor){const c=S.clients.find(x=>x.id===$('pC')?.value);if(!c||!$('pM')){if($('pF'))$('pF').innerHTML='';return}if(fromVendor||!$('pM').dataset.init){$('pM').value=modeOf(c.method);$('pM').dataset.init=1}
  const mode=$('pM').value;$('pF').innerHTML=payFields(mode,mode===modeOf(c.method)?pdOf(c):{},'p')}
function askPay(){const a=num($('pA').value),c=S.clients.find(x=>x.id===$('pC').value),mode=$('pM').value;let pd;if(!(a>0))return alert('Enter an amount.');
  try{pd=readFields(mode,'p')}catch(e){return alert(e.message)}
  if(a+fee(a)>balance())return alert('Insufficient wallet balance. Top up from your bank first.');
  window._pay={a,cid:c.id,pd,ref:$('pR').value.trim(),keep:$('pS').checked,item:$('pI')?.value?$('pK').value+':'+$('pI').value:''};
  modal(`<h2>Confirm payment</h2><p>Pay <b>${money(a)}</b> to <b>${esc(c.name)}</b><br><small>${esc(mode)} · ${esc(pd.sum)}${pd.AccName?' · '+esc(pd.AccName):''}</small><br>Fee ${money(fee(a))} · total ${money(a+fee(a))}</p><label>Confirm with your Acacia password<input id="mPin" type="password"></label><div class="row"><button class="btn o" onclick="closeM()">Cancel</button><button class="btn g" onclick="doPay(this)">Pay now</button></div>`)}
async function doPay(btn){const pw=$('mPin').value,{a,cid,pd,ref,keep,item}=window._pay||{};if(!pw)return alert('Enter your password.');btn.disabled=true;btn.textContent='Checking…';const u=U();
  let ok=null;try{ok=await AcaciaCloud.signIn(u.email,pw,u.companyName)}catch(e){}
  if(!ok){btn.disabled=false;btn.textContent='Pay now';return alert('Wrong password.')}
  if(a+fee(a)>balance()){closeM();return alert('Insufficient balance.')}
  const c=S.clients.find(x=>x.id===cid);if(keep){c.method=pd.mode;c.pd=pd;c.detail=pd.sum;c.edited=true}
  const t={id:uid('PAY-'),type:'payment',status:'processing',amount:a,fee:fee(a),clientId:cid,name:c.name,kind:kindOf(c),booksRef:item||'',method:pd.mode,detail:pd.sum,pd,ref,by:u.email,date:Date.now()};S.txns.push(t);save();
  if(gateway.configured()){btn.textContent='Sending…';try{await gateway.send(t);t.status='completed'}catch(e){t.status='failed';alert(e.message)}save()}
  closeM();go('txns')}
function markPaid(id){if(!confirm('Confirm you have sent this payment to the client?'))return;S.txns.find(t=>t.id===id).status='completed';save();go(page)}
function cancelPay(id){if(!confirm('Cancel this payment and return the funds to the wallet?'))return;S.txns.find(t=>t.id===id).status='failed';save();go(page)}
function receipt(id){const t=S.txns.find(x=>x.id===id),w=window.open('','_blank');if(!w)return alert('Allow pop-ups to print.');
  w.document.write(`<body style="font:14px sans-serif;max-width:380px;margin:30px auto"><h2>${esc(U().companyName)} · Acacia Pay</h2><p>Receipt <b>${esc(t.id)}</b><br>${fmtD(t.date)}</p><p>${t.type==='topup'?'Top up from '+esc(t.bank):'Paid to '+esc(t.name)+' ('+esc(t.method)+' '+esc(t.detail)+')'}</p><p>Reference: ${esc(t.ref||'-')}</p><h3>${money(t.amount)}</h3>${t.fee?'<p>Fee '+money(t.fee)+'</p>':''}<p>Status: ${t.status}</p><script>print()<\/script>`);w.document.close()}
function csv(){const r=[['Date','Ref','Type','Details','Amount','Fee','Status']].concat(S.txns.map(t=>[new Date(t.date).toISOString(),t.id,t.type,t.type==='topup'?t.bank:t.name,t.amount,t.fee,t.status])),
  b=new Blob([r.map(x=>x.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\n')],{type:'text/csv'}),a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='acacia-pay-transactions.csv';a.click()}
document.addEventListener('DOMContentLoaded',()=>{prefill();boot()});
