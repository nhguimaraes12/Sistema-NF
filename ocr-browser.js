/* Pixels stay on this computer; the local Windows OCR endpoint reads them. */
async function readImagePage(page,pageNumber){
 const natural=page.getViewport({scale:1}),scale=Math.min(220/72,2600/Math.max(natural.width,natural.height));
 const viewport=page.getViewport({scale}),canvas=document.createElement('canvas');
 canvas.width=Math.floor(viewport.width);canvas.height=Math.floor(viewport.height);
 const context=canvas.getContext('2d',{willReadFrequently:true});
 const png=async image=>{
  const blob=await new Promise(resolve=>image.toBlob(resolve,'image/png'));if(!blob)throw Error('Não foi possível preparar a imagem');return blob;
 };
 const request=async (blob,type)=>{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),55000);
  try{const response=await fetch('/api/ocr',{method:'POST',headers:{'Content-Type':type},body:blob,signal:controller.signal});if(!response.ok)throw Error(await response.text());return await response.json()}finally{clearTimeout(timer)}
 };
 try{
  await page.render({canvasContext:context,viewport}).promise;
  const result=await request(await png(canvas),'image/png');
  if(!Array.isArray(result.words))throw Error('Resposta de OCR inválida');
  result.numberReadings=[];result.verifications=[];
  const regions=[
   ...NFOcr.numberRegions(result).slice(0,2).map(region=>({region,zoom:3,destination:result.numberReadings})),
   ...NFOcr.verificationRegions(result).slice(0,4).map(region=>({region,zoom:Math.min(2,2600/region.width),destination:result.verifications}))
  ];
  const parts=[],destinations=[];
  for(const {region,zoom,destination} of regions){
   const width=Math.min(region.width,canvas.width-region.x),height=Math.min(region.height,canvas.height-region.y);if(width<=0||height<=0)continue;
   const crop=document.createElement('canvas');
   crop.width=Math.ceil(width*zoom);crop.height=Math.ceil(height*zoom);
   try{
    crop.getContext('2d').drawImage(canvas,region.x,region.y,width,height,0,0,crop.width,crop.height);
    const blob=await png(crop),length=new DataView(new ArrayBuffer(4));
    length.setUint32(0,blob.size,true);
    parts.push(length.buffer,blob);destinations.push({region,destination});
   }finally{crop.width=crop.height=0}
  }
  if(parts.length){
   const {readings}=await request(new Blob(parts),'application/octet-stream');
   if(!Array.isArray(readings)||readings.length!==destinations.length)throw Error('Resposta de OCR inválida');
   destinations.forEach(({region,destination},index)=>destination.push({role:region.role,text:readings[index].text,region}));
  }
  const reading=NFOcr.interpret(result,pageNumber);
  return {...reading,language:result.language,checks:NFOcr.checks(result,reading.layout)};
 }finally{canvas.width=canvas.height=0}
}
export {readImagePage};
