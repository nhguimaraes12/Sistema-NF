param([switch]$NoBrowser, [int]$Port = 0, [string]$DataRoot = '', [string]$UpdateTicket = '', [switch]$DesktopEvaluation, [string]$NotesRoot = '', [string]$DesktopGate = '')
$ErrorActionPreference = 'Stop'
function Open-AppBrowser([string]$Address) {
 $firefoxFound=$false
 foreach($rootPath in @($env:ProgramFiles, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'), $env:LOCALAPPDATA)) {
  if(!$rootPath){continue}
  $firefoxPath=Join-Path $rootPath 'Mozilla Firefox\firefox.exe'
  if(!(Test-Path -LiteralPath $firefoxPath -PathType Leaf)){continue}
  $firefoxFound=$true
  try{Start-Process -FilePath $firefoxPath -ArgumentList $Address -WindowStyle Normal -ErrorAction Stop;Write-Host 'Sistema aberto no Firefox.';return}catch{Write-Host 'Nao foi possivel abrir o Firefox neste caminho.'}
 }
 if($firefoxFound){Write-Host 'Nao foi possivel abrir o Firefox automaticamente. Abra o Firefox e acesse:'}else{Write-Host 'Firefox nao encontrado. Abra o Firefox e acesse:'}
 Write-Host $Address
}

function Read-InstanceHealth([int]$InstancePort) {
 $request=[Net.HttpWebRequest]::Create('http://127.0.0.1:'+$InstancePort+'/api/instance');$request.Proxy=$null;$request.Timeout=1500;$request.ReadWriteTimeout=1500
 $response=$request.GetResponse();try{$reader=[IO.StreamReader]::new($response.GetResponseStream());try{return $reader.ReadToEnd()|ConvertFrom-Json}finally{$reader.Dispose()}}finally{$response.Dispose()}
}
function Get-ExistingApp([string]$Directory) {
 try{
  $file=Join-Path $Directory 'instancia.json';if(!(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-Item -Force -LiteralPath $file).Length -gt 16384){return $null}
  $info=[IO.File]::ReadAllText($file)|ConvertFrom-Json
  if($info.format -ne 1 -or $info.token -notmatch '^[a-f0-9]{32}$' -or $info.port -lt 1 -or $info.port -gt 65535 -or $info.pid -lt 1 -or [IO.Path]::GetFullPath($info.dataDir).TrimEnd('\') -ne [IO.Path]::GetFullPath($Directory).TrimEnd('\')){return $null}
  $owner=Get-Process -Id $info.pid -ErrorAction Stop
  if([Math]::Abs(($owner.StartTime.ToUniversalTime()-[DateTime]::Parse($info.startedAt).ToUniversalTime()).TotalSeconds) -ge 2){return $null}
  $health=Read-InstanceHealth ([int]$info.port)
  if($health.token -ne $info.token -or $health.version -ne $info.version -or !$health.ready){return $null}
  return ('http://localhost:'+([int]$info.port)+'/')
 }catch{return $null}
}
function Enter-AppDataLock([string]$Directory,[switch]$NoBrowser,[string]$UpdateTicket='') {
 try{return [IO.File]::Open((Join-Path $Directory 'aplicativo.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}
 catch{
  $cause=$_.Exception;while($cause.InnerException){$cause=$cause.InnerException};$code=$cause.HResult -band 65535
  if($code -notin @(32,33)){throw}
  if($NoBrowser -or $UpdateTicket){throw 'Base em uso por outro servidor. A nova instancia nao foi iniciada.'}
  $existing=Get-ExistingApp $Directory
  if($existing){Write-Host 'O sistema ja esta aberto. Reutilizando a instancia existente:' $existing;Open-AppBrowser $existing}else{Write-Host 'A base ja esta em uso. Aguarde a atualizacao ou use a aba existente. Nao apague aplicativo.lock.'}
  return $null
 }
}

$base = $PSScriptRoot
if (!$DataRoot) { $DataRoot = Join-Path $env:LOCALAPPDATA 'Sistema-Apuracao-NFs-V2\Dados' }
$dataDir = [IO.Path]::GetFullPath($DataRoot)
New-Item -ItemType Directory -Force $dataDir | Out-Null
$lock=Enter-AppDataLock -Directory $dataDir -NoBrowser:$NoBrowser -UpdateTicket $UpdateTicket
if(!$lock){return}
try{if(!$UpdateTicket -and !$DesktopEvaluation -and (Test-Path -LiteralPath (Join-Path $dataDir 'estado.json'))) { & (Join-Path $base 'Backup-Completo.ps1') -DataRoot $dataDir -NotesRoot $(if($NotesRoot){$NotesRoot}else{Join-Path $base 'NOTAS FISCAIS'}) -HeldLock $lock }}catch{$lock.Dispose();throw}
$backupDir = Join-Path $dataDir 'Backups'
New-Item -ItemType Directory -Force $backupDir | Out-Null
$notesDir = if($NotesRoot){[IO.Path]::GetFullPath($NotesRoot)}else{Join-Path $base 'NOTAS FISCAIS'}
New-Item -ItemType Directory -Force $notesDir | Out-Null
$stateFile = Join-Path $dataDir 'estado.json'
if(!$DesktopEvaluation -and (Test-Path -LiteralPath $stateFile)){[IO.File]::Copy($stateFile,(Join-Path $backupDir ('abertura-desktop-'+[Guid]::NewGuid().ToString('N')+'.json')),$false)}
function Write-FinancialAudit($Before,$After,[string]$Phase,[string]$Transaction) {
 $changes=@()
 if($Phase -eq 'prepared') {
  $oldById=@{};foreach($r in $Before.records){$oldById[$r.id]=$r}
  $newById=@{};foreach($r in $After.records){$newById[$r.id]=$r}
  $allIds=@(@($oldById.Keys)+@($newById.Keys)|Select-Object -Unique)
  foreach($id in $allIds){$old=$oldById[$id];$new=$newById[$id];foreach($field in @('bonus','extra','pix')){
   $previous=if($old){$old.$field}else{$null};$next=if($new){$new.$field}else{$null}
   if(($null -eq $previous) -ne ($null -eq $next) -or $previous -ne $next){$identity=if($new){$new}else{$old};$changes+=@{recordId=$id;company=$identity.company;cnpj=$identity.cnpj;extraction=$identity.extraction;taker=$identity.taker;field=$field;before=$previous;after=$next}}
  }}
 }
 $entry=@{transaction=$Transaction;phase=$Phase;at=[DateTime]::UtcNow.ToString('o');user=[Environment]::UserName;revision=$After.revision;action=@($After.events)[-1].action;changes=$changes}
 $line=ConvertTo-Json -InputObject $entry -Depth 30 -Compress
 [IO.File]::AppendAllText((Join-Path $dataDir 'financial-audit.jsonl'),$line+[Environment]::NewLine,[Text.UTF8Encoding]::new($false))
}

function Test-SafeInteger($v) {
 return (($v -is [int] -or $v -is [long] -or $v -is [double] -or $v -is [decimal]) -and $v -ge 0 -and $v -le 9007199254740991 -and [Math]::Floor([double]$v) -eq $v)
}
function Assert-State($s) {
 Assert-EditionState $s
 if ($null -eq $s -or $s.version -ne 1 -or !(Test-SafeInteger $s.revision)) { throw 'Versao ou revisao invalida' }
 foreach ($k in @('records','invoices','events','imports')) { if ($s.$k -isnot [array]) { throw "Lista obrigatoria invalida: $k" } }
 foreach ($k in @('pending','nfPending','regionRules','pixAliases','providerCorrections','deletedApuracoes','companies')) { if ($null -ne $s.$k -and $s.$k -isnot [array]) { throw "Lista opcional invalida: $k" } }
 $companyIds=@{}
 foreach ($c in $s.companies) {
  if ($c.company -isnot [string] -or !$c.company.Trim() -or $c.cnpj -isnot [string] -or $c.cnpj -notmatch '^\d{14}$' -or $c.region -isnot [string] -or $companyIds.ContainsKey($c.cnpj)) { throw 'Empresa invalida ou duplicada' }
  if ($c.PSObject.Properties.Name -contains 'active' -and $c.active -isnot [bool]) { throw 'Situacao da empresa invalida' }
  $companyIds[$c.cnpj]=$true
 }
 $ids = @{}; $keys = @{}
 foreach ($r in $s.records) {
  if ($r.id -isnot [string] -or !$r.id.Trim() -or $ids.ContainsKey($r.id)) { throw 'ID de cadastro invalido ou duplicado' }
  if ($r.company -isnot [string] -or !$r.company.Trim() -or $r.cnpj -isnot [string] -or $r.cnpj -notmatch '^\d{14}$' -or $r.extraction -isnot [string] -or $r.extraction -notmatch '^\d+$' -or $r.taker -notin @('PIO XII','KEV') -or $r.reviewed -isnot [bool]) { throw 'Cadastro invalido' }
  if ($r.PSObject.Properties.Name -contains 'drawDate') {
   $parsedDrawDate=[DateTime]::MinValue
   if ($r.drawDate -isnot [string] -or $r.drawDate -notmatch '^\d{4}-\d{2}-\d{2}$' -or ![DateTime]::TryParseExact($r.drawDate,'yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::None,[ref]$parsedDrawDate)) { throw 'Data do sorteio invalida' }
  }
  foreach ($k in @('apuracao','bonus','extra','pix')) { if ($r.PSObject.Properties.Name -notcontains $k -or ($null -ne $r.$k -and !(Test-SafeInteger $r.$k))) { throw "Valor de cadastro invalido: $k" } }
  if ($r.expectedNumber -isnot [string] -or ($r.expectedNumber -and $r.expectedNumber -notmatch '^\d+$')) { throw 'Numero esperado invalido' }
  $key = $r.cnpj+'|'+$r.extraction+'|'+$r.taker
  if ($keys.ContainsKey($key)) { throw 'Identidade de cadastro duplicada' }
  $keys[$key]=$true; $ids[$r.id]=$true
 }
 $invoiceIds=@{}
 foreach ($i in $s.invoices) {
  if ($i.id -isnot [string] -or !$i.id.Trim() -or $invoiceIds.ContainsKey($i.id) -or $i.recordId -isnot [string] -or !$ids.ContainsKey($i.recordId) -or $i.number -isnot [string] -or $i.number -notmatch '^\d+$' -or !(Test-SafeInteger $i.amount)) { throw 'NF invalida' }
  $invoiceIds[$i.id]=$true
 }
}
. (Join-Path $base 'EditionLock.ps1')
. (Join-Path $base 'Sync.ps1')
. (Join-Path $base 'Updates.ps1')
. (Join-Path $base 'Safety.ps1')
$shutdownForUpdate=$false
# Importacao unica de dados portateis. Nunca apaga nem sobrescreve a origem.
$legacyState = Join-Path $base 'Dados\estado.json'
if (!(Test-Path -LiteralPath $stateFile) -and (Test-Path -LiteralPath $legacyState)) {
 $legacyText = [IO.File]::ReadAllText($legacyState)
 Assert-State ($legacyText | ConvertFrom-Json)
 [IO.File]::WriteAllText($stateFile,$legacyText,[Text.UTF8Encoding]::new($false))
 Write-Host 'Dados da pasta desta versao copiados para a base fixa. Origem preservada.'
}
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$Port)
$listener.Start()
$Port = $listener.LocalEndpoint.Port
$url = "http://localhost:$Port/"
$instanceToken=[Guid]::NewGuid().ToString('N');$instanceFile=Join-Path $dataDir 'instancia.json'
try{Write-AtomicJson $instanceFile @{format=1;token=$instanceToken;pid=$PID;startedAt=([Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().ToString('o'));port=$Port;dataDir=$dataDir;version=(Get-UpdateTrust).version}}catch{$listener.Stop();$lock.Dispose();throw}
Write-Host "Sistema de Apuracao de NFs - $url"
Write-Host "Mantenha esta janela aberta. Base fixa de dados: $dataDir"

try {
 if (!$NoBrowser) { Open-AppBrowser $url }
 while ($true) {
  $client = $listener.AcceptTcpClient()
  $client.ReceiveTimeout = 10000; $client.SendTimeout = 10000
  $stream = $client.GetStream()
  $status = 200; $mime = 'text/plain; charset=utf-8'
  try {
   $headerBytes = [Collections.Generic.List[byte]]::new()
   while ($true) {
    $b = $stream.ReadByte(); if ($b -lt 0) { throw 'Conexao encerrada' }
    $headerBytes.Add([byte]$b)
    $n = $headerBytes.Count
    if ($n -gt 16384) { throw 'Cabecalho muito longo' }
    if ($n -ge 4 -and $headerBytes[$n-4] -eq 13 -and $headerBytes[$n-3] -eq 10 -and $headerBytes[$n-2] -eq 13 -and $headerBytes[$n-1] -eq 10) { break }
   }
   $headerText = [Text.Encoding]::ASCII.GetString($headerBytes.ToArray())
   $lines = $headerText -split "`r`n"
   $first = $lines[0] -split ' '
   $method = $first[0]; $requestPath = $first[1].Split('?')[0]
   $headers = @{}
   foreach ($line in $lines[1..($lines.Length-1)]) { $colon = $line.IndexOf(':'); if ($colon -gt 0) { $headers[$line.Substring(0,$colon).Trim().ToLowerInvariant()] = $line.Substring($colon+1).Trim() } }
   if ($headers['host'] -notin @("localhost:$Port","127.0.0.1:$Port")) { throw 'Host recusado' }
   if($method -eq 'POST' -and $DesktopGate -and (!(Test-Path -LiteralPath $DesktopGate) -or (([IO.File]::ReadAllText($DesktopGate)|ConvertFrom-Json).status -ne 'complete'))){throw 'Atualizacao em verificacao: alteracoes bloqueadas'}
   if ($requestPath -eq '/api/ocr') {
 . (Join-Path $base 'OcrRoute.ps1')
 } elseif ($requestPath -eq '/api/safety/update-result' -and $NotesRoot -and (Test-Path -LiteralPath (Join-Path (Split-Path $NotesRoot -Parent) 'ultima-atualizacao.json'))){$mime='application/json; charset=utf-8';$bytes=[IO.File]::ReadAllBytes((Join-Path (Split-Path $NotesRoot -Parent) 'ultima-atualizacao.json'))} elseif ($requestPath -eq '/api/desktop/copy-state' -and $method -eq 'POST') {
 . (Join-Path $base 'DesktopCopy.ps1')
 } elseif ($requestPath -eq '/api/instance' -and $method -eq 'GET') {
    $runtime=Get-AppRuntime;$mime='application/json; charset=utf-8';$bytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject @{token=$instanceToken;version=$runtime.version;ready=$runtime.ready} -Compress))
 } elseif ($requestPath -eq '/api/version' -and $method -eq 'GET') {
    $mime='application/json; charset=utf-8';$bytes=[Text.Encoding]::UTF8.GetBytes((Get-AppRuntime|ConvertTo-Json -Depth 10 -Compress))
   } elseif ($requestPath -eq '/api/update/check' -and $method -eq 'GET') {
    $mime='application/json; charset=utf-8';$bytes=[Text.Encoding]::UTF8.GetBytes((Get-UpdateCheck|ConvertTo-Json -Depth 20 -Compress))
   } elseif ($requestPath -eq '/api/update/status' -and $method -eq 'GET') {
    $mime='application/json; charset=utf-8';$bytes=[Text.Encoding]::UTF8.GetBytes((Get-UpdateStatus|ConvertTo-Json -Depth 10 -Compress))
   } elseif ($requestPath -eq '/api/update/prepare' -and $method -eq 'POST') {
    Assert-UpdateReady
    if($headers['origin'] -ne $url.TrimEnd('/')){throw 'Origem recusada'}
    $length=[int]$headers['content-length'];if($length -lt 1 -or $length -gt 16384){throw 'Pedido invalido'}
    $inputBytes=New-Object byte[] $length;$offset=0
    while($offset -lt $length){$count=$stream.Read($inputBytes,$offset,$length-$offset);if($count -le 0){throw 'Pedido incompleto'};$offset+=$count}
    $updateRequest=[Text.Encoding]::UTF8.GetString($inputBytes)|ConvertFrom-Json
    $prepared=Prepare-AppUpdate $updateRequest
    $workerId=Start-AppUpdateWorker $prepared.jobFile
    $shutdownForUpdate=$true
    $mime='application/json; charset=utf-8';$bytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject @{status='restarting';id=$prepared.id;version=$prepared.version;backup=$prepared.backup;previousInstall=$prepared.previousInstall} -Compress))
   } elseif ($requestPath -eq '/api/safety/update-result' -and $method -eq 'GET') {
    $mime='application/json; charset=utf-8';$bytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject (Get-LastDataCheck) -Depth 30 -Compress))
   } elseif ($requestPath -eq '/api/safety/recovery-test' -and $method -eq 'POST') {
    Assert-UpdateReady
    if($headers['origin'] -ne $url.TrimEnd('/')){throw 'Origem recusada'}
    $length=[int]$headers['content-length'];if($length -lt 1 -or $length -gt 31000000){throw 'Pedido de teste invalido ou excede limite'}
    $bodyBytes=New-Object byte[] $length;$offset=0;while($offset -lt $length){$count=$stream.Read($bodyBytes,$offset,$length-$offset);if($count -le 0){throw 'Pedido incompleto'};$offset+=$count}
    $request=[Text.Encoding]::UTF8.GetString($bodyBytes)|ConvertFrom-Json
    $snapshot=$request.state;if($request.mode -eq 'current'){$snapshot=$null;if(Test-Path -LiteralPath $stateFile){$snapshot=[IO.File]::ReadAllText($stateFile)|ConvertFrom-Json};if(!$snapshot){throw 'Nao ha base salva para testar'}}
    $result=Test-RecoveryCopy $snapshot;$mime='application/json; charset=utf-8';$bytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $result -Depth 40 -Compress))
   } elseif ($requestPath -eq '/api/sync/status' -and $method -eq 'GET') {
    $mime = 'application/json; charset=utf-8'
    $bytes = [Text.Encoding]::UTF8.GetBytes((Get-SyncStatus | ConvertTo-Json -Depth 10 -Compress))
   } elseif ($requestPath -in @('/api/sync/config','/api/sync/run','/api/sync/automatic') -and $method -eq 'POST') {
    Assert-UpdateReady
    if ($headers['origin'] -ne $url.TrimEnd('/')) { throw 'Origem recusada' }
    $length = [int]$headers['content-length']
    if ($length -le 0 -or $length -gt 16384) { throw 'Pedido de sincronizacao invalido' }
    $bodyBytes = New-Object byte[] $length; $offset=0
    while ($offset -lt $length) { $count=$stream.Read($bodyBytes,$offset,$length-$offset); if ($count -le 0) { throw 'Pedido incompleto' }; $offset+=$count }
    $request = [Text.Encoding]::UTF8.GetString($bodyBytes) | ConvertFrom-Json
    if ($requestPath -eq '/api/sync/config') { $result=Set-SyncFolder $request.folder } elseif ($requestPath -eq '/api/sync/automatic') { $result=Set-AutoSyncMinutes $request.minutes } else { $result=Invoke-AppSync $request.revision }
    $mime='application/json; charset=utf-8'
    $bytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $result -Depth 100 -Compress))
   } elseif ($requestPath -eq '/api/notes' -and $method -eq 'GET') {
    $mime = 'application/json; charset=utf-8'
    $items = @(Get-ChildItem -LiteralPath $notesDir -File -Filter '*.pdf' | Where-Object { $_.LastWriteTimeUtc -lt [DateTime]::UtcNow.AddSeconds(-3) } | ForEach-Object { @{name=$_.Name;size=$_.Length;modified=$_.LastWriteTimeUtc.ToString('o')} })
    $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $items -Compress))
   } elseif ($requestPath.StartsWith('/api/note/') -and $method -eq 'GET') {
    $name = [Uri]::UnescapeDataString($requestPath.Substring(10))
    if ([IO.Path]::GetFileName($name) -ne $name -or $name.Contains('\') -or $name.Contains('/') -or [IO.Path]::GetExtension($name) -ne '.pdf') { throw 'Nome recusado' }
    $notePath = Join-Path $notesDir $name
    if ((Get-Item -LiteralPath $notePath).Length -gt 20000000) { throw 'PDF excede 20 MB' }
    $bytes = [IO.File]::ReadAllBytes($notePath); $mime = 'application/pdf'
   } elseif ($requestPath -eq '/api/financial-audit' -and $method -eq 'GET') {
 $mime='text/plain; charset=utf-8';$auditPath=Join-Path $dataDir 'financial-audit.jsonl';$bytes=if(Test-Path -LiteralPath $auditPath){[IO.File]::ReadAllBytes($auditPath)}else{[byte[]]@()}
 } elseif ($requestPath -eq '/api/state') {
    $mime = 'application/json; charset=utf-8'
    if ($method -eq 'POST') {
     Assert-UpdateReady
     if ($headers['origin'] -ne $url.TrimEnd('/')) { throw 'Origem recusada' }
     $length = [int]$headers['content-length']
     if ($length -le 0 -or $length -gt 30000000) { throw 'Backup vazio ou excede 30 MB' }
     $bodyBytes = New-Object byte[] $length
     $offset = 0
     while ($offset -lt $length) { $count = $stream.Read($bodyBytes,$offset,$length-$offset); if ($count -le 0) { throw 'Dados incompletos' }; $offset += $count }
     $body = [Text.Encoding]::UTF8.GetString($bodyBytes)
     $parsed = $body | ConvertFrom-Json
     Assert-State $parsed
     $currentState = $null
     $currentRevision = 0
     if (Test-Path -LiteralPath $stateFile) { $currentState = [IO.File]::ReadAllText($stateFile) | ConvertFrom-Json; $currentRevision = [int]$currentState.revision }
     if ([int]$parsed.revision -ne ($currentRevision + 1)) { throw 'Os dados mudaram em outra aba. Recarregue a pagina antes de editar.' }
     Assert-EditionTransition $currentState $parsed
     if (Test-Path -LiteralPath $stateFile) { Copy-Item -LiteralPath $stateFile -Destination (Join-Path $backupDir ((Get-Date -Format 'yyyyMMdd-HHmmss-ffff')+'.json')) }
     $auditTransaction=[Guid]::NewGuid().ToString('N')
     Write-FinancialAudit $currentState $parsed 'prepared' $auditTransaction
     $tempFile = Join-Path $dataDir 'estado.tmp'
     [IO.File]::WriteAllText($tempFile,$body,[Text.UTF8Encoding]::new($false))
     if (Test-Path -LiteralPath $stateFile) { [IO.File]::Replace($tempFile,$stateFile,(Join-Path $dataDir 'ultimo-estado.json')) } else { [IO.File]::Move($tempFile,$stateFile) }
     Write-FinancialAudit $currentState $parsed 'committed' $auditTransaction
     $bytes = [Text.Encoding]::UTF8.GetBytes('{"ok":true}')
    } elseif ($method -eq 'GET') {
     $bytes = if (Test-Path -LiteralPath $stateFile) { [IO.File]::ReadAllBytes($stateFile) } else { [Text.Encoding]::UTF8.GetBytes('null') }
    } else { $status = 405; $bytes = [byte[]]@() }
   } else {
    if ($method -ne 'GET') { throw 'Metodo recusado' }
    $rel = [Uri]::UnescapeDataString($requestPath).TrimStart('/')
    if (!$rel) { $rel = 'index.html' }
    $path = [IO.Path]::GetFullPath((Join-Path $base $rel))
    if (!$path.StartsWith($base + [IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -or $rel -match '(^|/|\\)Dados(/|\\|$)' -or [IO.Path]::GetExtension($path) -notin @('.html','.js','.mjs','.css','.txt','.csv','.jpeg','.png')) { throw 'Caminho recusado' }
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { $status = 404; $bytes = [byte[]]@() } else {
     $mime = switch ([IO.Path]::GetExtension($path)) { '.html' {'text/html; charset=utf-8'} '.png' {'image/png'} '.jpeg' {'image/jpeg'} '.css' {'text/css'} '.mjs' {'text/javascript'} '.js' {'text/javascript'} default {'text/plain; charset=utf-8'} }
     $bytes = [IO.File]::ReadAllBytes($path)
    }
   }
  } catch { $status = 500; $bytes = [Text.Encoding]::UTF8.GetBytes($_.Exception.Message) }
  try {
   $responseHeader = "HTTP/1.1 $status Result`r`nContent-Type: $mime`r`nContent-Length: $($bytes.Length)`r`nConnection: close`r`nCache-Control: no-store`r`nX-Content-Type-Options: nosniff`r`nReferrer-Policy: no-referrer`r`nX-Frame-Options: DENY`r`nCross-Origin-Resource-Policy: same-origin`r`nPermissions-Policy: camera=(), microphone=(), geolocation=()`r`nContent-Security-Policy: default-src 'self'; script-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; frame-src 'none'; form-action 'none'`r`n`r`n"
   $responseBytes = [Text.Encoding]::ASCII.GetBytes($responseHeader)
   $stream.Write($responseBytes,0,$responseBytes.Length)
   $stream.Write($bytes,0,$bytes.Length)
  } catch { Write-Verbose $_.Exception.Message } finally { $stream.Close(); $client.Close() }
  if($shutdownForUpdate){break}
 }
} finally { $listener.Stop();try{if((Test-Path -LiteralPath $instanceFile) -and (([IO.File]::ReadAllText($instanceFile)|ConvertFrom-Json).token -eq $instanceToken)){[IO.File]::Delete($instanceFile)}}catch{};$lock.Close() }

if($shutdownForUpdate){exit 42}
