(function(root){
'use strict';
const normal=v=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
const digits=v=>String(v??'').replace(/\D/g,'');
const collator=new Intl.Collator('pt-BR',{numeric:true,sensitivity:'base'});
function parseAmount(value){
 let s=String(value??'').trim().replace(/^R\$\s*/i,'').replace(/\s/g,'');
 if(!s||s.length>160)return null;
 let whole,decimal;
 if(/^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?$/.test(s)){[whole,decimal='']=s.replace(/\./g,'').split(',');}
 else if(/^\d+\.\d{1,2}$/.test(s)){[whole,decimal]=s.split('.');}
 else return null;
 const cents=BigInt(whole)*100n+BigInt(decimal.padEnd(2,'0'));
 return cents<=BigInt(Number.MAX_SAFE_INTEGER)?Number(cents):null;
}
function numberKey(value){const s=String(value??'').trim().replace(/^(?:nf(?:s-e)?|nota)\s*(?:n[º°o.]*)?\s*[:#-]?\s*/i,'').replace(/[.\s]/g,'');return /^\d+$/.test(s)?s.replace(/^0+(?=\d)/,''):'';}
function buildIndex(state,NF){
 const result=[],records=new Map((state.records||[]).map(r=>[r.id,r])),companies=new Map((state.companies||[]).map(c=>[digits(c.cnpj),c]));
 const closed=new Set((state.editionLocks||[]).map(e=>String(e.extraction)));
 const money=(label,value)=>Number.isSafeInteger(value)&&value>=0?{label,cents:value}:null;
 function add(entry){
  entry.cnpj=String(entry.cnpj||'');entry.extraction=String(entry.extraction||'');entry.company=String(entry.company||'');entry.region=String(entry.region||'');entry.taker=String(entry.taker||'');entry.number=String(entry.number||'');entry.filename=String(entry.filename||'');
  entry.amounts=(entry.amounts||[]).filter(Boolean);entry.primary=entry.primary||null;
  const registered=companies.get(digits(entry.cnpj)),aliases=[entry.company,registered?.company||''];
  entry.companyText=normal(aliases.join(' '));entry.cnpjKeys=[digits(entry.cnpj),digits(entry.issuerCnpj)].filter(Boolean);
  entry.numberKey=numberKey(entry.number);entry.text=normal([...aliases,entry.cnpj,entry.issuerCnpj,entry.region,entry.extraction,entry.taker,entry.number,entry.filename].join(' '));
  entry.status=entry.archived?'Excluída':entry.kind==='company'?(entry.active===false?'Inativa':'Ativa'):entry.kind==='pendingInvoice'||entry.kind==='pendingRecord'?'Para revisar':closed.has(entry.extraction)?'Fechada':'Aberta';
  result.push(entry);
 }
 function recordEntry(r,archive){const expected=NF.complete(r)?NF.total(r):null;add({key:(archive?'archiveRecord:'+archive.id:'record:'+r.id),kind:'record',label:archive?'Apuração excluída':'Apuração',company:r.company,cnpj:r.cnpj,extraction:r.extraction,region:r.region,taker:r.taker,archived:!!archive,target:archive?{type:'archive',id:archive.id}:{type:'record',id:r.id},amounts:[money('Apuração',r.apuracao),money('Bônus',r.bonus),money('3,4%',r.extra),money('HIPER PIX',r.pix),money('Total previsto',expected)],primary:money('Total previsto',expected)});}
 function invoiceEntry(inv,r,archive){add({key:archive?'archiveInvoice:'+archive.id+':'+inv.id:'invoice:'+inv.id,kind:'invoice',label:archive?'NF excluída':'Nota fiscal',company:r.company,cnpj:r.cnpj,issuerCnpj:inv.cnpj,region:r.region,extraction:r.extraction,taker:r.taker,number:inv.number,filename:inv.filename,archived:!!archive,target:archive?{type:'archive',id:archive.id}:{type:'invoice',id:inv.id},amounts:[money('Valor emitido',inv.amount)],primary:money('Valor emitido',inv.amount)});}
 for(const c of state.companies||[])add({key:'company:'+digits(c.cnpj),kind:'company',label:'Empresa',company:c.company,cnpj:c.cnpj,region:c.region,active:c.active,target:{type:'company',cnpj:digits(c.cnpj)}});
 function sourceEntry(item,r,archive,index){const value=money('Valor do PDF',item.amount);add({key:(archive?'archiveSource:'+archive.id:'source')+':'+(item.hash||index)+':'+r.id,kind:'sourceRecord',label:archive?'PDF de apuração excluída':'PDF de apuração',company:r.company,cnpj:r.cnpj,region:r.region,extraction:r.extraction,taker:r.taker,filename:item.filename,archived:!!archive,target:archive?{type:'archive',id:archive.id}:{type:'record',id:r.id},amounts:[value],primary:value});}
 for(const r of state.records||[])recordEntry(r);
 for(const [index,item] of (state.imports||[]).entries())if(item.kind==='apuracao'){const r=records.get(item.recordId);if(r)sourceEntry(item,r,null,index);}
 for(const inv of state.invoices||[]){const r=records.get(inv.recordId);if(r)invoiceEntry(inv,r);}
 for(const [kind,items] of [['pendingRecord',state.pending||[]],['pendingInvoice',state.nfPending||[]]])for(const [index,p] of items.entries()){
  const d=p.detected||{},s=p.suggest||{};const amount=Number.isSafeInteger(d.amount)?d.amount:parseAmount(s.amount);const primary=money('Valor identificado',amount);
  add({key:kind+':'+(p.hash||index),kind,label:kind==='pendingInvoice'?'NF para revisar':'Apuração para revisar',company:d.company||s.company||'',cnpj:d.cnpj||s.cnpj||'',region:d.region||p.region||'',extraction:d.extraction||s.extraction||p.extraction||'',taker:d.taker||s.taker||'',number:kind==='pendingInvoice'?(d.number||s.number||''):'',filename:p.filename,target:p.hash?{type:kind==='pendingInvoice'?'nfPending':'apuracaoPending',hash:p.hash}:null,amounts:[primary],primary});
 }
 for(const a of state.deletedApuracoes||[])if(a.record){recordEntry(a.record,a);for(const inv of a.invoices||[])invoiceEntry(inv,a.record,a);for(const [index,item] of (a.imports||[]).entries())if(item.kind==='apuracao')sourceEntry(item,a.record,a,index);}
 return result;
}
function search(index,query,options={}){
 const raw=String(query??'').trim(),field=['all','company','number','amount'].includes(options.field)?options.field:'all';
 const limit=Number.isSafeInteger(options.limit)?Math.max(1,Math.min(100,options.limit)):50;
 const empty={rows:[],total:0,offset:0,limit,query:raw,error:''};
 if(!raw)return empty;if(raw.length>160)return {...empty,error:'Use até 160 caracteres na pesquisa.'};
 const amount=parseAmount(raw),number=numberKey(raw),q=normal(raw),tokens=q.split(' ');
 const cnpjQuery=/^[\d.\/\s-]+$/.test(raw)?digits(raw):'';
 const explicitNumber=field==='all'&&!!number&&/^(?:nf(?:s-e)?|nota)\s*(?:n[º°o.]*)?\s*[:#-]?\s*\d/i.test(raw);
 const explicitMoney=field==='all'&&(/^R\$/i.test(raw)||(/^\d[\d.,]*$/.test(raw)&&/[.,]/.test(raw)));
 if((field==='amount'||explicitMoney)&&amount===null)return {...empty,error:'Informe um valor como 1.234,56.'};
 if((field==='number'||explicitNumber)&&!number)return {...empty,error:'Informe o número da NF.'};
 const found=[];
 for(const entry of index){
  if(entry.archived&&!options.includeArchived)continue;
  const matchedAmounts=amount===null?[]:entry.amounts.filter(m=>m.cents===amount);
  const numberMatch=!!number&&entry.numberKey===number;
  const cnpjMatch=cnpjQuery.length>=3&&entry.cnpjKeys.some(c=>c.includes(cnpjQuery));
  const companyMatch=tokens.every(t=>entry.companyText.includes(t));const textMatch=tokens.every(t=>entry.text.includes(t));
  let match,score;
  if(field==='amount'||explicitMoney){match=!!matchedAmounts.length;score=100;}
  else if(field==='number'||explicitNumber){match=numberMatch;score=100;}
  else if(field==='company'){match=companyMatch||cnpjMatch;score=cnpjMatch?100:80;}
  else {match=textMatch||cnpjMatch||numberMatch||!!matchedAmounts.length;score=numberMatch?100:cnpjMatch?95:matchedAmounts.length?90:entry.companyText===q?85:70;}
  if(match)found.push({...entry,matchedAmounts,score});
 }
 const order={invoice:0,record:1,sourceRecord:2,pendingInvoice:3,pendingRecord:4,company:5};
 found.sort((a,b)=>b.score-a.score||collator.compare(b.extraction,a.extraction)||collator.compare(a.company,b.company)||(order[a.kind]-order[b.kind])||collator.compare(a.key,b.key));
 const requested=Number.isSafeInteger(options.offset)?Math.max(0,options.offset):0;
 const offset=found.length?Math.min(requested,Math.floor((found.length-1)/limit)*limit):0;
 return {...empty,total:found.length,offset,rows:found.slice(offset,offset+limit)};
}
const api={buildIndex,search,parseAmount,numberKey};root.NFGlobalSearch=api;if(typeof module!=='undefined')module.exports=api;
})(typeof window==='undefined'?globalThis:window);
