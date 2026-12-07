(function(root){
'use strict';
function invoice(state,inv,verb='salva'){const r=state.records.find(r=>r.id===inv?.recordId);if(!inv||!r)return null;return {message:'NF '+inv.number+' '+verb+' em '+r.taker+' · '+r.company+' · extração '+r.extraction+' · '+(inv.amount/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}),target:{type:'invoice',id:inv.id},label:'Ver nota'}}
function result(state,action,detail={}){
 const eventId=state.events.at(-1)?.id,history={type:'history',eventId,extraction:detail.extraction||''};
 if(action==='NF desvinculada'){const r=state.records.find(r=>r.id===detail.invoice?.recordId);return {message:'NF '+(detail.invoice?.number||'')+' desvinculada. A apuração foi preservada.',target:r?{type:'record',id:r.id}:history,label:r?'Ver registro':'Ver histórico'}}
 if(detail.invoice){const notice=invoice(state,detail.invoice);if(notice)return notice}
 if(action.includes('aguardando associação')||(action.includes('NFS-e')&&action.includes('falha'))){return {message:'Nota '+(detail.filename||'')+' aguardando associação/revisão. Consulte o motivo na lista.',target:{type:'nfPending',hash:detail.hash},label:'Ver pendência'}}
 if(action.includes('PDF')&&(action.includes('aguardando')||action.includes('falha'))){return {message:'Apuração '+(detail.filename||'')+' aguardando revisão.',target:{type:'apuracaoPending',hash:detail.hash||(state.pending||[]).filter(p=>p.filename===detail.filename).at(-1)?.hash},label:'Ver pendência'}}
 const r=detail.after?.id?state.records.find(r=>r.id===detail.after.id):null;
 if(r)return {message:(action==='Apuração editada'?'Registro atualizado':'Apuração salva')+' em '+r.taker+' · '+r.company+' · extração '+r.extraction,target:{type:'record',id:r.id},label:'Ver registro'};
 const cnpj=detail.cnpj||detail.after?.cnpj||detail.company?.cnpj;
 const c=(state.companies||[]).find(c=>c.cnpj===cnpj);
 if(action.startsWith('Empresa')&&c)return {message:action+': '+c.company+' · '+c.cnpj+(detail.extraction?' · extração '+detail.extraction:''),target:{type:'company',cnpj:c.cnpj},label:'Ver empresa'};
 if(action.startsWith('Sorteio')&&detail.extraction)return {message:action+' · extração '+detail.extraction,target:{type:'draw',extraction:detail.extraction},label:'Ver sorteio'};
 return {message:action+' · dados salvos neste computador.',target:history,label:'Ver histórico'};
}
function batch(state,hashes,initialIds=new Set()){const inBatch=i=>hashes.has(i.hash)||hashes.has(i.parentHash)||[...hashes].some(h=>String(i.hash||'').startsWith(h+'#page=')),rows=[];for(const inv of state.invoices.filter(inBatch)){const notice=invoice(state,inv,initialIds.has(inv.id)?'já estava salva; não foi duplicada':'salva');if(notice)rows.push(notice)}for(const p of (state.nfPending||[]).filter(inBatch))rows.push({message:p.filename+' · para associar/revisar: '+(p.issues||[]).join('; '),target:{type:'nfPending',hash:p.hash},label:'Ver pendência'});return rows}
const api={invoice,result,batch};root.NFOperations=api;if(typeof module!=='undefined')module.exports=api;
})(globalThis);

