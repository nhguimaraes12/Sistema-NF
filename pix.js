(function(root){
'use strict';
const norm=v=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
function taker(value){const s=norm(value),pio=/pio\s*xii|instituicao/.test(s),kev=/\bkev\b|capitalizadora|hiper\s*pix\s*kev\b/.test(s);return pio===kev?'':pio?'PIO XII':'KEV'}
function mapping(headers){
 const h=Array.from(headers,norm),find=fn=>{const i=h.findIndex(fn);return i<0?'':String(i)};
 const pick=(first,fallback)=>{const i=find(first);return i!==''?i:find(fallback)};
 const pio=pick(s=>/^nf pio xii$/.test(s),s=>/pio xii/.test(s)&&/pix/.test(s)||/^(?:valor )?pio xii$/.test(s)),kev=pick(s=>/^nf kev$/.test(s),s=>/\bkev\b/.test(s)&&/pix/.test(s)||/^(?:valor )?kev$/.test(s));
 return {company:find(s=>/^(empresas?|razao social|nome|prestador|pdv|ponto de venda)\b/.test(s)),cnpj:find(s=>/cnpj/.test(s)),extraction:find(s=>/extra[cç]ao|sorteio/.test(s)),taker:find(s=>/tomador|destinatario/.test(s)),amount:pick(s=>/^(hiper pix|hiperpix|pix)$/.test(s),s=>/^(valor|hiper pix|hiperpix|pix|total|comissao)\b/.test(s)&&!/(pio xii|\bkev\b|apuracao|total nf|diferenca|emitido)/.test(s)),pio,kev};
}
function score(m){return (m.company!==''?3:0)+(m.amount!==''?4:0)+(m.pio!==''?4:0)+(m.kev!==''?4:0)+(m.extraction!==''?1:0)+(m.taker!==''?1:0)}
function detect(sheets){const configs=sheets.map((sheet,index)=>{let best={headerRow:0,mapping:mapping(sheet.rows[0]||[]),score:0};for(let i=0;i<Math.min(50,sheet.rows.length-1);i++){const m=mapping(sheet.rows[i]),s=score(m);if(s>best.score)best={headerRow:i,mapping:m,score:s}}return{...best,index,name:sheet.name,recognized:best.mapping.company!==''&&(best.mapping.amount!==''||best.mapping.pio!==''||best.mapping.kev!=='')};});const summary=c=>/\b(resumo|total|totais|consolidado|consolidacao)\b/.test(norm(c.name));if(configs.some(c=>c.recognized&&!summary(c)))for(const c of configs)if(summary(c))c.recognized=false;return configs}
function plan(sheets,configs,records,common,NF){
 const additions=new Map(),errors=[];let skipped=0,sourceLines=0;
 for(const config of configs){const sheet=sheets[config.index],m=config.mapping;
  if(!Number.isInteger(config.headerRow)||config.headerRow<0||config.headerRow>=sheet.rows.length-1){errors.push(sheet.name+': confira a linha do cabeçalho');continue}
  if(m.company===''){errors.push(sheet.name+': identifique a coluna com o nome da empresa em Ajustar leitura');continue}
  if(m.amount===''&&m.pio===''&&m.kev===''){errors.push(sheet.name+': identifique a coluna de valor em Ajustar leitura');continue}
  for(let i=config.headerRow+1;i<sheet.rows.length;i++){const row=sheet.rows[i],get=k=>m[k]===''?'':row[Number(m[k])]??'',company=String(get('company')).trim(),rawId=String(get('cnpj')).trim();
   const headers=sheet.rows[config.headerRow];if(row.length===headers.length&&row.every((v,c)=>norm(v)===norm(headers[c]))){skipped++;continue}
   if(/^(?:sub\s*total|total)(?: geral)?(?:\s*[:\-])?$/i.test(company)){skipped++;continue}
   const split=m.pio!==''||m.kev!=='',rawTaker=String(get('taker')).trim();const parts=split?[...(m.pio!==''?[['PIO XII',get('pio')]]:[]),...(m.kev!==''?[['KEV',get('kev')]]:[])]:[[rawTaker?taker(rawTaker):taker(sheet.name)||taker(common.filename)||common.taker,get('amount')]];
   if(!company&&parts.every(([,v])=>String(v).trim()==='')){skipped++;continue}
   sourceLines++;
   for(const [who,rawAmount]of parts){if(split&&String(rawAmount).trim()==='')continue;
    try{const amount=NF.money(rawAmount);if(amount===null||amount<0)throw Error('valor ausente ou inválido');if(!company)throw Error('nome da empresa ausente');
     let candidates=records.filter(r=>norm(r.company)===norm(company)||(r.sourceCompanies||[]).some(x=>norm(x)===norm(company))||(NF.ribCapCompany?.(company)&&r.cnpj===NF.ribCapCnpj));if(!candidates.length)candidates=records.filter(r=>String(r.company).split('/').some(part=>norm(part)===norm(company)));
     const entities=new Map(candidates.map(r=>[norm(r.company)+'|'+r.cnpj,r]));if(entities.size!==1)throw Error(entities.size?'nome corresponde a mais de uma empresa; use o nome completo':'nome não encontrado nas apurações cadastradas');
     const matched=[...entities.values()][0],cnpj=matched.cnpj;
     if(rawId&&(!NF.cnpjValid(rawId)||NF.digits(rawId)!==NF.digits(cnpj))&&!NF.ribCapCompany?.(company))throw Error('CNPJ da planilha inválido ou diferente do cadastro identificado pelo nome');
     const extraction=String(get('extraction')||common.extraction||'').trim();if(!['PIO XII','KEV'].includes(who))throw Error('selecione o tomador do arquivo');if(!/^\d+$/.test(extraction))throw Error('informe a extração do arquivo');if(!NF.cnpjValid(cnpj))throw Error('cadastro da empresa precisa de revisão');
     const existing=records.find(r=>r.cnpj===cnpj&&r.extraction===extraction&&r.taker===who),known=existing||records.find(r=>r.cnpj===cnpj);const name=existing?.company||matched.company;if(!name)throw Error('empresa não identificada');
     const item={company:name,cnpj,extraction,taker:who,pix:amount,before:existing?.pix??0,region:known?.region||'',sourceRows:[{sheet:sheet.name,row:i+1}]},key=NF.key(item);
     if(additions.has(key)){const old=additions.get(key);old.pix+=amount;old.sourceRows.push(...item.sourceRows)}else additions.set(key,item);
    }catch(e){errors.push(sheet.name+' · linha '+(i+1)+(who?' · '+who:'')+': '+e.message)}
   }
  }
 }
 for(const item of additions.values())if(!Number.isSafeInteger(item.pix)||!Number.isSafeInteger(item.before+item.pix))errors.push('Valor total fora do limite: '+item.company);
 return {additions:[...additions.values()],errors,skipped,sourceLines};
}
function nfLayout(sheets){
 const layouts=[];for(let si=0;si<sheets.length;si++){const sheet=sheets[si];for(let i=0;i<Math.min(50,sheet.rows.length);i++){const h=sheet.rows[i].map(norm),company=h.findIndex(x=>x==='empresas'||x==='empresa'),pio=h.indexOf('nf pio xii'),kev=h.indexOf('nf kev');if(company>=0&&pio>=0&&kev>=0){layouts.push({index:si,headerRow:i,company,pio,kev,region:h.indexOf('regiao')});break}}}return layouts;
}
const sourceKey=(company,region)=>norm(company)+'|'+norm(region);
function nfPlan(sheets,layouts,records,extraction,choices={},aliases=[],NF){
 const rows=[],additions=new Map(),errors=[];const entities=new Map();for(const r of records)if(NF.cnpjValid(r.cnpj)){const id=NF.digits(r.cnpj);if(!entities.has(id))entities.set(id,r)}
 for(const a of aliases)if(!entities.has(a.cnpj)&&NF.cnpjValid(a.cnpj)&&typeof a.company==='string'&&a.company.trim())entities.set(a.cnpj,{cnpj:a.cnpj,company:a.company,region:a.region||''});
 for(const l of layouts){const sheet=sheets[l.index];for(let i=l.headerRow+1;i<sheet.rows.length;i++){
 const raw=sheet.rows[i],company=String(raw[l.company]??'').trim(),region=l.region<0?'':String(raw[l.region]??'').trim(),pioRaw=raw[l.pio]??'',kevRaw=raw[l.kev]??'';
 if(!company&&pioRaw===''&&kevRaw==='')continue;if(/^(?:sub total|subtotal|total|total geral|totais)$/.test(norm(company))||norm(company)==='empresas')continue;
 const key=sourceKey(company,region),selected=Object.prototype.hasOwnProperty.call(choices,key)?choices[key]:null;
 let candidates=records.filter(r=>norm(r.company)===norm(company)||(r.sourceCompanies||[]).some(x=>norm(x)===norm(company))||(NF.ribCapCompany?.(company)&&r.cnpj===NF.ribCapCnpj));if(!candidates.length)candidates=records.filter(r=>String(r.company).split('/').some(x=>norm(x)===norm(company)));
 const ids=[...new Set(candidates.map(r=>NF.digits(r.cnpj)))];const alias=aliases.find(x=>x.key===key&&entities.has(x.cnpj));
 const cnpj=selected!==null?selected:alias?.cnpj||(ids.length===1?ids[0]:'');
 const row={key,company,region,cnpj,sheet:sheet.name,row:sheet.rowNumbers?.[i]||i+1,pio:null,kev:null,issues:[]};
 if(!company)row.issues.push('Empresa sem nome');if(!cnpj||!entities.has(cnpj))row.issues.push('Selecione a empresa cadastrada');if(!/^\d+$/.test(extraction))row.issues.push('Informe a extração');
 for(const [column,who,value]of [['pio','PIO XII',pioRaw],['kev','KEV',kevRaw]]){if(String(value).trim()==='')continue;try{const amount=NF.money(value);if(amount===null||amount<0)throw Error('valor inválido');row[column]=amount;
 if(cnpj&&entities.has(cnpj)&&/^\d+$/.test(extraction)){const matches=records.filter(r=>NF.digits(r.cnpj)===cnpj&&r.extraction===extraction&&r.taker===who);if(matches.length>1)throw Error('há mais de um cadastro com a mesma identidade');const existing=matches[0],entity=entities.get(cnpj),item={company:existing?.company||entity.company,cnpj,extraction,taker:who,pix:amount,before:existing?.pix??null,region:existing?.region||entity.region||region,sourceRows:[{sheet:sheet.name,row:row.row,company,column:column==='pio'?'NF PIO XII':'NF KEV'}]};const id=NF.key(item);if(additions.has(id)){const old=additions.get(id);old.pix=NF.addApuracao(old.pix,amount);old.sourceRows.push(...item.sourceRows)}else additions.set(id,item)}
 }catch(e){row.issues.push(who+': '+e.message)}}
 if(row.pio===null&&row.kev===null)row.issues.push('Nenhum valor para importar');
 for(const issue of row.issues)errors.push(sheet.name+' · linha '+row.row+' · '+company+': '+issue);rows.push(row);
 }}
 return {rows,additions:[...additions.values()],errors,entities:[...entities.values()]};
}
root.NFPix={norm,taker,mapping,detect,plan,nfLayout,nfPlan,sourceKey};if(typeof module!=='undefined')module.exports=root.NFPix;
})(typeof window==='undefined'?globalThis:window);
