(function(){
'use strict';
const menu=document.getElementById('syncMenu');if(!menu)return;
const summary=menu.querySelector('summary');
const indicator=document.getElementById('syncIndicator');if(indicator){indicator.addEventListener('click',event=>{event.stopPropagation();menu.open=!menu.open});menu.addEventListener('toggle',()=>indicator.setAttribute('aria-expanded',String(menu.open)))}
menu.querySelector('[data-sync-close]').addEventListener('click',()=>{menu.open=false;summary.focus()});
document.addEventListener('click',event=>{if(menu.open&&!menu.contains(event.target))menu.open=false});
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&menu.open&&!document.querySelector('dialog[open]')){menu.open=false;summary.focus();event.preventDefault()}});
document.getElementById('syncConfig').addEventListener('click',()=>{menu.open=false});
})();
