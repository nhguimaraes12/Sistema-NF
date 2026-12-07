(function(root){
'use strict';
function validDate(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const d=new Date(value+'T00:00:00Z');return +value.slice(0,4)>=1&&Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value}
const same=(a,b)=>String(a).replace(/^0+(?=\d)/,'')===String(b).replace(/^0+(?=\d)/,'');
function companies(state){const found=new Map();for(const c of state.companies||[])found.set(c.cnpj,{company:c.company,cnpj:c.cnpj,region:c.region||'',active:c.active!==false});for(const r of [...state.records].reverse())if(!found.has(r.cnpj))found.set(r.cnpj,{company:r.company,cnpj:r.cnpj,region:r.region||''});return [...found.values()].filter(c=>c.active!==false).map(({company,cnpj,region})=>({company,cnpj,region}))}
function plan(state,extraction,date,NF){
 extraction=String(extraction).trim();if(!/^\d+$/.test(extraction)||/^0+$/.test(extraction))throw Error('Informe uma extração válida');if(!validDate(date))throw Error('Informe uma data válida para o sorteio');
 const used=[...state.records,...(state.editionLocks||[]),...(state.editionLog||[]),...(state.deletedApuracoes||[]).map(a=>a.record),...[...(state.pending||[]),...(state.nfPending||[])].map(p=>({extraction:p.detected?.extraction||p.suggest?.extraction||p.expectedExtraction||''})),...(state.events||[]).filter(e=>e.action==='Sorteio criado').map(e=>e.detail)];
 if(used.some(r=>r&&same(r.extraction,extraction)))throw Error('Esta extração já existe no histórico. Selecione-a para continuar; nenhum dado foi substituído.');
 const catalog=companies(state);if(!catalog.length)throw Error('Cadastre pelo menos uma empresa antes de criar o sorteio');
 for(const c of catalog)if(typeof c.company!=='string'||!c.company.trim()||!NF.cnpjValid(c.cnpj)||typeof c.region!=='string')throw Error('Confira o cadastro das empresas antes de criar o sorteio');
 return {extraction,date,companies:catalog};
}
function create(state,extraction,date,NF,uid){const p=plan(state,extraction,date,NF),ids=new Set(state.records.map(r=>r.id)),added=[];for(const c of p.companies)for(const taker of ['PIO XII','KEV']){const r={id:uid(),...c,extraction:p.extraction,drawDate:p.date,taker,apuracao:null,bonus:null,extra:null,pix:null,expectedNumber:'',reviewed:false};if(ids.has(r.id))throw Error('Identificador duplicado');ids.add(r.id);NF.validate(r,[...state.records,...added]);added.push(r)}state.records.push(...added);return {extraction:p.extraction,date:p.date,companies:p.companies.length,records:added.length}}
const api={validDate,companies,plan,create};root.NFDraws=api;if(typeof module!=='undefined')module.exports=api;
})(globalThis);
