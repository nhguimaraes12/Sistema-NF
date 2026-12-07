(function(root){
'use strict';
function money(v){
 if(typeof v==='number'){if(!Number.isFinite(v))throw Error('Valor inválido');return Math.round(v*100)}
 let s=String(v??'').trim().replace(/R\$\s*/g,'').replace(/\s/g,'');
 if(!s) return null;
 if(!/^-?(\d{1,3}(\.\d{3})+|\d+)(,\d{1,2})?$/.test(s))throw Error('Use valores como 1.800,00');
 return Math.round(Number(s.replace(/\./g,'').replace(',','.'))*100);
}
const digits=v=>String(v??'').replace(/\D/g,'');
function cnpjValid(v){let s=digits(v);if(s.length!==14||/^(\d)\1+$/.test(s))return false;function dv(t){let w=t.length-7,sum=0;for(let x of t){sum+=Number(x)*w--;if(w<2)w=9}let r=sum%11;return r<2?0:11-r}return dv(s.slice(0,12))===+s[12]&&dv(s.slice(0,13))===+s[13]}
function complete(r){return ['apuracao','pix'].every(k=>r[k]==null||Number.isSafeInteger(r[k]))&&['apuracao','pix'].some(k=>Number.isSafeInteger(r[k]))&&(r.taker!=='PIO XII'||['bonus','extra'].every(k=>r[k]==null||Number.isSafeInteger(r[k])))}
function total(r){const keys=['apuracao','pix',...(r.taker==='PIO XII'?['bonus','extra']:[])];if(!keys.some(k=>Number.isSafeInteger(r[k])))return null;return keys.reduce((sum,k)=>sum+(r[k]??0),0)}
const key=r=>[digits(r.cnpj),String(r.extraction).trim(),r.taker].join('|');
function addApuracao(current,amount){
 if(!Number.isSafeInteger(amount)||amount<0)throw Error('Informe a apuração deste PDF, positiva ou zero');
 if(current!=null&&(!Number.isSafeInteger(current)||current<0))throw Error('Apuração atual inválida');
 const sum=(current??0)+amount;if(!Number.isSafeInteger(sum))throw Error('Soma de apuração excede o limite');return sum;
}
function compareApuracao(d,records=[]){
 const valid=cnpjValid(d.cnpj)&&/^\d+$/.test(String(d.extraction))&&['PIO XII','KEV'].includes(d.taker);
 const matches=valid?records.filter(r=>key(r)===key(d)):[];
 const existing=matches.length===1?matches[0]:null;
 const readable=Number.isSafeInteger(d.amount)&&d.amount>=0;
 const conflict=!!existing&&readable&&Number.isSafeInteger(existing.apuracao)&&existing.apuracao!==d.amount;
 return {existing,matches,conflict,status:matches.length>1?'ambiguous':!readable?'unreadable':!existing?'new':existing.apuracao==null?'empty':conflict?'conflict':'same'};
}
function validate(r,records=[],ignore=''){
 if(r.drawDate!==undefined){const date=new Date(r.drawDate+'T00:00:00Z');if(typeof r.drawDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(r.drawDate)||+r.drawDate.slice(0,4)<1||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==r.drawDate)throw Error('Data do sorteio inválida')}
 if(!r.company.trim())throw Error('Informe a empresa');
 if(!cnpjValid(r.cnpj))throw Error('CNPJ inválido: confira os 14 dígitos');
 if(!/^\d+$/.test(r.extraction))throw Error('Informe o número da extração');
 if(!['PIO XII','KEV'].includes(r.taker))throw Error('Selecione o tomador');
 for(let k of ['apuracao','bonus','extra','pix'])if(r[k]!==null&&(!Number.isSafeInteger(r[k])||r[k]<0))throw Error('Valores precisam ser positivos ou zero');
 if(records.some(x=>x.id!==ignore&&key(x)===key(r)))throw Error('Empresa, extração e tomador já cadastrados. Edite o registro existente.');
}
function transfer(records,fromId,toId,amount,reason,field='pix'){
 if(!['pix','apuracao'].includes(field))throw Error('Campo de transferência inválido');
 const label=field==='pix'?'HIPER PIX':'de apuração';
 const from=records.find(r=>r.id===fromId),to=records.find(r=>r.id===toId);
 if(!from||!to||from===to)throw Error('Escolha origem e destino diferentes');
 if(from.taker!==to.taker||from.extraction!==to.extraction)throw Error('Transferência exige mesmo tomador e extração');
 if(!reason.trim())throw Error('Informe o motivo');
 const destination=to[field]??0;
 if(!Number.isSafeInteger(amount)||amount<=0||from[field]==null||amount>from[field])throw Error('Valor inválido ou saldo '+label+' insuficiente');
 if(!Number.isSafeInteger(from[field])||from[field]<0||!Number.isSafeInteger(destination)||destination<0||!Number.isSafeInteger(destination+amount))throw Error('Saldo '+label+' inválido ou fora do limite');
 from[field]-=amount;to[field]=destination+amount;from.reviewed=false;to.reviewed=false;
}
function transferCompany(records,fromId,toId,reason,field='pix'){
 if(!['pix','apuracao'].includes(field))throw Error('Campo de transferência inválido');
 const from=records.find(r=>r.id===fromId),to=records.find(r=>r.id===toId);
 if(!from||!to||from.cnpj===to.cnpj)throw Error('Escolha empresas de origem e destino diferentes');
 if(from.extraction!==to.extraction)throw Error('Transferência exige a mesma extração');
 if(!reason.trim())throw Error('Informe o motivo');
 const changes=[];
 for(const taker of ['PIO XII','KEV']){
  const sources=records.filter(r=>r.cnpj===from.cnpj&&r.extraction===from.extraction&&r.taker===taker);
  const destinations=records.filter(r=>r.cnpj===to.cnpj&&r.extraction===to.extraction&&r.taker===taker);
  if(sources.length>1||destinations.length>1)throw Error('Mais de um cadastro para '+taker+' nesta extração');
  const source=sources[0];
  if(!source||source[field]==null||source[field]===0)continue;
  const destination=destinations[0];
  if(!destination)throw Error('Inclua a empresa de destino no sorteio para '+taker+' antes de transferir');
  const copies=[{...source},{...destination}];
  transfer(copies,source.id,destination.id,source[field],reason,field);
  changes.push({source,destination,copies,taker,amount:source[field]});
 }
 if(!changes.length)throw Error('A empresa de origem não tem saldo para transferir');
 for(const {source,destination,copies} of changes){
  source[field]=copies[0][field];destination[field]=copies[1][field];
  source.reviewed=false;destination.reviewed=false;
 }
 return changes.map(({source,destination,taker,amount})=>({from:source.id,to:destination.id,taker,amount}));
}
function invoiceExempt(r){return digits(r.cnpj)===ribCapCnpj}
function check(r,invoices){
 if(invoiceExempt(r))return 'Dispensada de NF';
 const inv=invoices.filter(x=>x.recordId===r.id),expected=total(r);
 if(inv.some(x=>x.requiresIssuerReview))return 'Revisar CNPJ da NF';
 if(inv.some(x=>x.cnpj&&digits(x.cnpj)!==digits(r.cnpj)))return 'Revisar CNPJ da NF';
 if(inv.some(x=>(x.taker&&x.taker!==r.taker)||(x.extraction&&String(x.extraction)!==String(r.extraction))))return 'Revisar associação da NF';
 if(!complete(r))return r.reviewed?'':'Revisar cadastro';
 if(!inv.length)return expected===0?'Sem valor a emitir':'Sem NF';
 if(inv.length>1)return 'Mais de uma NF';
 if(!/^\d+$/.test(inv[0].number||''))return 'Revisar número da NF';
 if(r.expectedNumber&&inv[0].number!==r.expectedNumber)return 'Número divergente';
 return inv[0].amount===expected?'Conferida':'Valor divergente';
}

function csv(text){let rows=[],row=[],v='',q=false;const delim=(text.split(/\r?\n/)[0].match(/;/g)||[]).length>=(text.split(/\r?\n/)[0].match(/,/g)||[]).length?';':',';for(let i=0;i<text.length;i++){let c=text[i];if(c==='"'){if(q&&text[i+1]==='"'){v+='"';i++}else q=!q}else if(c===delim&&!q){row.push(v);v=''}else if((c==='\n'||c==='\r')&&!q){if(c==='\r'&&text[i+1]==='\n')i++;row.push(v);if(row.some(x=>x.trim()))rows.push(row);row=[];v=''}else v+=c}if(q)throw Error('CSV com aspas não fechadas');row.push(v);if(row.some(x=>x.trim()))rows.push(row);return rows}
function suggest(text){
 const s=text.normalize('NFD').replace(/[\u0300-\u036f]/g,'');
 const get=re=>(s.match(re)||[])[1]||'';
 return {company:get(/(?:razao social|empresa|prestador)\s*[:\-]\s*([^\n]+)/i).trim(),cnpj:get(/(\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})/),extraction:get(/extra[cç][aã]o\s*[:#nº.\s-]*?(\d{2,})/i),taker:/PIO\s*XII/i.test(s)?'PIO XII':/\bKEV\b/i.test(s)?'KEV':'',amount:get(/(?:valor (?:total (?:da )?)?(?:da nota|dos servi[cç]os)|total (?:da )?apura[cç][aã]o|valor da apura[cç][aã]o)\s*[:R$\s]*([\d.]+,\d{2})/i),number:get(/(?:numero da (?:nota|nfs-e)|n[uú]mero\s*(?:da\s*)?nfs-e|nf(?:s-e)?\s*n[ºo°.]*)\s*[:\s]*(\d+)/i)};
}
function detectApuracao(text,filename='',known=[]){
 text=String(text).normalize('NFKC');
 const normalize=s=>String(s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
 const lines=String(text).split(/\r?\n/).map(x=>x.trim()).filter(Boolean), issues=[];
 // Layout informado pelo operador: nome imediatamente antes de CPF/CNPJ.
 const providerPairs=[];
 for(let i=0;i<lines.length;i++){
  const label=lines[i].match(/CPF\s*\/\s*CNPJ\s*:?\s*/i);if(!label)continue;
  const tail=lines[i].slice(label.index+label[0].length).trim()||lines[i+1]||'';
  const id=tail.match(/^([\d.\/-]+)(?=\s|$)/);if(!id||!digits(id[1]))continue;
  let name=lines[i].slice(0,label.index).trim()||lines[i-1]||'';
  name=name.replace(/^(?:nome|empresa|prestador(?: de servi[cç]os)?|raz[aã]o social)\s*[:\-]\s*/i,'').trim();
  if(!name||/\b(?:PIO\s*XII|KEV|tomador|destinat[aá]rio|emitir\s+nf)\b/i.test(name)||/^(?:CNPJ|CPF|extra[cç][aã]o|data)\b/i.test(name))continue;
  const pair={company:name,cnpj:digits(id[1])};if(!providerPairs.some(x=>x.company===pair.company&&x.cnpj===pair.cnpj))providerPairs.push(pair);
 }
 const namedLocations=providerPairs.filter(x=>/\S\s*\/\s*\S/.test(x.company));
 const pairCandidates=namedLocations.length?namedLocations:providerPairs;
 const provider=pairCandidates.length===1?pairCandidates[0]:null;
 // O valor da emissão tem prioridade sobre totais de outras seções do PDF.
 const emissionValues=[],emissionLines=[];
 for(let i=0;i<lines.length;i++){
  const label=normalize(lines[i]).match(/valor\s+da\s+emissao\s+da\s+nota\s+fiscal\s*[:=\-]?\s*/);if(!label)continue;
  const tail=lines[i].slice(label.index+label[0].length).trim()||lines[i+1]||'';
  const found=tail.match(/^(?:R\$\s*)?(-?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})(?!\d)/);
  emissionLines.push(i);if(found)emissionValues.push(found[1]);
 }
 const dateHeaders=[];for(let i=0;i<lines.length;i++){const m=lines[i].match(/^(\d+)\s*[-–—]\s*([0-3]?\d)\s*\/\s*(\d{2})\s*\/?\s*(\d{4})\b/);if(m&&+m[2]>=1&&+m[2]<=31&&+m[3]>=1&&+m[3]<=12)dateHeaders.push({index:i,extraction:m[1]})}
 const nearbyHeaders=emissionLines.map(i=>dateHeaders.filter(h=>h.index<i).at(-1)).filter(Boolean);
 function labelled(labels){const re=new RegExp('^(?:'+labels+')\\s*(?:[:=\\-]\\s*|\\s+|$)','i');let out=[];for(let i=0;i<lines.length;i++){const n=normalize(lines[i]),m=n.match(re);if(!m)continue;let v=lines[i].slice(m[0].length).trim();if(!v)v=lines[i+1]||'';v=v.split(/\s+(?:CNPJ|CPF|Extração|Extracao|Tomador|Região|Regiao)\s*[:=]/i)[0].trim();if(v)out.push(v)}return [...new Set(out)]}
 const providers=labelled('razao social(?: do prestador)?|nome empresarial|empresa(?: prestadora)?|prestador(?: de servi[cç]os)?');
 let company=provider?.company||(providers.length===1?providers[0]:'');
 if(!provider&&(providers.length>1||pairCandidates.length>1))issues.push('Mais de uma empresa identificada no PDF');
 const allCnpjs=[...new Set((String(text).match(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g)||[]).map(digits).filter(cnpjValid))];
 const explicit=labelled('cnpj (?:do )?prestador|cnpj (?:da )?empresa').map(digits).filter(cnpjValid);
 let cnpj=provider?.cnpj||(explicit.length===1?explicit[0]:allCnpjs.length===1?allCnpjs[0]:'');
 if(!cnpj&&company){const index=lines.findIndex(l=>l.includes(company));const nearby=lines.slice(Math.max(0,index),index+3).join(' ');const found=[...new Set((nearby.match(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g)||[]).map(digits).filter(cnpjValid))];if(found.length===1)cnpj=found[0]}
 const registered=known.filter(r=>r.cnpj===cnpj);if(!company&&providers.length===0&&registered.length)company=registered[0].company;
 if(company&&/^(?:pio\s*xii|kev)$/i.test(company))company='';
 const extractionMatches=[...normalize(text).matchAll(/\bextra(?:c|ç)(?:a|ã)o\s*(?:n[ºo°.]*)?\s*[:#=\-]?\s*(\d+)\b/g)].map(m=>m[1]);
 const fileExtra=normalize(filename).match(/extra(?:c|ç)(?:a|ã)o[\s_.-]*(\d+)/)?.[1];
 const headerExtractions=(nearbyHeaders.length?nearbyHeaders:dateHeaders).map(h=>h.extraction);
 const extractions=[...new Set(headerExtractions.length?headerExtractions:extractionMatches.length?extractionMatches:fileExtra?[fileExtra]:[])];const extraction=extractions.length===1?extractions[0]:'';
 const takerLines=labelled('tomador(?: de servi[cç]os)?|destinatario');
 const takerSource=takerLines.length?takerLines.join(' '):text+' '+filename;
 const takers=[];if(/\bPIO\s*XII\b/i.test(takerSource))takers.push('PIO XII');if(/\bKEV\b/i.test(takerSource))takers.push('KEV');const taker=takers.length===1?takers[0]:'';
 const amountLabels='total (?:da )?apuracao|valor (?:total (?:da )?)?apuracao|apuracao(?: total)?|valor (?:liquido )?a receber|liquido a receber|total (?:de )?comiss(?:ao|oes)|comiss(?:ao|oes) total|valor liquido';
 let amounts=[...emissionValues];if(!emissionLines.length){for(const raw of labelled(amountLabels)){let m=raw.match(/(?:R\$\s*)?(-?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})(?!\d)/);if(m)amounts.push(m[1])}
 if(!amounts.length){for(const raw of labelled('total geral|total')){let m=raw.match(/(?:R\$\s*)?(-?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})(?!\d)/);if(m)amounts.push(m[1])}}}
 const cents=[...new Set(amounts.map(money))];const amount=cents.length===1&&cents[0]>=0?cents[0]:null;
 if(!company)issues.push('Empresa não identificada com segurança');if(!cnpj||!cnpjValid(cnpj))issues.push(cnpj?(cnpj.length!==14?'CNPJ do prestador sem 14 dígitos: confira o documento':'CNPJ do prestador com dígitos verificadores inválidos: confira o documento'):allCnpjs.length>1?'Há vários CNPJs: prestador não identificado':'CNPJ do prestador ausente ou inválido');if(!extraction)issues.push(extractions.length>1?'Há várias extrações':'Extração não identificada');if(!taker)issues.push(takers.length>1?'PIO XII e KEV aparecem sem tomador único':'Tomador não identificado');if(amount===null)issues.push(cents.length>1?'Há valores de apuração diferentes':'Valor da apuração não identificado');
 const result={company,cnpj,extraction,taker,amount,issues};
 if(ribCapSource({company,filename,text})){
  result.companyOriginal=company;result.cnpjOriginal=cnpj;result.company='RIB CAP';result.cnpj=ribCapCnpj;result.issuerOverride=true;
  result.issues=issues.filter(x=>!/^CNPJ do prestador|^CNPJ.*ausente ou inválido|^Há vários CNPJs: prestador não identificado|^Empresa não identificada com segurança/.test(x));
 }
 return result;
}
function invoiceTakers(text){
 const found=new Set(),block=String(text||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
 const ids={'49150352000112':'PIO XII','93202448000179':'KEV'};
 for(const cnpj of block.match(/\b\d{2}[. ]?\d{3}[. ]?\d{3}\/?\d{4}-?\d{2}\b/g)||[]){
  const taker=ids[digits(cnpj)];
  if(taker)found.add(taker);
 }
 if(/\bPIO\s*XII\b/.test(block))found.add('PIO XII');
 if(/\bKEV\b/.test(block))found.add('KEV');
 return [...found];
}
function invoiceLayout(items=[]){
 const norm=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/\s+/g,' ').trim(),compact=v=>norm(v).replace(/\s/g,'');
 const result={layout:'Leitura por posição',cnpjs:[],takers:[],numbers:[],amounts:[],pages:[]};
 for(const page of new Set(items.map(x=>x.page))){
 const raw=items.filter(x=>x.page===page&&String(x.str).trim()).sort((a,b)=>b.y-a.y||a.x-b.x),bands=[];
 for(const cell of raw){let band=bands.find(b=>Math.abs(b.y-cell.y)<1.5);if(!band){band={y:cell.y,cells:[]};bands.push(band)}band.cells.push(cell)}
 const cells=[];for(const band of bands){let last;for(const c of band.cells.sort((a,b)=>a.x-b.x)){const gap=last?c.x-(last.x+(last.w||0)):Infinity;if(last&&gap>=-1&&gap<=Math.max(3,(c.h||6)*.45)){last.str+=' '+c.str;last.w=c.x+(c.w||0)-last.x}else{last={...c};cells.push(last)}}}
 const danf=cells.some(x=>/^DANF(?:E)?SEV?2\.0/.test(compact(x.str))),municipal=cells.some(x=>/NOTAFISCALELETRONICADESERVICOS|NOTAFISCALDESERVICOSELETRONICA/.test(compact(x.str)));
 let providers=cells.filter(x=>/^(?:PRESTADOR\/FORNECEDOR|DADOSDOPRESTADOR(?:DESERVICOS?)?|PRESTADORDESERVICOS)$/.test(compact(x.str))),takers=cells.filter(x=>/^(?:TOMADOR\/ADQUIRENTE(?:DAOPERACAO)?|TOMADORDOSERVICO|DADOSDOTOMADOR(?:DESERVICOS?)?|TOMADORDOSSERVICOS)$/.test(compact(x.str)));
 const primaryProviders=providers.filter(x=>/^(?:PRESTADOR\/FORNECEDOR|DADOSDOPRESTADOR(?:DESERVICOS?)?)$/.test(compact(x.str)));if(primaryProviders.length)providers=primaryProviders;
 const pageResult={page,cnpjs:[],takers:[],numbers:[],amounts:[]};
 const within=(top,low)=>cells.filter(x=>x.y<top&&x.y>low).map(x=>x.str).join(' ');
 if(takers.length===1&&(providers.length===1||municipal)){
 const taker=takers[0],top=providers.length===1?providers[0].y+2:Math.max(...cells.map(x=>x.y))+1;
 if(top>taker.y){pageResult.cnpjs.push(...(within(top,taker.y).match(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g)||[]).map(digits));
 const stops=cells.filter(x=>/^(?:DESTINATARIO|ODESTINATARIO|SERVICO|INTERMEDI|DADOSDOINTERMEDIARIO|LOCALDEPRESTACAO|DISCRIMINACAO|DESCRICAO|TRIBUTACAO|DADOSDOSSERVICOS|DADOSDOSERVICO|DISCRIMINACAODOSSERVICOS)/.test(compact(x.str))&&x.y<taker.y);
 if(stops.length)pageResult.takers.push(...invoiceTakers(within(taker.y+2,Math.max(...stops.map(x=>x.y)))));}}
 function below(label,pattern){const options=cells.filter(x=>x.y<label.y-1&&label.y-x.y<=Math.max(16,(label.h||6)*2.6)&&x.x>=label.x-5&&x.x<=label.x+(label.w||0)+8&&pattern.test(x.str.trim()));if(!options.length)return [];const y=Math.max(...options.map(x=>x.y));return options.filter(x=>Math.abs(x.y-y)<1).map(x=>x.str.trim());}
 if(danf){for(const label of cells.filter(x=>compact(x.str)==='NUMERODANFS-E'))pageResult.numbers.push(...below(label,/^\d+$/));for(const label of cells.filter(x=>compact(x.str)==='VALORDAOPERACAO/SERVICO'))pageResult.amounts.push(...below(label,/^(?:R\$\s*)?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}$/).map(money));}
 if(!danf&&providers.length===1&&takers.length===1){for(const label of raw.filter(x=>compact(x.str)==='VALORBRUTODANOTA')){const values=raw.filter(x=>Math.abs(x.y-label.y)<1.5&&x.x>=label.x+(label.w||0)&&x.x-label.x-(label.w||0)<=100&&/^R\$\s*[\d.]+,\d{2}$/.test(x.str.trim()));pageResult.amounts.push(...values.map(x=>money(x.str)))}for(const label of cells.filter(x=>compact(x.str)==='VL.TOTALDOSSERVICOS'))pageResult.amounts.push(...below(label,/^(?:R\$\s*)?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}$/).map(money));for(const label of cells.filter(x=>/^(?:NUMERO|NUMERODANOTAFISCAL)$/.test(compact(x.str))))pageResult.numbers.push(...below(label,/^\d+$/));}
 for(const k of ['cnpjs','takers','numbers','amounts']){pageResult[k]=[...new Set(pageResult[k])];result[k].push(...pageResult[k])}result.pages.push(pageResult);
 }
 for(const k of ['cnpjs','takers','numbers','amounts'])result[k]=[...new Set(result[k])];return result;
}
function detectInvoice(text,records=[],invoices=[],layout={}){
 const norm=String(text||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
 const unique=a=>[...new Set(a)];
 const section=role=>{const start=new RegExp('(?:^|\\n)\\s*'+role+'(?:\\s+DE\\s+SERVICOS)?\\s*[:\\-]?','m').exec(norm);if(!start)return '';const tail=norm.slice(start.index+start[0].length);const end=/\n\s*(?:PRESTADOR|TOMADOR|INTERMEDIARIO|DISCRIMINACAO|DESCRICAO|VALOR(?:ES)?\s|DADOS\s+(?:DO|DA)|RETENCOES|TRIBUTOS)\b/.exec(tail);return end?tail.slice(0,end.index):tail;};
 const explicit=[...norm.matchAll(/CNPJ\s+(?:DO\s+)?PRESTADOR\s*:?\s*([\d.\/\-]+)/g)].map(m=>digits(m[1]));
 const ids=unique([...explicit,...(section('PRESTADOR').match(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g)||[]).map(digits)]);
 ids.push(...(layout.cnpjs||[]));const providerIds=unique(ids);const cnpj=providerIds.length===1&&cnpjValid(providerIds[0])?providerIds[0]:'';
 const takerText=section('TOMADOR').split(/\n\s*(?:DESTINATARIO|SERVICO PRESTADO)\b/,1)[0];
 const uniqueTakers=unique([...invoiceTakers(takerText),...(layout.takers||[])]),taker=uniqueTakers.length===1?uniqueTakers[0]:'';
 const numbers=unique([...norm.matchAll(/(?:NUMERO\s+(?:DA\s+)?(?:NOTA(?:\s+FISCAL)?|NFS[ -]?E)|NFS[ -]?E\s*(?:N[Oº°.]*))\s*[:#]?\s*(\d+)/g)].map(m=>m[1]));
 const values=unique([...norm.matchAll(/(?:VALOR\s+(?:TOTAL\s+)?(?:DOS?\s+)?SERVICOS|TOTAL\s+(?:DOS?\s+)?SERVICOS|VALOR\s+(?:TOTAL\s+)?DA\s+NOTA)\s*[:=]?\s*(?:R\$\s*)?((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})(?!\d)/g)].map(m=>money(m[1])));
 const extractions=unique([...norm.matchAll(/EXTRACAO\s*[:#= -]?\s*(\d+)/g)].map(m=>m[1]));
 const allNumbers=unique([...numbers,...(layout.numbers||[])]),allValues=unique([...values,...(layout.amounts||[])]);extractions.push(...[...norm.matchAll(/\bED\.\s*(\d+)\b/g)].map(m=>m[1]));extractions.push(...[...norm.matchAll(/\bEDICAO\s+(?:(?:NUMERO|N[Oº°.]*)\s*)?(\d+)\b(?!\s*\/)/g)].map(m=>m[1]));const allExtractions=unique(extractions);
 const number=allNumbers.length===1?allNumbers[0]:'',amount=allValues.length===1?allValues[0]:null,extraction=allExtractions.length===1?allExtractions[0]:'';
 const issues=[];if(!norm.trim())issues.push('PDF sem texto: precisa de OCR ou revisão manual');if(!cnpj)issues.push('CNPJ do prestador não identificado de forma única');if(!taker)issues.push('Tomador PIO XII ou KEV não identificado de forma única');if(!number)issues.push('Número da NFS-e não identificado de forma única');if(amount===null)issues.push('Valor dos serviços não identificado de forma única');if(allExtractions.length>1)issues.push('Mais de uma extração no documento');
 const candidates=cnpj&&taker?records.filter(r=>digits(r.cnpj)===cnpj&&r.taker===taker&&(!extraction||r.extraction===extraction)):[];
 const record=candidates.length===1?candidates[0]:null;if(!record)issues.push(candidates.length?'Mais de um cadastro possível: confira a extração':'Nenhum cadastro correspondente');
 if(number&&cnpj&&invoices.some(x=>x.number===number&&digits(records.find(r=>r.id===x.recordId)?.cnpj)===cnpj))issues.push('Número de NF já registrado para este prestador');
 return {cnpj,taker,extraction,number,amount,recordId:record?.id||'',candidates:candidates.map(r=>r.id),issues};
}
const ribCapNames=['MATÃO 6/Thiago','Avcc','Escritório','Escritório Colaboradores'],ribCapCnpj='18262354000170';
const regionName=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/^nome\s*:\s*/,'').replace(/\s*\/\s*/g,'/').replace(/\s+/g,' ').trim().replace(/^matao\s*0*6\//,'matao 6/');
function ribCapCompany(company){return regionName(company)==='rib cap'||ribCapNames.some(x=>regionName(x)===regionName(company))}
function ribCapLabel(src){
 if(!src)return '';
 const name=src.company||src.detected?.company||src.suggest?.company||(String(src.text||'').match(/^\s*Nome\s*:\s*([^\n]+)/im)||[])[1]||'';
 if(ribCapCompany(name))return name;
 const m=String(src.filename||'').match(/(?:^|_)(0048_MATAO6Thiago|0054_Avcc|0019_Escritorio|0022_EscritorioColaboradores)_(?:CAPITALIZADORA|INSTITUICAO)\.pdf$/i);
 return m?({'0048_matao6thiago':ribCapNames[0],'0054_avcc':ribCapNames[1],'0019_escritorio':ribCapNames[2],'0022_escritoriocolaboradores':ribCapNames[3]}[m[1].toLowerCase()]):'';
}
function ribCapSource(src){return !!ribCapLabel(src)}
function applyRibCap(state,detail={}){
 const closed=e=>(state.editionLocks||[]).some(x=>x.extraction===e);
 const recordIds=new Set((state.imports||[]).filter(x=>x.kind==='apuracao'&&ribCapSource(x)).map(x=>x.recordId));
 if(ribCapSource(detail.source)&&detail.after?.id)recordIds.add(detail.after.id);
 let records=0,pending=0,rules=0,corrections=0,merged=0,invoices=0;
 const before=new Map((state.records||[]).map(r=>[r.id,JSON.parse(JSON.stringify(r))])),selected=new Set();
 for(const r of state.records||[])if(!closed(r.extraction)&&(ribCapCompany(r.company)||recordIds.has(r.id))){
  selected.add(r.id);
  if(r.cnpj!==ribCapCnpj||r.company!=='RIB CAP'||r.region!=='RIB CAP'){
   const original={...before.get(r.id)};delete original.ribCapOriginalRecords;
   r.ribCapOriginalRecords??=[];r.ribCapOriginalRecords.push(original);
   r.sourceCompanies=[...new Set([...(r.sourceCompanies||[]),r.company])];
   r.cnpj=ribCapCnpj;r.company='RIB CAP';r.region='RIB CAP';r.reviewed=false;records++;
  }
  const labels=(state.imports||[]).filter(x=>x.recordId===r.id&&x.kind==='apuracao').map(ribCapLabel).filter(Boolean);
  if(labels.some(x=>!(r.sourceCompanies||[]).includes(x))){r.sourceCompanies=[...new Set([...(r.sourceCompanies||[]),...labels])];corrections++}
 }
 const groups=new Map();for(const r of state.records||[]){const k=key(r);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(r)}
 const remap=new Map();
 for(const group of groups.values())if(group.length>1&&group.some(r=>selected.has(r.id))){
  const keep=group.find(r=>before.get(r.id)?.cnpj===ribCapCnpj)||group[0];
  for(const k of ['apuracao','pix','bonus','extra']){const filled=group.map(r=>r[k]).filter(x=>x!==null);const sum=filled.reduce((a,b)=>addApuracao(a,b),0);keep[k]=filled.length?sum:null}
  const numbers=[...new Set(group.map(r=>r.expectedNumber).filter(Boolean))];keep.expectedNumber=numbers.length===1?numbers[0]:'';
  if(numbers.length>1)keep.expectedNumbersBeforeMerge=numbers;
  keep.sourceCompanies=[...new Set(group.flatMap(r=>[...(r.sourceCompanies||[]),before.get(r.id)?.company]).filter(Boolean))];
  keep.ribCapOriginalRecords=group.flatMap(r=>r.ribCapOriginalRecords?.length?r.ribCapOriginalRecords:[before.get(r.id)]);
  keep.company='RIB CAP';keep.region='RIB CAP';keep.reviewed=false;
  for(const r of group)if(r!==keep){remap.set(r.id,keep.id);merged++}
 }
 state.records=(state.records||[]).filter(r=>!remap.has(r.id));
 for(const x of state.imports||[])if(remap.has(x.recordId))x.recordId=remap.get(x.recordId);
 for(const x of state.invoices||[]){const old=before.get(x.recordId);if(old&&selected.has(old.id)&&old.cnpj!==ribCapCnpj&&!x.requiresIssuerReview){x.requiresIssuerReview=true;x.issuerCnpjBeforeReclassification=old.cnpj;invoices++}if(remap.has(x.recordId))x.recordId=remap.get(x.recordId)}
 for(const p of state.pending||[])if(!closed(p.detected?.extraction||p.suggest?.extraction||p.expectedExtraction)&&ribCapSource(p)&&(p.region!=='RIB CAP'||(p.detected&&(p.detected.cnpj!==ribCapCnpj||p.detected.company!=='RIB CAP')))){
  p.region='RIB CAP';if(p.detected){p.detectedOriginal??=JSON.parse(JSON.stringify(p.detected));p.detected={...p.detected,company:'RIB CAP',cnpj:ribCapCnpj,issuerOverride:true,issues:(p.detected.issues||p.issues||[]).filter(x=>!/^CNPJ do prestador/.test(x))};p.issues=(p.issues||[]).filter(x=>!/^CNPJ do prestador/.test(x))}pending++;
 }
 for(const r of state.providerCorrections||[])if((ribCapCompany(r.sourceCompany)||ribCapCompany(r.company))&&(r.region!=='RIB CAP'||r.cnpj!==ribCapCnpj||r.company!=='RIB CAP')){r.region='RIB CAP';r.cnpj=ribCapCnpj;r.company='RIB CAP';corrections++}
 const aliasName=v=>regionName(v).replace(/[^a-z0-9]/g,'');
 for(const a of state.pixAliases||[])if(ribCapCompany(a.company)||ribCapNames.some(n=>aliasName(n)===aliasName(String(a.key||'').split('|')[0]))){if(a.cnpj!==ribCapCnpj||a.company!=='RIB CAP'||a.region!=='RIB CAP'){a.cnpj=ribCapCnpj;a.company='RIB CAP';a.region='RIB CAP';corrections++}}
 state.regionRules??=[];
 for(const company of ribCapNames){const found=state.regionRules.filter(r=>regionName(r.company)===regionName(company));if(!found.length){state.regionRules.push({company,region:'RIB CAP'});rules++}else for(const rule of found)if(rule.region!=='RIB CAP'){rule.region='RIB CAP';rules++}}
 return {records,pending,rules,corrections,merged,invoices,changed:records+pending+rules+corrections+merged+invoices};
}
function companyRegion(company,rules=[],cnpj=''){
 if(ribCapCompany(company))return 'RIB CAP';
 const norm=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
 const explicit=rules.find(x=>norm(x.company)===norm(company)||(cnpj&&x.cnpj===cnpj));if(explicit)return explicit.region;
 const name=String(company||'');if(!name.includes('/'))return '';
 const prefix=name.slice(0,name.indexOf('/')).replace(/^Nome\s*:\s*/i,'').trim().replace(/\s+/g,' ').toUpperCase();
 const numbered=prefix.match(/^(.*?)(\d+)$/),base=numbered?numbered[1].trim():prefix,number=numbered?numbered[2].replace(/^0+(?=\d)/,''):'';
 if(!/^[A-ZÀ-ÖØ-Ý][A-ZÀ-ÖØ-Ý .'-]+$/.test(base)||/\b(?:LTDA|SERVIÇOS|SERVICOS|PROMOÇÕES|PROMOCOES|CNPJ)\b/.test(base))return '';
 const canonical={'sao carlos':'SÃO CARLOS','sao joao':'SÃO JOÃO','jardinopolis':'JARDINÓPOLIS','guaira':'GUAÍRA','sertaozinho':'SERTÃOZINHO','matao':'MATÃO'};
 return (canonical[norm(base)]||base)+(number?' '+number:'');
}
const api={ribCapCnpj,ribCapCompany,ribCapSource,applyRibCap,invoiceTakers,invoiceLayout,detectInvoice,addApuracao,compareApuracao,money,digits,cnpjValid,total,complete,key,validate,transfer,transferCompany,invoiceExempt,check,csv,suggest,detectApuracao,companyRegion};root.NF=api;if(typeof module!=='undefined')module.exports=api;
})(typeof window==='undefined'?globalThis:window);
