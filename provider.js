(function(root){
'use strict';
const norm=v=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/\s*\/\s*/g,'/').replace(/\s+/g,' ').trim();
const sourceKey=d=>norm(d.company)+'|'+root.NF.digits(d.cnpj);
const historicalCache=new Map();
function validRule(r){return r&&typeof r.sourceCompany==='string'&&!!norm(r.sourceCompany)&&typeof r.sourceCnpj==='string'&&typeof r.company==='string'&&!!r.company.trim()&&typeof r.cnpj==='string'&&root.NF.cnpjValid(r.cnpj)&&typeof r.region==='string'}
function remember(state,raw,confirmed){
 if(!norm(raw.company)||!root.NF.cnpjValid(confirmed.cnpj)||!confirmed.company?.trim())return false;
 const rule={sourceCompany:raw.company,sourceCnpj:root.NF.digits(raw.cnpj),company:confirmed.company,cnpj:root.NF.digits(confirmed.cnpj),region:confirmed.region||''};
 state.providerCorrections??=[];
 state.providerCorrections=state.providerCorrections.filter(r=>sourceKey({company:r.sourceCompany,cnpj:r.sourceCnpj})!==sourceKey(raw));
 state.providerCorrections.push(rule);return true;
}
function rules(state){
 const old=[],cnpjChanges=[],currentIds=new Set();
 for(const event of state.events||[]){
  if(event.action==='CNPJ do cadastro corrigido'){
   const before=event.detail?.before,after=event.detail?.after;
   const rule={sourceCompany:before?.company,sourceCnpj:root.NF.digits(before?.cnpj),company:after?.company,cnpj:root.NF.digits(after?.cnpj),region:after?.region||before?.region||''};
   if(validRule(rule)&&root.NF.cnpjValid(rule.sourceCnpj)){old.push(rule);cnpjChanges.push({...rule});}
   continue;
  }
  if(event.action!=='PDF de apuração conferido e somado')continue;
  const detail=event.detail,after=detail?.after,src=detail?.source;
  if(!src?.text||!after||!root.NF.cnpjValid(after.cnpj))continue;
  const inputs=[src.text,src.filename||'',after.company,after.cnpj,after.region||''];
  const cached=event.id?historicalCache.get(event.id):null;
  let rule;
  if(cached&&inputs.every((value,index)=>value===cached.inputs[index]))rule=cached.rule;
  else{
   const raw=root.NF.detectApuracao(src.text,src.filename||'',[]);
   rule=norm(raw.company)?{sourceCompany:raw.company,sourceCnpj:root.NF.digits(raw.cnpj),company:after.company,cnpj:after.cnpj,region:after.region||''}:null;
   if(event.id)historicalCache.set(event.id,{inputs,rule});
  }
  if(event.id)currentIds.add(event.id);
  if(rule)old.push({...rule});
 }
 for(const id of historicalCache.keys())if(!currentIds.has(id))historicalCache.delete(id);
 // Explicit CNPJ corrections also update older review targets for this same company.
 const companyKey=(company,region)=>norm(root.NFCompanies?.cleanName(company,region)||company);
 for(const rule of old){
  for(const change of cnpjChanges){
   if(rule.cnpj===change.sourceCnpj&&companyKey(rule.company,change.region)===companyKey(change.sourceCompany,change.region)){
    rule.company=change.company;rule.cnpj=change.cnpj;rule.region=change.region;
   }
  }
 }
 // Explicit saved corrections take precedence; contradictory historical reviews stay ambiguous.
 const saved=(state.providerCorrections||[]).filter(validRule),keys=new Set(saved.map(r=>sourceKey({company:r.sourceCompany,cnpj:r.sourceCnpj})));
 return [...old.filter(r=>validRule(r)&&!keys.has(sourceKey({company:r.sourceCompany,cnpj:r.sourceCnpj}))),...saved];
}
function apply(d,state){
 if(d.issuerOverride)return {...d,providerCorrection:{cnpj:root.NF.ribCapCnpj,region:'RIB CAP',source:'CNPJ único RIB CAP determinado pelo usuário'}};
 const NF=root.NF,knownRules=rules(state);
 let candidates=knownRules.filter(r=>sourceKey({company:r.sourceCompany,cnpj:r.sourceCnpj})===sourceKey(d));
 if(!candidates.length&&NF.cnpjValid(d.cnpj)){
  const companyKey=(company,region)=>norm(root.NFCompanies?.cleanName(company,region)||company);
  candidates=knownRules.filter(r=>NF.digits(r.sourceCnpj)===NF.digits(d.cnpj)&&companyKey(r.sourceCompany,r.region)===companyKey(d.company,r.region));
 }
 if(!candidates.length&&norm(d.company)){
  candidates=(state.records||[]).filter(r=>r.reviewed===true&&norm(r.company)===norm(d.company)&&NF.cnpjValid(r.cnpj)&&(!NF.cnpjValid(d.cnpj)||NF.digits(d.cnpj)===NF.digits(r.cnpj)));
 }
 const ids=[...new Set(candidates.map(r=>NF.digits(r.cnpj)))];
 if(ids.length>1)return {...d,issues:[...d.issues,'Revisões cadastrais diferentes para esta empresa: confirme o CNPJ'],providerCorrection:null};
 if(ids.length!==1)return {...d,providerCorrection:null};
 const chosen=candidates.at(-1),current=(state.records||[]).filter(r=>NF.digits(r.cnpj)===ids[0]);
 const names=[...new Set(current.map(r=>r.company))],regions=[...new Set(current.map(r=>r.region||'').filter(Boolean))];
 return {...d,company:names.length===1?names[0]:chosen.company,cnpj:ids[0],issues:d.issues.filter(x=>!/^CNPJ do prestador|^CNPJ.*ausente ou inválido|^Há vários CNPJs: prestador não identificado|^Empresa não identificada com segurança/.test(x)),providerCorrection:{cnpj:ids[0],region:regions.length===1?regions[0]:chosen.region||'',source:'Revisão cadastral compartilhada entre PIO XII e KEV'}};
}
function detect(source,state){return apply(root.NF.detectApuracao(source.text,source.filename,state.records),state)}
const api={norm,validRule,remember,rules,apply,detect};root.NFProvider=api;if(typeof module!=='undefined')module.exports=api;
})(typeof window==='undefined'?globalThis:window);
