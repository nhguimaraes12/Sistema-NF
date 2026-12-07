import {readImagePage} from './ocr-browser.js';
import * as pdfjs from './vendor/pdf.mjs';
pdfjs.GlobalWorkerOptions.workerSrc=new URL('./vendor/pdf.worker.mjs',import.meta.url).href;
const $=s=>document.querySelector(s), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=v=>v===null||v===undefined?'':(v/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const val=v=>v===null||v===undefined?'':(v/100).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});
const uid=()=>crypto.randomUUID();
let state={version:1,revision:0,records:[],invoices:[],events:[],imports:[],pending:[]}, busy=false, diskOk=false;
const clone=o=>JSON.parse(JSON.stringify(o));
let importingApuracoes=false,scanningNotes=false,pdfReaderWorker=null;
let globalSearchIndex=null,globalSearchSource=null,globalSearchRevision=-1,globalSearchOffset=0,globalSearchTimer=null,globalSearchResults=[];
let dataOperation=false,activeTab='records',drawSelectionInitialized=false,lastOperation=null;
let syncView={phase:'loading',configured:null,lastSuccessAt:null,dirty:false,autoMinutes:0,paused:false};
function renderSyncIndicator(){const v=NFSyncIndicator.view(syncView);$('#syncIndicatorText').textContent=v.label;$('#syncIndicatorLast').textContent=v.detail;$('#syncIndicator').dataset.state=v.tone;}

async function withDataOperation(task){if(dataOperation)return toast("Conclua a importação atual.");dataOperation=true;renderEditionStatus();try{return await task()}finally{dataOperation=false;renderEditionStatus()}}
const regionFor=(company,cnpj='')=>state.companies?.find(c=>c.cnpj===NF.digits(cnpj))?.region||NF.companyRegion(company,state.regionRules||[],cnpj);
function toast(s){$('#toast').textContent=s;$('#toast').style.display='block';setTimeout(()=>$('#toast').style.display='none',6500)}
function assertState(s){
 if(s.companies!==undefined&&(!Array.isArray(s.companies)||!s.companies.every(NFCompanies.valid)||new Set(s.companies.map(c=>c.cnpj)).size!==s.companies.length))throw Error('Cadastro de empresas inválido');
 if(s?.editionLocks!==undefined||s?.editionLog!==undefined)NFEdition.validate(s);
 if(s?.deletedApuracoes!==undefined&&(!Array.isArray(s.deletedApuracoes)||!s.deletedApuracoes.every(NFDelete.validArchive)))throw Error('Arquivo de exclusões inválido');
 if(s?.providerCorrections!==undefined&&(!Array.isArray(s.providerCorrections)||!s.providerCorrections.every(NFProvider.validRule)))throw Error('Revisões cadastrais compartilhadas inválidas');
 if(s.pixAliases!==undefined&&(!Array.isArray(s.pixAliases)||!s.pixAliases.every(x=>typeof x.key==='string'&&typeof x.cnpj==='string'&&NF.cnpjValid(x.cnpj)&&(x.company===undefined||typeof x.company==='string')&&(x.region===undefined||typeof x.region==='string'))))throw Error('Associações de nomes inválidas');
 if(s.nfPending!==undefined&&(!Array.isArray(s.nfPending)||!s.nfPending.every(x=>typeof x.hash==='string'&&typeof x.filename==='string'&&typeof x.text==='string'&&Array.isArray(x.issues)&&x.issues.every(y=>typeof y==='string'))))throw Error('Fila de notas inválida no backup');
 if(!s||s.version!==1||!['records','invoices','events','imports'].every(k=>Array.isArray(s[k]))||(s.pending!==undefined&&!Array.isArray(s.pending))||(s.regionRules!==undefined&&(!Array.isArray(s.regionRules)||!s.regionRules.every(x=>typeof x.company==='string'&&typeof x.region==='string'))))throw Error('Backup incompatível');
 const ids=new Set();for(const r of s.records){NF.validate(r,s.records,r.id);if(typeof r.id!=='string'||ids.has(r.id))throw Error('Identificador duplicado');ids.add(r.id);if(r.expectedNumber&&!/^\d+$/.test(r.expectedNumber))throw Error('Número esperado inválido')}
 const invIds=new Set();for(const x of s.invoices){if(!ids.has(x.recordId)||!Number.isSafeInteger(x.amount)||x.amount<0||!/^\d+$/.test(x.number)||invIds.has(x.id))throw Error('NF inválida no backup');invIds.add(x.id)}
 for(const p of s.pending||[])if(typeof p.hash!=='string'||typeof p.filename!=='string'||typeof p.text!=='string'||!Array.isArray(p.issues)||!p.issues.every(x=>typeof x==='string'))throw Error('Arquivo para revisar inválido no backup');
}
function prepareChange(original,action,mutate,detail={}){
 const next=clone(original);
 mutate(next);
 const currentLocks=next.editionLocks;
 next.editionLocks=[...(currentLocks||[]),...(original.editionLocks||[])];
 try{NF.applyRibCap(next,detail)}finally{if(currentLocks===undefined)delete next.editionLocks;else next.editionLocks=currentLocks}
 NFCompanies.capture(next);
 const nameChanges=NFCompanies.cleanNames(next,NFEdition);
 if(nameChanges.length)detail.companyNameChanges=nameChanges;
 NFEdition.transition(original,next);
 assertState(next);
 next.revision=(original.revision||0)+1;
 next.events.push({id:uid(),at:new Date().toISOString(),action,detail});
 return next;
}
async function commit(action,mutate,detail={}){
 if(busy)throw Error('Aguarde o salvamento atual');
 if(!diskOk)throw Error('Dados não carregados. Reinicie o aplicativo antes de alterar.');
 busy=true;
 try{
  const next=prepareChange(state,action,mutate,detail);
  const res=await fetch('/api/state',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(next)});
  if(!res.ok)throw Error('Falha ao gravar: '+await res.text());
  state=next;syncView.dirty=true;renderSyncIndicator();
  $('#saved').textContent='Salvo em Dados • '+new Date().toLocaleTimeString('pt-BR');
  if(!importingInvoices&&!importingApuracoes)render();
  notifyCommitted(action,detail);
 }finally{busy=false}
}
const filtered=(allTakers=false)=>state.records.filter(r=>(r.company+' '+r.cnpj).toLowerCase().includes($('#search').value.toLowerCase())&&(!$('#extraction').value||r.extraction===$('#extraction').value.trim())&&(allTakers||r.taker===$('#taker').value)).sort((a,b)=>(a.region||'Sem região').localeCompare(b.region||'Sem região','pt-BR',{numeric:true,sensitivity:'base'})||a.company.localeCompare(b.company)||a.taker.localeCompare(b.taker));
function comparisonHtml(src){
 const d=NFProvider.detect(src,state),c=NF.compareApuracao(d,state.records);
 const row=r=>'<tr><td>'+esc(r.id?'Cadastro existente':'Leitura do PDF')+'<br>'+esc(NFCompanies.cleanName(r.company,r.region||r.notes?.[0]?.region))+'<small>CNPJ: '+esc(r.cnpj)+' · ID: '+esc(r.id||'PDF')+'</small></td><td>'+esc(r.taker)+' / '+esc(r.extraction)+'</td><td>'+esc(fmt(r.apuracao)||'Não identificado')+'</td><td>'+esc(fmt(r.pix)||(r.id?'Não cadastrado':'Não extraído do PDF'))+'</td></tr>';
 return '<details><summary>Ver registros comparados</summary><p>Comparação por CNPJ + extração + tomador. Apuração é comparada somente com apuração. HIPER PIX, bônus e 3,4% são independentes.</p><p>Arquivo: '+esc(src.filename)+'</p><table><thead><tr><th>Empresa / origem</th><th>Tomador / extração</th><th>Apuração</th><th>HIPER PIX</th></tr></thead><tbody>'+row({...d,apuracao:d.amount})+c.matches.map(row).join('')+'</tbody></table><p>'+(c.matches.length?'Cadastro(s) acima encontrado(s) pela mesma identidade.':'Nenhum cadastro com a mesma identidade.')+' PDFs diferentes são somados à apuração deste cadastro, mesmo com valores iguais. HIPER PIX e adicionais são preservados. PIO XII e KEV ficam separados.</p></details>';
}
function summaryTitle(records,data,selected=''){
 const extractions=[...new Set(records.map(r=>String(r.extraction)))];
 if(!selected&&extractions.length!==1)return 'Apurações · '+(extractions.length?'Todas as extrações':'Nenhuma extração');
 const extraction=selected||extractions[0],ids=new Set(data.records.filter(r=>String(r.extraction)===extraction).map(r=>r.id)),dates=new Set();let headerFound=false;
 const add=(d,m,y)=>{const date=new Date(Date.UTC(+y,+m-1,+d));if(date.getUTCFullYear()===+y&&date.getUTCMonth()===+m-1&&date.getUTCDate()===+d)dates.add(d.padStart(2,'0')+'/'+m.padStart(2,'0')+'/'+y)};
 for(const r of data.records)if(String(r.extraction)===extraction&&r.drawDate){const m=r.drawDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);if(m)add(m[3],m[2],m[1])}
 for(const event of data.events||[]){const detail=event.detail||{},src=detail.source;if(!src||String(detail.after?.extraction)!==extraction)continue;for(const match of (src.text||'').matchAll(/^(\d+)\s*[-–—]\s*(\d{1,2})\s*\/\s*(\d{2})\s*\/?\s*(\d{4})\b/gm))if(match[1]===extraction){add(match[2],match[3],match[4]);headerFound=true}}
 if(!headerFound)for(const item of data.imports||[]){if(item.kind!=='apuracao'||!ids.has(item.recordId))continue;const m=(item.filename||'').match(/^Apuracao_(\d{2})_(\d{2})_(\d{4})_/i);if(m)add(m[1],m[2],m[3])}
 return 'Apurações · Extração '+extraction+' · '+(dates.size===1?[...dates][0]:dates.size?'Datas divergentes':'Data não informada');
}
function renderWorkspaceContext(){
 const options=NFWorkspace.drawOptions(state,summaryTitle);let current=$('#extraction').value.trim();
 if(diskOk&&!drawSelectionInitialized&&options.length){if(options.length===1&&!current){current=options[0].extraction;$('#extraction').value=current}drawSelectionInitialized=true}
 if(current&&!options.some(o=>o.extraction===current)){current='';$('#extraction').value=''}
 const html='<option value="">Todas as extrações · visão geral</option>'+options.map(o=>'<option value="'+esc(o.extraction)+'">'+esc(o.label)+'</option>').join('');if($('#drawSelect').innerHTML!==html)$('#drawSelect').innerHTML=html;$('#drawSelect').value=current;
 const selected=options.find(o=>o.extraction===current);$('#drawContextTitle').textContent=selected?'Extração '+selected.extraction+' · '+selected.date:options.length?'Todas as extrações':'Nenhum sorteio cadastrado';$('#drawContextState').textContent=selected?(selected.closed?'Fechada':'Aberta'):'Visão geral';$('#drawContextState').className='edition-badge'+(selected?.closed?' closed':'');
 $('#drawContextScope').textContent=activeTab==='globalSearch'?'Pesquisa em todas as extrações, independente do sorteio selecionado.':activeTab==='companies'?'Empresas: cadastro geral, independente do sorteio.':activeTab==='safety'?'Verificações da base completa, independentes do sorteio selecionado.':activeTab==='history'?'Histórico desta extração, além de eventos gerais.':current?'As informações desta aba se referem ao sorteio selecionado acima.':'Selecione um sorteio para trabalhar em uma edição específica.';
}
function chooseDraw(value){if(busy||dataOperation||updating||importingInvoices||reprocessing||$('#dialog').open){$('#drawSelect').value=$('#extraction').value;return toast('Conclua a operação atual antes de trocar de sorteio.')}$('#extraction').value=value;drawSelectionInitialized=true;render()}
$('#drawSelect').addEventListener('change',e=>chooseDraw(e.target.value));
function showOperation(notice){lastOperation=notice;$('#operationNotice').hidden=!notice;if(!notice)return;$('#operationText').textContent=notice.message;$('#operationAction').hidden=!notice.target;$('#operationAction').textContent=notice.label||'Ver registro'}
function notifyCommitted(action,detail){showOperation(NFOperations.result(state,action,detail))}
function locateRow(container,key,value){const row=[...$(container).querySelectorAll('[data-'+key+']')].find(r=>r.getAttribute('data-'+key)===String(value));if(row){row.classList.add('located-row');row.tabIndex=-1;row.scrollIntoView({block:'center',behavior:'smooth'});row.focus({preventScroll:true})}}
async function openOperationTarget(target){
 if(busy||dataOperation||updating||importingInvoices||reprocessing||$('#dialog').open)return toast('Conclua a operação atual antes de abrir o registro.');
 if(target.type==='archive'){const archive=(state.deletedApuracoes||[]).find(a=>a.id===target.id);if(!archive)return toast('Esta apuração não está mais no arquivo de exclusões. Refaça a pesquisa.');$('#extraction').value=String(archive.record.extraction);$('#historySearch').value='';showTab('history');locateRow('#deletedRecords','archive-id',archive.id)}
 else if(target.type==='invoice'){const i=state.invoices.find(i=>i.id===target.id),r=state.records.find(r=>r.id===i?.recordId);if(!i||!r)return toast('A nota foi alterada ou desvinculada. Consulte o histórico.');$('#extraction').value=r.extraction;$('#invoiceTaker').value=r.taker;$('#invoiceSearch').value=i.number;showTab('invoices');locateRow('#invoiceRows','invoice-id',i.id)}
 else if(target.type==='record'){const r=state.records.find(r=>r.id===target.id);if(!r)return toast('O registro foi alterado ou excluído. Consulte o histórico.');$('#extraction').value=r.extraction;$('#search').value=r.cnpj;$('#taker').value=r.taker;showTab('records');locateRow('#rows','company-key',r.cnpj+'|'+r.extraction)}
 else if(target.type==='company'){$('#companySearch').value=target.cnpj;$('#companyStatus').value='all';showTab('companies');locateRow('#companyRows','company-id',target.cnpj)}
 else if(target.type==='draw'){$('#extraction').value=target.extraction;$('#search').value='';showTab('records')}
 else if(target.type==='invoices'){$('#extraction').value=target.extraction||'';$('#invoiceSearch').value='';$('#invoiceTaker').value='all';showTab('invoices')}
 else if(target.type==='nfPending'){const p=(state.nfPending||[]).find(p=>p.hash===target.hash);if(!p){const invoice=state.invoices.find(i=>i.hash===target.hash);return invoice?openOperationTarget({type:'invoice',id:invoice.id}):toast('A pendência já foi alterada. Consulte Notas emitidas.')}$('#extraction').value=NFWorkspace.extractionOf(p);$('#invoiceTaker').value='all';$('#invoiceSearch').value='';showTab('invoices');locateRow('#nfPendingRows','nf-pending',p.hash)}
 else if(target.type==='apuracaoPending'){const p=(state.pending||[]).find(p=>p.hash===target.hash);if(!p)return toast('A pendência já foi alterada. Consulte Apurações.');$('#extraction').value=NFWorkspace.extractionOf(p);$('#search').value='';$('#taker').value=p.detected?.taker||'PIO XII';showTab('records');locateRow('#pendingRows','apuracao-pending',p.hash)}
 else {$('#extraction').value=target.extraction||'';$('#historySearch').value='';showTab('history');if(target.eventId)locateRow('#events','event-id',target.eventId)}
}
$('#operationAction').onclick=()=>{if(lastOperation?.target)openOperationTarget(lastOperation.target)};
$('#operationDismiss').onclick=()=>showOperation(null);
function invoiceBatchHtml(results,initialIds){
 const rows=results.map(({target},index)=>{
  const pending=target.type==='nfPending';
  const note=pending?state.nfPending.find(p=>p.hash===target.hash):state.invoices.find(i=>i.id===target.id);
  if(!note)return '';
  const read=pending?(note.detected||{}):note;
  const record=state.records.find(r=>r.id===read.recordId);
  const status=pending?note.issues.join(' · '):initialIds.has(note.id)?'Já lançada':'Associada';
  const action=(name,label)=>`<button type="button" data-batch-result="${index}" data-batch-action="${name}">${label}</button>`;
  return `<tr data-batch-pending="${pending}"><td>${esc(record?.company||read.cnpj||'Prestador não confirmado')}<small>${esc(note.filename)}</small></td><td>${esc(record?.taker||read.taker||'—')}</td><td>${esc(read.number||'—')}</td><td>${read.amount==null?'—':esc(fmt(read.amount))}</td><td>${esc(status)}</td><td>${pending?action('review','Revisar')+action('retry','Reler PDF')+action('delete','Excluir'):action('view','Ver nota')}</td></tr>`;
 });
 return `<label class="wide"><span><input type="checkbox" data-batch-filter> Só pendências</span></label><div class="wide scroll import-results"><table><thead><tr><th>Empresa</th><th>Tomador</th><th>NF</th><th>Valor lido</th><th>Resultado</th><th>Ações</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}
async function invoiceBatchResults(fileCount,extraction,errors,batchHashes,initialIds){
 let pendingOnly=false;
 while(true){
  const results=NFOperations.batch(state,batchHashes,initialIds);
  const pending=results.filter(r=>r.target.type==='nfPending').length;
  const already=results.filter(r=>r.target.type==='invoice'&&initialIds.has(r.target.id)).length;
  const associated=results.length-pending-already;
  let selected=null;
  const summary=`<p class="wide"><strong>${fileCount} PDF(s) selecionado(s) · ${associated} associada(s) · ${already} já lançada(s) · ${pending} para revisar</strong></p>`;
  const result=modal('Conferência do lote · Sorteio '+extraction,summary+invoiceBatchHtml(results,initialIds)+`<p class="wide">${esc(errors.join(' • '))}</p>`,()=>true,'Fechar');
  const filter=$('[data-batch-filter]');
  const applyFilter=()=>{pendingOnly=filter.checked;$('#fields').querySelectorAll('[data-batch-pending="false"]').forEach(row=>row.hidden=pendingOnly)};
  filter.checked=pendingOnly;filter.onchange=applyFilter;applyFilter();
  const listener=e=>{
   const button=e.target.closest('[data-batch-result]');
   if(!button)return;
   const item=results[Number(button.dataset.batchResult)];
   if(item){selected={target:item.target,action:button.dataset.batchAction};cancel()}
  };
  $('#fields').addEventListener('click',listener);
  try{await result}finally{$('#fields').removeEventListener('click',listener)}
  if(!selected)return;
  const {target,action}=selected;
  if(action==='view'){await openOperationTarget(target);return}
  try{if(action==='review'){
   const ordered=results.filter(r=>r.target.type==='nfPending');
   const start=ordered.findIndex(r=>r.target.hash===target.hash);
   for(const item of ordered.slice(start)){
    const note=state.nfPending.find(p=>p.hash===item.target.hash);
    if(note&&!await invoiceModal(note,{batch:true}))break;
   }
  }else await handlePendingInvoice(action,target.hash)}catch(error){toast(error.message)}
 }
}

function render(){
 renderClosing();
 renderEditionStatus();
 switch(activeTab){
  case 'globalSearch':renderGlobalSearch();break;
  case 'records':renderRecords();break;
  case 'companies':renderCompanies();break;
  case 'invoices':renderInvoices();break;
  case 'reimbursements':renderReimbursements();break;
  case 'history':renderHistory();break;
 }
}
function renderHistory(){
 const historyView=NFWorkspace.history(state,$('#extraction').value.trim(),$('#historySearch').value||'');$('#historyCount').textContent=historyView.events.length+' evento(s) · '+historyView.logs.length+' fechamento(s)/reabertura(s) · '+historyView.deleted.length+' apuração(ões) arquivada(s)';
 $('#editionLogView').innerHTML=historyView.logs.slice().reverse().map(e=>'<p>'+esc(new Date(e.at).toLocaleString('pt-BR'))+' • extração '+esc(e.extraction)+' • '+(e.type==='close'?'Fechada':'Reaberta')+'<br>'+esc(e.reason||'Sem observação')+'</p>').join('')||'<p>Nenhum fechamento registrado.</p>';
 $('#deletedRecords').innerHTML=historyView.deleted.slice().reverse().map(a=>'<p data-archive-id="'+esc(a.id)+'">'+esc(a.record.company)+' • '+esc(a.record.taker)+' • extração '+esc(a.record.extraction)+' <button data-restore-apuracao="'+esc(a.id)+'">Restaurar apuração</button></p>').join('')||'<p>Nenhuma apuração excluída.</p>';
 $('#events').innerHTML=historyView.events.slice().reverse().map(x=>`<details class="event" data-event-id="${esc(x.id)}"><summary>${esc(new Date(x.at).toLocaleString('pt-BR'))} · ${esc(x.action)}</summary><pre data-event-detail="${esc(x.id)}"></pre></details>`).join('')||'<p>Nenhuma alteração registrada.</p>';

}
$('#events').addEventListener('toggle',e=>{
 const detail=e.target.querySelector('[data-event-detail]');
 if(!e.target.open||!detail||detail.textContent)return;
 const event=state.events.find(x=>x.id===detail.dataset.eventDetail);
 if(event)detail.textContent=JSON.stringify(event.detail,null,2)||'';
},true);
function renderRecords(){
 const rows=filtered(),who=$('#taker').value,scope=filtered(true),pending=NFWorkspace.pendingFor(state.pending,$('#extraction').value.trim()).filter(x=>!x.detected?.taker||x.detected.taker===who);
 $('#activeSummary').textContent=summaryTitle(scope,state,$('#extraction').value.trim());
 for(const [taker,sumId,nfId] of [['PIO XII','sumSelected','nfSelected'],['KEV','sumKev','nfKevSummary']]){const items=scope.filter(r=>r.taker===taker);$('#'+sumId).textContent=fmt(items.reduce((s,r)=>s+(r.apuracao??0),0));$('#'+nfId).textContent='NF calculada: '+fmt(items.reduce((s,r)=>s+(NF.total(r)??0),0))}
 const groups=new Map();for(const r of scope){const key=r.cnpj+'|'+r.extraction;if(!groups.has(key))groups.set(key,{company:r.company,cnpj:r.cnpj,extraction:r.extraction,region:r.region||'Sem região'});groups.get(key)[r.taker]=r;}
 const combined=[...groups.values()];
 $('#countOk').textContent=rows.filter(r=>NF.check(r,state.invoices)==='Conferida').length;$('#countPending').textContent=NFAttachments.count(state,{taker:who,search:$('#search').value,extraction:$('#extraction').value});$('#empty').hidden=combined.length>0;
 const amountColumns=[['PIO XII','apuracao','PIO XII'],['PIO XII','pix','HIPER PIX PIO XII'],['KEV','apuracao','KEV'],['KEV','pix','HIPER PIX KEV'],['PIO XII','bonus','Bônus'],['PIO XII','extra','3.4%']];
 const headers=['Empresa / CNPJ','Região','Extração',...amountColumns.map(c=>c[2]),'Total NF PIO XII','Total NF KEV','Ações'];$('#recordHead').innerHTML='<tr>'+headers.map(x=>'<th>'+esc(x)+'</th>').join('')+'</tr>';
 let html='';for(const region of [...new Set(combined.map(g=>g.region))]){
 const list=combined.filter(g=>g.region===region);for(const g of list){
 html+=`<tr data-company-key="${esc(g.cnpj+'|'+g.extraction)}"><td>${esc(NFCompanies.cleanName(g.company,g.region))}<small>${esc(g.cnpj)}</small></td><td>${esc(g.region)}</td><td>${esc(g.extraction)}</td>${amountColumns.map(([t,k,label])=>`<td class="amount" data-value="${esc(label)}">${g[t]?fmt(g[t][k]):'—'}</td>`).join('')}${['PIO XII','KEV'].map(t=>`<td class="amount" data-total="${esc(t)}"><b>${g[t]?fmt(NF.total(g[t])):''}</b></td>`).join('')}<td class="paired-actions">${['PIO XII','KEV'].filter(t=>g[t]).map(t=>`<span class="record-actions"><button ${NFEdition.active(state,g[t].extraction)?'disabled title="Sorteio fechado"':''} data-edit="${esc(g[t].id)}">${esc(t)}</button><button ${NFEdition.active(state,g[t].extraction)?'disabled title="Sorteio fechado"':''} class="danger" data-delete-apuracao="${esc(g[t].id)}">Excluir ${esc(t)}</button></span>`).join('')}</td></tr>`}
 const sum=(t,k)=>list.reduce((s,g)=>s+(g[t]?.[k]??0),0);
 html+=`<tr class="subtotal"><td colspan="3">Subtotal · ${esc(region)}</td>${amountColumns.map(([t,k])=>`<td class="amount">${fmt(sum(t,k))}</td>`).join('')}${['PIO XII','KEV'].map(t=>`<td class="amount" data-subtotal="${esc(t)}">${fmt(list.reduce((s,g)=>s+(g[t]?NF.total(g[t])??0:0),0))}</td>`).join('')}<td></td></tr>`}
 $('#rows').innerHTML=html;
 $('#pendingPanel').hidden=!pending.length;$('#pendingRows').innerHTML=pending.map(x=>`<tr data-apuracao-pending="${esc(x.hash)}"><td>${esc(x.filename)}</td><td>${esc(x.detected?.company||'Não identificada')}<small>${esc(x.detected?.cnpj||'')}</small></td><td>${esc(x.region||regionFor(x.detected?.company,x.detected?.cnpj)||'Sem região')}</td><td>${esc(x.detected?.taker||'—')} / ${esc(x.detected?.extraction||'—')}</td><td class="amount">${fmt(x.detected?.amount??null)}</td><td>${esc(x.issues.join('; '))}${comparisonHtml(x)}</td><td><button data-reprocess-pending="${esc(x.hash)}">Reprocessar</button><button data-review-pending="${esc(x.hash)}">Revisar</button><button data-dismiss-pending="${esc(x.hash)}">Retirar</button></td></tr>`).join('');
}
function renderInvoices(){
 renderInvoicePending();
 const invoiceView=NFInvoiceView.select(state,$('#invoiceTaker').value,{extraction:$('#extraction').value.trim(),search:$('#invoiceSearch').value||''});
 for(const option of $('#invoiceTaker').options)option.textContent=(option.value==='all'?'Todas':option.value)+' ('+invoiceView.counts[option.value]+')';
 $('#invoiceCount').textContent=invoiceView.rows.length+' nota(s) exibida(s) de '+invoiceView.counts.all+' vinculada(s)';$('#invoiceEmpty').hidden=invoiceView.rows.length>0;
 $('#invoiceVisibleCount').textContent=invoiceView.rows.length;$('#invoicePioValue').textContent=invoiceView.totals['PIO XII']===null?'Total fora do limite':fmt(invoiceView.totals['PIO XII']);$('#invoiceKevValue').textContent=invoiceView.totals.KEV===null?'Total fora do limite':fmt(invoiceView.totals.KEV);
 $('#invoiceRows').innerHTML=invoiceView.rows.map(x=>{const r=state.records.find(r=>r.id===x.recordId),t=NF.total(r);return `<tr data-invoice-id="${esc(x.id)}"><td>${esc(NFCompanies.cleanName(r.company,r.region||r.notes?.[0]?.region))}<small>${esc(r.taker)} / ${esc(r.extraction)}</small></td><td>${esc(x.number)}</td><td class="amount">${fmt(x.amount)}</td><td class="amount">${!NF.complete(r)?'':fmt(x.amount-t)}</td><td>${esc(x.filename)}</td><td><button ${NFEdition.active(state,r.extraction)?'disabled title="Sorteio fechado"':''} data-remove-invoice="${esc(x.id)}">Desvincular</button></td></tr>`}).join('');

}
async function deleteApuracao(recordId){
 if(busy||!diskOk||importingInvoices||reprocessing||$('#dialog').open)return toast('Conclua a operação atual antes de excluir.');
 const snapshot=NFDelete.preview(state,recordId),r=snapshot.record;
 await modal('Excluir apuração de '+r.taker,'<p class="wide"><strong>'+esc(NFCompanies.cleanName(r.company,r.region||r.notes?.[0]?.region))+'</strong><br>CNPJ '+esc(r.cnpj)+' • extração '+esc(r.extraction)+' • '+esc(r.taker)+'</p><p class="wide">Apuração: '+esc(fmt(r.apuracao)||'não preenchida')+' • Total deste tomador: '+esc(fmt(NF.total(r))||'não preenchido')+'</p><p class="wide">Será removido o lançamento completo deste tomador, incluindo seus adicionais e Hiper PIX. '+snapshot.imports.filter(x=>x.kind==='apuracao').length+' PDF(s) de apuração estão agrupados neste lançamento. '+snapshot.invoices.length+' nota(s) associada(s) serão desvinculadas e arquivadas com a exclusão. O outro tomador permanece. Os PDFs originais não são apagados. Você pode restaurar pelo Histórico.</p>'+field('Motivo (opcional)','deleteReason'),async f=>{
  const current=NFDelete.preview(state,recordId);if(JSON.stringify(current)!==JSON.stringify(snapshot))throw Error('A apuração mudou. Feche e confira novamente antes de excluir.');
  const meta={id:uid(),at:new Date().toISOString(),reason:f.get('deleteReason').trim()};
  await commit('Apuração excluída',s=>NFDelete.exclude(s,recordId,meta),{archiveId:meta.id,recordId,company:r.company,cnpj:r.cnpj,extraction:r.extraction,taker:r.taker,reason:meta.reason,notes:snapshot.invoices.length});toast('Apuração excluída. Você pode restaurar no Histórico.');
 },'Excluir esta apuração');
}
async function restoreDeletedApuracao(archiveId){
 if(busy||!diskOk||importingInvoices||reprocessing||$('#dialog').open)return toast('Conclua a operação atual antes de restaurar.');
 const archive=(state.deletedApuracoes||[]).find(x=>x.id===archiveId);if(!archive)return toast('Exclusão não encontrada.');
 await modal('Restaurar apuração excluída','<p class="wide">Restaurar '+esc(archive.record.company)+' • '+esc(archive.record.taker)+' • extração '+esc(archive.record.extraction)+' com seus valores e vínculos arquivados?</p>',async()=>{await commit('Apuração excluída restaurada',s=>NFDelete.restore(s,archiveId),{archiveId,recordId:archive.record.id});toast('Apuração restaurada.');},'Restaurar apuração');
}
function field(label,name,value='',type='text',wide=false){return `<label class="${wide?'wide':''}">${esc(label)}<input name="${name}" type="${type}" value="${esc(value)}" autocomplete="off"></label>`}
function select(label,name,options,value='',wide=false){return `<label class="${wide?'wide':''}">${esc(label)}<select name="${name}">${options.map(o=>{const [v,t]=Array.isArray(o)?o:[o,o];return `<option value="${esc(v)}" ${String(v)===String(value)?'selected':''}>${esc(t)}</option>`}).join('')}</select></label>`}
let modalResolve,modalSubmitting=false;
function modal(title,html,handler,label='Salvar'){
 $('#dialogTitle').textContent=title;$('#fields').innerHTML=html;$('#error').textContent='';$('#submit').textContent=label;$('#submit').disabled=false;modalSubmitting=false;$('#dialog').showModal();
 return new Promise(resolve=>{modalResolve=resolve;$('#form').onsubmit=async e=>{
  e.preventDefault();
  if(modalSubmitting)return;
  modalSubmitting=true;$('#error').textContent='';$('#submit').disabled=true;$('#submit').textContent=label==='Salvar'?'Salvando…':'Aguarde…';
  try{if(await handler(new FormData($('#form')))!==false){$('#dialog').close();resolve(true)}}
  catch(err){$('#error').textContent=err.message}
  finally{modalSubmitting=false;$('#submit').disabled=false;$('#submit').textContent=label}
 }});
}
function cancel(){if(busy||modalSubmitting)return;$('#dialog').close();modalResolve?.(false)}$('#cancel').onclick=cancel;$('#close').onclick=cancel;$('#dialog').addEventListener('cancel',e=>{e.preventDefault();cancel()});
const desktopBridge=globalThis.chrome?.webview;
const desktopFileRequests=new Map();desktopBridge?.addEventListener('message',e=>{if(e.data?.type==='files-chunk'){const item=desktopFileRequests.get(e.data.id);if(item)item.files.push(new File([Uint8Array.from(atob(e.data.file.base64),c=>c.charCodeAt(0))],e.data.file.name));return}if(e.data?.type!=='files-result')return;const item=desktopFileRequests.get(e.data.id);if(!item)return;desktopFileRequests.delete(e.data.id);if(e.data.error){toast(e.data.error);item.resolve([])}else item.resolve(item.files)});function chooseFiles(accept,multiple=true){if(!desktopBridge)return NFBrowserIO.pick(accept,multiple);return new Promise(resolve=>{const id=crypto.randomUUID();desktopFileRequests.set(id,{resolve,files:[]});chrome.webview.postMessage({type:'choose-files',id,accept,multiple})})}
function apuracaoSourcesHtml(r){
 const docs=state.imports.filter(x=>x.kind==='apuracao'&&x.recordId===r.id);
 return '<details class="wide"><summary>PDFs de apuração deste cadastro ('+docs.length+')</summary>'+docs.map(x=>'<p>'+esc(x.filename)+' · '+esc(x.amount==null?'Valor individual não registrado na versão antiga':fmt(x.amount))+'<small>'+esc(x.hash)+'</small></p>').join('')+'<p>O total também pode incluir valores cadastrados ou editados manualmente.</p></details>';
}
async function reviewApuracao(source){
 const d=NFProvider.detect(source,state);
 const html=field('Empresa (prestador)','company',d.company)+field('CNPJ do prestador','cnpj',d.cnpj)+field('Extração','extraction',d.extraction)+select('Tomador','taker',[['','Selecione'],'PIO XII','KEV'],d.taker)+field('Apuração deste PDF (R$) — será somada','amount',val(d.amount))+'<p class="wide">Ao confirmar, o valor deste PDF será somado ao cadastro da mesma identidade. A correção de nome/CNPJ será reaproveitada para PIO XII e KEV. Cada PDF mantém seu próprio valor e tomador. HIPER PIX, bônus e 3,4% existentes serão preservados. Confira o valor e o tomador antes de confirmar.</p><p class="wide" id="sourceSum"></p><div class="wide">'+comparisonHtml(source)+'</div><label class="wide">Texto extraído<textarea readonly>'+esc(source.text)+'</textarea></label>';
 const update=()=>{try{const f=new FormData($('#form')),amount=NF.money(f.get('amount')),c=NF.compareApuracao({cnpj:NF.digits(f.get('cnpj')),extraction:f.get('extraction').trim(),taker:f.get('taker'),amount},state.records);$('#sourceSum').textContent='Apuração atual: '+fmt(c.existing?.apuracao??0)+' + PDF: '+fmt(amount)+' = '+fmt(NF.addApuracao(c.existing?.apuracao??null,amount));}catch{$('#sourceSum').textContent='Confira os campos para calcular a soma.'}};
 const result=modal('Conferir e somar PDF de apuração',html,async f=>{
  if(state.imports.some(x=>x.kind==='apuracao'&&x.hash===source.hash))throw Error('Este arquivo já foi contabilizado');
  const d={company:f.get('company').trim(),cnpj:NF.digits(f.get('cnpj')),extraction:f.get('extraction').trim(),taker:f.get('taker'),amount:NF.money(f.get('amount'))};
  const c=NF.compareApuracao(d,state.records);if(c.status==='ambiguous')throw Error('Mais de um cadastro com a mesma identidade');
  const existing=c.existing,r=existing?{...existing,apuracao:NF.addApuracao(existing.apuracao,d.amount)}:{id:uid(),company:state.companies?.find(c=>c.cnpj===d.cnpj)?.company||d.company,cnpj:d.cnpj,extraction:d.extraction,taker:d.taker,region:regionFor(d.company,d.cnpj)||d.providerCorrection?.region||'',apuracao:NF.addApuracao(null,d.amount),bonus:null,extra:null,pix:null,expectedNumber:'',reviewed:true};
  NF.validate(r,state.records,r.id);
  await commit('PDF de apuração conferido e somado',s=>{const i=s.records.findIndex(x=>x.id===r.id);if(i>=0)s.records[i]=r;else s.records.push(r);NFProvider.remember(s,NF.detectApuracao(source.text,source.filename,[]),r);s.imports.push({hash:source.hash,kind:'apuracao',filename:source.filename,recordId:r.id,amount:d.amount});s.pending=(s.pending||[]).filter(x=>x.hash!==source.hash)},{before:existing||null,after:r,amountAdded:d.amount,source});
 },'Confirmar soma');
 $('#fields').addEventListener('input',update);$('#fields').addEventListener('change',update);update();
 let saved;try{saved=await result}finally{$('#fields').removeEventListener('input',update);$('#fields').removeEventListener('change',update)}
 if(saved&&!reprocessing){const matched=(state.pending||[]).filter(src=>NFProvider.detect(src,state).providerCorrection);if(matched.length)await reprocessPending(matched)}
 return saved;
}
async function newDraw(){
 if(busy||!diskOk||dataOperation||updating||importingInvoices||reprocessing||$('#dialog').open)return toast('Conclua a operação atual antes de criar o sorteio.');
 const catalog=NFDraws.companies(state);if(!catalog.length)return toast('Cadastre ou reative uma empresa antes de criar o sorteio.');
 const numbers=state.records.map(r=>r.extraction).filter(x=>/^\d+$/.test(x));let suggestion='';if(numbers.length)suggestion=String(numbers.map(x=>BigInt(x)).reduce((a,b)=>a>b?a:b)+1n);
 const result=await modal('Novo sorteio',field('Número da extração','drawExtraction',suggestion)+field('Data do sorteio','drawDate','','date')+'<p class="wide">Serão disponibilizadas '+catalog.length+' empresa(s) para PIO XII e KEV, mantendo nome, CNPJ e região. Apuração, Hiper PIX, bônus, 3,4%, notas e conferências começam em branco. Sorteios anteriores mantêm seus dados e seu status de fechamento.</p>',async f=>{const extraction=f.get('drawExtraction').trim(),date=f.get('drawDate');const p=NFDraws.plan(state,extraction,date,NF);await commit('Sorteio criado',s=>NFDraws.create(s,p.extraction,p.date,NF,uid),{extraction:p.extraction,date:p.date,companies:p.companies.length});$('#extraction').value=p.extraction;$('#search').value='';render()},'Criar sorteio');
 return result;
}
$('#newDraw').onclick=newDraw;
function renderCompanies(){
 const rows=NFCompanies.list(state,{search:$('#companySearch').value,status:$('#companyStatus').value}),catalog=state.companies||[],active=catalog.filter(c=>c.active!==false).length;
 $('#companyCount').textContent=active+' ativa(s) · '+(catalog.length-active)+' inativa(s) · '+rows.length+' exibida(s)';
 $('#companyEmpty').hidden=rows.length>0;
 $('#companyRows').innerHTML=rows.map(c=>'<tr data-company-id="'+esc(c.cnpj)+'" class="'+(c.active===false?'company-inactive':'')+'"><td>'+esc(c.company)+'</td><td>'+esc(c.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/,'$1.$2.$3/$4-$5'))+'</td><td>'+esc(c.region||'Sem região')+'</td><td>'+(c.active===false?'Inativa':'Ativa')+'</td><td><div class="company-actions"><button data-company-edit="'+esc(c.cnpj)+'">Editar</button><button data-company-history="'+esc(c.cnpj)+'">Histórico</button><button data-company-status="'+esc(c.cnpj)+'">'+(c.active===false?'Reativar':'Inativar')+'</button>'+(c.active===false?'':'<button data-company-include="'+esc(c.cnpj)+'">Incluir no sorteio</button>')+'</div></td></tr>').join('');
}
function companyOperationReady(){if(busy||!diskOk||dataOperation||updating||importingInvoices||reprocessing||$('#dialog').open){toast('Conclua a operação atual antes de alterar empresas.');return false}return true}
async function newCompany(){return companyModal()}
async function companyModal(cnpj=null){
 if(!companyOperationReady())return;
 const current=cnpj?(state.companies||[]).find(c=>c.cnpj===cnpj):null;if(cnpj&&!current)return toast('Empresa não encontrada.');
 const c=current||{company:'',cnpj:'',region:''};
 const result=modal(current?'Editar empresa':'Nova empresa',field('Nome da empresa','company',c.company)+field('CNPJ','cnpj',c.cnpj)+field('Região','region',c.region)+'<p class="wide">O cadastro é único para PIO XII e KEV, independente de sorteio e valores. '+(current?'Nome e região serão aplicados às apurações abertas e às próximas importações. Sorteios fechados permanecem intactos. O CNPJ não pode ser trocado aqui.':'A empresa ficará disponível para os próximos sorteios. Para utilizá-la numa extração já aberta, use Incluir no sorteio.')+'</p>',async f=>{const next={company:f.get('company').trim(),cnpj:NF.digits(f.get('cnpj')),region:f.get('region').trim()};if(current&&next.cnpj!==cnpj)throw Error('O CNPJ não pode ser trocado nesta tela. Cadastre a outra empresa separadamente.');await commit(current?'Empresa editada':'Empresa cadastrada',s=>{if(current)NFCompanies.updateCompany(s,cnpj,next,NF,NFEdition);else NFCompanies.createCompany(s,next,NF)},{before:current?clone(current):null,after:next});},current?'Salvar empresa':'Cadastrar empresa');
 if(current)$('#fields').querySelector('[name="cnpj"]').readOnly=true;
 return result;
}
async function changeCompanyStatus(cnpj){
 if(!companyOperationReady())return;const c=(state.companies||[]).find(x=>x.cnpj===cnpj);if(!c)return;
 const active=c.active===false;
 await modal(active?'Reativar empresa':'Inativar empresa','<p class="wide"><strong>'+esc(c.company)+'</strong><br>'+esc(c.cnpj)+'</p><p class="wide">'+(active?'A empresa voltará a ser incluída nos próximos sorteios.':'A empresa deixará de entrar nos próximos sorteios. Apurações, notas e histórico já existentes serão preservados.')+'</p>',async()=>commit(active?'Empresa reativada':'Empresa inativada',s=>NFCompanies.setActive(s,cnpj,active),{cnpj,before:c.active!==false,after:active}),active?'Reativar':'Inativar');
}
async function includeCompany(cnpj){
 if(!companyOperationReady())return;const c=(state.companies||[]).find(x=>x.cnpj===cnpj);if(!c||c.active===false)return toast('Reative a empresa antes de incluí-la.');
 const extractions=[...new Set(state.records.map(r=>r.extraction))].filter(e=>!NFEdition.active(state,e)).sort((a,b)=>b.localeCompare(a,'pt-BR',{numeric:true}));
 if(!extractions.length)return toast('Crie um novo sorteio para incluir as empresas ativas.');
 await modal('Incluir empresa no sorteio','<p class="wide">'+esc(c.company)+' · '+esc(c.cnpj)+'</p>'+select('Extração aberta','companyExtraction',extractions,extractions.includes($('#extraction').value)?$('#extraction').value:extractions[0])+'<p class="wide">Os tomadores ausentes serão disponibilizados com valores em branco. Lançamentos existentes não serão substituídos.</p>',async f=>{const extraction=f.get('companyExtraction');if(!extractions.includes(extraction))throw Error('Selecione uma extração aberta');if(['PIO XII','KEV'].every(t=>state.records.some(r=>r.cnpj===cnpj&&r.extraction===extraction&&r.taker===t)))throw Error('Esta empresa já está disponível para os dois tomadores nesta extração');await commit('Empresa incluída no sorteio',s=>{const latest=s.companies.find(x=>x.cnpj===cnpj);if(!latest||latest.active===false)throw Error('Reative a empresa antes de incluir');NFCompanies.add(s,{company:latest.company,cnpj,region:latest.region},extraction,NF,NFEdition,uid)},{cnpj,extraction});},'Incluir empresa');
}
async function companyHistory(cnpj){
 if($('#dialog').open||!diskOk)return;const c=(state.companies||[]).find(x=>x.cnpj===cnpj);if(!c)return;const h=NFCompanies.history(state,cnpj);
 const rows=h.records.map(r=>{const notes=h.invoices.filter(i=>i.recordId===r.id&&!!i.archived===r.archived);return '<tr><td>'+esc(r.extraction)+'</td><td>'+esc(r.taker)+'</td><td>'+esc(r.region||'Sem região')+'</td><td>'+esc(NF.complete(r)?fmt(NF.total(r)):'Dados incompletos')+'</td><td>'+esc(notes.length?notes.map(i=>'NF '+i.number+' · '+fmt(i.amount)).join('; '):'Sem NF')+'</td><td>'+(r.archived?'Excluída / arquivada':NFEdition.active(state,r.extraction)?'Sorteio fechado':'Sorteio aberto')+'</td></tr>'}).join('');
 await modal('Histórico da empresa','<p class="wide"><strong>'+esc(c.company)+'</strong> · '+esc(c.cnpj)+'</p><div class="company-history wide"><table><thead><tr><th>Extração</th><th>Tomador</th><th>Região registrada</th><th>Total esperado</th><th>Notas vinculadas</th><th>Situação</th></tr></thead><tbody>'+rows+'</tbody></table>'+(h.records.length?'':'<p>Ainda não há apurações para esta empresa.</p>')+'</div>',()=>true,'Fechar');
}
$('#companyAdd').onclick=()=>newCompany();
for(const id of ['companySearch','companyStatus'])$('#'+id).addEventListener('input',renderCompanies);
$('#companyRows').onclick=async e=>{try{const d=e.target.dataset;if(d.companyEdit)await companyModal(d.companyEdit);else if(d.companyStatus)await changeCompanyStatus(d.companyStatus);else if(d.companyHistory)await companyHistory(d.companyHistory);else if(d.companyInclude)await includeCompany(d.companyInclude)}catch(error){toast(error.message)}};
async function ensureCompanies(){
 const preview=clone(state),migrated=NFCompanies.migrate(preview,NF,NFEdition,uid);
 const changes=NFCompanies.cleanNames(preview,NFEdition);
 if(migrated||changes.length)await commit(changes.length?'Regiões removidas dos nomes das empresas':'Cadastro único de empresas atualizado',s=>{
  NFCompanies.migrate(s,NF,NFEdition,uid);NFCompanies.cleanNames(s,NFEdition);
 },{companyNameChanges:changes});
}
async function edit(record=null,source=null){
 if(importingApuracoes)return toast('Aguarde a importação das apurações');
 if(busy||!diskOk||dataOperation||updating||importingInvoices||reprocessing||$('#dialog').open)return toast('Aguarde a operação em andamento antes de editar a apuração.');
 if(source)return reviewApuracao(source);
 const r=record||{id:uid(),company:source?.suggest.company||'',cnpj:source?.suggest.cnpj||'',extraction:source?.suggest.extraction||$('#extraction').value||'',taker:source?.suggest.taker||$('#taker').value,region:source?.region||regionFor(source?.suggest.company,source?.suggest.cnpj),apuracao:source?.suggest.amount?NF.money(source.suggest.amount):null,bonus:null,extra:null,pix:null,expectedNumber:'',reviewed:false};
 const html=apuracaoSourcesHtml(r)+field('Empresa (prestador)','company',r.company)+field('CNPJ do prestador','cnpj',r.cnpj)+field('Extração','extraction',r.extraction)+select('Tomador','taker',[['','Selecione'],'PIO XII','KEV'],r.taker)+field('Região da empresa (aplicada a todos os seus cadastros)','region',r.region)+field('Número esperado da NF','expectedNumber',r.expectedNumber)+['apuracao','bonus','extra','pix'].map((k,i)=>field(['Apuração (R$) — pode ficar vazia se houver Hiper PIX','Bônus (R$) — opcional','3,4% (R$) — opcional','HIPER PIX deste tomador (R$) — opcional, vazio = zero'][i],k,val(r[k]))).join('')+`<label class="wide">Total NF<input id="editTotal" readonly value="${esc(fmt(NF.total(r)))}"></label><label>Revisão do cadastro<select name="reviewed"><option value="false" ${r.reviewed?'':'selected'}>Ainda precisa de revisão</option><option value="true" ${r.reviewed?'selected':''}>Conferi os dados e o tomador</option></select></label>`+(source?`<div class="wide">${comparisonHtml(source)}</div><p class="wide">Arquivo: ${esc(source.filename)}. A leitura é uma sugestão. Confira o CNPJ do prestador e o tomador: um PDF pode conter mais de um CNPJ.</p><label class="wide">Texto extraído (somente leitura)<textarea readonly>${esc(source.text)}</textarea></label>`:'');
 const result=modal(record?'Editar apuração':source?'Nova apuração · PDF':'Nova empresa',html,async f=>{
 const next={...r,company:f.get('company').trim(),cnpj:NF.digits(f.get('cnpj')),extraction:f.get('extraction').trim(),taker:f.get('taker'),region:f.get('region').trim()||regionFor(f.get('company'),NF.digits(f.get('cnpj'))),expectedNumber:f.get('expectedNumber').trim(),reviewed:f.get('reviewed')==='true'};
 for(const k of ['apuracao','bonus','extra','pix'])next[k]=NF.money(f.get(k));if(next.taker==='KEV'){next.bonus=null;next.extra=null}
 if(next.expectedNumber&&!/^\d+$/.test(next.expectedNumber))throw Error('Número esperado deve conter apenas dígitos');NF.validate(next,state.records,r.id);
 await commit(record?'Apuração editada':'Apuração cadastrada',s=>{s.records=s.records.filter(x=>x.id!==r.id);s.records.push(next);NFCompanies.register(s,{company:next.company,cnpj:next.cnpj,region:next.region},NF);for(const x of s.records)if(x.cnpj===next.cnpj&&!NFEdition.active(s,x.extraction)){x.region=next.region;x.company=next.company}if(source){s.imports.push({hash:source.hash,kind:'apuracao',filename:source.filename,recordId:next.id});s.pending=(s.pending||[]).filter(x=>x.hash!==source.hash)}},{before:record,after:next,source:source?{filename:source.filename,hash:source.hash,text:source.text}:null});
 });
 updateEditTotal();return result;
}
function updateEditTotal(){const out=$('#editTotal');if(!out)return;try{const f=new FormData($('#form')),r={taker:f.get('taker')};for(const k of ['apuracao','bonus','extra','pix'])r[k]=NF.money(f.get(k));out.value=fmt(NF.total(r));}catch{out.value=''}}
$('#fields').addEventListener('input',updateEditTotal);$('#fields').addEventListener('change',updateEditTotal);
function importedInvoicePages(hash,pageCount){
 if(pageCount<2||(state.nfPending||[]).some(p=>p.hash===hash||p.parentHash===hash||String(p.hash).startsWith(hash+'#page=')))return false;
 const imports=new Set(state.imports.filter(i=>i.kind==='nf').map(i=>i.hash));
 const pages=new Set(state.invoices.filter(i=>i.parentHash===hash&&imports.has(i.hash)).map(i=>i.page));
 return Array.from({length:pageCount},(_,index)=>index+1).every(page=>pages.has(page));
}
async function pdfSource(file,{readLayout=true,skipImportedKind=''}={}){
 if(file.size>20000000)throw Error('PDF excede 20 MB');
 const bytes=new Uint8Array(await file.arrayBuffer());
 if(bytes.byteLength>20000000)throw Error('PDF excede 20 MB');
 if(!new TextDecoder('latin1').decode(bytes.subarray(0,1024)).includes('%PDF-'))throw Error('Arquivo não possui cabeçalho PDF válido');
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('');
 if(skipImportedKind&&(state.imports.some(x=>x.hash===hash&&x.kind===skipImportedKind)||(skipImportedKind==='apuracao'&&(state.pending||[]).some(x=>x.hash===hash))))return {filename:file.name,hash};
 // Apenas texto/layout: nenhum viewer, ação JavaScript, formulário XFA ou recurso remoto é executado.
 if(!pdfReaderWorker||pdfReaderWorker.destroyed)pdfReaderWorker=new pdfjs.PDFWorker();
 const worker=pdfReaderWorker;
 try{await worker.promise}catch(error){worker.destroy();if(pdfReaderWorker===worker)pdfReaderWorker=null;throw error}
 const task=pdfjs.getDocument({data:bytes,worker,isEvalSupported:false,useWasm:false,disableFontFace:true,useSystemFonts:true,useWorkerFetch:false,enableXfa:false});
 let text='',layoutItems=[],invoicePages=[],ocrPages=[],ocrFailures=[],expired=false;const timer=setTimeout(()=>{expired=true;void task.destroy().catch(()=>{})},600000);
 try{const doc=await task.promise;if(doc.numPages>200)throw Error('PDF excede 200 páginas');if(skipImportedKind==='nf'&&importedInvoicePages(hash,doc.numPages))return {filename:file.name,hash,alreadyImported:true};for(let i=1;i<=doc.numPages;i++){if(expired)throw Error('Tempo limite de leitura do PDF excedido');const start=text.length;const page=await doc.getPage(i),content=await page.getTextContent();let previousY=null;for(const item of content.items){if(!('str'in item))continue;let y=item.transform[5];layoutItems.push({str:item.str,x:item.transform[4],y,w:item.width,h:item.height,page:i});if(previousY!==null&&Math.abs(previousY-y)>3)text+='\n';text+=item.str+' ';if(item.hasEOL)text+='\n';previousY=y;if(text.length>5000000||layoutItems.length>500000)throw Error('PDF excede o limite de conteúdo extraído')}if(!content.items.some(item=>'str'in item&&item.str.trim())){
    if(ocrPages.length+ocrFailures.length>=10){ocrFailures.push({page:i,error:'Limite de 10 páginas por imagem: separe o PDF em lotes menores'})}
    else {toast('Lendo imagem da página '+i+' de '+file.name);try{const reading=await readImagePage(page,i);text+=reading.text;ocrPages.push({page:i,layout:reading.layout,language:reading.language,checks:reading.checks})}catch(error){ocrFailures.push({page:i,error:error.message})}}
   }
   text+='\n';invoicePages.push({page:i,text:text.slice(start)});page.cleanup()}}finally{clearTimeout(timer);await task.destroy()}
 const invoiceLayout=readLayout?NF.invoiceLayout(layoutItems):{pages:[],cnpjs:[],takers:[],numbers:[],amounts:[]};
 for(const o of ocrPages){invoiceLayout.pages.push(o.layout);for(const key of ['cnpjs','takers','numbers','amounts'])invoiceLayout[key]=[...new Set([...invoiceLayout[key],...o.layout[key]])]}
 return{filename:file.name,hash,text,suggest:ocrPages.length||ocrFailures.length?{}:NF.suggest(text),invoiceLayout,invoicePages,ocrPages,ocrFailures};
}
async function launchAutomatic(src,context=null){
 const current=context?.state||state,save=context?.save||commit;
 if(current.imports.some(x=>x.kind==='apuracao'&&x.hash===src.hash))return false;
 const d=NFProvider.detect(src,current),comparison=NF.compareApuracao(d,current.records),existing=comparison.existing;
 if(src.ocrPages?.length||src.ocrFailures?.length)d.issues.unshift('Apuração por imagem: confira e lance os valores manualmente');
 if(comparison.status==='ambiguous')d.issues.push('Há vários cadastros com a mesma identidade; confira antes de lançar');
 if(d.issues.length){await save('PDF aguardando identificação',s=>{s.pending=(s.pending||[]).filter(x=>x.hash!==src.hash);s.pending.push({...src,detected:d,issues:d.issues,at:src.at||new Date().toISOString()})},{filename:src.filename,hash:src.hash,issues:d.issues,comparison});return false}
 const registered=current.companies?.find(c=>c.cnpj===d.cnpj)||current.records.slice().reverse().find(r=>r.cnpj===d.cnpj);
 const r=existing?{...existing,apuracao:NF.addApuracao(existing.apuracao,d.amount),region:existing.region||regionFor(d.company,d.cnpj),reviewed:false}:{id:uid(),company:registered?.company||d.company,cnpj:d.cnpj,extraction:d.extraction,taker:d.taker,region:registered?.region||src.region||d.providerCorrection?.region||regionFor(d.company,d.cnpj),apuracao:d.amount,bonus:null,extra:null,pix:null,expectedNumber:'',reviewed:false};
 NF.validate(r,current.records,r.id);
 await save('Apuração lançada automaticamente',s=>{const i=s.records.findIndex(x=>x.id===r.id);if(i>=0)s.records[i]=r;else s.records.push(r);s.imports.push({hash:src.hash,kind:'apuracao',filename:src.filename,recordId:r.id,amount:d.amount});s.pending=(s.pending||[]).filter(x=>x.hash!==src.hash)},{before:existing||null,after:r,source:src,amountAdded:d.amount,recognition:'PDF somado à apuração do mesmo CNPJ, extração e tomador; demais componentes preservados'});return true;
}
let reprocessing=false;
async function reprocessPending(items=state.pending||[]){
 if(reprocessing||busy)return toast('Aguarde o processamento atual');reprocessing=true;$('#reprocessPending').disabled=true;
 let saved=0,pending=0;const errors=[];
 try{for(const src of [...items]){try{if(state.imports.some(x=>x.kind==='apuracao'&&x.hash===src.hash)){await commit('Pendência já importada removida',s=>{s.pending=s.pending.filter(x=>x.hash!==src.hash)},{filename:src.filename,hash:src.hash});continue}toast('Reprocessando '+src.filename);if(await launchAutomatic(src))saved++;else pending++}catch(e){errors.push(src.filename+': '+e.message)}}
 await modal('Resultado do reprocessamento',`<p class="wide">${saved} lançado(s) automaticamente; ${pending} para revisar.</p><p class="wide">${esc(errors.join('\n')||'Reprocessamento concluído sem precisar anexar novamente.').replace(/\n/g,'<br>')}</p>`,()=>true,'Fechar');
 }finally{reprocessing=false;$('#reprocessPending').disabled=false}
}
async function importApuracaoBatch(){
 const files=await chooseFiles('.pdf');
 if(!files.length)return;
 const counts={saved:0,pending:0,skipped:0},errors=[];
 let interrupted=false;
 for(let start=0;start<files.length;start+=5){
  const baseRevision=state.revision||0;
  const context={state:clone(state)};
  context.save=async(action,mutate,detail)=>{context.state=prepareChange(context.state,action,mutate,detail)};
  const block={saved:0,pending:0,skipped:0};
  const chunk=files.slice(start,start+5);
  for(const [offset,file] of chunk.entries()){
   let src;
   try{
    toast('Lendo '+(start+offset+1)+' de '+files.length+' · '+file.name);
    src=await pdfSource(file,{readLayout:false,skipImportedKind:'apuracao'});
    if(context.state.imports.some(x=>x.hash===src.hash&&x.kind==='apuracao')||(context.state.pending||[]).some(x=>x.hash===src.hash)){block.skipped++;continue}
    if(src.ocrPages?.length||src.ocrFailures?.length)throw Error('Apuração por imagem: revise os dados manualmente; OCR não lança valores automaticamente');
    if(await launchAutomatic(src,context))block.saved++;else block.pending++;
   }catch(error){
    errors.push(file.name+': '+error.message);
    try{
     if(!src){
      if(file.size>20000000)continue;
      const bytes=await file.arrayBuffer();
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('');
      src={filename:file.name,hash,text:'',suggest:{}};
     }
     if(!context.state.imports.some(x=>x.kind==='apuracao'&&x.hash===src.hash)&&!(context.state.pending||[]).some(x=>x.hash===src.hash)){
      await context.save('PDF com falha de leitura',s=>{s.pending??=[];s.pending.push({...src,issues:[error.message],at:new Date().toISOString()})},{filename:file.name,reason:error.message});
      block.pending++;
     }
    }catch(saveError){errors.push(file.name+': falha ao preparar pendência: '+saveError.message)}
   }
  }
  try{
   if((context.state.revision||0)!==baseRevision){
    if((state.revision||0)!==baseRevision)throw Error('Os dados mudaram durante a importação');
    toast('Salvando bloco · '+Math.min(start+chunk.length,files.length)+' de '+files.length+' arquivos processados');
    await commit('Bloco de apurações importado',s=>Object.assign(s,context.state),{...block,files:chunk.map(f=>f.name)});
   }
   for(const key of Object.keys(counts))counts[key]+=block[key];
   $('#saved').textContent=(counts.saved+counts.pending)+' arquivo(s) salvo(s) · '+counts.skipped+' já registrado(s)';
  }catch(error){
   interrupted=true;diskOk=false;
   errors.push('O último bloco ficou sem confirmação de salvamento: '+error.message+'. Recarregue o APP e selecione o lote completo novamente. Arquivos já registrados serão ignorados.');
   $('#saved').textContent='Importação interrompida. Recarregue o APP antes de continuar.';
   break;
  }
 }
 render();
 await modal(interrupted?'Importação interrompida':'Resultado da importação',`<p class="wide">${counts.saved} apuração(ões) lançada(s); ${counts.pending} arquivo(s) para revisar; ${counts.skipped} já registrado(s).</p><p class="wide">O salvamento é feito em blocos de até cinco arquivos. Cada PDF tem seu registro no histórico.</p><p class="wide">${esc(errors.join('\n')||'Lote concluído.').replace(/\n/g,'<br>')}</p>`,()=>true,'Fechar');
}
async function importPdfs(kind){
 if(importingApuracoes||importingInvoices||busy)return toast('Aguarde a importação atual');
 importingApuracoes=kind==='apuracao';
 $('#pdf').disabled=true;
 try{if(kind==='apuracao')await importApuracaoBatch();else await importPdfFiles(kind)}finally{importingApuracoes=false;$('#pdf').disabled=false;render()}
}
async function importPdfFiles(kind){const files=await chooseFiles('.pdf');let saved=0,skipped=0,pending=0,errors=[];for(const [index,file] of files.entries()){let src;try{toast('Lendo '+(index+1)+' de '+files.length+' · '+file.name);src=await pdfSource(file,{readLayout:kind!=='apuracao',skipImportedKind:kind});if(state.imports.some(x=>x.hash===src.hash&&x.kind===kind)||(kind==='apuracao'&&(state.pending||[]).some(x=>x.hash===src.hash))){skipped++;continue}if(kind==='apuracao'){if(src.ocrPages?.length||src.ocrFailures?.length)throw Error('Apuração por imagem: revise os dados manualmente; OCR não lança valores automaticamente');if(await launchAutomatic(src))saved++;else pending++;continue}if(!src.text.trim())throw Error('PDF sem texto: utilize OCR antes de importar');if(await invoiceModal(src))saved++;else skipped++}catch(e){errors.push(file.name+': '+e.message);if(kind==='apuracao'){try{if(!src){if(file.size>20000000)continue;const bytes=await file.arrayBuffer();const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('');src={filename:file.name,hash,text:'',suggest:{}}}if(!(state.pending||[]).some(x=>x.hash===src.hash)&&!state.imports.some(x=>x.kind===kind&&x.hash===src.hash)){await commit('PDF com falha de leitura',s=>{s.pending??=[];s.pending.push({...src,issues:[e.message],at:new Date().toISOString()})},{filename:file.name,reason:e.message});pending++}}catch(saveError){errors.push('Falha ao registrar pendência: '+saveError.message)}}}}if(importingApuracoes)render();if(files.length)await modal('Resultado da importação',`<p class="wide">${saved} lançado(s)${kind==='apuracao'?' automaticamente':''}; ${pending} arquivo(s) para revisar; ${skipped} cancelado(s) ou já importado(s).</p><p class="wide">${kind==='apuracao'?'Empresas e valores reconhecidos já estão na tabela. Arquivos não reconhecidos ficam na lista de revisão. Bônus, adicional de 3,4% e HIPER PIX não são presumidos.':''}</p><p class="wide">${esc(errors.join('\n')||'Lote concluído.').replace(/\n/g,'<br>')}</p>`,()=>true,'Fechar')}
function renderInvoicePending(){
 const rows=NFWorkspace.pendingFor(state.nfPending,$('#extraction').value.trim());$('#nfPendingPanel').hidden=!rows.length;
 $('#nfPendingRows').innerHTML=rows.map(x=>'<tr data-nf-pending="'+esc(x.hash)+'"><td>'+esc(x.filename)+'</td><td>'+esc(x.issues.join('; '))+'</td><td><button data-review-nf="'+esc(x.hash)+'">Revisar e associar</button><button data-retry-nf="'+esc(x.hash)+'">Tentar novamente</button><button data-delete-nf-pending="'+esc(x.hash)+'">Excluir</button></td></tr>').join('');
}
function invoiceSources(src){
 const pages=(src.invoiceLayout?.pages||[]).filter(p=>p.cnpjs.length===1&&p.takers.length===1&&p.numbers.length===1&&p.amounts.length===1);
 if(!src.invoicePages||src.invoicePages.length<=1||(!src.ocrPages?.length&&!src.ocrFailures?.length&&new Set(pages.map(p=>p.numbers[0]+'|'+p.cnpjs[0])).size<=1))return [src];
 return src.invoicePages.map(part=>{const p=(src.invoiceLayout.pages||[]).find(x=>x.page===part.page)||{cnpjs:[],takers:[],numbers:[],amounts:[]};return {...src,parentHash:src.hash,hash:src.hash+'#page='+part.page,filename:src.filename+' (página '+part.page+')',text:part.text,invoiceLayout:p,invoicePages:undefined,page:part.page}});
}
async function acknowledgeExistingInvoice(src,invoice,context=null){
 const current=context?.state||state,save=context?.save||commit;
 const pending=(current.nfPending||[]).some(p=>p.hash===src.hash);
 if(pending)await save('Pendência reconhecida como nota já associada',s=>{
  s.nfPending=(s.nfPending||[]).filter(p=>p.hash!==src.hash);
 },{filename:src.filename,hash:src.hash,existingInvoiceId:invoice.id,existingHash:invoice.hash,reason:'Mesmo PDF já associado; nota e valores preservados'});
 if(!context)showOperation(NFOperations.invoice(current,invoice,'já estava salva; não foi duplicada'));
}
async function processInvoiceBundle(src,context=null){
 const current=context?.state||state,save=context?.save||commit;
 const counts={saved:0,pending:0,skipped:0};if(current.imports.some(x=>x.kind==='nf'&&x.hash===src.hash)){const saved=current.invoices.find(i=>i.hash===src.hash);if(saved)await acknowledgeExistingInvoice(src,saved,context);counts.skipped++;return counts}
 const parts=invoiceSources(src);
 for(const part of parts)counts[await processInvoiceSource(part,context)]++;
 if(parts.length>1&&((context?.state||state).nfPending||[]).some(x=>x.hash===src.hash))await save('PDF com várias notas separado por página',s=>{s.nfPending=s.nfPending.filter(x=>x.hash!==src.hash)},{filename:src.filename,hash:src.hash});return counts;
}
async function processInvoiceSource(src,context=null){
 const current=context?.state||state,save=context?.save||commit;
 if(current.imports.some(x=>x.kind==='nf'&&x.hash===src.hash)){const saved=current.invoices.find(i=>i.hash===src.hash);if(saved&&!context)showOperation(NFOperations.invoice(current,saved,'já estava salva; não foi duplicada'));return 'skipped'}
 const d=NF.detectInvoice(src.text,current.records,current.invoices,src.invoiceLayout);
 // Older OCR versions added #page=1 even to a one-page PDF. Resolve only
 // the same binary document AND identical recognised fields, never just CNPJ.
 const legacy=(src.invoicePages?.length===1)?current.invoices.find(i=>i.hash===src.hash+'#page=1'&&i.parentHash===src.hash&&i.page===1&&i.recordId===d.recordId&&i.number===d.number&&i.amount===d.amount):null;
 if(legacy){await acknowledgeExistingInvoice(src,legacy,context);return 'skipped'}
 const imagePages=(src.ocrPages||[]).filter(p=>!src.page||p.page===src.page),failedPages=(src.ocrFailures||[]).filter(p=>!src.page||p.page===src.page);
 if(failedPages.length){d.issues=['Leitura por imagem não concluída: '+failedPages.map(p=>'página '+p.page+': '+p.error).join('; ')+'; selecione o PDF original novamente ou revise manualmente']}
 if(imagePages.length&&!NFOcr.canAutoAssociate(src,{...d,issues:[]},NF))d.issues.unshift('Leitura por imagem sem confirmação suficiente para associar automaticamente: confira empresa, tomador, extração, número e valor');
 if(src.expectedExtraction&&((d.extraction&&src.expectedExtraction!==d.extraction)||(!d.extraction&&d.recordId&&current.records.find(r=>r.id===d.recordId)?.extraction!==src.expectedExtraction)))d.issues.push('Extração do documento '+d.extraction+' diferente da extração do lote '+src.expectedExtraction+'; confira antes de associar');
 if(d.issues.length){await save('NFS-e aguardando associação',s=>{s.nfPending=(s.nfPending||[]).filter(x=>x.hash!==src.hash);s.nfPending.push({...src,detected:d,issues:d.issues})},{filename:src.filename,hash:src.hash,detected:d});return 'pending'}
 const invoice={id:uid(),recordId:d.recordId,number:d.number,amount:d.amount,filename:src.filename,hash:src.hash,parentHash:src.parentHash||null,page:src.page||null};
 await save(imagePages.length?'NFS-e associada automaticamente após conferência de OCR':'NFS-e associada automaticamente',s=>{s.invoices.push(invoice);s.imports.push({kind:'nf',hash:src.hash,filename:src.filename,recordId:d.recordId});s.nfPending=(s.nfPending||[]).filter(x=>x.hash!==src.hash)},{invoice,text:src.text,recognition:d,ocr:src.ocrPages||[]});return 'saved';
}
let importingInvoices=false;
async function importInvoiceBatch(){
 if(importingInvoices||busy)return toast('Aguarde o processamento atual');
 importingInvoices=true;$('#nf').disabled=true;
 try{const knownExtractions=[...new Set(state.records.map(r=>r.extraction))];let expectedExtraction=$('#extraction').value.trim()||(knownExtractions.length===1?knownExtractions[0]:'');const proceed=await modal('Extração do lote de notas',field('Extração que você está fechando','nfBatchExtraction',expectedExtraction)+'<p class="wide">Informe a extração deste lote. Notas que declaram outra extração ficam para revisão. A informação do documento será preservada.</p>',f=>{expectedExtraction=f.get('nfBatchExtraction').trim();if(!/^\d+$/.test(expectedExtraction))throw Error('Informe a extração do lote');return true},'Selecionar PDFs');if(!proceed)return;const files=await chooseFiles('.pdf'),errors=[],batchHashes=new Set(),initialIds=new Set(state.invoices.map(i=>i.id));
 for(let start=0;start<files.length;start+=5){
  const baseRevision=state.revision||0,context={state:clone(state)};
  context.save=async(action,mutate,detail)=>{context.state=prepareChange(context.state,action,mutate,detail)};
  const chunk=files.slice(start,start+5);
  for(const [offset,file] of chunk.entries()){
   let src;
   try{
    toast('Lendo NF '+(start+offset+1)+' de '+files.length+' · '+file.name);
    src=await pdfSource(file,{skipImportedKind:'nf'});
    batchHashes.add(src.hash);src.expectedExtraction=expectedExtraction;
    if(src.alreadyImported)continue;
    await processInvoiceBundle(src,context);
   }catch(error){
    errors.push(file.name+': '+error.message);
    try{
     if(!src){
      if(file.size>20000000)continue;
      const bytes=await file.arrayBuffer(),hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('');
      src={filename:file.name,hash,text:'',suggest:{}};
     }
     batchHashes.add(src.hash);
     if(!context.state.imports.some(x=>x.kind==='nf'&&x.hash===src.hash)){
      await context.save('NFS-e com falha de leitura',s=>{
       s.nfPending=(s.nfPending||[]).filter(x=>x.hash!==src.hash);
       s.nfPending.push({...src,issues:[error.message]});
      },{filename:file.name,hash:src.hash});
     }
    }catch(saveError){errors.push('Não foi possível preparar a pendência de '+file.name+': '+saveError.message)}
   }
  }
  try{
   if((context.state.revision||0)!==baseRevision){
    if((state.revision||0)!==baseRevision)throw Error('Os dados mudaram durante a importação');
    toast('Salvando notas · '+Math.min(start+chunk.length,files.length)+' de '+files.length+' PDFs processados');
    await commit('Bloco de NFS-e importado',s=>Object.assign(s,context.state),{extraction:expectedExtraction,files:chunk.map(f=>f.name)});
   }
   $('#saved').textContent=Math.min(start+chunk.length,files.length)+' de '+files.length+' PDFs processados e conferidos no salvamento';
  }catch(error){
   diskOk=false;
   errors.push('Último bloco sem confirmação de salvamento: '+error.message+'. Recarregue o APP e selecione o lote completo novamente. Notas já registradas serão ignoradas.');
   $('#saved').textContent='Importação interrompida. Recarregue o APP antes de continuar.';
   break;
  }
 }
 importingInvoices=false;
 if(files.length)await invoiceBatchResults(files.length,expectedExtraction,errors,batchHashes,initialIds);
 }finally{importingInvoices=false;$('#nf').disabled=false;render()}
}
async function handlePendingInvoice(action,hash){
 const src=(state.nfPending||[]).find(x=>x.hash===hash);if(!src)return;
 if(action==='delete'){
  if(importingInvoices||busy)return toast('Aguarde o processamento atual');
  await modal('Excluir pendência de NF',`<p class="wide">Remover <strong>${esc(src.filename)}</strong> da fila de revisão? Você poderá importar o PDF novamente.</p>`,async()=>{
   await commit('Pendência de NF excluída',s=>{
    s.nfPending=s.nfPending.filter(p=>p.hash!==hash);
   },{filename:src.filename,hash,issues:src.issues});
  },'Excluir pendência');
  return;
 }
 if(action==='retry'){
 if(importingInvoices||busy)return toast('Aguarde o processamento atual');
 const [file]=await chooseFiles('.pdf',false);if(!file)return;
 importingInvoices=true;
 try{
  toast('Refazendo a leitura de '+file.name);
  const fresh=await pdfSource(file),originalHash=src.parentHash||src.hash.split('#page=')[0];
  if(fresh.hash!==originalHash)throw Error('Este PDF é diferente do arquivo pendente. Selecione o original; para outro documento, use Importar lote de NFS-e.');
  fresh.expectedExtraction=src.expectedExtraction||'';
  const result=await processInvoiceBundle(fresh);
  toast(result.saved+' nota(s) associada(s); '+result.pending+' para revisar; '+result.skipped+' já importada(s)');
 }finally{importingInvoices=false;render()}
 return;
}
 return invoiceModal(src);
}
$('#nfPendingRows').onclick=async e=>{
 const {reviewNf,retryNf,deleteNfPending}=e.target.dataset;
 const hash=reviewNf||retryNf||deleteNfPending;if(!hash)return;
 try{await handlePendingInvoice(deleteNfPending?'delete':retryNf?'retry':'review',hash)}catch(err){toast(err.message)}
};
function invoiceReadingComparison(src,detected){
 const record=state.records.find(r=>r.id===detected.recordId);
 const expectedExtraction=record?.extraction||src.expectedExtraction;
 const rows=[
  ['CNPJ do prestador',detected.cnpj,record?.cnpj],
  ['Tomador',detected.taker,record?.taker],
  ['Sorteio',detected.extraction,expectedExtraction],
  ['Número da NF',detected.number,record?.expectedNumber],
  ['Valor da NF',detected.amount==null?'':fmt(detected.amount),record&&NF.complete(record)?fmt(NF.total(record)):'']
 ];
 return `<div class="wide scroll"><p><strong>${esc(record?.company||'Cadastro não confirmado')}</strong></p><table><thead><tr><th>Campo</th><th>Leitura do PDF</th><th>Cadastro ou apuração</th></tr></thead><tbody>${rows.map(([label,read,expected])=>`<tr><th scope="row">${esc(label)}</th><td>${!read?'<span class="badge">Não confirmado</span>':expected&&read!==expected?`<span class="badge">${esc(read)}</span>`:esc(read)}</td><td>${esc(expected||'—')}</td></tr>`).join('')}</tbody></table><p>${esc((src.issues||[]).join(' · '))}</p></div>`;
}
async function invoiceModal(src,{batch=false}={}){
 const detected=NF.detectInvoice(src.text,state.records,state.invoices,src.invoiceLayout);
 const companies=new Map([...state.records,...(state.companies||[])].map(r=>[r.cnpj,r.company]));
 if(!companies.size)throw Error('Cadastre a empresa antes de importar a NF');
 const companyOptions=[['','Selecione a empresa'],...[...companies].sort((a,b)=>a[1].localeCompare(b[1],'pt-BR')).map(([cnpj,name])=>[cnpj,name+' • '+cnpj])];
 const extractions=[...new Set(state.records.map(r=>r.extraction))].sort((a,b)=>b.localeCompare(a,'pt-BR',{numeric:true}));
 const manualTaker=detected.taker?'':select('Tomador a confirmar no PDF','invoiceTakerConfirm',[['','Selecione'],'PIO XII','KEV'],'',true);
 const manualExtraction=detected.extraction?'':select('Sorteio a confirmar no PDF','invoiceExtractionConfirm',[['','Selecione'],...extractions],src.expectedExtraction||'',true);
 const number=detected.number||src.suggest?.number||'';
 const amount=detected.amount===null?src.suggest?.amount||'':val(detected.amount);
 const html=(batch?invoiceReadingComparison(src,detected):'')
  +select('Empresa da nota','invoiceCompany',companyOptions,detected.cnpj||'',true)
  +manualTaker+manualExtraction
  +field('Número da NFS-e','number',number)+field('Valor dos serviços / NF (R$)','amount',amount)
  +'<p class="wide">Tomador no PDF <strong>'+esc(detected.taker||'a confirmar')+'</strong> · Sorteio no PDF <strong>'+esc(detected.extraction||'a confirmar')+'</strong>. A associação usa a apuração da empresa para esse tomador e sorteio.</p>'
  +(src.expectedExtraction&&detected.extraction&&src.expectedExtraction!==detected.extraction?'<p class="wide"><strong>O sorteio do PDF difere do lote '+esc(src.expectedExtraction)+'. Confira antes de confirmar.</strong></p>':'')
  +'<label class="wide">'+esc(src.filename)+'<textarea readonly>'+esc(src.text)+'</textarea></label>';
 return modal('Conferir NFS-e emitida',html,async f=>{
  const cnpj=f.get('invoiceCompany'),taker=detected.taker||f.get('invoiceTakerConfirm'),extraction=detected.extraction||f.get('invoiceExtractionConfirm');
  const number=f.get('number').trim(),amount=NF.money(f.get('amount'));
  if(state.imports.some(x=>x.kind==='nf'&&x.hash===src.hash))throw Error('Esta nota já foi importada');
  if(!cnpj||!['PIO XII','KEV'].includes(taker)||!/^\d+$/.test(extraction||'')||!/^\d+$/.test(number)||amount===null||amount<0)throw Error('Confira empresa, tomador, sorteio, número e valor');
  if(detected.cnpj&&cnpj!==detected.cnpj)throw Error('O CNPJ da empresa escolhida é diferente do prestador lido no PDF');
  const matches=state.records.filter(r=>r.cnpj===cnpj&&r.taker===taker&&r.extraction===extraction);
  if(!matches.length)throw Error('Inclua a empresa no sorteio '+extraction+' para '+taker+' antes de associar a nota');
  if(matches.length!==1)throw Error('Há mais de uma apuração para essa empresa, tomador e sorteio. Revise o cadastro');
  const recordId=matches[0].id;
  if(state.invoices.some(x=>x.number===number&&state.records.find(r=>r.id===x.recordId)?.cnpj===cnpj))throw Error('Já existe NF com este número para o prestador. Confira possível duplicação.');
  const inv={id:uid(),recordId,number,amount,filename:src.filename,hash:src.hash,parentHash:src.parentHash||null,page:src.page||null};
  await commit('NFS-e associada',s=>{s.invoices.push(inv);s.imports.push({hash:src.hash,kind:'nf',filename:src.filename,recordId});s.nfPending=(s.nfPending||[]).filter(x=>x.hash!==src.hash)},{invoice:inv,text:src.text,ocr:src.ocrPages||[]});
 },batch?'Associar e ir para a próxima':'Associar e conferir');
}
async function transferModal(valueField='pix'){
 const label=valueField==='apuracao'?'Apuração':'HIPER PIX';
 const groups=new Map();
 for(const r of state.records.filter(r=>!NFEdition.active(state,r.extraction))){
  const key=r.cnpj+'|'+r.extraction;
  if(!groups.has(key))groups.set(key,{record:r,balances:{}});
  groups.get(key).balances[r.taker]=r[valueField];
 }
 const options=[['','Selecione'],...[...groups.values()].map(({record:r,balances})=>[r.id,r.company+' • '+r.cnpj+' • extração '+r.extraction+' • PIO XII '+fmt(balances['PIO XII'])+' • KEV '+fmt(balances.KEV)])];
 await modal('Transferir '+label,'<p class="wide">Os saldos integrais de PIO XII e KEV serão transferidos juntos. Cada valor será somado ao respectivo tomador na empresa de destino, na mesma extração, e ficará zerado na origem.</p>'+select('Empresa de origem','from',options)+select('Empresa de destino','to',options)+field('Motivo obrigatório','reason'),async f=>{
  const from=f.get('from'),to=f.get('to'),reason=f.get('reason');
  const detail={from,to,reason,field:valueField};
  await commit('Transferência '+label,s=>{
   const source=s.records.find(r=>r.id===from),destination=s.records.find(r=>r.id===to);
   detail.before=clone(s.records.filter(r=>r.extraction===source?.extraction&&(r.cnpj===source?.cnpj||r.cnpj===destination?.cnpj)));
   detail.transfers=NF.transferCompany(s.records,from,to,reason,valueField);
  },detail);
 });
}
async function readWorkbook(file){
 if(/\.csv$/i.test(file.name))return[{name:'CSV',rows:NF.csv((await file.text()).replace(/^\uFEFF/,''))}];
 if(!/\.xlsx$/i.test(file.name))throw Error('Use XLSX ou CSV');
 const zip=await JSZip.loadAsync(await file.arrayBuffer());const xml=async name=>{if(!zip.file(name))throw Error('Arquivo XLSX incompleto: '+name);const doc=new DOMParser().parseFromString(await zip.file(name).async('string'),'application/xml');if(doc.querySelector('parsererror'))throw Error('XML inválido em '+name);return doc};
 const wb=await xml('xl/workbook.xml'),rels=await xml('xl/_rels/workbook.xml.rels');const strings=zip.file('xl/sharedStrings.xml')?[...(await xml('xl/sharedStrings.xml')).getElementsByTagName('si')].map(si=>[...si.getElementsByTagName('t')].map(t=>t.textContent).join('')):[];
 const sheets=[];for(const sheet of wb.getElementsByTagName('sheet')){const rid=sheet.getAttribute('r:id'),rel=[...rels.getElementsByTagName('Relationship')].find(x=>x.getAttribute('Id')===rid);if(!rel)continue;let target=rel.getAttribute('Target');let path=target.startsWith('/')?target.slice(1):'xl/'+target;path=path.replace(/[^/]+\/\.\.\//g,'');const doc=await xml(path);const rows=[],rowNumbers=[];for(const row of doc.getElementsByTagName('row')){const cells=[];for(const c of row.getElementsByTagName('c')){let ref=c.getAttribute('r')||'A1',col=0;for(const ch of ref.replace(/\d/g,''))col=col*26+ch.charCodeAt(0)-64;let t=c.getAttribute('t'),v=c.getElementsByTagName('v')[0]?.textContent??'';cells[col-1]=t==='s'?strings[Number(v)]:t==='inlineStr'?[...c.getElementsByTagName('t')].map(t=>t.textContent).join(''):v===''?'':t==='str'?v:Number.isFinite(Number(v))?Number(v):v}if(cells.some(v=>v!==''&&v!=null)){rows.push(cells);rowNumbers.push(Number(row.getAttribute('r'))||rows.length)}}sheets.push({name:sheet.getAttribute('name'),rows,rowNumbers})}return sheets;
}
async function savePixAssociation(key,cnpj,entities){
 const entity=cnpj?entities.find(r=>r.cnpj===cnpj):null;
 if(cnpj&&(!entity||!NF.cnpjValid(cnpj)))throw Error('Selecione uma empresa válida');
 const before=(state.pixAliases||[]).find(x=>x.key===key)||null;
 const after=entity?{key,cnpj,company:entity.company,region:entity.region||''}:null;
 await commit('Associação semanal de Hiper PIX atualizada',s=>{s.pixAliases=(s.pixAliases||[]).filter(x=>x.key!==key);if(after)s.pixAliases.push(after)},{before,after});
}
async function importPixNfColumns(file,hash,sheets,layouts){
 const extractions=[...new Set(state.records.map(r=>r.extraction))],extraction=$('#extraction').value.trim()||(extractions.length===1?extractions[0]:'');
 const choices={};let plan;
 const html='<p class="wide">'+esc(file.name)+'</p><p class="wide"><b>NF PIO XII → Hiper PIX PIO XII. NF KEV → Hiper PIX KEV.</b> A apuração dos canhotos, bônus e 3,4% serão preservados. POSITIVADOS e VENDAS não são importados como valores.</p>'+field('Extração desta planilha','nfPixExtraction',extraction)+'<p class="wide">As duas colunas são importadas juntas. Confira os nomes e os valores antes de confirmar. Se um nome não for reconhecido, selecione o cadastro correspondente. Cada escolha é salva na hora e fica fixa nas próximas semanas, mesmo mudando a extração ou fechando esta janela. Para trocar, selecione outra empresa. Os valores só são importados ao confirmar.</p><p class="wide" id="nfPixTotals"></p><div class="wide preview" id="nfPixNames"></div><h3 class="wide">Valores que ficarão no sistema</h3><div class="wide preview" id="nfPixResults"></div>';
 const result=modal('Importar Hiper PIX por empresa',html,async()=>{
  refresh();if(plan.errors.length)throw Error('Resolva as empresas e valores destacados antes de importar');if(!plan.additions.length)throw Error('Nenhum valor identificado');if(state.imports.some(x=>x.kind==='pix'&&x.hash===hash))throw Error('Esta planilha já foi importada');
  const before=plan.additions.map(x=>({cnpj:x.cnpj,extraction:x.extraction,taker:x.taker,pix:x.before}));
  await commit('Hiper PIX preenchido pelas colunas NF PIO XII e NF KEV',s=>{
   for(const item of plan.additions){const old=s.records.find(r=>NF.key(r)===NF.key(item));if(old){old.pix=item.pix;old.reviewed=false}else{const r={id:uid(),company:item.company,cnpj:item.cnpj,extraction:item.extraction,taker:item.taker,region:item.region,apuracao:null,bonus:null,extra:null,pix:item.pix,expectedNumber:'',reviewed:false};NF.validate(r,s.records);s.records.push(r)}}
   s.pixAliases??=[];for(const row of plan.rows){s.pixAliases=s.pixAliases.filter(x=>x.key!==row.key);const entity=plan.entities.find(x=>x.cnpj===row.cnpj);s.pixAliases.push({key:row.key,cnpj:row.cnpj,company:entity.company,region:entity.region||''})}
   s.imports.push({kind:'pix',filename:file.name,hash});
  },{filename:file.name,hash,before,values:plan.additions,mode:'Preencher somente Hiper PIX com NF PIO XII / NF KEV, sem somar à apuração de canhotos'});
  toast('Hiper PIX preenchido. A apuração de canhotos foi preservada.');
 },'Confirmar valores de Hiper PIX');
 function refresh(){
  plan=NFPix.nfPlan(sheets,layouts,state.records,$('[name=nfPixExtraction]').value.trim(),choices,state.pixAliases||[],NF);
  const sums={pio:0,kev:0};for(const row of plan.rows){sums.pio+=row.pio??0;sums.kev+=row.kev??0}
  $('#nfPixTotals').textContent=plan.rows.length+' linha(s) · NF PIO XII: '+fmt(sums.pio)+' · NF KEV: '+fmt(sums.kev)+(plan.errors.length?' · '+plan.errors.length+' pendência(s) para resolver':' · Empresas identificadas');
  const options=plan.entities.slice().sort((a,b)=>a.company.localeCompare(b.company,'pt-BR'));
  $('#nfPixNames').innerHTML='<table><thead><tr><th>Empresa na planilha / região</th><th>Empresa no sistema</th><th>NF PIO XII</th><th>NF KEV</th></tr></thead><tbody>'+plan.rows.map((row,i)=>'<tr><td>'+esc(row.company)+'<small>'+esc(row.region)+' · '+esc(row.sheet)+' / linha '+row.row+'</small>'+(row.issues.length?'<p class="pix-errors">'+esc(row.issues.join('; '))+'</p>':'')+'</td><td><select aria-label="Empresa correspondente a '+esc(row.company)+'" data-pix-company="'+i+'"><option value="">Selecione a empresa</option>'+options.map(r=>'<option value="'+esc(r.cnpj)+'" '+(r.cnpj===row.cnpj?'selected':'')+'>'+esc(NFCompanies.cleanName(r.company,r.region||r.notes?.[0]?.region))+' · '+esc(r.cnpj)+'</option>').join('')+'</select></td><td class="amount">'+esc(row.pio===null?'Sem valor':fmt(row.pio))+'</td><td class="amount">'+esc(row.kev===null?'Sem valor':fmt(row.kev))+'</td></tr>').join('')+'</tbody></table>';
  $('#nfPixResults').innerHTML='<table><thead><tr><th>Empresa</th><th>Extração / tomador</th><th>Hiper PIX atual</th><th>Hiper PIX após importar</th></tr></thead><tbody>'+plan.additions.map(x=>'<tr><td>'+esc(x.company)+(x.sourceRows.length>1?'<small>'+x.sourceRows.length+' linhas somadas da planilha</small>':'')+'</td><td>'+esc(x.extraction)+' / '+esc(x.taker)+'</td><td class="amount">'+esc(x.before===null?'Não preenchido':fmt(x.before))+'</td><td class="amount">'+esc(fmt(x.pix))+'</td></tr>').join('')+'</tbody></table>';
  $('#submit').disabled=!!plan.errors.length||!plan.additions.length;
  for(const el of $('#nfPixNames').querySelectorAll('select'))el.onchange=async()=>{const key=plan.rows[Number(el.dataset.pixCompany)].key,value=el.value;el.disabled=true;try{await savePixAssociation(key,value,plan.entities);choices[key]=value;toast('Associação salva para as próximas semanas.')}catch(e){toast('Não foi possível salvar a associação: '+e.message)}finally{refresh()}};
 }
 $('[name=nfPixExtraction]').oninput=refresh;refresh();return result;
}
async function importPix(){const [file]=await chooseFiles('.csv,.xlsx',false);if(!file)return;try{
 const bytes=await file.arrayBuffer(),hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('');if(state.imports.some(x=>x.kind==='pix'&&x.hash===hash))throw Error('Esta planilha já foi importada');
 const sheets=await readWorkbook(file);if(!sheets.length)throw Error('Nenhuma aba encontrada');const nfLayouts=NFPix.nfLayout(sheets);if(nfLayouts.length)return importPixNfColumns(file,hash,sheets,nfLayouts);const configs=NFPix.detect(sheets),recognized=configs.filter(c=>c.recognized),best=[...(recognized.length?recognized:configs)].sort((a,b)=>b.score-a.score)[0],options=[...(recognized.length>1?[['all','Todas as abas identificadas ('+recognized.length+')']]:[]),...sheets.map((x,i)=>[String(i),x.name])];
 const extractions=[...new Set(state.records.map(r=>r.extraction))],filenameExtra=file.name.match(/extra[cç][aã]o[ _.-]*(\d+)/i)?.[1]||'',commonExtraction=$('#extraction').value||filenameExtra||(extractions.length===1?extractions[0]:''),commonTaker=NFPix.taker(file.name)||$('#taker').value;let currentPlan;
 const selected=recognized.length>1?'all':String(best.index);
 const html=`<p class="wide">${esc(file.name)} · Associação somente pelo nome da empresa. Confira os saldos abaixo antes de importar. <b>Os valores serão somados ao HIPER PIX atual de cada tomador.</b></p>`+select('Aba(s) do arquivo','pixSource',options,selected)+field('Extração (quando não constar na planilha)','pixExtraction',commonExtraction)+select('Tomador (quando não constar na planilha ou aba)','pixTaker',['PIO XII','KEV'],commonTaker)+`<p id="pixSourceNote" class="wide"></p><p id="pixTotals" class="wide"></p><div id="pixPreview" class="preview wide"></div><details class="wide pix-advanced"><summary>Ajustar leitura da planilha (opcional)</summary><div class="pix-settings">${select('Aba a ajustar','pixConfigSheet',sheets.map((x,i)=>[String(i),x.name]),String(best.index))}${field('Linha do cabeçalho (contando linhas não vazias)','pixHeader',String(best.headerRow+1),'number')}<div id="pixMappings" class="pix-settings wide"></div></div><div id="pixRawPreview" class="preview"></div></details>`;
 const result=modal('Importar HIPER PIX',html,async()=>{
  refreshPreview();if(currentPlan.errors.length)throw Error('Confira os itens destacados antes de importar');if(!currentPlan.additions.length)throw Error('Nenhum valor identificado');if(state.imports.some(x=>x.kind==='pix'&&x.hash===hash))throw Error('Esta planilha já foi importada');
  const additions=currentPlan.additions.map(item=>({id:uid(),company:item.company,cnpj:item.cnpj,extraction:item.extraction,taker:item.taker,region:item.region||regionFor(item.company,item.cnpj),apuracao:null,bonus:null,extra:null,pix:item.pix,expectedNumber:'',reviewed:false,sourceRows:item.sourceRows}));
  for(const r of additions)NF.validate(r,[],r.id);
  await commit('HIPER PIX importado',s=>{for(const r of additions){const existing=s.records.find(x=>NF.key(x)===NF.key(r));if(existing){existing.pix=(existing.pix??0)+r.pix;existing.reviewed=false}else s.records.push(r)}s.imports.push({hash,kind:'pix',filename:file.name})},{filename:file.name,hash,sheets:selectedConfigs().map(x=>x.name),additions,before:currentPlan.additions.map(x=>({cnpj:x.cnpj,extraction:x.extraction,taker:x.taker,pix:x.before})),mode:'Somar ao saldo atual'});toast('HIPER PIX importado: '+additions.length+' saldo(s) atualizado(s).');
 },'Importar valores');
 function selectedConfigs(){const source=$('[name=pixSource]').value;return source==='all'?configs.filter(c=>c.recognized):[configs[Number(source)]]}
 function refreshPreview(){currentPlan=NFPix.plan(sheets,selectedConfigs(),state.records,{filename:file.name,extraction:$('[name=pixExtraction]').value.trim(),taker:$('[name=pixTaker]').value},NF);const list=currentPlan.additions,included=selectedConfigs(),excluded=configs.filter(c=>!included.includes(c));$('#pixSourceNote').textContent='Abas incluídas: '+included.map(c=>c.name).join(', ')+(excluded.length?' · Não incluídas: '+excluded.map(c=>c.name).join(', '):'');$('#pixTotals').textContent='PIO XII: '+fmt(list.filter(r=>r.taker==='PIO XII').reduce((s,r)=>s+r.pix,0))+' · KEV: '+fmt(list.filter(r=>r.taker==='KEV').reduce((s,r)=>s+r.pix,0))+' · '+list.length+' saldo(s)'+(currentPlan.skipped?' · '+currentPlan.skipped+' linha(s) de resumo/vazias ignorada(s)':'');
 $('#pixPreview').innerHTML=(currentPlan.errors.length?`<div class="pix-errors">${currentPlan.errors.slice(0,12).map(x=>'<p>'+esc(x)+'</p>').join('')}${currentPlan.errors.length>12?'<p>+'+(currentPlan.errors.length-12)+' itens para revisar</p>':''}</div>`:'')+(list.length?`<table><thead><tr><th>Empresa / CNPJ</th><th>Extração</th><th>Tomador</th><th>Saldo atual</th><th>Importar</th><th>Saldo após importação</th></tr></thead><tbody>${list.map(r=>`<tr><td>${esc(NFCompanies.cleanName(r.company,r.region||r.notes?.[0]?.region))}<small>${esc(r.cnpj)}</small></td><td>${esc(r.extraction)}</td><td>${esc(r.taker)}</td><td class="amount">${fmt(r.before)}</td><td class="amount">${fmt(r.pix)}</td><td class="amount"><b>${fmt(r.before+r.pix)}</b></td></tr>`).join('')}</tbody></table>`:'<p>Nenhum valor identificado. Confira extração, tomador ou abra Ajustar leitura.</p>');$('#submit').disabled=!!currentPlan.errors.length||!list.length;
 const usesCommon=selectedConfigs().some(c=>c.mapping.taker===''&&c.mapping.pio===''&&c.mapping.kev===''&&!NFPix.taker(c.name)&&!NFPix.taker(file.name));$('[name=pixTaker]').closest('label').hidden=!usesCommon;$('[name=pixSource]').closest('label').hidden=sheets.length===1;$('[name=pixExtraction]').closest('label').hidden=selectedConfigs().every(c=>c.mapping.extraction!=='');
 }
 function showConfig(){const c=configs[Number($('[name=pixConfigSheet]').value)],sheet=sheets[c.index];$('[name=pixHeader]').value=String(c.headerRow+1);const headers=sheet.rows[c.headerRow]||[],opts=[['','Não consta / automático'],...Array.from({length:headers.length},(_,i)=>[String(i),String(headers[i]??'Coluna '+(i+1))])];$('#pixMappings').innerHTML=[['company','Empresa'],['extraction','Extração'],['taker','Tomador'],['amount','Valor único'],['pio','Valor PIO XII (coluna separada)'],['kev','Valor KEV (coluna separada)']].map(([key,label])=>select(label,'pixMap_'+key,opts,c.mapping[key])).join('');for(const el of $('#pixMappings').querySelectorAll('select'))el.onchange=()=>{c.mapping[el.name.replace('pixMap_','')]=el.value;refreshPreview()};$('#pixRawPreview').innerHTML='<table>'+sheet.rows.slice(Math.max(0,c.headerRow-1),c.headerRow+5).map((row,i)=>'<tr>'+row.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</table>';}
 $('[name=pixConfigSheet]').onchange=showConfig;$('[name=pixHeader]').onchange=()=>{const c=configs[Number($('[name=pixConfigSheet]').value)],index=Number($('[name=pixHeader]').value)-1;c.headerRow=index;if(Number.isInteger(index)&&index>=0&&index<sheets[c.index].rows.length){c.mapping=NFPix.mapping(sheets[c.index].rows[index]);showConfig()}refreshPreview()};$('[name=pixSource]').onchange=()=>{const value=$('[name=pixSource]').value;if(value!=='all'){$('[name=pixConfigSheet]').value=value;showConfig()}refreshPreview()};$('[name=pixExtraction]').oninput=refreshPreview;$('[name=pixTaker]').onchange=refreshPreview;showConfig();refreshPreview();await result;
 }catch(e){toast(e.message)}}
const desktopExports=new Map();desktopBridge?.addEventListener('message',e=>{if(e.data?.type!=='export-result')return;const entry=desktopExports.get(e.data.id);if(!entry)return;desktopExports.delete(e.data.id);if(e.data.status==='failed')entry.reject(Error(e.data.error||'Falha ao salvar'));else entry.resolve(e.data.status==='saved')});
async function download(name,content,type='application/json'){if(!desktopBridge)return NFBrowserIO.download(name,content,type);const blob=new Blob([content],{type});if(blob.size>20000000)throw Error('Exportação excede 20 MB');const base64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(Error('Falha ao preparar exportação'));reader.readAsDataURL(blob)});return new Promise((resolve,reject)=>{const id=crypto.randomUUID();desktopExports.set(id,{resolve,reject});chrome.webview.postMessage({type:'export',id,name,base64})})}
async function exportExcel(){
 const rows=filtered(true);if(!rows.length)return toast('Nenhuma apuração no filtro');
 const button=$('#excel');button.disabled=true;
 try{const bytes=await NFExcel.build(rows,state.invoices,NF);const date=new Date().toLocaleDateString('sv-SE');const saved=await download('Apuracao-'+date+'.xlsx',bytes,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');toast(saved?'Relatório Excel (.xlsx) salvo.':'Exportação cancelada.');}catch(e){toast('Falha ao gerar Excel: '+e.message)}finally{button.disabled=false}
}
async function restore(previousVersion=false){if(previousVersion===true)toast('Escolha estado.json dentro da pasta Dados da instalação antiga. Feche o CMD antigo antes de importar.');const [f]=await chooseFiles('.json',false);if(!f)return;try{const restored=JSON.parse(await f.text());assertState(restored);await modal(previousVersion===true?'Trazer dados da versão anterior':'Restaurar backup',`<p class="wide">Este arquivo contém ${restored.records.length} apuração(ões), ${restored.invoices.length} nota(s) e ${restored.events.length} evento(s). Ele substituirá os dados atuais. A versão anterior será preservada em Backups na base fixa de dados.</p>`,async()=>{await commit('Dados restaurados de arquivo',s=>{for(const k of ['records','invoices','imports'])s[k]=restored[k];s.events.push({id:uid(),at:new Date().toISOString(),action:'Histórico importado de backup',detail:{filename:f.name,importedEvents:restored.events}});s.pending=restored.pending||[];s.regionRules=restored.regionRules||[];s.companies=restored.companies||[];s.nfPending=restored.nfPending||[];s.pixAliases=restored.pixAliases||[];s.providerCorrections=restored.providerCorrections||[];s.deletedApuracoes=restored.deletedApuracoes||[];if(!(s.editionLog||[]).length){s.editionLocks=restored.editionLocks||[];s.editionLog=restored.editionLog||[]}},{filename:f.name});},'Restaurar estes dados')}catch(e){toast(e.message)}}
async function demo(){if(state.records.some(r=>r.cnpj==='11222333000181'&&r.extraction==='376'))return toast('Exemplo já cadastrado');await modal('Exemplo matemático · Morro Agudo',`<p class="wide">Os valores vieram do histórico. CNPJ 11.222.333/0001-81 é fictício para teste. PDFs não foram recebidos nem lidos. Os registros ficarão sem revisão documental.</p>`,async()=>{
 let records=['PIO XII','KEV'].map((t,i)=>({id:uid(),company:'MORRO AGUDO — EXEMPLO',cnpj:'11222333000181',region:'Região a confirmar',extraction:'376',taker:t,apuracao:i?214200:216000,bonus:i?null:0,extra:i?null:94700,pix:180000,expectedNumber:i?'20':'19',reviewed:false}));await commit('Exemplo 376 carregado',s=>{s.records.push(...records);records.forEach((r,i)=>s.invoices.push({id:uid(),recordId:r.id,number:i?'20':'19',amount:i?394200:490700,filename:'Referência textual — sem PDF',hash:''}))},{warning:'Exemplo informado; CNPJ fictício; sem validação dos PDFs',records});},'Carregar exemplo')}
$('#rows').onclick=e=>{const id=e.target.dataset.edit,remove=e.target.dataset.deleteApuracao;if(remove){deleteApuracao(remove);return}if(id)edit(state.records.find(r=>r.id===id))};
$('#deletedRecords').onclick=e=>{const id=e.target.dataset.restoreApuracao;if(id)restoreDeletedApuracao(id)};
$('#reprocessPending').onclick=()=>reprocessPending();
$('#pendingRows').onclick=async e=>{const hash=e.target.dataset.reprocessPending||e.target.dataset.reviewPending||e.target.dataset.dismissPending;if(!hash)return;const src=(state.pending||[]).find(x=>x.hash===hash);if(!src)return;if(e.target.dataset.reprocessPending){await reprocessPending([src]);return}if(e.target.dataset.dismissPending){await modal('Retirar arquivo da revisão',`<p class="wide">${esc(src.filename)} será retirado da lista. O registro desta ação será preservado no histórico.</p>`,async()=>commit('Arquivo retirado da revisão',s=>{s.pending=s.pending.filter(x=>x.hash!==hash)},{filename:src.filename,hash}),'Retirar');return}const d=src.detected;const prepared={...src,suggest:d?{company:d.company,cnpj:d.cnpj,extraction:d.extraction,taker:d.taker,amount:val(d.amount)}:src.suggest||{}};const existing=d?NF.compareApuracao(d,state.records).existing:null;await edit(existing||null,prepared)};
$('#invoiceRows').onclick=async e=>{const id=e.target.dataset.removeInvoice;if(!id)return;const inv=state.invoices.find(i=>i.id===id);await modal('Desvincular NF',field('Motivo obrigatório','reason'),async f=>{if(!f.get('reason').trim())throw Error('Informe o motivo');await commit('NF desvinculada',s=>{s.invoices=s.invoices.filter(i=>i.id!==id);s.imports=s.imports.filter(x=>!(x.kind==='nf'&&x.hash===inv.hash))},{invoice:inv,reason:f.get('reason')})})};
$('#invoiceTaker').addEventListener('change',render);$('#invoiceSearch').addEventListener('input',render);$('#historySearch').addEventListener('input',render);
for(const id of ['search','extraction','taker'])$('#'+id).addEventListener('input',render);
function safetyHtml(report){
 const status=report.status||'NÃO TESTADO';let html='<p><strong>'+esc(status)+'</strong> · '+esc(report.at?new Date(report.at).toLocaleString('pt-BR'):'Sem horário registrado')+'</p>';
 if(report.errors!==undefined)html+='<p>'+report.errors+' erro(s) · '+report.warnings+' aviso(s). Nenhuma correção automática foi aplicada.</p>';
 if(report.error||report.message)html+='<p>'+esc(report.error||report.message)+'</p>';
 const comparison=report.comparison||report;
 if(comparison.before&&comparison.after){html+='<table><thead><tr><th>Informação</th><th>Antes / origem</th><th>Depois / cópia</th></tr></thead><tbody>'+Object.keys(comparison.before.counts).map(k=>'<tr><td>'+esc(({companies:'Empresas',records:'Apurações',invoices:'Notas',imports:'Importações',events:'Histórico',pending:'Apurações em revisão',nfPending:'Notas em revisão',archived:'Exclusões arquivadas',locks:'Sorteios fechados'})[k]||k)+'</td><td>'+esc(comparison.before.counts[k])+'</td><td>'+esc(comparison.after.counts[k])+'</td></tr>').join('')+'</tbody></table><p>Valores e conteúdo completo: '+(comparison.before.fingerprint===comparison.after.fingerprint?'iguais':'divergentes')+'.</p>';if(comparison.differences?.length)html+='<p>'+comparison.differences.map(esc).join('<br>')+'</p>'}
 if(report.activeBaseUnchanged!==undefined)html+='<p>Base ativa preservada: '+(report.activeBaseUnchanged?'sim':'não confirmado')+'.</p>';
 if(report.issues?.length)html+='<div class="safety-issues"><table><thead><tr><th>Nível</th><th>Verificação</th><th>Resultado</th><th>Registro</th></tr></thead><tbody>'+report.issues.map(i=>'<tr><td>'+esc(i.severity)+'</td><td>'+esc(i.code)+'</td><td>'+esc(i.message)+'</td><td>'+esc(i.company?i.company+' · '+i.taker+' / '+i.extraction+' · '+i.cnpj:i.recordId||'—')+'</td></tr>').join('')+'</tbody></table></div>';
 if(report.scope)html+='<p>'+esc(report.scope)+'</p>';return html;
}
let lastSafetyReport=null,safetyRunning=false;
async function runSafety(mode){
 if(safetyRunning||busy||dataOperation||updating||importingInvoices||reprocessing||$('#dialog').open)return toast('Conclua a operação atual antes da verificação.');
 safetyRunning=true;dataOperation=true;renderEditionStatus();$('#safetyResults').textContent='Verificando em ambiente isolado. A base ativa não será substituída.';
 try{let report;
  if(mode==='integrity'){const res=await fetch('/api/state');if(!res.ok)throw Error(await res.text());report=NFIntegrity.inspect(await res.json(),NF)}
  else{const body={mode:'current'};if(mode==='backup'){const [file]=await chooseFiles('.json',false);if(!file){$('#safetyResults').textContent='Seleção cancelada. Nenhum dado foi alterado.';return}if(file.size>30000000)throw Error('Backup excede 30 MB');body.mode='backup';body.state=JSON.parse(await file.text())}report=await syncRequest('/api/safety/recovery-test',body)}
  lastSafetyReport=report;$('#safetyResults').innerHTML=safetyHtml(report);$('#downloadSafetyReport').hidden=false;
 }catch(error){lastSafetyReport={status:'FALHOU',at:new Date().toISOString(),error:error.message,scope:'Verificação não concluída. A base ativa não foi substituída pela interface.'};$('#safetyResults').innerHTML=safetyHtml(lastSafetyReport);$('#downloadSafetyReport').hidden=false}
 finally{safetyRunning=false;dataOperation=false;renderEditionStatus()}
}
async function refreshDataPreservation(){try{const res=await fetch('/api/safety/update-result');if(!res.ok)throw Error(await res.text());const report=await res.json();$('#updatePreservation').innerHTML=safetyHtml(report)}catch(error){$('#updatePreservation').textContent='NÃO TESTADO: '+error.message}}
$('#checkIntegrity').onclick=()=>runSafety('integrity');$('#testCurrentRecovery').onclick=()=>runSafety('current');$('#testBackupRecovery').onclick=()=>runSafety('backup');$('#checkUpdatePreservation').onclick=refreshDataPreservation;
$('#downloadSafetyReport').onclick=async()=>{try{if(lastSafetyReport)await download('Verificacao-dados-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json',JSON.stringify(lastSafetyReport,null,2))}catch(e){toast(e.message)}};

let reimbursementMonthPicker=null;
function reimbursementYears(){return [...(state.events||[]).map(e=>e.detail?.month||e.detail?.date||e.detail?.effectiveFrom||''),...(state.records||[]).map(r=>r.drawDate||'')]}
function reimbursementMonth(){
 const input=$('#reimbursementMonth');
 if(!reimbursementMonthPicker)reimbursementMonthPicker=NFMonthPicker.bind('reimbursementMonth',{onChange:()=>{reimbursementSelection.clear();renderReimbursements()}});
 return reimbursementMonthPicker.set(input.value,reimbursementYears());
}
let reimbursementView='overview';
const reimbursementSelection=new Map();
const canReimburse=row=>row.regime==='ME'&&!row.incomplete&&!row.payment&&row.reimbursement>0;
function selectedReimbursements(rows){
 return rows.filter(row=>reimbursementSelection.get(row.managerKey||row.cnpj)===row.basis);
}
function reimbursementNoteNumbers(notes){return notes.map(n=>n.number).sort((a,b)=>String(a).localeCompare(String(b),'pt-BR',{numeric:true})).join(', ')||'—'}
function reimbursementManagerHtml(rows){
 const total=rows.reduce((sum,row)=>sum+row.reimbursement,0);
 const body=rows.map(row=>`<tr><td>${esc(row.region||row.notes[0]?.region||'—')}</td><td>${esc(row.company)}</td><td>${esc(reimbursementNoteNumbers(row.notes))}</td><td>${fmt(row.issued)||'—'}</td><td>${fmt(row.reimbursement)}</td></tr>`).join('');
 return `<table><thead><tr><th>Região</th><th>Empresa</th><th>Notas emitidas</th><th>Total emitido</th><th>Reembolso</th></tr></thead><tbody>${body||'<tr><td colspan="5">Nenhuma empresa selecionada.</td></tr>'}</tbody><tfoot><tr><th colspan="4">Total pago</th><th>${fmt(total)}</th></tr></tfoot></table>`;
}
const reimbursementBulkSelection=new Map();let reimbursementBulkMonth="",reimbursementBulkVisible=[];
function bulkPaymentCheckbox(key,company){
 return '<label><input type="checkbox" data-reimbursement-bulk-pick="'+esc(key)+'" aria-label="Selecionar '+esc(company)+'" '+(reimbursementBulkSelection.has(key)?"checked":"")+'> Selecionar</label>';
}
function renderBulkPayments(month,visibleKeys){
 if(reimbursementBulkMonth!==month){reimbursementBulkSelection.clear();reimbursementBulkMonth=month;}
 const candidates=NFReimbursements.paymentCandidates(state,month),current=new Map(candidates.map(r=>[r.key,r]));
 for(const [key,old] of reimbursementBulkSelection){const row=current.get(key);if(!row||row.basis!==old.basis||row.amount!==old.amount)reimbursementBulkSelection.delete(key);}
 reimbursementBulkVisible=visibleKeys.filter(k=>current.has(k));
 const selected=[...reimbursementBulkSelection.values()],total=selected.reduce((n,r)=>n+r.amount,0);
 $("#reimbursementBulk").innerHTML='<p>'+selected.length+" selecionada(s) · Total: "+fmt(total)+' (inclui seleções fora do filtro atual)</p><div class="reimbursement-actions"><button type="button" data-reimbursement-bulk-all '+(!reimbursementBulkVisible.length?"disabled":"")+'>Selecionar disponíveis exibidas</button><button type="button" data-reimbursement-bulk-clear '+(!selected.length?"disabled":"")+'>Limpar seleção</button><button type="button" data-reimbursement-bulk-pay '+(!selected.length?"disabled":"")+'>Marcar selecionadas como pagas</button></div>';
}
async function bulkReimbursementPayment(){
 if(busy||!diskOk||dataOperation||updating||importingInvoices||$("#dialog").open)return toast("Conclua a operação atual antes de registrar pagamentos.");
 const month=reimbursementMonth(),expected=[...reimbursementBulkSelection.values()].map(r=>({...r}));
 try{
 const batch=NFReimbursements.validatePayments(state,month,expected);
 const list=batch.rows.map(r=>"<tr><td>"+esc(r.company)+"</td><td>"+fmt(r.amount)+"</td></tr>").join("");
 await modal("Confirmar pagamentos",'<div class="wide"><p>'+batch.rows.length+" empresa(s) · "+esc(month)+" · Total: <strong>"+fmt(batch.total)+'</strong></p><div class="scroll"><table><thead><tr><th>Empresa</th><th>Reembolso</th></tr></thead><tbody>'+list+"</tbody></table></div><p>Confirme que todas as empresas selecionadas receberam os valores acima.</p></div>",async()=>{
 NFReimbursements.validatePayments(state,month,expected);const batchId=uid(),at=new Date().toISOString();
 await commit("Pagamentos de reembolso registrados em lote",s=>{NFReimbursements.registerPayments(s,month,expected,batchId,at,uid);},{month,batchId,count:batch.rows.length,total:batch.total});
 reimbursementBulkSelection.clear();renderReimbursements();
 },"Confirmar pagamentos");
 }catch(error){toast(error.message)}
}
async function importManagerSpreadsheet(){
 try{
 const [file]=await chooseFiles(".xlsx,.csv",false);if(!file)return;if(file.size>20000000)throw Error("Use uma planilha de até 20 MB.");
 const month=reimbursementMonth(),bytes=await file.arrayBuffer(),hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).map(x=>x.toString(16).padStart(2,"0")).join("");
 const sheets=await readWorkbook(file);if(!sheets.length)throw Error("Nenhuma aba encontrada.");
 let sheetIndex=0,header=0,best=-1;
 for(let si=0;si<sheets.length;si++)for(let hi=0;hi<Math.min(30,sheets[si].rows.length);hi++){const score=Object.values(NFManagerImport.mapping(sheets[si].rows[hi])).filter(v=>v!=="").length;if(score>best){best=score;sheetIndex=si;header=hi;}}
 let map={},preview=[];
 const result=modal("Importar planilha para o gerente",'<p class="wide">'+esc(file.name)+" · Mês: "+esc(month)+'</p><p class="wide">O campo Valor será usado como valor do reembolso, sem aplicar percentual. Total emitido é opcional. Somente linhas identificadas como pagas entram no relatório. Esta importação alimenta somente o relatório do gerente, sem alterar apurações, notas ou pagamentos.</p>'+select("Aba","managerSheet",sheets.map((s,i)=>[String(i),s.name]),String(sheetIndex))+'<label class="wide"><input type="checkbox" id="managerAllPaid"> Confirmo que todas as linhas desta planilha já estão pagas</label><div class="wide" id="managerHeader"></div><div class="wide filters" id="managerMappings"></div><div class="wide scroll" id="managerImportPreview"></div>',async()=>{
 const rows=NFManagerImport.parse(sheets[sheetIndex].rows,header,map,NF.money,$("#managerAllPaid").checked);NFManagerImport.validate(state,month,hash,rows);
 await commit("Planilha do gerente importada",s=>{NFManagerImport.validate(s,month,hash,rows);},{month,hash,filename:file.name,sheet:sheets[sheetIndex].name,rows});
 for(const row of NFReimbursements.managerRows(state,month))if(row.managerKey.startsWith("m:"+hash+":"))reimbursementSelection.set(row.managerKey,row.basis);renderReimbursements();
 },"Confirmar importação");
 function refreshPreview(){try{preview=NFManagerImport.parse(sheets[sheetIndex].rows,header,map,NF.money,$("#managerAllPaid").checked);NFManagerImport.validate(state,month,hash,preview);$("#managerImportPreview").innerHTML="<p>"+preview.length+" lançamento(s) · "+preview.filter(r=>r.paid).length+" pago(s) entram no relatório · Total pago: "+fmt(preview.filter(r=>r.paid).reduce((s,r)=>s+r.reimbursement,0))+"</p>"+reimbursementManagerHtml(preview.filter(r=>r.paid));$("#submit").disabled=false;}catch(error){$("#managerImportPreview").innerHTML="<p>"+esc(error.message)+"</p>";$("#submit").disabled=true;}}
 function showColumns(){
 const headers=sheets[sheetIndex].rows[header]||[];map=NFManagerImport.mapping(headers);const options=[["","Selecione"],...Array.from({length:headers.length},(_,i)=>[String(i),String(headers[i]||"Coluna "+(i+1))])];
 $("#managerMappings").innerHTML=[["region","Região"],["company","Empresa"],["notes","Números de NF"],["amount","Valor do reembolso"],["total","Total emitido (opcional)"],["paid","Situação / PG (opcional)"]].map(([key,label])=>select(label,"managerMap_"+key,options,map[key])).join("");
 for(const el of $("#managerMappings").querySelectorAll("select"))el.onchange=()=>{map[el.name.replace("managerMap_","")]=el.value;refreshPreview();};refreshPreview();
 }
 function showSheet(){const rows=sheets[sheetIndex].rows;header=Math.min(header,Math.max(0,rows.length-1));$("#managerHeader").innerHTML=select("Linha do cabeçalho","managerHeaderRow",rows.slice(0,30).map((r,i)=>[String(i),String(sheets[sheetIndex].rowNumbers?.[i]||i+1)+" · "+r.slice(0,5).join(" | ")]),String(header));$("[name=managerHeaderRow]").onchange=()=>{header=Number($("[name=managerHeaderRow]").value);showColumns();};showColumns();}
 $("[name=managerSheet]").onchange=()=>{sheetIndex=Number($("[name=managerSheet]").value);header=0;showSheet();};$("#managerAllPaid").onchange=refreshPreview;showSheet();
 try{await result;}finally{$("#submit").disabled=false;}
 }catch(error){toast(error.message)}
}
$("#reimbursementManagerImport").onclick=()=>{if(busy||!diskOk||dataOperation||updating||importingInvoices||$("#dialog").open)return toast("Conclua a operação atual antes de importar.");return withDataOperation(importManagerSpreadsheet);};
function renderReimbursementManager(month){
 const eligible=NFReimbursements.managerRows(state,month),current=new Map(eligible.map(r=>[r.managerKey,r]));
 for(const [key,basis] of reimbursementSelection){if(current.get(key)?.basis!==basis)reimbursementSelection.delete(key);}
 const selected=selectedReimbursements(eligible);
 $("#reimbursementManagerChoices").innerHTML=eligible.length?'<table><thead><tr><th>Incluir</th><th>Região</th><th>Empresa</th><th>Notas emitidas</th><th>Reembolso</th></tr></thead><tbody>'+eligible.map(r=>'<tr><td><input type="checkbox" aria-label="Incluir '+esc(r.company)+'" data-reimbursement-pick="'+esc(r.managerKey)+'" '+(reimbursementSelection.get(r.managerKey)===r.basis?"checked":"")+'></td><td>'+esc(r.region||r.notes[0]?.region||"—")+"</td><td>"+esc(r.company)+"</td><td>"+esc(reimbursementNoteNumbers(r.notes))+"</td><td>"+fmt(r.reimbursement)+"</td></tr>").join("")+"</tbody></table>":"<p>Nenhum reembolso pago disponível neste mês.</p>";
 $("#reimbursementManagerTable").innerHTML=reimbursementManagerHtml(selected);$("#reimbursementManagerExport").disabled=!selected.length;
}
async function undoReimbursementPayment(key){
 if(busy||!diskOk||dataOperation||updating||importingInvoices||$("#dialog").open)return toast("Conclua a operação atual antes de desfazer o pagamento.");
 const month=reimbursementMonth();
 try{
 const row=NFReimbursements.undoCandidates(state,month).find(r=>r.key===key);if(!row)return;
 await modal("Desfazer marcação de pago",'<div class="wide"><p>'+esc(row.company)+" · "+esc(month)+" · "+fmt(row.amount)+'</p><p>A empresa voltará a ficar como Não pago. Esta ação corrige o registro no sistema e não movimenta dinheiro.</p></div><label class="wide">Motivo<input name="undoReason" required maxlength="500"></label>',async form=>{
 NFReimbursements.validateUndo(state,month,row);const reason=String(form.get("undoReason")||"").trim();if(!reason)throw Error("Informe o motivo.");
 await commit("Marcação de reembolso pago desfeita",s=>NFReimbursements.undoPayment(s,month,row,reason,uid(),new Date().toISOString()),{month,key:row.key,company:row.company,reason});
 },"Desfazer marcação");
 }catch(error){toast(error.message)}
}
function renderImportedReimbursements(month,archive){
 const rows=NFReimbursements.importedRows(state,month),paid=rows.filter(r=>r.paid);
 const eligible=rows.filter(r=>!r.paid&&Number.isSafeInteger(r.reimbursement)&&r.reimbursement>0);
 const sum=items=>items.reduce((s,r)=>s+(Number.isSafeInteger(r.reimbursement)?r.reimbursement:0),0);
 const cards=[["Empresas",rows.length],["Notas fiscais",rows.reduce((s,r)=>s+(r.notes||[]).length,0)],["Reembolso não pago",fmt(sum(rows.filter(r=>!r.paid)))],["Reembolso pago",fmt(sum(paid))]];
 $("#reimbursementCards").innerHTML=cards.map(([label,value])=>"<article><small>"+esc(label)+"</small><strong>"+esc(value)+"</strong></article>").join("");
 $("#reimbursementSummary").textContent=rows.length+" empresas da planilha importada · "+paid.length+" pagas · "+eligible.length+" disponíveis para pagamento.";
 $("#reimbursementUndatedPanel").hidden=true;
 if(reimbursementView!=="payments")return;
 const norm=v=>String(v||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
 const query=norm($("#reimbursementSearch").value).trim();
 const visible=rows.filter(r=>norm([r.company,r.region].join(" ")).includes(query));
 renderBulkPayments(month,visible.map(r=>"i:"+r.index));
 $("#reimbursementPaymentSummary").textContent=visible.length+" empresas da planilha exibidas · "+paid.length+" pagas. Valores originais da importação.";
 $("#reimbursementRows").innerHTML=visible.map(r=>{
 const undo=r.paid?'<button type="button" data-reimbursement-undo="i:'+r.index+'">Desfazer pago</button>':"";
 const button=eligible.includes(r)?bulkPaymentCheckbox('i:'+r.index,r.company)+'<button type="button" data-reimbursement-imported-pay="'+r.index+'">Registrar reembolso pago</button>':"";
 return "<tr><td>"+esc(r.region||"—")+"</td><td><strong>"+esc(r.company)+"</strong><small>Planilha importada</small></td><td>"+esc(reimbursementNoteNumbers(r.notes||[]))+"</td><td>"+(r.total==null?"—":fmt(r.total))+"</td><td>"+(r.reimbursement==null?"—":fmt(r.reimbursement))+"</td><td>"+(r.paid?"Pago":"Não pago")+"</td><td>"+button+undo+"</td></tr>";
 }).join("")||'<tr><td colspan="7">Nenhuma empresa para esta pesquisa.</td></tr>';
}
async function importedReimbursementPayment(index){
 if(busy||!diskOk||dataOperation||updating||importingInvoices||$("#dialog").open)return toast("Conclua a operação atual antes de registrar o pagamento.");
 const month=reimbursementMonth();
 try{
 const row=NFReimbursements.importedRows(state,month).find(r=>r.index===index);if(!row)return;
 NFReimbursements.validateImportedPayment(state,month,index,row.source);
 await modal("Registrar reembolso pago",'<div class="wide"><p>'+esc(row.company)+" · "+esc(month)+"</p><p>Reembolso: <strong>"+fmt(row.reimbursement)+"</strong></p><p>Confirme que a empresa recebeu esse valor. O valor original da planilha será preservado.</p></div>",async()=>{
 NFReimbursements.validateImportedPayment(state,month,index,row.source);
 await commit("Reembolso importado pago registrado",()=>{},{month,index,source:row.source,company:row.company,amount:row.reimbursement});
 },"Registrar pagamento");
 }catch(error){toast(error.message)}
}
function renderReimbursements(){
 const month=reimbursementMonth(),archived=NFReimbursements.archiveFor(state,month);
 const panel=$('#reimbursements');
 $('#reimbursementOverview').hidden=reimbursementView!=='overview';
 $('#reimbursementWorking').hidden=reimbursementView!=='payments';
 $('#reimbursementManager').hidden=reimbursementView!=='manager';
 for(const button of panel.querySelectorAll('[data-reimbursement-view]'))button.setAttribute('aria-pressed',String(button.dataset.reimbursementView===reimbursementView));
 if(reimbursementView==='manager'){renderReimbursementManager(month);return;}
 const report=NFReimbursements.build(state,month);
 if(archived){renderImportedReimbursements(month,archived);return;}
 const eligible=report.rows.filter(canReimburse);
 const paid=report.rows.filter(r=>r.payment);
 if(reimbursementView==='overview'){
  const me=report.rows.filter(r=>r.regime==='ME');
  const sum=(rows,key)=>rows.reduce((total,r)=>total+(r[key]??0),0);
  const cards=archived?[
   ['Empresas',archived.companies.length],['Notas fiscais',archived.companies.reduce((n,c)=>n+c.notes.length,0)],
   ['Valor base',fmt(archived.total)],['Reembolso total',fmt(archived.reimbursement)]
  ]:[
   ['Empresas ME',me.length],['Notas fiscais das MEs',me.reduce((n,r)=>n+r.notes.length,0)],
   ['Valor base das MEs',fmt(sum(me,'issued'))],['Reembolso não pago',fmt(sum(eligible,'reimbursement'))]
  ];
  $('#reimbursementCards').innerHTML=cards.map(([label,value])=>`<article><small>${esc(label)}</small><strong>${esc(value)}</strong></article>`).join('');
  $('#reimbursementSummary').textContent=archived?'Histórico importado da planilha. Abra Geral do mês para ver as notas.':eligible.length+' ME(s) com reembolso não pago · '+fmt(paid.reduce((n,r)=>n+r.payment.amount,0))+' em reembolsos pagos.';
  return;
 }
 if(archived){
  $('#reimbursementRows').innerHTML='<tr><td colspan="7">Consulte os lançamentos importados em Geral do mês.</td></tr>';
  $('#reimbursementPaymentSummary').textContent='Histórico da planilha importada.';
  $('#reimbursementUndatedPanel').hidden=true;
  return;
 }
 const normalize=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
 const query=normalize($('#reimbursementSearch').value).trim(),regime=$('#reimbursementFilter').value;
 const visible=report.rows.filter(r=>(r.regime!=='MEI'||r.payment)&&(!regime||r.regime===regime)&&normalize([r.company,r.cnpj,r.notes[0]?.region].join(' ')).includes(query));
 renderBulkPayments(month,visible.map(r=>'c:'+r.cnpj));
 $('#reimbursementPaymentSummary').textContent=visible.length+' empresa(s) exibida(s) · '+eligible.length+' com reembolso não pago · '+paid.length+' reembolsada(s) no mês.';
 $('#reimbursementRows').innerHTML=visible.map(r=>{
  const status=r.payment?'Pago':'Não pago';
  const warning=r.paymentChanged?'Revisar alteração nas notas ou no enquadramento':r.manualConflict?'Conferir lançamento manual e notas vinculadas':r.regime!=='ME'?'Conferir enquadramento':r.incomplete?'Conferir notas sem data':r.manual?'Lançamento manual':'';
  const pay=canReimburse(r)?bulkPaymentCheckbox("c:"+r.cnpj,r.company)+`<button type="button" data-reimbursement-pay="${esc(r.cnpj)}">Registrar reembolso pago</button>`:'';
  const value=r.payment?fmt(r.payment.amount):r.regime==='ME'&&!r.incomplete?fmt(r.reimbursement):'—';
  const undo=r.payment?'<button type="button" data-reimbursement-undo="c:'+esc(r.cnpj)+'">Desfazer pago</button>':"";
  const editManual=r.manual&&!r.payment?`<button type="button" data-reimbursement-manual="${esc(r.cnpj)}">Editar lançamento</button>`:'';
  return `<tr><td>${esc(r.notes[0]?.region||'—')}</td><td><strong>${esc(NFCompanies.cleanName(r.company,r.region||r.notes?.[0]?.region))}</strong><small>${esc(r.cnpj)} · ${esc(r.regime)}</small></td><td>${esc(reimbursementNoteNumbers(r.notes))}</td><td>${fmt(r.issued)||'—'}</td><td><strong>${value}</strong></td><td><span class="badge ${r.payment?'ok':''}">${status}</span>${warning?`<small>${esc(warning)}</small>`:''}</td><td><div class="reimbursement-actions"><button type="button" data-reimbursement-notes="${esc(r.cnpj)}">Ver notas</button><button type="button" data-reimbursement-regime="${esc(r.cnpj)}">Enquadramento</button>${editManual}${pay}${undo}</div></td></tr>`;
 }).join('')||'<tr><td colspan="7">Nenhuma empresa para estes filtros.</td></tr>';
 $('#reimbursementUndatedPanel').hidden=!report.undated.length;
 $('#reimbursementUndated').innerHTML=report.undated.length
  ?'<table><thead><tr><th>Empresa</th><th>NF</th><th>Arquivo</th><th>Valor</th><th>Ação</th></tr></thead><tbody>'+report.undated.map(i=>`<tr><td>${esc(i.company)}</td><td>${esc(i.number)}</td><td>${esc(i.filename)}</td><td>${fmt(i.amount)}</td><td><button type="button" data-reimbursement-date="${esc(i.id)}">Informar data</button></td></tr>`).join('')+'</tbody></table>'
  :'<p>Todas as notas vinculadas têm data de referência.</p>';
}
function reimbursementGeneralHtml(report){
 const money=value=>value==null?'—':fmt(value);
 const rows=report.companies.flatMap(company=>{
  const notes=company.notes.length?company.notes:[{}];
  return notes.map((note,index)=>`<tr><td>${esc(company.region)}</td><td>${esc(company.company)}${index===0&&company.warning?`<small>${esc(company.warning)}</small>`:''}</td><td>${esc(money(note.amount))}</td><td>${esc(note.number||'—')}${note.warning?`<small>${esc(note.warning)}</small>`:''}</td><td>${esc(note.date?.split('-').reverse().join('/')||'—')}</td><td>${index===0?esc(money(company.total)):''}</td><td>${index===0?esc(money(company.reimbursement)):''}</td><td>${index===0&&company.paid?'Pago':''}</td></tr>`);
 });
 const sum=key=>report.companies.reduce((total,c)=>total+(c[key]??0),0);
 return (report.imported?'<p>Histórico da planilha de outubro.</p>':'<p>Notas de MEs pela data de referência do mês. Lançamentos manuais usam o reembolso informado. Valores de emissão em branco ficam fora da soma. Confira as pendências antes de usar o total para pagamento.</p>')+
  `<table><thead><tr><th>Região</th><th>Empresa</th><th>Valor da NF</th><th>Nº NF</th><th>Data</th><th>Total por empresa</th><th>Reembolso</th><th>PG</th></tr></thead><tbody>${rows.join('')||'<tr><td colspan="8">Nenhuma nota para exibir.</td></tr>'}</tbody><tfoot><tr><th colspan="5">Total geral</th><th>${fmt(sum('total'))}</th><th>${fmt(sum('reimbursement'))}</th><th></th></tr></tfoot></table>`;
}
async function openReimbursementGeneral(){
 if($('#dialog').open||!diskOk)return;
 const month=reimbursementMonth(),report=NFReimbursements.general(state,month),html=reimbursementGeneralHtml(report);
 await modal('Geral do mês · '+month,'<div class="wide scroll">'+html+'</div>',async()=>{
  const saved=await downloadReimbursementReport('Geral do mês '+month,'Geral-Reembolsos-'+month,html);
  return saved?true:false;
 },'Baixar relatório');
}
function downloadReimbursementReport(title,filename,html){
 const documentHtml='<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>'+esc(title)+'</title><style>body{font:14px Arial;margin:24px;color:#1b2938}h1{color:#173b63}table{border-collapse:collapse;width:100%}th,td{border:1px solid #cbd5e1;padding:7px;text-align:left;vertical-align:top}th{background:#eef2f7}small{display:block}thead{display:table-header-group}tr{break-inside:avoid}@page{size:A4 landscape;margin:13mm}</style><h1>'+esc(title)+'</h1><p>Use Ctrl+P para imprimir ou salvar em PDF.</p>'+html+'</html>';
 return download(filename+'.html',documentHtml,'text/html;charset=utf-8');
}
async function openManualReimbursement(cnpj=''){
 if(busy||!diskOk||dataOperation||updating||importingInvoices||$('#dialog').open)return toast('Conclua a operação atual antes de editar reembolsos.');
 try{
  const month=reimbursementMonth();
  const current=cnpj?NFReimbursements.build(state,month).rows.find(r=>r.cnpj===cnpj&&r.manual):null;
  if(cnpj&&!current)throw Error('Lançamento manual não encontrado');
  if(current?.payment)throw Error('Este reembolso já foi registrado como pago');
  const eligibleCompanies=new Set(NFReimbursements.manualCompanies(state).map(c=>c.cnpj));
  const companies=NFCompanies.list(state,{status:'all'}).filter(c=>eligibleCompanies.has(c.cnpj));
  let pdfNotes=current?.notes||[],pdfCnpj=current?.cnpj||'',reading=false,active=true;
  const notesFromInput=value=>{
   const available=[...pdfNotes];
   return String(value||'').trim().split(/[,;\s]+/).filter(Boolean).map(number=>{
    const index=available.findIndex(n=>n.number.replace(/^0+(?=\d)/,'')===number.replace(/^0+(?=\d)/,''));
    const original=index<0?null:available.splice(index,1)[0];
    return original?{number,taker:original.taker,amount:original.amount,date:original.date||'',hash:original.hash,filename:original.filename}:{number,taker:'',amount:null};
   });
  };
  const decimal=value=>value==null?'':(value/100).toFixed(2).replace('.',',');
  const identity=current?`<p class="wide"><strong>${esc(current.company)}</strong> · ${esc(current.cnpj)} · referência ${esc(month)}</p>`:
   select('Empresa ME','manualCompany',[['','Selecione uma ME'],...companies.map(c=>[c.cnpj,c.company+' · '+c.cnpj])])+
   NFMonthPicker.markup('manualMonth',month,reimbursementYears());
  const result=modal(current?'Editar reembolso manual':'Adicionar reembolso',identity+
   '<p class="wide">Lançamento de reembolso para empresa ME. Informe as notas separadas por vírgula. O valor do reembolso será o que você digitar.</p>'+
   '<div class="wide"><button type="button" id="manualReadPdfs">Adicionar lote de NFs em PDF</button><p>Selecione várias notas da mesma empresa e mês. Cada lote é somado às notas já incluídas, e os 3,4% são recalculados. PDFs repetidos são ignorados.</p><div id="manualPdfPreview" aria-live="polite"></div></div>'+
   field('Notas emitidas','manualNotes',current?reimbursementNoteNumbers(current.notes):'', 'text',true)+
   field('Valor do reembolso (R$)','manualAmount',decimal(current?.reimbursement))+
   field('Total emitido (R$), opcional','manualIssued',decimal(current?.issued)),async f=>{
    if(reading)throw Error('Aguarde a leitura das notas');
    const selectedCnpj=current?.cnpj||f.get('manualCompany');
    const company=state.companies.find(c=>c.cnpj===selectedCnpj);
    if(!company)throw Error('Selecione uma empresa cadastrada');
    if(pdfNotes.some(n=>n.hash)&&selectedCnpj!==pdfCnpj)throw Error('A empresa selecionada é diferente do prestador das notas lidas');
    const notes=notesFromInput(f.get('manualNotes'));
    const entry={cnpj:company.cnpj,company:company.company,region:company.region||'',month:current?month:f.get('manualMonth'),
     notes,pio:null,kev:null,issued:NF.money(f.get('manualIssued')),reimbursement:NF.money(f.get('manualAmount'))};
    await commit('Reembolso manual registrado',s=>NFReimbursements.validateManual(s,entry,current?.basis||null),entry);
    $('#reimbursementMonth').value=entry.month;
    reimbursementSelection.clear();
    reimbursementView='payments';
    $('#reimbursementSearch').value='';$('#reimbursementFilter').value='';
    renderReimbursements();
   },current?'Salvar alteração':'Adicionar reembolso');
  const manualMonthPicker=current?null:NFMonthPicker.bind('manualMonth',{extraYears:reimbursementYears()});
  const readButton=$('#manualReadPdfs');
  readButton.onclick=async()=>{
   if(reading)return;
   reading=true;readButton.disabled=true;$('#submit').disabled=true;
   try{
    const files=await chooseFiles('.pdf');
    if(!files.length||!active)return;
    await withDataOperation(async()=>{
     const sources=[];
     for(const file of files){
      if(!active)return;
      $('#manualPdfPreview').textContent='Lendo '+file.name;
      sources.push(...invoiceSources(await pdfSource(file)));
     }
     if(!active)return;
     const draft=NFReimbursements.fromPdfs(sources,state,NF);
     if(!eligibleCompanies.has(draft.cnpj))throw Error('A empresa dos PDFs precisa estar cadastrada como ME para adicionar o reembolso');
     if(current&&draft.cnpj!==current.cnpj)throw Error('Os PDFs são de outra empresa');
     if(current&&draft.month&&draft.month!==month)throw Error('Os PDFs são de outro mês. Adicione um lançamento para esse mês');
     const existing=notesFromInput($('[name=manualNotes]').value);
     const selectedCompany=current?.cnpj||$('[name=manualCompany]').value;
     if(existing.length&&(pdfCnpj||selectedCompany)&&(pdfCnpj||selectedCompany)!==draft.cnpj)throw Error('Este lote é de outra empresa. Adicione um lançamento separado');
     const combined=NFReimbursements.mergePdfNotes(existing,draft,current?month:$('[name=manualMonth]').value,NF);
     Object.assign(draft,combined);
     if(draft.issued===null)draft.warnings.push('Há notas digitadas sem valor individual. Informe o total emitido e o reembolso completo antes de salvar');
     pdfNotes=draft.notes;pdfCnpj=draft.cnpj;
     if(!current){$('[name=manualCompany]').value=draft.cnpj;if(draft.month)manualMonthPicker.set(draft.month)}
     $('[name=manualNotes]').value=reimbursementNoteNumbers(draft.notes);
     if(draft.added||draft.updated){$('[name=manualIssued]').value=decimal(draft.issued);$('[name=manualAmount]').value=decimal(draft.reimbursement)}
     $('#error').textContent='';
     $('#manualPdfPreview').innerHTML='<p>'+draft.notes.length+' nota(s) no lançamento · '+draft.added+' adicionada(s) · '+draft.updated+' completada(s) · '+draft.repeated+' repetida(s). Confira empresa, mês, valores e reembolso antes de salvar.</p>'+draft.warnings.map(w=>'<p>'+esc(w)+'</p>').join('')+'<div class="scroll"><table><thead><tr><th>Arquivo</th><th>NF</th><th>Emissão</th><th>Valor</th></tr></thead><tbody>'+draft.notes.map(n=>'<tr><td>'+esc(n.filename||'Digitada manualmente')+'</td><td>'+esc(n.number)+'</td><td>'+esc(n.date?n.date.split('-').reverse().join('/'):'Conferir mês')+'</td><td>'+(fmt(n.amount)||'—')+'</td></tr>').join('')+'</tbody></table></div>';
    });
   }catch(error){if(active){$('#error').textContent=error.message;$('#manualPdfPreview').textContent='A leitura não foi aplicada. Confira os PDFs ou preencha os dados manualmente.'}}
   finally{reading=false;if(active){readButton.disabled=false;$('#submit').disabled=false}}
  };
  try{await result}finally{active=false;readButton.onclick=null}
 }catch(error){toast(error.message)}
}
$('#reimbursementManual').onclick=()=>openManualReimbursement();
async function reimbursementAction(e){
 if(e.target.dataset.reimbursementUndo!==undefined)return undoReimbursementPayment(e.target.dataset.reimbursementUndo);
 if(e.target.dataset.reimbursementBulkPay!==undefined)return bulkReimbursementPayment();
 if(e.target.dataset.reimbursementBulkClear!==undefined){reimbursementBulkSelection.clear();renderReimbursements();return;}
 if(e.target.dataset.reimbursementBulkAll!==undefined){const current=new Map(NFReimbursements.paymentCandidates(state,reimbursementMonth()).map(r=>[r.key,r]));for(const key of reimbursementBulkVisible){if(current.has(key))reimbursementBulkSelection.set(key,current.get(key));}renderReimbursements();return;}
 if(e.target.dataset.reimbursementImportedPay!==undefined)return importedReimbursementPayment(Number(e.target.dataset.reimbursementImportedPay));
 const {reimbursementDate,reimbursementNotes,reimbursementRegime,reimbursementPay,reimbursementManual}=e.target.dataset;
 if(reimbursementManual)return openManualReimbursement(reimbursementManual);
 if(!reimbursementDate&&!reimbursementNotes&&!reimbursementRegime&&!reimbursementPay)return;
 if(busy||!diskOk||dataOperation||updating||importingInvoices||$('#dialog').open)return toast('Conclua a operação atual antes de editar reembolsos.');
 const month=reimbursementMonth(),report=NFReimbursements.build(state,month);
 try{
  if(reimbursementDate){
   const note=[...report.undated,...report.monthly].find(i=>i.id===reimbursementDate);
   if(!note)return;
   await modal('Data de referência da NF',`<p class="wide">${esc(note.company)} · NF ${esc(note.number)} · ${esc(note.filename)}</p><label>Data de referência<input type="date" name="emissionDate" value="${esc(note.date)}" required></label>`,async f=>{
    const date=f.get('emissionDate');
    if(!NFReimbursements.dateValid(date))throw Error('Informe uma data de emissão válida');
    await commit('Emissão de NF informada para reembolso',s=>{if(!s.invoices.some(i=>i.id===note.id))throw Error('A nota foi desvinculada')},{invoiceId:note.id,date,previousDate:note.date});
   },'Salvar data');
   return;
  }
  const row=report.rows.find(r=>r.cnpj===(reimbursementNotes||reimbursementRegime||reimbursementPay));
  if(!row)return;
  if(reimbursementRegime){
   const regimes=['ME','MEI','A verificar'];
   const history=row.history.map(item=>`<li>${esc(item.regime)} desde ${esc(item.effectiveFrom.split('-').reverse().join('/'))} · conferido em ${esc(new Date(item.checkedAt).toLocaleDateString('pt-BR'))}</li>`).join('');
   await modal('Enquadramento para reembolso',`<p class="wide"><strong>${esc(row.company)}</strong> · ${esc(row.cnpj)}</p>`+
    select('Enquadramento','regime',regimes,row.regime)+
    `<label>Válido a partir de<input type="date" name="effectiveFrom" required></label>`+
    (history?`<ul class="wide">${history}</ul>`:'')+
    '<p class="wide">Use a data de vigência do enquadramento. Se as notas do mês tiverem situações diferentes, a empresa fica para conferência.</p>',async f=>{
     const regime=f.get('regime'),effectiveFrom=f.get('effectiveFrom');
     if(!regimes.includes(regime)||!NFReimbursements.dateValid(effectiveFrom))throw Error('Confira o enquadramento e a data de vigência');
     await commit('Enquadramento de reembolso registrado',()=>{},{cnpj:row.cnpj,company:row.company,regime,effectiveFrom});
    },'Salvar enquadramento');
   return;
  }
  if(reimbursementPay){
   if(!canReimburse(row))throw Error('Confira a situação do reembolso');
   const reference=new Date(month+'-01T12:00:00Z').toLocaleDateString('pt-BR',{month:'long',year:'numeric',timeZone:'UTC'});
   await modal('Registrar reembolso pago',`<div class="wide"><p>Confira o reembolso antes de registrar o pagamento.</p><table><tbody><tr><th>Empresa</th><td>${esc(row.company)}<small>${esc(row.cnpj)}</small></td></tr><tr><th>Mês de referência</th><td>${esc(reference)}</td></tr><tr><th>Notas emitidas</th><td>${esc(reimbursementNoteNumbers(row.notes))}</td></tr><tr><th>Total emitido</th><td>${fmt(row.issued)||'—'}</td></tr><tr><th>Valor do reembolso</th><td><strong>${fmt(row.reimbursement)}</strong></td></tr></tbody></table><p>Confirme que a empresa recebeu esse valor. O reembolso ficará registrado como Pago.</p></div>`,async()=>{
    const latest=NFReimbursements.build(state,month).rows.find(r=>r.cnpj===row.cnpj);
    if(!latest||!canReimburse(latest)||latest.basis!==row.basis)throw Error('A situação mudou. Confira o reembolso novamente.');
    await commit('Reembolso pago registrado',()=>{},{cnpj:row.cnpj,company:row.company,month,amount:row.reimbursement,basis:row.basis});
   },'Registrar pagamento');
   return;
  }
  if(reimbursementNotes){
   let selected=null;
   const result=modal('Notas do reembolso · '+row.company,`<div class="wide scroll"><table><thead><tr><th>NF</th><th>Data</th><th>Valor</th><th>Arquivo</th><th>Ação</th></tr></thead><tbody>${row.notes.map(i=>`<tr><td>${esc(i.number)}</td><td>${esc(i.date.split('-').reverse().join('/'))}</td><td>${fmt(i.amount)||'—'}</td><td>${esc(i.filename)}</td><td>${row.manual?'Lançamento manual':i.drawDate?'Data do sorteio':`<button type="button" data-reimbursement-date="${esc(i.id)}">Corrigir data</button>`}</td></tr>`).join('')}</tbody></table></div>`,()=>true,'Fechar');
   const listener=event=>{if(event.target.dataset.reimbursementDate){selected=event.target;cancel()}};
   $('#fields').addEventListener('click',listener);
   try{await result}finally{$('#fields').removeEventListener('click',listener)}
   if(selected)await reimbursementAction({target:selected});
   return;
  }
 }catch(error){toast(error.message)}
}
$('#reimbursementRows').onchange=e=>{
 const key=e.target.dataset.reimbursementBulkPick;if(key===undefined)return;
 const row=NFReimbursements.paymentCandidates(state,reimbursementMonth()).find(r=>r.key===key);
 if(e.target.checked&&row)reimbursementBulkSelection.set(key,row);else reimbursementBulkSelection.delete(key);renderReimbursements();
};
$('#reimbursementMonth').onchange=()=>{reimbursementSelection.clear();renderReimbursements()};
$('#reimbursementSearch').oninput=renderReimbursements;
$('#reimbursementFilter').onchange=renderReimbursements;
$('#reimbursementManagerChoices').onchange=e=>{
 const cnpj=e.target.dataset.reimbursementPick;
 if(!cnpj)return;
 const eligible=NFReimbursements.managerRows(state,reimbursementMonth());
 const row=eligible.find(r=>r.managerKey===cnpj);
 if(e.target.checked&&row)reimbursementSelection.set(cnpj,row.basis);
 else reimbursementSelection.delete(cnpj);
 const selected=selectedReimbursements(eligible);
 $('#reimbursementManagerTable').innerHTML=reimbursementManagerHtml(selected);
 $('#reimbursementManagerExport').disabled=!selected.length;
};
$('#reimbursementManagerExport').onclick=async()=>{
 try{
  const month=reimbursementMonth();
  const selected=selectedReimbursements(NFReimbursements.managerRows(state,month));
  if(selected.length)await downloadReimbursementReport('Relatório de reembolsos 3,4% · '+month,'Reembolsos-Gerente-'+month,reimbursementManagerHtml(selected));
 }catch(error){toast(error.message)}
};
$('#reimbursementGeneral').onclick=()=>openReimbursementGeneral().catch(error=>toast(error.message));
$('#reimbursements').onclick=e=>{
 const view=e.target.closest('[data-reimbursement-view]')?.dataset.reimbursementView;
 if(view){reimbursementView=view;renderReimbursements();return}
 return reimbursementAction(e);
};
function showTab(tab){activeTab=tab;document.querySelectorAll('nav button').forEach(x=>x.classList.toggle('active',x.dataset.tab===tab));for(const id of ['globalSearch','closing','records','companies','invoices','reimbursements','history','safety','help'])$('#'+id).hidden=id!==tab;render();if(tab==='safety')refreshDataPreservation();if(tab==='invoices')scanNotes()}
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>showTab(b.dataset.tab));
$('#pdf').onclick=()=>withDataOperation(()=>importPdfs('apuracao'));$('#nf').onclick=()=>withDataOperation(importInvoiceBatch);$('#pix').onclick=()=>withDataOperation(importPix);$('#transfer').onclick=()=>transferModal();$('#transferApuracao').onclick=()=>transferModal('apuracao');$('#excel').onclick=exportExcel;$('#backup').onclick=async()=>{try{const saved=await download('Backup-Apuracao-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json',JSON.stringify(state,null,2));toast(saved?'Backup salvo e confirmado.':'Backup cancelado; nenhum arquivo foi salvo.')}catch(e){toast('Falha ao salvar backup: '+e.message)}};$('#restore').onclick=restore;$('#demo').onclick=demo;
window.addEventListener('unhandledrejection',e=>{toast(e.reason?.message||String(e.reason));console.error(e.reason)});
let updating=false;
async function pollAppUpdate(id,version,started){
 for(let attempt=0;attempt<180;attempt++){
  await new Promise(resolve=>setTimeout(resolve,1000));
  try{
   const response=await fetch('/api/update/status');if(!response.ok)continue;const status=await response.json();
   const match=id?status.id===id:Date.parse(status.at)>=started&&(status.version===version||status.targetVersion===version);
   if(!match)continue;$('#updateStatus').textContent=status.message||'Atualizando…';
   if(status.status==='complete'){const check=await fetch('/api/version');if(check.ok){const runtime=await check.json();if(runtime.ready&&runtime.version===version){window.location.reload();return true}}}
   if(['failed','rolled_back'].includes(status.status)){busy=false;updating=false;$('#updateCheck').disabled=false;$('#updateStatus').textContent=(status.message||'Não foi possível concluir a atualização.')+' Reabra INICIAR_APP.bat da instalação preservada se necessário. Backup: '+(status.backup||'consulte a pasta Updates da base local');return false}
  }catch{}
 }
 $('#updateStatus').textContent='Não foi possível confirmar a conclusão. Não altere dados nesta aba. Reabra INICIAR_APP.bat da instalação preservada e confira a pasta Updates da base local.';
 return false;
}
async function checkAppUpdate(){
 if(updating||busy||!diskOk||dataOperation||importingInvoices||reprocessing||$('#dialog').open)return toast('Conclua a operação atual antes de atualizar.');
 updating=true;$('#updateCheck').disabled=true;$('#updateStatus').hidden=false;$('#updateStatus').textContent='Verificando publicação assinada no Drive…';
 try{
  const response=await fetch('/api/update/check');if(!response.ok)throw Error(await response.text());const release=await response.json();
  $('#updateStatus').textContent=release.message;
  if(release.status!=='available')return;
  await modal('Atualização '+release.version,'<p class="wide">Versão instalada: '+esc(release.current)+'<br>Versão disponível: '+esc(release.version)+'</p><ul class="wide">'+release.notes.map(note=>'<li>'+esc(note)+'</li>').join('')+'</ul><p class="wide">Ao confirmar, o aplicativo verificará o pacote, fará backup e sincronizará com a pasta local do Drive antes de instalar. Erro ou conflito interrompe a atualização. O envio à nuvem depende do Google Drive. Termine as edições em todas as abas antes de continuar. A instalação anterior será preservada.</p>',async()=>{
   busy=true;const started=Date.now();$('#updateStatus').textContent='Preparando pacote e backup. Aguarde…';
   let job;
   try{const prepared=await fetch('/api/update/prepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:release.version,digest:release.digest,revision:state.revision||0})});if(!prepared.ok){busy=false;diskOk=false;$('#saved').textContent='Recarregue a página antes de continuar.';throw Error((await prepared.text())+' Recarregue a página para conferir os dados.')} job=await prepared.json();}
   catch(error){if(!busy)throw error;$('#updateStatus').textContent='Aguardando confirmação do atualizador…';pollAppUpdate(null,release.version,started);return true}
   $('#updateStatus').textContent='Atualização iniciada. Esta aba será recarregada quando a nova versão estiver pronta.';
   pollAppUpdate(job.id,release.version,started);return true;
  },'Atualizar agora');
 }catch(error){$('#updateStatus').textContent=error.message;toast(error.message)}
 finally{if(!busy){updating=false;$('#updateCheck').disabled=false}}
}
$('#updateCheck').onclick=checkAppUpdate;

function renderEditionStatus(){
 renderWorkspaceContext();
 const extraction=$('#extraction').value.trim(),lock=NFEdition.active(state,extraction);
 $('#editionStatus').textContent=!extraction?'Selecione uma extração':lock?'Extração '+extraction+' • Fechada':'Extração '+extraction+' • Aberta';
 $('#editionStatus').className=lock?'edition-badge closed':'edition-badge';
 $('#editionAction').textContent=lock?'Reabrir sorteio':'Fechar sorteio';$('#editionAction').disabled=dataOperation||!/^\d+$/.test(extraction);
 for(const id of ['pdf','pix','nf','transfer','reprocessPending'])$('#'+id).disabled=!!lock;
}
function pendingReportControls(){return '<div class="wide pending-report-actions"><button type="button" data-pending-export="xlsx">Baixar Excel</button><button type="button" data-pending-export="html">Baixar para imprimir / salvar PDF</button><button type="button" data-pending-files="true">Ver notas para associar</button></div>'}
async function exportPendingReport(report,format){const day=new Date(report.generatedAt).toLocaleDateString('sv-SE'),name='Pendencias-Extracao-'+report.extraction+'-'+day;let saved;if(format==='xlsx'){const bytes=await NFExcel.buildPending(report);saved=await download(name+'.xlsx',bytes,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')}else saved=await download(name+'.html',NFPendingReport.document(report),'text/html;charset=utf-8');toast(saved?'Relatório de pendências salvo.':'Exportação cancelada.')}
function bindPendingReport(report){
 const listener=async e=>{const d=e.target.dataset;try{if(d.pendingExport){e.preventDefault();e.target.disabled=true;try{await exportPendingReport(report,d.pendingExport)}finally{e.target.disabled=false}}else if(d.pendingRecord){e.preventDefault();const r=state.records.find(x=>x.id===d.pendingRecord);if(!r)return;cancel();$('#extraction').value=r.extraction;$('#search').value=r.cnpj;$('#taker').value=r.taker;showTab('records');if(!NFEdition.active(state,r.extraction))await edit(r)}else if(d.pendingFiles){e.preventDefault();cancel();showTab('invoices')}}catch(error){toast(error.message)}};
 $('#fields').addEventListener('click',listener);return ()=>$('#fields').removeEventListener('click',listener);
}
async function pendingReportModal(){
 if(busy||!diskOk||dataOperation||updating||importingInvoices||reprocessing||$('#dialog').open)return toast('Conclua a operação atual antes de gerar o relatório.');
 const extractions=[...new Set([...state.records.map(r=>r.extraction),...[...(state.pending||[]),...(state.nfPending||[])].map(NFPendingReport.extractionOf).filter(Boolean)])].sort((a,b)=>b.localeCompare(a,'pt-BR',{numeric:true}));
 if(!extractions.length)return toast('Ainda não há uma extração identificada para gerar o relatório.');
 let extraction=$('#extraction').value.trim();if(!extractions.includes(extraction)){if(extractions.length===1)extraction=extractions[0];else{const chosen=await modal('Relatório de pendências',select('Extração do sorteio','pendingExtraction',extractions,extractions[0]),f=>{extraction=f.get('pendingExtraction');if(!extractions.includes(extraction))throw Error('Selecione a extração');return true},'Consultar');if(!chosen)return}}
 const report=NFPendingReport.build(state,extraction,NF);
 const result=modal('Pendências · extração '+extraction,pendingReportControls()+NFPendingReport.fragment(report,{actions:true}),()=>true,'Fechar');const cleanup=bindPendingReport(report);try{await result}finally{cleanup()}
}
$('#pendingReport').onclick=pendingReportModal;

async function editionModal(){
 if(dataOperation||busy||!diskOk||importingInvoices||reprocessing||$('#dialog').open)return toast('Conclua a operação atual.');
 const extraction=$('#extraction').value.trim();if(!/^\d+$/.test(extraction))return toast('Selecione o número da extração.');
 const lock=NFEdition.active(state,extraction);
 if(lock){await modal('Reabrir extração '+extraction,'<p class="wide">A extração voltará a aceitar alterações. A reabertura ficará registrada no histórico.</p>'+field('Motivo obrigatório','editionReason'),async f=>{const reason=f.get('editionReason').trim();await commit('Sorteio reaberto',s=>NFEdition.reopen(s,extraction,{id:uid(),at:new Date().toISOString(),reason}),{extraction,reason});},'Reabrir sorteio');return}
 const report=NFPendingReport.build(state,extraction,NF);
 const info=NFEdition.summary(state,extraction),pending=info.notConferred+info.pending+info.unassigned;
 const result=modal('Fechar extração '+extraction,'<p class="wide">PIO XII: '+info.pio+' cadastro(s). KEV: '+info.kev+' cadastro(s). '+info.notConferred+' cadastro(s) sem conferência final e '+info.pending+' arquivo(s) em revisão.</p><p class="wide">Após confirmar, os registros desta extração ficam somente para consulta e relatórios. Apuração, Hiper PIX, notas e exclusões só poderão ser alterados após reabrir o sorteio.</p>'+(pending?'<label class="wide"><span><input type="checkbox" name="acceptPending"> Confirmo o fechamento mesmo com essas pendências</span></label>':'')+field(pending?'Motivo do fechamento com pendências':'Observação (opcional)','editionReason')+pendingReportControls()+NFPendingReport.fragment(report,{actions:true}),async f=>{const reason=f.get('editionReason').trim();await commit('Sorteio fechado',s=>NFEdition.close(s,extraction,{id:uid(),token:uid(),at:new Date().toISOString(),reason,acceptPending:f.get('acceptPending')==='on'}),{extraction,reason,summary:info});},'Fechar e bloquear');
 const cleanup=bindPendingReport(report);try{await result}finally{cleanup()}
}
$('#editionAction').onclick=editionModal;

async function ensureRibCap(){if(!diskOk||!(state.records?.length||state.pending?.length||state.providerCorrections?.length||state.regionRules?.length))return;const preview=clone(state),changes=NF.applyRibCap(preview);if(changes.changed)await commit('RIB CAP vinculado ao CNPJ definido pelo usuário',s=>NF.applyRibCap(s),{...changes,cnpj:NF.ribCapCnpj})}
async function syncRequest(path,body){const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!response.ok)throw Error(await response.text());return response.json()}
let autoSyncTimer=null,autoSyncMinutes=0,autoSyncPaused=false;
function scheduleAutoSync(minutes){
 clearInterval(autoSyncTimer);autoSyncTimer=null;autoSyncMinutes=minutes;autoSyncPaused=false;
 syncView.autoMinutes=minutes;syncView.paused=false;renderSyncIndicator();
 $('#autoSyncMinutes').value=String(minutes);
 $('#autoSyncStatus').textContent=minutes?'Automática a cada '+minutes+' minuto(s), enquanto o aplicativo estiver aberto.':'Sincronização automática desativada.';
 if(minutes)autoSyncTimer=setInterval(()=>runSync(true),minutes*60000);
}
$('#autoSyncMinutes').onchange=async()=>{const control=$('#autoSyncMinutes');control.disabled=true;try{const info=await syncRequest('/api/sync/automatic',{minutes:Number(control.value)});scheduleAutoSync(info.autoMinutes)}catch(e){control.value=String(autoSyncMinutes);toast(e.message)}finally{control.disabled=false}};
async function syncStatus(){try{const response=await fetch('/api/sync/status');if(!response.ok)throw Error(await response.text());const info=await response.json();scheduleAutoSync(info.autoMinutes||0);syncView.configured=info.configured;syncView.lastSuccessAt=info.lastSuccessAt||null;syncView.dirty=!!info.dirty||(Number.isSafeInteger(info.revision)&&info.revision<(state.revision||0));syncView.phase='idle';renderSyncIndicator();$('#syncStatus').textContent=(info.configured?'Pasta configurada: '+info.folder:'Configure a pasta local do Google Drive para sincronizar.')+' • Dados neste computador: '+info.dataFolder;return info}catch(e){$('#syncStatus').textContent=e.message;syncView.phase='error';renderSyncIndicator();throw e}}
$('#syncConfig').onclick=async()=>{
 if(busy||importingInvoices||reprocessing||$('#dialog').open)return toast('Conclua a operação atual antes de configurar a sincronização.');
 await modal('Pasta do Google Drive',field('Caminho do Meu Drive no Explorador de Arquivos','folder','','text',true)+'<p class="wide">Use a mesma conta nos dois computadores. Informe a pasta Meu Drive (ex.: G:\\Meu Drive). Será usada a subpasta exclusiva Sistema-Apuracao-NFs-Sync. O Drive para computador precisa estar instalado e ativo. Não informe um link do site.</p>',async f=>{await syncRequest('/api/sync/config',{folder:f.get('folder').trim()});await syncStatus();return true},'Salvar configuração');
};
async function runSync(automatic=false){
 if(window.__desktopUpdateLocked)return;if(automatic&&autoSyncPaused)return;
 if(busy||!diskOk||dataOperation||updating||importingInvoices||reprocessing||$('#dialog').open){if(!automatic)toast('Aguarde o carregamento e conclua a operação atual antes de sincronizar.');else {syncView.phase='waiting';renderSyncIndicator()}return}
 busy=true;$('#sync').disabled=true;syncView.phase='syncing';renderSyncIndicator();
 try{const result=await syncRequest('/api/sync/run',{revision:state.revision||0});$('#syncStatus').textContent=result.message;if(result.status==='conflict'){syncView.phase='conflict';throw Error(result.message)}syncView.phase='idle';syncView.configured=true;syncView.lastSuccessAt=result.status==='empty'?syncView.lastSuccessAt:new Date().toISOString();syncView.dirty=false;syncView.paused=false;renderSyncIndicator();if(!automatic)toast(result.message);if(autoSyncPaused){autoSyncPaused=false;$('#autoSyncStatus').textContent='Sincronização automática retomada.'}}catch(e){if(syncView.phase!=='conflict')syncView.phase='error';syncView.paused=!!autoSyncMinutes;renderSyncIndicator();$('#syncStatus').textContent='Não foi possível sincronizar: '+e.message;if(autoSyncMinutes){autoSyncPaused=true;$('#autoSyncStatus').textContent='Automática pausada: confira o erro e sincronize manualmente para retomar.'}toast(e.message)}
 finally{try{const response=await fetch('/api/state');if(!response.ok)throw Error(await response.text());const saved=await response.json();if(saved){assertState(saved);state=saved}diskOk=true;render();$('#saved').textContent='Base local carregada';}catch(e){diskOk=false;syncView.phase='error';renderSyncIndicator();$('#saved').textContent='Recarregue a página antes de editar.';toast(e.message)}busy=false;try{if(diskOk){await ensureRibCap();await ensureCompanies()}}catch(e){toast('RIB CAP: '+e.message)}$('#sync').disabled=false}
};
$('#sync').onclick=()=>runSync(false);
syncStatus().catch(()=>{});
$('#migrateData').onclick=()=>restore(true);
try{const response=await fetch('/api/state');if(!response.ok)throw Error(await response.text());const saved=await response.json();if(saved){assertState(saved);state=saved}diskOk=true;$('#saved').textContent='Dados carregados';render();desktopCompatibilityNotice();window.__nfStarted=true}catch(e){$('#saved').textContent='Falha ao carregar dados. Não faça alterações.';toast(e.message)}

async function scanNotes(){
 if(activeTab!=='invoices'||scanningNotes)return;scanningNotes=true;
 try{const response=await fetch('/api/notes');if(!response.ok)throw Error(await response.text());const files=await response.json();
 $('#notesStatus').textContent=files.length+' PDF(s) na pasta • atualizado '+new Date().toLocaleTimeString('pt-BR');
 $('#notesList').replaceChildren();for(const f of files){const button=document.createElement('button');button.textContent=f.name;button.onclick=async()=>{button.disabled=true;try{if(!diskOk)throw Error('Aguarde o carregamento dos dados');if($('#dialog').open)throw Error('Feche a revisão atual primeiro');const res=await fetch('/api/note/'+encodeURIComponent(f.name));if(!res.ok)throw Error(await res.text());const src=await pdfSource(new File([await res.blob()],f.name,{type:'application/pdf'}));if(state.imports.some(x=>x.hash===src.hash&&x.kind==='nf'))return toast('Esta nota já foi importada');if(!src.text.trim())throw Error('PDF sem texto: utilize OCR antes de importar');await invoiceModal(src)}catch(e){toast(e.message)}finally{button.disabled=false}};$('#notesList').append(button)}
 }catch(e){$('#notesStatus').textContent='Falha no monitoramento: '+e.message}finally{scanningNotes=false}
}
$('#scanNotes').onclick=scanNotes;scanNotes();setInterval(scanNotes,15000);


for(const a of document.querySelectorAll("a[download]")){a.onclick=async e=>{e.preventDefault();try{const u=new URL(a.href,location.href);if(u.origin!==location.origin)return;const r=await fetch(u);if(r.ok)await download(u.pathname.split("/").pop(),await r.blob(),"text/csv")}catch(err){toast(err.message)}}}

function desktopCompatibilityNotice(){if(!(state.records?.length||state.pending?.length||state.providerCorrections?.length||state.regionRules?.length)){const el=document.querySelector('#desktopPrepareCompatibility');if(el)el.hidden=true;return}const preview=clone(state),rib=NF.applyRibCap(preview),companies=NFCompanies.migrate(preview,NF,NFEdition,uid);const needed=!!(rib.changed||companies);const b=document.querySelector('#desktopPrepareCompatibility');if(b)b.hidden=!needed;if(needed)toast('Há ajustes de cadastro disponíveis. Use Preparar cadastro antigo em Empresas para conferir e aplicar.')}
document.querySelector('#desktopPrepareCompatibility').onclick=async()=>{if(window.__desktopBusy())return toast('Conclua a operação atual');await modal('Preparar cadastro antigo','<p class="wide">Aplicar as regras de cadastro único e RIB CAP já usadas pela versão 1.45? A base anterior será preservada no backup automático. Esta ação ficará registrada no histórico.</p>',async()=>{await ensureRibCap();await ensureCompanies();render();desktopCompatibilityNotice();return true},'Aplicar ajustes de cadastro')};


function renderClosing(){
 const records=state.records.filter(r=>!$('#extraction').value||r.extraction===$('#extraction').value),data=NFClosing.report(records,state.invoices,NF);
 $('#closingStats').innerHTML=Object.entries(data.counts).map(([label,n])=>'<article><small>'+esc(label)+'</small><strong>'+n+'</strong></article>').join('')+'<article><small>Empresas concluídas / extração</small><strong>'+data.completed+' / '+data.companies+'</strong></article>';
 $('#closingRows').innerHTML=data.rows.map(x=>'<tr><td>'+esc(x.record.company)+'<small>'+esc(x.record.cnpj)+'</small></td><td>'+esc(x.record.region||'Sem região')+'</td><td>'+esc(x.record.extraction)+' / '+esc(x.record.taker)+'</td><td>'+esc(x.expected===null?'Incompleto':fmt(x.expected))+'</td><td>'+esc(fmt(x.issued))+'</td><td>'+esc(x.difference===null?'—':fmt(x.difference))+'</td><td><b>'+esc(x.status)+'</b><small>'+esc(x.reason)+'</small></td></tr>').join('');
 $('#closingQueue').textContent=(state.pending||[]).length+' PDF(s) de apuração e '+(state.nfPending||[]).length+' NF(s) em revisão em toda a base. Duplicada indica suspeita; não exclui documentos. Previsto incompleto fica em branco no Excel.';
}
$('#closingExcel').onclick=async()=>{try{const records=state.records.filter(r=>!$('#extraction').value||r.extraction===$('#extraction').value);const bytes=await NFClosing.workbook(records,state.invoices,NF);await download('Fechamento-'+new Date().toISOString().slice(0,10)+'.xlsx',bytes,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')}catch(e){toast(e.message)}};
$('#financialAudit').onclick=async()=>{try{const res=await fetch('/api/financial-audit');if(!res.ok)throw Error(await res.text());const text=await res.text();const entries=text.trim()?text.trim().split(/\r?\n/).map(line=>JSON.parse(line)):[];const committed=new Set(entries.filter(e=>e.phase==='committed').map(e=>e.transaction));const rows=entries.filter(e=>e.phase==='prepared').reverse().flatMap(e=>(e.changes||[]).map(c=>'<tr><td>'+esc(new Date(e.at).toLocaleString('pt-BR'))+'<small>'+esc(e.user)+'</small></td><td>'+esc(c.company)+'<small>'+esc(c.extraction+' / '+c.taker)+'</small></td><td>'+esc(({bonus:'Bônus',extra:'3,4%',pix:'HIPER PIX'})[c.field]||c.field)+'</td><td>'+esc(c.before===null?'Vazio':fmt(c.before))+'</td><td>'+esc(c.after===null?'Vazio':fmt(c.after))+'</td><td>'+esc(committed.has(e.transaction)?'Gravada':'Sem confirmação')+'<small>Revisão '+esc(e.revision)+'</small></td></tr>'));$('#financialAuditResult').innerHTML=rows.length?'<div class="scroll"><table><thead><tr><th>Data / usuário</th><th>Empresa / sorteio</th><th>Campo</th><th>Antes</th><th>Depois</th><th>Gravação</th></tr></thead><tbody>'+rows.join('')+'</tbody></table></div>':'Nenhuma alteração financeira registrada nesta cópia.';}catch(e){toast(e.message)}};


function renderGlobalSearch(){
 const query=$('#globalSearchQuery').value,field=$('#globalSearchField').value;
 if(globalSearchSource!==state||globalSearchRevision!==state.revision){globalSearchIndex=NFGlobalSearch.buildIndex(state,NF);globalSearchSource=state;globalSearchRevision=state.revision;globalSearchOffset=0;}
 const view=NFGlobalSearch.search(globalSearchIndex,query,{field,includeArchived:$('#globalSearchArchived').checked,offset:globalSearchOffset,limit:50});
 globalSearchOffset=view.offset;globalSearchResults=view.rows;
 $('#globalSearchMessage').textContent=view.error||(!query.trim()?'Digite um termo para pesquisar em todas as extrações.':view.total?'':'Nenhum resultado para estes critérios.');
 $('#globalSearchCount').textContent=view.total?view.total+' resultado(s) · mostrando '+(view.offset+1)+' a '+(view.offset+view.rows.length)+' · todas as extrações':query.trim()?'0 resultados · todas as extrações':'Todas as extrações, abertas e fechadas';
 $('#globalSearchRows').innerHTML=view.rows.map(row=>{
  const values=row.matchedAmounts.length?row.matchedAmounts:row.primary?[row.primary]:[];
  return '<tr><td>'+esc(row.label)+'</td><td>'+esc(row.company||'Empresa não identificada')+'<small>'+esc(row.cnpj||'CNPJ não identificado')+'</small>'+(row.issuerCnpj&&NF.digits(row.issuerCnpj)!==NF.digits(row.cnpj)?'<small>Prestador na NF: '+esc(row.issuerCnpj)+'</small>':'')+'</td><td>'+esc(row.extraction||'Sem extração')+'<small>'+esc(row.taker||'Sem tomador')+'</small></td><td>'+esc(row.region||'Sem região')+'</td><td>'+esc(row.number?'NF '+row.number:'—')+(row.filename?'<small>'+esc(row.filename)+'</small>':'')+'</td><td>'+esc(values.length?values.map(v=>v.label+': '+fmt(v.cents)).join(' · '):'—')+'</td><td>'+esc(row.status)+'</td><td>'+(row.target?'<button type="button" data-global-result="'+esc(row.key)+'">'+(row.archived?'Ver no histórico':'Ver registro')+'</button>':'')+'</td></tr>';
 }).join('');
 $('#globalSearchPager').hidden=!view.total;$('#globalSearchPrevious').disabled=view.offset===0;$('#globalSearchNext').disabled=view.offset+view.rows.length>=view.total;
}
function runGlobalSearch(){clearTimeout(globalSearchTimer);globalSearchOffset=0;renderGlobalSearch()}
$('#globalSearchQuery').addEventListener('input',()=>{clearTimeout(globalSearchTimer);globalSearchTimer=setTimeout(runGlobalSearch,180)});
$('#globalSearchQuery').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();runGlobalSearch()}});
$('#globalSearchSubmit').onclick=runGlobalSearch;
$('#globalSearchField').onchange=runGlobalSearch;$('#globalSearchArchived').onchange=runGlobalSearch;
$('#globalSearchClear').onclick=()=>{$('#globalSearchQuery').value='';$('#globalSearchField').value='all';$('#globalSearchArchived').checked=false;runGlobalSearch();$('#globalSearchQuery').focus()};
$('#globalSearchPrevious').onclick=()=>{globalSearchOffset=Math.max(0,globalSearchOffset-50);renderGlobalSearch()};
$('#globalSearchNext').onclick=()=>{globalSearchOffset+=50;renderGlobalSearch()};
$('#globalSearchRows').onclick=async e=>{const key=e.target.closest('button[data-global-result]')?.dataset.globalResult;if(!key)return;const row=globalSearchResults.find(r=>r.key===key);if(row?.target)try{await openOperationTarget(row.target)}catch(error){toast(error.message)}};
