(function(root){
'use strict';
const months=['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
const valid=value=>/^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/.test(String(value||''));
const current=(date=new Date())=>String(date.getFullYear()).padStart(4,'0')+'-'+String(date.getMonth()+1).padStart(2,'0');
function combine(year,month){const value=String(year)+'-'+String(month).padStart(2,'0');return valid(value)?value:'';}
function years(value,extra=[],today=new Date()){
 const set=new Set();for(let y=Math.max(1000,today.getFullYear()-20);y<=Math.min(9999,today.getFullYear()+5);y++)set.add(String(y));
 for(const item of [value,...extra]){const y=String(item||'').slice(0,4);if(/^[1-9]\d{3}$/.test(y))set.add(y)}
 return [...set].sort((a,b)=>Number(b)-Number(a));
}
function label(value){return valid(value)?months[Number(value.slice(5))-1]+' / '+value.slice(0,4):'';}
const escape=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function markup(prefix,value='',extra=[]){
 if(!/^[A-Za-z][A-Za-z0-9_-]*$/.test(prefix))throw Error('Identificador de mês inválido');
 const selected=valid(value)?String(value):current();
 return '<div class="month-field"><span id="'+prefix+'Label">Mês de referência</span><div id="'+prefix+'Picker" class="month-selects" role="group" aria-labelledby="'+prefix+'Label"><input type="hidden" id="'+prefix+'" name="'+prefix+'" value="'+escape(selected)+'"><label>Mês<select id="'+prefix+'Month" required>'+months.map((name,i)=>'<option value="'+String(i+1).padStart(2,'0')+'"'+(i+1===Number(selected.slice(5))?' selected':'')+'>'+name+'</option>').join('')+'</select></label><label>Ano<select id="'+prefix+'Year" required>'+years(selected,extra).map(y=>'<option value="'+y+'"'+(y===selected.slice(0,4)?' selected':'')+'>'+y+'</option>').join('')+'</select></label></div></div>';
}
function bind(prefix,{onChange=()=>{},extraYears=[]}={}){
 const input=root.document.getElementById(prefix),month=root.document.getElementById(prefix+'Month'),year=root.document.getElementById(prefix+'Year');
 if(!input||!month||!year)throw Error('Seletor de mês incompleto');
 function set(value,extra=extraYears){
  const selected=valid(value)?String(value):current();const html=years(selected,extra).map(y=>'<option value="'+y+'">'+y+'</option>').join('');
  if(year.innerHTML!==html)year.innerHTML=html;
  input.value=selected;month.value=selected.slice(5);year.value=selected.slice(0,4);return selected;
 }
 const changed=()=>{const next=combine(year.value,month.value);if(!next){set(input.value);return}input.value=next;onChange(next)};
 month.addEventListener('change',changed);year.addEventListener('change',changed);set(input.value);
 return {set,get:()=>input.value};
}
const api={months,valid,current,combine,years,label,markup,bind};root.NFMonthPicker=api;if(typeof module!=='undefined')module.exports=api;
})(typeof window==='undefined'?globalThis:window);
