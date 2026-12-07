(function(root){
'use strict';
const copy=x=>JSON.parse(JSON.stringify(x));
function validArchive(a){return !!a&&typeof a.id==='string'&&!!a.id&&typeof a.at==='string'&&typeof a.reason==='string'&&a.record&&typeof a.record.id==='string'&&Array.isArray(a.invoices)&&Array.isArray(a.imports)&&Array.isArray(a.pending)&&Array.isArray(a.nfPending)}
function preview(state,recordId){
 const records=state.records.filter(r=>r.id===recordId);if(records.length!==1)throw Error('Apuração não encontrada ou identificador ambíguo. Recarregue a página.');
 const invoices=state.invoices.filter(x=>x.recordId===recordId),imports=state.imports.filter(x=>x.recordId===recordId&&['apuracao','nf'].includes(x.kind));
 const hashes=new Set(imports.map(x=>x.hash).filter(Boolean));
 return copy({record:records[0],invoices,imports,pending:(state.pending||[]).filter(x=>hashes.has(x.hash)),nfPending:(state.nfPending||[]).filter(x=>hashes.has(x.hash))});
}
function exclude(state,recordId,meta){
 if(!meta||typeof meta.id!=='string'||!meta.id||typeof meta.at!=='string'||typeof meta.reason!=='string')throw Error('Dados da exclusão inválidos');
 if((state.deletedApuracoes||[]).some(x=>x.id===meta.id))throw Error('Exclusão já registrada');
 const archive={...preview(state,recordId),id:meta.id,at:meta.at,reason:meta.reason};
 const removedImports=new Set(archive.imports.map(x=>x.hash+'|'+x.kind));
 const hashes=new Set(archive.imports.map(x=>x.hash).filter(Boolean));
 state.records=state.records.filter(r=>r.id!==recordId);
 state.invoices=state.invoices.filter(x=>x.recordId!==recordId);
 state.imports=state.imports.filter(x=>!(x.recordId===recordId&&removedImports.has(x.hash+'|'+x.kind)));
 if(state.pending)state.pending=state.pending.filter(x=>!hashes.has(x.hash));
 if(state.nfPending)state.nfPending=state.nfPending.filter(x=>!hashes.has(x.hash));
 // A região é informação cadastral: não se perde ao excluir a última extração.
 if(archive.record.region){state.regionRules??=[];const rule=state.regionRules.find(x=>x.cnpj===archive.record.cnpj);if(rule){rule.company=archive.record.company;rule.region=archive.record.region}else state.regionRules.push({company:archive.record.company,cnpj:archive.record.cnpj,region:archive.record.region})}
 state.deletedApuracoes??=[];state.deletedApuracoes.push(archive);return archive;
}
function restore(state,archiveId){
 const archive=(state.deletedApuracoes||[]).find(x=>x.id===archiveId);if(!validArchive(archive))throw Error('Exclusão não encontrada ou inválida');
 const NF=root.NF,r=archive.record;
 if(state.records.some(x=>x.id===r.id||NF.key(x)===NF.key(r)))throw Error('Já existe apuração para esta empresa, extração e tomador. Confira antes de restaurar para não duplicar valores.');
 if(archive.invoices.some(x=>state.invoices.some(y=>y.id===x.id||(x.hash&&y.hash===x.hash))))throw Error('Uma nota arquivada já foi associada novamente. Confira antes de restaurar.');
 if(archive.imports.some(x=>x.hash&&state.imports.some(y=>y.kind===x.kind&&y.hash===x.hash)))throw Error('Um arquivo desta apuração já foi reimportado. Confira antes de restaurar para não duplicar valores.');
 state.records.push(copy(r));state.invoices.push(...copy(archive.invoices));state.imports.push(...copy(archive.imports));
 for(const k of ['pending','nfPending']){if(archive[k].length){state[k]??=[];for(const item of archive[k])if(!state[k].some(x=>x.hash===item.hash))state[k].push(copy(item))}}
 state.deletedApuracoes=state.deletedApuracoes.filter(x=>x.id!==archiveId);return copy(archive);
}
const api={validArchive,preview,exclude,restore};root.NFDelete=api;if(typeof module!=='undefined')module.exports=api;
})(typeof window==='undefined'?globalThis:window);
