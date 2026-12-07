param([ValidateSet('Backup','Restaurar')][string]$Mode='Backup',[string]$Archive='', [string]$DataRoot='', [string]$NotesRoot='', [IO.FileStream]$HeldLock)
$ErrorActionPreference='Stop'
if(!$DataRoot){$DataRoot=Join-Path $env:LOCALAPPDATA 'Sistema-Apuracao-NFs-V2\Dados'}
if(!$NotesRoot){$NotesRoot=Join-Path $PSScriptRoot 'NOTAS FISCAIS'}
Add-Type -AssemblyName System.IO.Compression.FileSystem
if($Mode -eq 'Backup') {
 if(!(Test-Path -LiteralPath (Join-Path $DataRoot 'estado.json'))){throw 'Nao ha estado.json nesta copia. Abra e grave dados antes do backup.'}
 $guard=$null;$ownsGuard=$false
 try {
  if($HeldLock){$expected=[IO.Path]::GetFullPath((Join-Path $DataRoot 'aplicativo.lock'));if(!$HeldLock.CanRead -or !$HeldLock.CanWrite -or [IO.Path]::GetFullPath($HeldLock.Name) -ne $expected){throw 'Trava de backup invalida'};$guard=$HeldLock}else{$guard=[IO.File]::Open((Join-Path $DataRoot 'aplicativo.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$ownsGuard=$true}
  $target=Join-Path $DataRoot 'Backups-Completos';[void][IO.Directory]::CreateDirectory($target)
  $stage=Join-Path $target ([Guid]::NewGuid().ToString('N'));[void][IO.Directory]::CreateDirectory((Join-Path $stage 'Dados'));[void][IO.Directory]::CreateDirectory((Join-Path $stage 'Notas'))
  foreach($name in @('estado.json','financial-audit.jsonl','ultimo-estado.json')){if(Test-Path -LiteralPath (Join-Path $DataRoot $name)){Copy-Item -LiteralPath (Join-Path $DataRoot $name) -Destination (Join-Path $stage 'Dados')}}
  if(Test-Path -LiteralPath $NotesRoot){Get-ChildItem -LiteralPath $NotesRoot -File -Filter '*.pdf'|ForEach-Object {Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $stage 'Notas')}}
  $out=Join-Path $target ('Completo-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'-'+[Guid]::NewGuid().ToString('N')+'.zip')
  [IO.Compression.ZipFile]::CreateFromDirectory($stage,$out)
  $stageFull=[IO.Path]::GetFullPath($stage);$targetFull=[IO.Path]::GetFullPath($target).TrimEnd('\')+'\';if(!$stageFull.StartsWith($targetFull,[StringComparison]::OrdinalIgnoreCase)){throw 'Pasta temporaria fora do destino'}
  Remove-Item -LiteralPath $stageFull -Recurse -Force
  Write-Host 'Backup completo criado:' $out
 } finally {if($ownsGuard -and $guard){$guard.Dispose()}}
} else {
 if(!(Test-Path -LiteralPath $Archive -PathType Leaf)){throw 'Informe -Archive com o ZIP completo'}
 $target=Join-Path (Join-Path $DataRoot 'Restauracoes') ([Guid]::NewGuid().ToString('N'));[void][IO.Directory]::CreateDirectory($target)
 $zip=[IO.Compression.ZipFile]::OpenRead([IO.Path]::GetFullPath($Archive));try {
  foreach($entry in $zip.Entries){$full=[IO.Path]::GetFullPath((Join-Path $target $entry.FullName));if(!$full.StartsWith($target+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Caminho inseguro no ZIP'}}
 } finally {$zip.Dispose()}
 [IO.Compression.ZipFile]::ExtractToDirectory([IO.Path]::GetFullPath($Archive),$target)
 $state=[IO.File]::ReadAllText((Join-Path $target 'Dados\estado.json'))|ConvertFrom-Json
 if($state.version -ne 1 -or $state.records -isnot [array] -or $state.invoices -isnot [array]){throw 'Backup incompativel; nao abra a pasta restaurada'}
 Write-Host 'Restaurado em pasta separada:' $target
 Write-Host 'Use Servidor.ps1 -DataRoot <pasta>\Dados -NotesRoot <pasta>\Notas para validar.'
}
