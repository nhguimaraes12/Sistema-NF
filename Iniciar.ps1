param([string]$DataRoot='', [switch]$NoBrowser,[int]$Port=0)
$ErrorActionPreference='Stop'
if(!$DataRoot){$DataRoot=Join-Path $env:LOCALAPPDATA 'Sistema-Apuracao-NFs-V2\Dados'}
$dataDir=[IO.Path]::GetFullPath($DataRoot).TrimEnd('\');$base=$PSScriptRoot
. (Join-Path $base 'Updates.ps1')
$trust=Get-UpdateTrust $base;$store=Get-UpdateStore;$pointer=Join-Path $store 'current-install.json';$install=$base
$statusFile=Join-Path $dataDir 'Updates\status.json'
if(Test-Path -LiteralPath $statusFile){
 try{$status=[IO.File]::ReadAllText($statusFile)|ConvertFrom-Json;if($status.status -in @('prepared','waiting','installing','starting') -and $status.workerProcessId -and $status.workerStartedAt){$worker=Get-Process -Id $status.workerProcessId -ErrorAction SilentlyContinue;if($worker -and $worker.ProcessName -eq 'powershell' -and [Math]::Abs(($worker.StartTime.ToUniversalTime()-[DateTime]::Parse($status.workerStartedAt).ToUniversalTime()).TotalSeconds) -lt 2){Write-Host 'Atualizacao em andamento. Aguarde a aba existente.';exit 0}}}catch{}
}
if(Test-Path -LiteralPath $pointer){
 try{
  $current=[IO.File]::ReadAllText($pointer)|ConvertFrom-Json
  if(!$current.disabled -and $current.path){
   $target=Assert-UpdateChild (Join-Path $store 'Versions') $current.path;$next=Get-UpdateTrust $target
   if($next.publicKeyXml -eq $trust.publicKeyXml -and $next.version -eq $current.version -and [version]$next.version -ge [version]$trust.version){$install=$target}
  }
 }catch{Write-Host 'Nao foi possivel usar a instalacao atualizada. Abrindo esta copia preservada.'}
}
& (Join-Path $install 'Servidor.ps1') -DataRoot $dataDir -Port $Port -NoBrowser:$NoBrowser
if($LASTEXITCODE -eq 42){exit 42}
