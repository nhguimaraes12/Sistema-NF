(function(root){
'use strict';
const dateValid=value=>/^\d{4}-\d{2}-\d{2}$/.test(value||'')&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
function emissionDate(text){
 const normalized=String(text||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
 const dates=new Set();
 for(const label of normalized.matchAll(/\b(?:DATA(?:\s+E\s+HORA)?\s+(?:DA|DE)\s+(?:EMISSAO(?:\s+(?:DA|DE)\s+NFS[. -]?E)?|GERACAO\s+(?:DA|DE)\s+NFS[. -]?E))\b/g)){
  const tail=normalized.slice(label.index+label[0].length,label.index+label[0].length+120);
  const match=/^\s*[:\-]?\s*(\d{2})\s*\/\s*(\d{2})\s*\/\s*(\d{4})\b/.exec(tail);
  if(match){
   const date=match[3]+'-'+match[2]+'-'+match[1];
   if(dateValid(date))dates.add(date);
  }
 }
 return dates.size===1?[...dates][0]:'';
}
function roundedReimbursement(issued){return Number((BigInt(issued)*34n+50000n)/100000n)*100}
function mergePdfNotes(existing,draft,month,NF){
 if(existing.length&&draft.month&&draft.month!==month)throw Error('As notas são de outro mês. Separe os lançamentos por mês de referência');
 const notes=existing.map(n=>({...n}));
 let added=0,updated=0,repeated=0;
 for(const note of draft.notes){
  const number=note.number.replace(/^0+(?=\d)/,'');
  const prior=notes.find(n=>(note.hash&&n.hash===note.hash)||(n.number.replace(/^0+(?=\d)/,'')===number&&(!n.taker||!note.taker||n.taker===note.taker)));
  if(!prior){notes.push({...note});added++;continue}
  if((prior.amount!=null&&note.amount!=null&&prior.amount!==note.amount)||(prior.date&&note.date&&prior.date!==note.date))throw Error('Há valores ou datas diferentes para a NF '+note.number+'. Confira os PDFs');
  if(prior.amount==null||(!prior.date&&note.date)||(!prior.hash&&note.hash))updated++;
  else repeated++;
  Object.assign(prior,{...note,date:note.date||prior.date||'',taker:note.taker||prior.taker||''});
 }
 const complete=notes.every(n=>Number.isSafeInteger(n.amount)&&n.amount>=0);
 const issued=complete?notes.reduce((sum,n)=>NF.addApuracao(sum,n.amount),0):null;
 return {notes,issued,reimbursement:issued===null?null:roundedReimbursement(issued),month:existing.length?month:draft.month||month,added,updated,repeated};
}
function fromPdfs(sources,state,NF){
 const notes=new Map(),companies=new Set(),months=new Set(),warnings=[];
 for(const source of sources){
  if(source.ocrFailures?.some(f=>!source.page||f.page===source.page))throw Error(source.filename+': falha na leitura por imagem. Confira o PDF');
  const detected=NF.detectInvoice(source.text,[],[],source.invoiceLayout);
  const missing=[...(!detected.cnpj?['CNPJ do prestador']:[]),...(!detected.number?['número da NF']:[]),...(!Number.isSafeInteger(detected.amount)||detected.amount<0?['valor dos serviços']:[])];
  if(missing.length)throw Error(source.filename+': não foi possível identificar com segurança '+missing.join(', '));
  const company=(state.companies||[]).find(c=>c.cnpj===detected.cnpj);
  if(!company)throw Error(source.filename+': cadastre a empresa antes de lançar o reembolso');
  companies.add(company.cnpj);
  const date=emissionDate(source.text);
  if(date)months.add(date.slice(0,7));
  else warnings.push(source.filename+': confira o mês de referência, pois a data de emissão não foi identificada de forma única');
  if(source.ocrPages?.some(p=>!source.page||p.page===source.page))warnings.push(source.filename+': leitura por imagem. Confira os dados antes de salvar');
  const key=detected.taker+'|'+detected.number.replace(/^0+(?=\d)/,'');
  const prior=notes.get(key);
  if(prior&&(prior.amount!==detected.amount||prior.date!==date))throw Error('Há leituras diferentes para a NF '+detected.number+'. Confira os PDFs');
  if(!prior)notes.set(key,{number:detected.number,taker:detected.taker,amount:detected.amount,date,hash:source.hash,filename:source.filename});
 }
 if(companies.size!==1)throw Error('Selecione as notas de uma única empresa por lançamento');
 if(months.size>1)throw Error('As notas têm datas de emissão em meses diferentes. Separe os PDFs por mês');
 const company=state.companies.find(c=>c.cnpj===[...companies][0]);
 const items=[...notes.values()];
 const total=taker=>items.filter(n=>n.taker===taker).reduce((sum,n)=>NF.addApuracao(sum,n.amount),0);
 const pio=total('PIO XII'),kev=total('KEV'),issued=items.reduce((sum,n)=>NF.addApuracao(sum,n.amount),0);
 return {cnpj:company.cnpj,company:company.company,notes:items,pio,kev,issued,reimbursement:roundedReimbursement(issued),month:[...months][0]||'',warnings};
}
function drawDates(state,records){
 const registered=new Map(),headers=new Map(),filenames=new Map();
 const add=(map,extraction,date)=>{
  if(!dateValid(date))return;
  if(!map.has(extraction))map.set(extraction,new Set());
  map.get(extraction).add(date);
 };
 const iso=(day,month,year)=>year+'-'+month+'-'+day.padStart(2,'0');
 for(const r of records.values())add(registered,r.extraction,r.drawDate);
 for(const e of state.events||[]){
  const {after,source}=e.detail||{};
  if(!after?.extraction||!source?.text)continue;
  for(const m of source.text.matchAll(/^(\d+)\s*[-–—]\s*(\d{1,2})\s*\/\s*(\d{2})\s*\/?\s*(\d{4})\b/gm))
   if(m[1]===after.extraction)add(headers,m[1],iso(m[2],m[3],m[4]));
 }
 for(const item of state.imports||[]){
  if(item.kind!=='apuracao')continue;
  const r=records.get(item.recordId),m=/^Apuracao_(\d{2})_(\d{2})_(\d{4})_/i.exec(item.filename||'');
  if(r&&m)add(filenames,r.extraction,iso(m[1],m[2],m[3]));
 }
 const dates=new Map();
 for(const extraction of new Set([...registered.keys(),...headers.keys(),...filenames.keys()])){
  const explicit=registered.get(extraction);
  const found=explicit?.size?explicit:headers.get(extraction)||filenames.get(extraction);
  if(found?.size===1)dates.set(extraction,[...found][0]);
 }
 return dates;
}
function build(state,month){
 const records=new Map(state.records.map(r=>[r.id,r]));
 const drawDateByExtraction=drawDates(state,records);
 const dates=new Map(),evidence=new Map(),classifications=new Map(),payments=new Map(),manuals=new Map();
 for(const event of state.events||[]){
  const detail=event.detail||{};
  if(event.action==='Emissão de NF informada para reembolso'&&dateValid(detail.date))dates.set(detail.invoiceId,detail.date);
  if(detail.invoice?.id&&detail.text){
   const date=emissionDate(detail.text);
   if(date)evidence.set(detail.invoice.id,date);
  }
  if(event.action==='Enquadramento de reembolso registrado'&&dateValid(detail.effectiveFrom)){
   if(!classifications.has(detail.cnpj))classifications.set(detail.cnpj,new Map());
   classifications.get(detail.cnpj).set(detail.effectiveFrom,{...detail,checkedAt:event.at});
  }
  if(event.action==='Reembolso pago registrado')payments.set(detail.cnpj+'|'+detail.month,{...detail,registeredAt:event.at,eventId:event.id||''});
  if(event.action==='Reembolso pago desfeito')payments.delete(detail.cnpj+'|'+detail.month);
  if(event.action==='Reembolso manual registrado'&&detail.month===month)manuals.set(detail.cnpj,detail);
 }
 const groups=new Map(),undated=[],monthly=[];
 for(const note of state.invoices){
  const record=records.get(note.recordId);
  if(!record||!['PIO XII','KEV'].includes(record.taker))continue;
  const drawDate=drawDateByExtraction.get(record.extraction)||'';
  const date=drawDate||dates.get(note.id)||evidence.get(note.id)||'';
  const item={id:note.id,number:note.number,filename:note.filename,amount:note.amount,taker:record.taker,cnpj:record.cnpj,company:root.NFCompanies?.cleanName(record.company,record.region)||record.company,region:record.region||'',date,drawDate};
  if(!date){undated.push(item);continue}
  if(date.slice(0,7)!==month)continue;
  monthly.push(item);
  if(!groups.has(item.cnpj))groups.set(item.cnpj,{cnpj:item.cnpj,company:item.company,pio:0,kev:0,notes:[]});
  const row=groups.get(item.cnpj);
  row[record.taker==='PIO XII'?'pio':'kev']+=note.amount;
  row.notes.push(item);
 }
 for(const payment of payments.values()){
  if(payment.month===month&&!groups.has(payment.cnpj)){
   groups.set(payment.cnpj,{cnpj:payment.cnpj,company:(state.companies||[]).find(c=>c.cnpj===payment.cnpj)?.company||payment.company,pio:0,kev:0,notes:[]});
  }
 }
 const unknownCompanies=new Set(undated.map(i=>i.cnpj));
 const rows=[...groups.values()].filter(row=>!manuals.has(row.cnpj)).map(row=>{
  const issued=row.pio+row.kev;
  if(!Number.isSafeInteger(issued)||issued<0)throw Error('Total de notas fora do limite para '+row.company);
  const reimbursement=roundedReimbursement(issued);
  const basis=JSON.stringify(row.notes.map(n=>[n.id,n.date,n.amount,n.taker]).sort((a,b)=>a[0].localeCompare(b[0])));
  const payment=payments.get(row.cnpj+'|'+month)||null;
  const history=[...(classifications.get(row.cnpj)?.values()||[])].sort((a,b)=>b.effectiveFrom.localeCompare(a.effectiveFrom));
  const regimes=new Set(row.notes.map(note=>history.find(entry=>entry.effectiveFrom<=note.date)?.regime||'A verificar'));
  const regime=regimes.size===1?[...regimes][0]:'A verificar';
  const incomplete=unknownCompanies.has(row.cnpj);
  return {...row,issued,reimbursement,basis,incomplete,regime,history,payment,
   paymentChanged:!!payment&&(payment.basis!==basis||regime!=='ME'||incomplete)};
 });
 for(const manual of manuals.values()){
  const company=(state.companies||[]).find(c=>c.cnpj===manual.cnpj)?.company||manual.company;
  const automatic=groups.get(manual.cnpj),payment=payments.get(manual.cnpj+'|'+month)||null;
  const manualConflict=!!automatic?.notes.length;
  const basis=JSON.stringify({manual:true,month,cnpj:manual.cnpj,notes:manual.notes,pio:manual.pio,kev:manual.kev,reimbursement:manual.reimbursement,...(manual.issued===undefined?{}:{issued:manual.issued})});
  const history=[...(classifications.get(manual.cnpj)?.values()||[])].sort((a,b)=>b.effectiveFrom.localeCompare(a.effectiveFrom));
  const regime=history.find(entry=>entry.effectiveFrom<=month+'-01')?.regime||'ME';
  rows.push({...manual,company,notes:manual.notes.map(n=>({...n,region:manual.region,company,cnpj:manual.cnpj,date:n.date||'',filename:n.filename||'Lançamento manual'})),
   issued:manual.issued!==undefined?manual.issued:manual.pio==null&&manual.kev==null?null:(manual.pio??0)+(manual.kev??0),
   manual:true,manualConflict,automaticNotes:automatic?.notes||[],basis,regime,history,payment,incomplete:manualConflict,
   paymentChanged:!!payment&&(payment.basis!==basis||regime!=='ME'||manualConflict)});
 }
 rows.sort((a,b)=>a.company.localeCompare(b.company,'pt-BR'));
 return {rows,undated,monthly};
}
function manualCompanies(state){
 const classifications=new Map();
 for(const event of state.events||[]){
  const entry=event.detail;
  if(event.action!=='Enquadramento de reembolso registrado'||!dateValid(entry?.effectiveFrom))continue;
  const previous=classifications.get(entry.cnpj);
  if(!previous||entry.effectiveFrom>=previous.effectiveFrom)classifications.set(entry.cnpj,entry);
 }
 return (state.companies||[]).filter(c=>classifications.get(c.cnpj)?.regime==='ME');
}
function validateManual(state,entry,expectedBasis=null){
 if(!/^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/.test(entry.month||''))throw Error('Informe o mês de referência');
 if(!(state.companies||[]).some(c=>c.cnpj===entry.cnpj))throw Error('Selecione uma empresa cadastrada');
 if(!manualCompanies(state).some(c=>c.cnpj===entry.cnpj))throw Error('Selecione uma empresa cadastrada como ME para adicionar o reembolso');
 if(!Number.isSafeInteger(entry.reimbursement)||entry.reimbursement<=0)throw Error('Informe o valor do reembolso');
 for(const value of [entry.pio,entry.kev])if(value!==null&&(!Number.isSafeInteger(value)||value<0))throw Error('Confira os totais emitidos');
 if(!Number.isSafeInteger((entry.pio??0)+(entry.kev??0)))throw Error('Total emitido fora do limite');
 if(entry.issued!=null&&(!Number.isSafeInteger(entry.issued)||entry.issued<0))throw Error('Confira o total emitido');
 if(!Array.isArray(entry.notes)||!entry.notes.length||entry.notes.some(n=>!/^\d+$/.test(n.number)||!['PIO XII','KEV',''].includes(n.taker)))throw Error('Informe os números das notas emitidas');
 if(new Set(entry.notes.map(n=>n.taker+'|'+n.number.replace(/^0+(?=\d)/,''))).size!==entry.notes.length)throw Error('Há números de notas repetidos');
 if(entry.issued!=null&&entry.notes.every(n=>n.amount!=null)&&entry.notes.reduce((sum,n)=>sum+n.amount,0)!==entry.issued)throw Error('O total emitido difere dos valores das notas lidas');
 for(const note of entry.notes){
  if(note.amount!=null&&(!Number.isSafeInteger(note.amount)||note.amount<0))throw Error('Valor de NF inválido');
  if(note.date&&(!dateValid(note.date)||note.date.slice(0,7)!==entry.month))throw Error('A data da NF '+note.number+' é diferente do mês de referência');
 }
 for(const [taker,key] of [['PIO XII','pio'],['KEV','kev']]){
  const notes=entry.notes.filter(n=>n.taker===taker);
  if(entry[key]!=null&&notes.length&&notes.every(n=>n.amount!=null)&&notes.reduce((sum,n)=>sum+n.amount,0)!==entry[key])throw Error('O total de '+taker+' difere dos valores das notas lidas');
 }
 if(archiveFor(state,entry.month))throw Error('Este mês já possui um histórico importado');
 const row=build(state,entry.month).rows.find(r=>r.cnpj===entry.cnpj);
 if(row?.manual&&row.basis!==expectedBasis)throw Error('Já existe um lançamento manual para esta empresa e mês. Use Editar lançamento');
 if(expectedBasis&&!row?.manual)throw Error('O lançamento mudou. Reabra a edição');
 if(row?.payment)throw Error('O reembolso desta empresa já está registrado como pago neste mês');
 if(row&&!row.manual)throw Error('Esta empresa já tem notas vinculadas neste mês. Confira o reembolso existente');
 if(row?.manualConflict)throw Error('Há notas vinculadas neste mês. Confira o lançamento manual e as notas antes de alterar');
 const classification=(state.events||[]).filter(e=>e.action==='Enquadramento de reembolso registrado'&&e.detail?.cnpj===entry.cnpj&&e.detail.effectiveFrom<=entry.month+'-01').sort((a,b)=>b.detail.effectiveFrom.localeCompare(a.detail.effectiveFrom)||b.at.localeCompare(a.at))[0];
 if(classification?.detail.regime==='MEI')throw Error('Esta empresa está enquadrada como MEI no mês informado');
}
function archiveFor(state,month){
 return (state.events||[]).findLast(e=>e.action==='Geral mensal de reembolso importado'&&e.detail?.month===month)?.detail||null;
}
function importedRows(state,month){
 const archive=archiveFor(state,month);if(!archive)return [];
 const sourceOf=company=>JSON.stringify([archive.sourceHash||"",company]);
 const payments=new Map();
 for(const event of state.events||[]){const d=event.detail||{};if(["Reembolso importado pago registrado","Reembolso importado pago desfeito"].includes(event.action)&&d.month===month)payments.set(d.index+"|"+d.source,{...d,eventId:event.id||"",registeredAt:event.at||"",undone:event.action==="Reembolso importado pago desfeito"});}
 return archive.companies.map((company,index)=>{const source=sourceOf(company),status=payments.get(index+"|"+source)||null,payment=status&&!status.undone?status:null;return {...company,index,source,month,payment,paid:status?!status.undone:!!company.paid};});
}
function validateImportedPayment(state,month,index,source){
 const row=importedRows(state,month).find(r=>r.index===index);
 if(!row||row.source!==source)throw Error("A planilha mudou. Reabra o pagamento.");
 if(row.paid)throw Error("Este reembolso já está pago.");
 if(!Number.isSafeInteger(row.reimbursement)||row.reimbursement<=0)throw Error("Confira o valor do reembolso importado.");
 return row;
}
function general(state,month){
 const archived=archiveFor(state,month);
 if(archived)return {...archived,companies:importedRows(state,month)};
 const report=build(state,month);
 const companies=report.rows.filter(r=>r.regime==='ME'||r.payment).map(row=>({
  company:row.company,region:row.notes[0]?.region||'',total:row.issued,
  reimbursement:row.payment?.amount??(row.incomplete?null:row.reimbursement),paid:!!row.payment,
  notes:[...row.notes].sort((a,b)=>a.date.localeCompare(b.date)||String(a.number).localeCompare(String(b.number),'pt-BR',{numeric:true})),
  warning:row.paymentChanged?'Reembolso já pago. Confira as alterações nas notas ou no enquadramento.':row.manualConflict?'Há notas vinculadas e um lançamento manual para a mesma empresa e mês. Confira antes de pagar.':row.manual?'Lançamento manual':row.incomplete?'Há notas sem data de emissão para conferir.':''
 }));
 return {month,companies,imported:false};
}
function paymentCandidates(state,month){
 if(archiveFor(state,month))return importedRows(state,month).filter(r=>!r.paid&&Number.isSafeInteger(r.reimbursement)&&r.reimbursement>0).map(r=>({key:"i:"+r.index,basis:r.source,company:r.company,amount:r.reimbursement,index:r.index,imported:true}));
 return build(state,month).rows.filter(r=>r.regime==="ME"&&!r.incomplete&&!r.payment&&Number.isSafeInteger(r.reimbursement)&&r.reimbursement>0).map(r=>({key:"c:"+r.cnpj,basis:r.basis,company:r.company,amount:r.reimbursement,cnpj:r.cnpj,imported:false}));
}
function validatePayments(state,month,expected){
 if(!Array.isArray(expected)||!expected.length)throw Error("Selecione pelo menos uma empresa.");
 const current=new Map(paymentCandidates(state,month).map(r=>[r.key,r])),seen=new Set();let total=0;
 const rows=expected.map(e=>{const r=current.get(e.key);if(seen.has(e.key)||!r||r.basis!==e.basis||r.amount!==e.amount)throw Error("A situação dos reembolsos mudou. Confira a seleção novamente.");seen.add(e.key);total+=r.amount;return r;});
 if(!Number.isSafeInteger(total))throw Error("Total fora do limite.");
 return {rows,total};
}
function registerPayments(state,month,expected,batchId,at,makeId){
 const batch=validatePayments(state,month,expected);
 const events=batch.rows.map(r=>({id:makeId(),at,action:r.imported?"Reembolso importado pago registrado":"Reembolso pago registrado",detail:r.imported?{month,index:r.index,source:r.basis,company:r.company,amount:r.amount,batchId}:{month,cnpj:r.cnpj,basis:r.basis,company:r.company,amount:r.amount,batchId}}));
 state.events.push(...events);return batch;
}
function undoCandidates(state,month){
 if(archiveFor(state,month))return importedRows(state,month).filter(r=>r.paid).map(r=>({key:"i:"+r.index,source:r.source,index:r.index,company:r.company,amount:r.payment?.amount??r.reimbursement,token:JSON.stringify([r.source,r.payment]),imported:true}));
 return build(state,month).rows.filter(r=>r.payment).map(r=>({key:"c:"+r.cnpj,cnpj:r.cnpj,company:r.company,amount:r.payment.amount,token:JSON.stringify(r.payment),imported:false}));
}
function validateUndo(state,month,expected){
 const row=undoCandidates(state,month).find(r=>r.key===expected.key);
 if(!row||row.token!==expected.token)throw Error("O pagamento mudou. Reabra a confirmação.");return row;
}
function undoPayment(state,month,expected,reason,id,at){
 const row=validateUndo(state,month,expected);reason=String(reason||"").trim();if(!reason)throw Error("Informe o motivo para desfazer o pagamento.");
 state.events.push({id,at,action:row.imported?"Reembolso importado pago desfeito":"Reembolso pago desfeito",detail:{month,company:row.company,amount:row.amount,reason,previousPayment:row.token,...(row.imported?{index:row.index,source:row.source}:{cnpj:row.cnpj})}});
}
function managerRows(state,month){
 const archive=archiveFor(state,month);
 const extra=(state.events||[]).filter(e=>e.action==="Planilha do gerente importada"&&e.detail?.month===month).flatMap(e=>(e.detail.rows||[]).filter(r=>r.paid===true).map((r,index)=>({...r,managerKey:"m:"+e.detail.hash+":"+index,basis:JSON.stringify(r)})));
 if(archive)return importedRows(state,month).filter(r=>r.paid&&Number.isSafeInteger(r.reimbursement)&&r.reimbursement>0).map(r=>({...r,reimbursement:r.payment?.amount??r.reimbursement,managerKey:"i:"+r.index,basis:JSON.stringify([r.source,r.payment]),issued:r.total,notes:(r.notes||[]).map(n=>({...n,region:n.region||r.region||archive.region||""})),region:r.region||archive.region||""})).concat(extra);
 return build(state,month).rows.filter(r=>r.payment&&Number.isSafeInteger(r.payment.amount)&&r.payment.amount>0).map(r=>({...r,reimbursement:r.payment.amount,basis:JSON.stringify([r.basis,r.payment]),managerKey:"c:"+r.cnpj})).concat(extra);
}
const api={undoCandidates,validateUndo,undoPayment,managerRows,paymentCandidates,validatePayments,registerPayments,build,importedRows,validateImportedPayment,fromPdfs,mergePdfNotes,manualCompanies,validateManual,emissionDate,dateValid,archiveFor,general};root.NFReimbursements=api;if(typeof module!=='undefined')module.exports=api;
})(globalThis);
