(function(root){
'use strict';
const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
const active=(s,e)=>(s.editionLocks||[]).find(x=>x.extraction===String(e).trim());
function requireOpen(s,e){if(active(s,e))throw Error('A extração '+e+' está fechada. Reabra o sorteio com motivo antes de alterar.')}
function summary(s,e){const rows=s.records.filter(r=>r.extraction===e),notes=s.invoices,files=[...(s.pending||[]),...(s.nfPending||[])];return {records:rows.length,pio:rows.filter(r=>r.taker==='PIO XII').length,kev:rows.filter(r=>r.taker==='KEV').length,notConferred:rows.filter(r=>!['Conferida','Sem valor a emitir','Dispensada de NF'].includes(root.NF.check(r,notes))).length,pending:files.filter(x=>extractionOf(x)===e).length,unassigned:files.filter(x=>!extractionOf(x)).length}}
function extractionOf(p){return String(p.detected?.extraction||p.suggest?.extraction||p.expectedExtraction||'')}
function slice(s,e){const records=s.records.filter(r=>r.extraction===e),ids=new Set(records.map(r=>r.id));return {records:records.slice().sort((a,b)=>a.id.localeCompare(b.id)),invoices:s.invoices.filter(x=>ids.has(x.recordId)).slice().sort((a,b)=>a.id.localeCompare(b.id)),imports:s.imports.filter(x=>ids.has(x.recordId)),pending:(s.pending||[]).filter(x=>extractionOf(x)===e),nfPending:(s.nfPending||[]).filter(x=>extractionOf(x)===e),deletedApuracoes:(s.deletedApuracoes||[]).filter(x=>x.record.extraction===e)}}
function validate(s){
 for(const k of ['editionLocks','editionLog'])if(s[k]!==undefined&&!Array.isArray(s[k]))throw Error('Dados de fechamento inválidos');
 const ids=new Set();for(const x of s.editionLog||[]){if(!x||typeof x.id!=='string'||!x.id||ids.has(x.id)||typeof x.extraction!=='string'||!/^\d+$/.test(x.extraction)||!['close','reopen'].includes(x.type)||typeof x.token!=='string'||!x.token||typeof x.at!=='string'||!Number.isFinite(Date.parse(x.at))||typeof x.reason!=='string'||(x.type==='reopen'&&x.reason.trim().length<3))throw Error('Histórico de fechamento inválido');ids.add(x.id)}
 const ext=new Set();for(const lock of s.editionLocks||[]){if(!lock||typeof lock.extraction!=='string'||!/^\d+$/.test(lock.extraction)||ext.has(lock.extraction)||typeof lock.token!=='string'||!lock.token||typeof lock.at!=='string'||!Number.isFinite(Date.parse(lock.at)))throw Error('Trava de extração inválida');const last=(s.editionLog||[]).filter(x=>x.extraction===lock.extraction).at(-1);if(!last||last.type!=='close'||last.token!==lock.token||last.at!==lock.at)throw Error('Fechamento sem registro correspondente');ext.add(lock.extraction)}
 for(const entry of s.editionLog||[])if(entry===(s.editionLog||[]).filter(x=>x.extraction===entry.extraction).at(-1)&&entry.type==='close'&&!ext.has(entry.extraction))throw Error('Fechamento removido sem reabertura');
}
function transition(before,next,{synced=false}={}){
 validate(next);const log=before.editionLog||[],newLog=next.editionLog||[];
 if(newLog.length<log.length||log.some((x,i)=>canonical(x)!==canonical(newLog[i])))throw Error('O histórico de fechamento não pode ser removido ou substituído.');
 for(const old of before.editionLocks||[]){const now=active(next,old.extraction),reopened=newLog.slice(log.length).some(x=>x.type==='reopen'&&x.extraction===old.extraction&&x.token===old.token&&x.reason.trim().length>=3);
  if(!reopened){if(canonical(now)!==canonical(old)||canonical(slice(before,old.extraction))!==canonical(slice(next,old.extraction)))throw Error('A extração '+old.extraction+' está fechada. Reabra o sorteio com motivo antes de alterar.');}
  else if(!synced&&(now||canonical(slice(before,old.extraction))!==canonical(slice(next,old.extraction))))throw Error('Primeiro reabra o sorteio. Faça as correções em uma gravação posterior.');
 }
}
function close(s,e,meta){e=String(e).trim();if(!/^\d+$/.test(e))throw Error('Selecione uma extração válida');requireOpen(s,e);const info=summary(s,e);if(!info.records)throw Error('Não há apurações nesta extração');if((info.notConferred||info.pending||info.unassigned)&&(!meta.acceptPending||meta.reason.trim().length<3))throw Error('Existem pendências. Confirme o fechamento com pendências e informe o motivo.');s.editionLocks??=[];s.editionLog??=[];s.editionLocks.push({extraction:e,token:meta.token,at:meta.at});s.editionLog.push({id:meta.id,extraction:e,token:meta.token,at:meta.at,type:'close',reason:meta.reason,summary:info});validate(s);return info}
function reopen(s,e,meta){const lock=active(s,e);if(!lock)throw Error('Esta extração não está fechada');if(meta.reason.trim().length<3)throw Error('Informe o motivo da reabertura');s.editionLog.push({id:meta.id,extraction:lock.extraction,token:lock.token,at:meta.at,type:'reopen',reason:meta.reason});s.editionLocks=s.editionLocks.filter(x=>x!==lock);validate(s)}
const api={active,requireOpen,summary,slice,validate,transition,close,reopen};root.NFEdition=api;if(typeof module!=='undefined')module.exports=api;
})(typeof window==='undefined'?globalThis:window);
