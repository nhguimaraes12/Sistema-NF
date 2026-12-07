# Included only after the existing Host/DesktopGate checks in Servidor.ps1.
if ($method -ne 'POST') { throw 'Metodo de OCR recusado' }
if ($headers['origin'] -ne $url.TrimEnd('/')) { throw 'Origem recusada' }
$ocrBatch=$headers['content-type'] -eq 'application/octet-stream'
if (!$ocrBatch -and $headers['content-type'] -ne 'image/png') { throw 'Envie uma imagem PNG' }
$length=0
if (![int]::TryParse($headers['content-length'],[ref]$length) -or $length -lt 24 -or $length -gt 16000000) { throw 'Imagem excede o limite de OCR' }
$imageBytes=New-Object byte[] $length
$offset=0
while($offset -lt $length){$count=$stream.Read($imageBytes,$offset,$length-$offset);if($count -le 0){throw 'Imagem incompleta'};$offset+=$count}
function Assert-OcrPng([byte[]]$buffer,[int]$start,[int]$size) {
 if($size -lt 24 -or [BitConverter]::ToString($buffer,$start,8) -ne '89-50-4E-47-0D-0A-1A-0A' -or [Text.Encoding]::ASCII.GetString($buffer,$start+12,4) -ne 'IHDR'){throw 'Imagem PNG invalida'}
 foreach($index in @(16,20)){
  $dimension=0L
  for($j=0;$j -lt 4;$j++){$dimension=$dimension*256+$buffer[$start+$index+$j]}
  if($dimension -lt 1 -or $dimension -gt 2600){throw 'Dimensoes invalidas para OCR'}
 }
}
$ocrTemp=Join-Path ([IO.Path]::GetTempPath()) ('apuracao-ocr-'+[Guid]::NewGuid().ToString('N'))
$ocrProcess=$null
try {
 New-Item -ItemType Directory -Path $ocrTemp | Out-Null
 $outputJson=Join-Path $ocrTemp 'leitura.json'
 if($ocrBatch){
  $position=0;$imageCount=0
  while($position -lt $length){
   if(++$imageCount -gt 6 -or $length-$position -lt 4){throw 'Lote OCR invalido'}
   $size=[BitConverter]::ToInt32($imageBytes,$position);$position+=4
   if($size -lt 24 -or $size -gt $length-$position){throw 'Imagem incompleta'}
   Assert-OcrPng $imageBytes $position $size
   $input=New-Object byte[] $size
   [Array]::Copy($imageBytes,$position,$input,0,$size)
   [IO.File]::WriteAllBytes((Join-Path $ocrTemp ('recorte-'+$imageCount+'.png')),$input)
   $position+=$size
  }
  $imageArguments=@('-ImageDirectory',('"'+$ocrTemp+'"'))
 }else{
  Assert-OcrPng $imageBytes 0 $length
  $inputImage=Join-Path $ocrTemp 'pagina.png'
  [IO.File]::WriteAllBytes($inputImage,$imageBytes)
  $imageArguments=@('-ImagePath',('"'+$inputImage+'"'))
 }
 $helper=Join-Path $base 'OcrWorker.ps1'
 $argsOcr=@('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',('"'+$helper+'"'))+$imageArguments+@('-OutputPath',('"'+$outputJson+'"'))
 $ocrProcess=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $argsOcr -PassThru -WindowStyle Hidden -RedirectStandardError (Join-Path $ocrTemp 'erro.txt') -RedirectStandardOutput (Join-Path $ocrTemp 'saida.txt')
 $null=$ocrProcess.Handle
 if(!$ocrProcess.WaitForExit(45000)){ $ocrProcess.Kill();$ocrProcess.WaitForExit();throw 'Leitura por imagem demorou demais. Tente uma pagina por vez.' }
 if(!(Test-Path -LiteralPath $outputJson)){throw 'Nao foi possivel ler a imagem. Confira se o reconhecimento de texto do Windows esta disponivel e revise a nota manualmente.'}
 $bytes=[IO.File]::ReadAllBytes($outputJson);$mime='application/json; charset=utf-8'
} finally {
 if($ocrProcess){$ocrProcess.Dispose()}
 # The absolute directory is generated here, never supplied by the request.
 $resolvedOcr=[IO.Path]::GetFullPath($ocrTemp)
 $expectedRoot=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')+'\'
 if($resolvedOcr.StartsWith($expectedRoot,[StringComparison]::OrdinalIgnoreCase) -and [IO.Path]::GetFileName($resolvedOcr) -match '^apuracao-ocr-[a-f0-9]{32}$'){Remove-Item -LiteralPath $resolvedOcr -Recurse -Force -ErrorAction SilentlyContinue}
}
