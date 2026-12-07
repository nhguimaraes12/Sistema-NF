(function(root){
'use strict';
function count(state,filter={}){
 const who=filter.taker,search=String(filter.search||'').toLowerCase(),extraction=String(filter.extraction||'').trim();
 const matches=r=>r&&r.taker===who&&(!extraction||String(r.extraction)===extraction)&&(!search||String((r.company||'')+' '+(r.cnpj||'')).toLowerCase().includes(search));
 const records=new Map((state.records||[]).map(r=>[r.id,r])),files=new Set();
 (state.imports||[]).forEach((item,index)=>{if(item.kind==='apuracao'&&matches(records.get(item.recordId))&&(item.hash||item.filename))files.add(item.hash||'legacy-import-'+index)});
 (state.pending||[]).forEach((item,index)=>{if(matches(item.detected||item.suggest)&&(item.hash||item.filename))files.add(item.hash||'legacy-pending-'+index)});
 return files.size;
}
root.NFAttachments={count};if(typeof module!=='undefined')module.exports=root.NFAttachments;
})(typeof window==='undefined'?globalThis:window);
