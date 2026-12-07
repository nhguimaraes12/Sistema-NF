param([Parameter(Mandatory=$true)][string]$RequestFile,[switch]$ValidateOnly)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'Sync.ps1')
. (Join-Path $PSScriptRoot 'Updates.ps1')
$job=[IO.File]::ReadAllText($RequestFile)|ConvertFrom-Json
$dataDir=[IO.Path]::GetFullPath($job.dataDir).TrimEnd('\');$stateFile=Join-Path $dataDir 'estado.json';$base=$job.previousInstall
$UpdateWorkerMode=$true
$expected=Assert-UpdateChild (Join-Path $dataDir 'Updates\Requests') $PSScriptRoot
if($job.format -ne 1 -or $job.id -notmatch '^[a-f0-9]{32}$' -or [IO.Path]::GetFileName($PSScriptRoot) -ne $job.id -or $expected -ne [IO.Path]::GetFullPath($job.requestDir) -or [IO.Path]::GetFullPath($RequestFile) -ne (Join-Path $expected 'request.json') -or $job.store -ne (Get-UpdateStore) -or !(Test-UpdateInteger $job.parentProcessId) -or !(Test-UpdateInteger $job.port) -or $job.port -lt 1 -or $job.port -gt 65535){throw 'Pedido de atualizacao invalido'}
$trust=Get-UpdateTrust $PSScriptRoot;$oldTrust=Get-UpdateTrust $base
if($oldTrust.publicKeyXml -ne $trust.publicKeyXml -or $oldTrust.version -ne $job.previousVersion){throw 'Instalacao anterior nao corresponde ao pedido'}
if($ValidateOnly){
$verified=Read-UpdateManifest (Join-Path $PSScriptRoot 'manifesto.json') $trust;$release=$verified.release
if($release.version -ne $job.version -or [version]$release.version -le [version]$trust.version){throw 'Versao do pedido invalida'}
$package=Join-Path $PSScriptRoot 'package.zip';Assert-UpdatePackage $package $release

Write-Output ('Pacote e pedido validados: '+$release.version);exit 0
}
function Start-UpdateServer([string]$Install,[string]$Ticket='') {
 $argsText='-NoProfile -ExecutionPolicy Bypass -File '+(Quote-UpdateArgument (Join-Path $Install 'Servidor.ps1'))+' -DataRoot '+(Quote-UpdateArgument $dataDir)+' -Port '+[string]$job.port+' -NoBrowser'
 if($Ticket){$argsText+=' -UpdateTicket '+(Quote-UpdateArgument $Ticket)}
 return Start-Process -FilePath 'powershell.exe' -ArgumentList $argsText -WindowStyle Hidden -PassThru -ErrorAction Stop
}
function Restore-UpdateData {
 foreach($name in @('estado.json','sync-config.json','sync-base.json','ultimo-estado.json','financial-audit.jsonl')){$saved=Join-Path $job.backup $name;if(Test-Path -LiteralPath $saved){if(!$job.hashes.$name -or (Get-AppFileHash -LiteralPath $saved -Algorithm SHA256).Hash -ne $job.hashes.$name){throw 'Backup alterado ou corrompido. Recuperacao manual necessaria; dados atuais preservados.'}}}
 foreach($name in @('estado.json','sync-config.json','sync-base.json','ultimo-estado.json','financial-audit.jsonl')){
  $saved=Join-Path $job.backup $name;if(!(Test-Path -LiteralPath $saved)){ $unexpected=Join-Path $dataDir $name;if(Test-Path -LiteralPath $unexpected){$quarantine=Join-Path $job.requestDir 'Quarentena';New-Item -ItemType Directory -Path $quarantine -Force|Out-Null;[IO.File]::Move($unexpected,(Join-Path $quarantine ($name+'.'+[Guid]::NewGuid().ToString('N'))))};continue}
  $target=Join-Path $dataDir $name
  if((Test-Path -LiteralPath $target) -and (Get-AppFileHash -LiteralPath $target -Algorithm SHA256).Hash -eq $job.hashes.$name){continue}
  $temp=$target+'.rollback-'+$job.id+'.tmp';[IO.File]::Copy($saved,$temp,$false)
  if(Test-Path -LiteralPath $target){[IO.File]::Replace($temp,$target,($target+'.pre-rollback'))}else{[IO.File]::Move($temp,$target)}
 }
}
function Read-UpdateHealth {
 $request=[Net.HttpWebRequest]::Create('http://127.0.0.1:'+$job.port+'/api/version');$request.Proxy=$null;$request.Timeout=1500
 $response=$request.GetResponse();try{$reader=[IO.StreamReader]::new($response.GetResponseStream());try{return $reader.ReadToEnd()|ConvertFrom-Json}finally{$reader.Dispose()}}finally{$response.Dispose()}
}
$updateLock=$null;$child=$null;$committed=$false;$parentGone=$false
try {
 $updateLock=[IO.File]::Open((Join-Path $dataDir 'Updates\update.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
 Set-UpdateStatus 'waiting' 'Concluindo servidor anterior...' @{id=$job.id;version=$job.version}
 $oldProcess=Get-Process -Id $job.parentProcessId -ErrorAction SilentlyContinue
 if($oldProcess){Wait-Process -InputObject $oldProcess -Timeout 45 -ErrorAction Stop}
 $parentGone=$true
 $verified=Read-UpdateManifest (Join-Path $PSScriptRoot 'manifesto.json') $trust;$release=$verified.release
if($release.version -ne $job.version -or [version]$release.version -le [version]$trust.version){throw 'Versao do pedido invalida'}
$package=Join-Path $PSScriptRoot 'package.zip';Assert-UpdatePackage $package $release


 $versions=Join-Path $job.store 'Versions';New-Item -ItemType Directory -Path $versions -Force|Out-Null
 if((Get-Item -LiteralPath $versions).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Pasta de versoes nao pode ser um atalho de sistema'}
 $destination=Assert-UpdateChild $versions (Join-Path $versions ($job.version+'-'+$job.id))
 Set-UpdateStatus 'installing' 'Instalando nova versao em pasta separada...' @{id=$job.id;version=$job.version}
 $installed=Expand-UpdatePackage $package $destination $release $trust
 $newNotes=Join-Path $installed 'NOTAS FISCAIS';New-Item -ItemType Directory -Path $newNotes|Out-Null
 foreach($note in Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'Notes') -Filter '*.pdf' -File){[IO.File]::Copy($note.FullName,(Join-Path $newNotes $note.Name),$false)}
 Set-UpdateStatus 'starting' 'Verificando inicializacao da nova versao...' @{id=$job.id;version=$job.version}
 $child=Start-UpdateServer $installed $job.id
 $healthy=$false
 for($attempt=0;$attempt -lt 60;$attempt++){
  if($child.HasExited){throw 'O servidor atualizado encerrou antes de ficar pronto'}
  try{$health=Read-UpdateHealth;if($health.version -eq $job.version -and $health.revision -eq $job.revision){$healthy=$true;break}}catch{}
  Start-Sleep -Milliseconds 500
 }
 if(!$healthy){throw 'A nova versao nao confirmou a inicializacao'}
 $stateBackup=Join-Path $job.backup 'estado.json'
 if(Test-Path -LiteralPath $stateBackup){if((Get-AppFileHash -LiteralPath $stateFile -Algorithm SHA256).Hash -ne (Get-AppFileHash -LiteralPath $stateBackup -Algorithm SHA256).Hash){throw 'Os dados mudaram durante a inicializacao; atualizacao interrompida'}}elseif(Test-Path -LiteralPath $stateFile){throw 'A nova versao criou dados antes de concluir a atualizacao'}
 $beforeState=$null;$afterState=$null;if(Test-Path -LiteralPath $stateBackup){$beforeState=[IO.File]::ReadAllText($stateBackup)|ConvertFrom-Json};if(Test-Path -LiteralPath $stateFile){$afterState=[IO.File]::ReadAllText($stateFile)|ConvertFrom-Json}
 $expectedSummary=if($job.dataSummary){$job.dataSummary}else{Get-UpdateDataSummary $beforeState}
 $dataCheck=Compare-UpdateData $expectedSummary (Get-UpdateDataSummary $afterState);Write-AtomicJson (Join-Path $job.requestDir 'data-check.json') $dataCheck
 if($dataCheck.status -ne 'PASSOU'){throw 'Quantidades, valores ou vinculos nao foram preservados. Instalacao interrompida.'}
 Write-AtomicJson (Join-Path $job.store 'current-install.json') ([pscustomobject]@{format=1;path=$installed;version=$job.version;at=[DateTime]::UtcNow.ToString('o')})
 Set-UpdateStatus 'complete' 'Atualizacao concluida. Quantidades, valores e vinculos preservados. Recarregando...' @{id=$job.id;version=$job.version;backup=$job.backup;dataCheck=$dataCheck}
 $committed=$true
} catch {
 $failure=$_.Exception.Message
 if(!$committed){
  if($child -and !$child.HasExited){$child.Kill();$child.WaitForExit(10000)|Out-Null}
  Set-UpdateStatus 'failed' ('Falha na atualizacao: '+$failure) @{id=$job.id;targetVersion=$job.version;backup=$job.backup}
  if($parentGone){
   Restore-UpdateData
   $oldPointer=Join-Path $job.backup 'current-install.json';$pointerValue=@{disabled=$true};if(Test-Path -LiteralPath $oldPointer){$pointerValue=[IO.File]::ReadAllText($oldPointer)|ConvertFrom-Json}
   Write-AtomicJson (Join-Path $job.store 'current-install.json') $pointerValue
   Set-UpdateStatus 'rolled_back' ('A versao anterior foi mantida: '+$failure) @{id=$job.id;version=$job.previousVersion;targetVersion=$job.version;backup=$job.backup}
   $previous=Start-UpdateServer $job.previousInstall
  }else{Set-UpdateStatus 'failed' ('Atualizacao nao iniciada: '+$failure) @{id=$job.id;backup=$job.backup}}
 }
} finally {if($updateLock){$updateLock.Dispose()}}
