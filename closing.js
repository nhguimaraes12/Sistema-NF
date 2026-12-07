(function(root){
'use strict';
function inspect(record,invoices,NF,records=[]){
 const found=invoices.filter(i=>i.recordId===record.id), expected=NF.complete(record)?NF.total(record):null;
 const issued=found.reduce((s,i)=>s+i.amount,0);
 const duplicate=found.length>1||found.some(i=>invoices.some(j=>j.id!==i.id&&((i.hash&&j.hash===i.hash)||(NF.digits(i.cnpj||record.cnpj)===NF.digits(j.cnpj||records.find(r=>r.id===j.recordId)?.cnpj||'')&&i.number===j.number&&(i.series||'')===(j.series||'')))));
 let status,reason=NF.check(record,invoices);
 if(duplicate){status='duplicada';reason='Mais de uma NF vinculada ou identidade/arquivo repetido; revisar série e prestador';}
 else if(!found.length||expected===null||found.some(i=>i.requiresIssuerReview||!/^\d+$/.test(i.number||''))){status='pendente';}
 else if(reason==='Conferida'){status='correta';}
 else {status='divergente';}
 return {record,expected,issued,difference:expected===null?null:issued-expected,status,reason,numbers:found.map(i=>i.number).join('; ')};
}
function report(records,invoices,NF){
 const rows=records.map(r=>inspect(r,invoices,NF,records)),counts={correta:0,pendente:0,divergente:0,duplicada:0};
 const companies=new Map(),groups=new Map();
 for(const row of rows){counts[row.status]++;const r=row.record,ck=r.cnpj+'|'+r.extraction;if(!companies.has(ck))companies.set(ck,[]);companies.get(ck).push(row);
 const key=JSON.stringify([r.extraction,r.region||'Sem região',r.taker]);if(!groups.has(key))groups.set(key,{extraction:r.extraction,region:r.region||'Sem região',taker:r.taker,expected:0,issued:0,incomplete:0,records:0,correct:0});const g=groups.get(key);g.expected+=row.expected??0;g.issued+=row.issued;g.incomplete+=row.expected===null?1:0;g.records++;g.correct+=row.status==='correta'?1:0;}
 return {rows,counts,groups:[...groups.values()],companies:companies.size,completed:[...companies.values()].filter(list=>list.every(r=>r.status==='correta')).length};
}
async function workbook(records,invoices,NF,Zip=root.JSZip){
 const data=report(records,invoices,NF),zip=await Zip.loadAsync(await root.NFExcel.build(records,invoices,NF,Zip));
 const esc=v=>String(v??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
 const col=c=>{let s='';for(c++;c;c=Math.floor((c-1)/26))s=String.fromCharCode(65+(c-1)%26)+s;return s};
 const details=[['Extração','Empresa','CNPJ','Região','Tomador','Previsto completo','Emitido (todas NFs)','Diferença emitido - previsto','Situação','Motivo','Números NF'],...data.rows.map(x=>[x.record.extraction,x.record.company,x.record.cnpj,x.record.region||'Sem região',x.record.taker,x.expected===null?'':x.expected/100,x.issued/100,x.difference===null?'':x.difference/100,x.status,x.reason,x.numbers])];
 const summary=[['Extração','Região','Tomador','Previsto (cadastros completos)','Emitido (todas NFs)','Diferença','Cadastros incompletos','Registros','Corretos'],...data.groups.map(g=>[g.extraction,g.region,g.taker,g.expected/100,g.issued/100,(g.issued-g.expected)/100,g.incomplete,g.records,g.correct])];
 const sheets=[['Fechamento',details],['Resumo',summary]];
 for(let s=0;s<sheets.length;s++){const [name,rows]=sheets[s],n=s+2;zip.file('xl/worksheets/sheet'+n+'.xml','<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="11" width="24" customWidth="1"/></cols><sheetData>'+rows.map((r,i)=>'<row r="'+(i+1)+'">'+r.map((v,c)=>'<c r="'+col(c)+(i+1)+'" s="'+(i===0?1:typeof v==='number'&&((s===0&&c>=5&&c<=7)||(s===1&&c>=3&&c<=5))?2:0)+'"'+(typeof v==='number'?'':' t="inlineStr"')+'>'+(typeof v==='number'?'<v>'+v+'</v>':'<is><t xml:space="preserve">'+esc(v)+'</t></is>')+'</c>').join('')+'</row>').join('')+'</sheetData><autoFilter ref="A1:'+col(rows[0].length-1)+rows.length+'"/></worksheet>');
 zip.file('[Content_Types].xml',(await zip.file('[Content_Types].xml').async('string')).replace('</Types>','<Override PartName="/xl/worksheets/sheet'+n+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'));
 zip.file('xl/_rels/workbook.xml.rels',(await zip.file('xl/_rels/workbook.xml.rels').async('string')).replace('</Relationships>','<Relationship Id="closure'+n+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet'+n+'.xml"/></Relationships>'));
 zip.file('xl/workbook.xml',(await zip.file('xl/workbook.xml').async('string')).replace('</sheets>','<sheet name="'+name+'" sheetId="'+n+'" r:id="closure'+n+'"/></sheets>'));}
 return zip.generateAsync({type:'uint8array',compression:'DEFLATE'});
}
root.NFClosing={inspect,report,workbook};
})(typeof window==='undefined'?globalThis:window);
