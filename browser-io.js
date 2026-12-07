/* File dialogs and downloads when the candidate is opened in a regular browser. */
(function(root){
function pick(accept,multiple=true){
 return new Promise((resolve,reject)=>{
  const input=document.createElement('input');input.type='file';input.accept=accept;input.multiple=multiple;input.hidden=true;document.body.append(input);
  const finish=files=>{input.remove();const list=Array.from(files||[]);if(list.some(f=>f.size>20000000)||list.reduce((n,f)=>n+f.size,0)>200000000){reject(Error('Selecione arquivos de até 20 MB e um lote de até 200 MB'));return}resolve(list)};
  input.addEventListener('change',()=>finish(input.files),{once:true});input.addEventListener('cancel',()=>finish([]),{once:true});
  try{input.click()}catch(e){input.remove();reject(e)}
 });
}
async function download(name,content,type){
 const blob=new Blob([content],{type});if(blob.size>20000000)throw Error('Exportação excede 20 MB');
 const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=name;document.body.append(link);
 try{link.click();return true}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)}
}
root.NFBrowserIO={pick,download};
// Startup failures must be visible instead of leaving "Carregando sorteio".
function startupError(event){if(root.__nfStarted)return;const status=document.querySelector('#saved');if(status)status.textContent='Falha na abertura: '+(event.message||event.reason?.message||'recarregue o aplicativo');const draw=document.querySelector('#extraction');if(draw&&draw.tagName==='SELECT'&&draw.options.length===1)draw.options[0].textContent='Falha ao carregar sorteios'}
root.addEventListener('error',startupError);root.addEventListener('unhandledrejection',startupError);
})(globalThis);
