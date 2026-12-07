/* Image readings can be associated only when all independent checks agree. */
(function(root){
const norm=s=>String(s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/\s+/g,' ').trim();
function lines(words){
 const out=[];
 for(const w of [...words].sort((a,b)=>a.y-b.y||a.x-b.x)){
  let row=out.find(r=>Math.abs(r.y-w.y)<=Math.max(3,Math.min(r.h,w.height)*.4));
  if(!row){row={y:w.y,h:w.height,words:[]};out.push(row)}row.words.push(w);
 }
 return out.sort((a,b)=>a.y-b.y).map(r=>({...r,words:r.words.sort((a,b)=>a.x-b.x),text:r.words.sort((a,b)=>a.x-b.x).map(w=>w.text).join(' ')}));
}
function numberRegions(result){
 const rows=lines(result.words),regions=[];
 for(const row of rows){
  const t=norm(row.text),match=/NUMERO DA NFS[ .-]*E/.exec(t);
  if(!match)continue;
  // Locate this label's words rather than reading dates in neighbouring columns.
  const start=row.words.findIndex(w=>norm(w.text)==='NUMERO');
  if(start<0)continue;const first=row.words[start];
  regions.push({x:Math.max(0,first.x-4),y:row.y+row.h+2,width:Math.min(result.width-first.x,200),height:Math.max(32,row.h*2.2)});
 }
 return regions;
}
function verificationRegions(result){
 const regions=[];
 for(const row of lines(result.words)){
  const text=norm(row.text);
  if(/NFS[ .-]*E [\/1IF|] CHAVE NFS[ .-]*E/.test(text)){
   const anchor=row.words.find(w=>/NFS[ .-]*E/.test(norm(w.text)));
   if(anchor)regions.push({role:'number',x:Math.max(0,anchor.x-50),y:Math.max(0,row.y-5),width:Math.min(900,result.width-anchor.x+50),height:Math.max(65,row.h*4.5)});
  }
  if(/VALOR DA OPERAC(?:AO [\/1IF|]| 0[1I]) SERVICO/.test(text)){
   const operation=row.words.findIndex(w=>/^OPERAC(?:AO)?$/.test(norm(w.text))),label=row.words.slice(0,operation).reverse().find(w=>norm(w.text)==='VALOR');
   if(label)regions.push({role:'amount',x:Math.max(0,label.x-4),y:Math.max(0,row.y-4),width:Math.min(380,result.width-label.x+4),height:row.h*3.6});
  }
 }
 return regions;
}
function checks(result,layout){
 const numbers=[],amounts=[];
 for(const reading of result.verifications||[]){
  if(reading.role==='number'){for(const m of reading.text.matchAll(/(?:^|\s)(\d+)\s*\/\s*([\d\s]+)/g))if(m[2].replace(/\s/g,'').length===50)numbers.push(m[1])}
  if(reading.role==='amount'){for(const m of reading.text.matchAll(/R\$\s*((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})(?!\d)/g))amounts.push(Math.round(Number(m[1].replace(/\./g,'').replace(',','.'))*100))}
 }
 const numberValues=[...new Set(numbers)],amountValues=[...new Set(amounts)];
 return {numberVerified:layout.numbers.length===1&&numberValues.length===1&&numberValues[0]===layout.numbers[0],amountVerified:layout.amounts.length===1&&amountValues.length===1&&amountValues[0]===layout.amounts[0],numberValues,amountValues};
}
function canAutoAssociate(source,detected,NF){
 const images=(source.ocrPages||[]).filter(p=>!source.page||p.page===source.page),failures=(source.ocrFailures||[]).filter(p=>!source.page||p.page===source.page);
 return images.length===1&&!failures.length&&NF.cnpjValid(detected.cnpj)&&!!detected.taker&&!!detected.extraction&&!!detected.recordId&&detected.candidates.length===1&&!!detected.number&&Number.isSafeInteger(detected.amount)&&detected.amount>=0&&!detected.issues.length&&images[0].checks?.numberVerified===true&&images[0].checks?.amountVerified===true;
}
function interpret(result,page=1){
 const rows=lines(result.words),text=rows.map(r=>r.text).join('\n');
 const out={page,cnpjs:[],takers:[],numbers:[],amounts:[]};
 const n=rows.map(r=>norm(r.text));
 // Only this known DANFSe form has spatial OCR extraction. Other forms remain
 // visible as raw OCR text and must be filled in by the operator.
 if(!n.some(s=>/DANFSE [V"]?2\.[0O]/.test(s)))return {text,layout:out};
 const provider=n.findIndex(s=>/PRESTADOR [\/1IF|] FORNECEDOR/.test(s));
 const taker=n.findIndex(s=>/TOMADOR [\/1IF|] ADQUIRENTE/.test(s));
 if(provider>=0&&taker>provider){
  const part=n.slice(provider,taker).join(' ');
  out.cnpjs=(part.match(/\b\d{2}[. ]\d{3}\.\d{3}\/\d{4}-\d{2}\b/g)||[]).map(s=>s.replace(/\D/g,''));
  const stop=n.findIndex((s,i)=>i>taker&&/SERVICO PRESTADO|DESTINATARIO/.test(s));
  if(stop>taker)out.takers.push(...NF.invoiceTakers(n.slice(taker,stop).join(' ')));
 }
 for(let i=0;i<rows.length;i++){
  const row=rows[i];
  if(/VALOR DA OPERAC(?:AO [\/1IF|]| 0[1I]) SERVICO/.test(n[i])){
   const operation=row.words.findIndex(w=>/^OPERAC(?:AO)?$/.test(norm(w.text)));
   const label=row.words.slice(0,operation).reverse().find(w=>norm(w.text)==='VALOR');
   if(label){const nearby=result.words.filter(w=>w.x>=label.x-5&&w.x<label.x+240&&w.y>row.y+row.h*.8&&w.y<row.y+row.h*2.8).sort((a,b)=>a.x-b.x).map(w=>w.text).join(' ');const m=/^(?:R\$\s*)?((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})$/.exec(nearby.trim());if(m)out.amounts.push(Math.round(Number(m[1].replace(/\./g,'').replace(',','.'))*100))}
  }
  if(/NFS[ .-]*E [\/1IF|] CHAVE NFS[ .-]*E/.test(n[i])){
   const anchor=row.words.find(w=>/NFS[ .-]*E/.test(norm(w.text)));
   if(anchor){const below=result.words.filter(w=>w.x>=anchor.x-50&&w.y>row.y+row.h*.8&&w.y<row.y+row.h*2.8).sort((a,b)=>a.x-b.x).map(w=>w.text).join(' ');const m=/^(\d+)\s*\/\s*([\d\s]+)$/.exec(below.trim());if(m&&m[2].replace(/\s/g,'').length===50)out.numbers.push(m[1])}
  }
 }
 // A second OCR pass reads only the area immediately below the NFS-e number
 // label. Never infer this number from filenames, totals or the access key.
 for(const crop of result.numberReadings||[]){const t=crop.text.trim();if(/^\d+$/.test(t))out.numbers.push(t)}
 for(const k of ['cnpjs','takers','numbers','amounts'])out[k]=[...new Set(out[k])];
 return {text,layout:out};
}
const api={lines,numberRegions,verificationRegions,checks,canAutoAssociate,interpret};root.NFOcr=api;if(typeof module!=='undefined')module.exports=api;
})(globalThis);
