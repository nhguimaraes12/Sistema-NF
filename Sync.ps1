# Sincronizacao por historico imutavel de snapshots em pasta do Drive para computador.
# Nao guarda tokens Google e nao afirma que o Drive terminou o upload.
function Get-TextHash([string]$Text) {
 $sha=[Security.Cryptography.SHA256]::Create()
 try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text)))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
}
function Write-AtomicJson([string]$Path,$Value) {
 $temp=$Path+'.'+[Guid]::NewGuid().ToString('N')+'.tmp'
 [IO.File]::WriteAllText($temp,(ConvertTo-Json -InputObject $Value -Depth 100 -Compress),[Text.UTF8Encoding]::new($false))
 if (Test-Path -LiteralPath $Path) { [IO.File]::Replace($temp,$Path,($Path+'.anterior')) } else { [IO.File]::Move($temp,$Path) }
}
function Get-StateFingerprint($State) {
 if ($null -eq $State) { return '' }
 # Revision e local ao computador; a ordem das propriedades e normalizada.
 return Get-TextHash (ConvertTo-Canonical $State @('revision'))
}
function ConvertTo-CanonicalLegacy($Value,[string[]]$Omit=@()) {
 if ($null -eq $Value) { return 'null' }
 if ($Value -is [string] -or $Value -is [ValueType]) { return ConvertTo-Json -InputObject $Value -Compress }
 if ($Value -is [array]) { return '['+(($Value | ForEach-Object { ConvertTo-CanonicalLegacy $_ }) -join ',')+']' }
 $parts=@(); foreach ($property in ($Value.PSObject.Properties | Sort-Object Name)) {
  if ($property.Name -notin $Omit) { $parts+=((ConvertTo-Json -InputObject $property.Name -Compress)+':'+(ConvertTo-CanonicalLegacy $property.Value)) }
 }
 return '{'+($parts -join ',')+'}'
}
function ConvertTo-Canonical($Value,[string[]]$Omit=@()) {
 if ($null -eq $Value) { return 'null' }
 try {
  if (!('ApuracaoCanonicalV1' -as [type])) {
   Add-Type -AssemblyName System.Web.Extensions
   Add-Type -ReferencedAssemblies @('System.Web.Extensions','System.Management.Automation') -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Management.Automation;
using System.Text;
using System.Web.Script.Serialization;

public static class ApuracaoCanonicalV1 {
 public static string Serialize(object value, string[] omit) {
  var output = new StringBuilder();
  var serializer = new JavaScriptSerializer { MaxJsonLength = Int32.MaxValue };
  Write(value, output, serializer, omit, 0);
  return output.ToString();
 }
 private static void Write(object value, StringBuilder output, JavaScriptSerializer serializer, string[] omit, int depth) {
  if (depth > 90) throw new NotSupportedException("Canonical depth");
  if (value == null) { output.Append("null"); return; }
  var wrapper = value as PSObject;
  if (wrapper != null && !(wrapper.BaseObject is PSCustomObject)) value = wrapper.BaseObject;
  if (value == null) { output.Append("null"); return; }
  if (value is string || value is bool || IsNumber(value)) {
   output.Append(serializer.Serialize(value));
   return;
  }
  if (value.GetType().IsValueType) throw new NotSupportedException("Canonical value type");
  var array = value as Array;
  if (array != null) {
   output.Append('[');
   bool first = true;
   foreach (object item in array) {
    if (!first) output.Append(',');
    Write(item, output, serializer, null, depth + 1);
    first = false;
   }
   output.Append(']');
   return;
  }
  var properties = new List<PSPropertyInfo>();
  foreach (PSPropertyInfo property in PSObject.AsPSObject(value).Properties) {
   bool excluded = false;
   if (omit != null) foreach (string name in omit) {
    if (String.Equals(name, property.Name, StringComparison.OrdinalIgnoreCase)) { excluded = true; break; }
   }
   if (!excluded) properties.Add(property);
  }
  properties.Sort((left, right) => CultureInfo.CurrentCulture.CompareInfo.Compare(left.Name, right.Name, CompareOptions.IgnoreCase));
  output.Append('{');
  for (int index = 0; index < properties.Count; index++) {
   if (index > 0) output.Append(',');
   output.Append(serializer.Serialize(properties[index].Name));
   output.Append(':');
   Write(properties[index].Value, output, serializer, null, depth + 1);
  }
  output.Append('}');
 }
 private static bool IsNumber(object value) {
  return value is byte || value is sbyte || value is short || value is ushort || value is int || value is uint || value is long || value is ulong || value is float || value is double || value is decimal;
 }
}
'@
  }
  return [ApuracaoCanonicalV1]::Serialize($Value,$Omit)
 } catch { return ConvertTo-CanonicalLegacy $Value $Omit }
}
function Get-SyncConfig {
 $file=Join-Path $dataDir 'sync-config.json'
 if (Test-Path -LiteralPath $file) { $cfg=[IO.File]::ReadAllText($file)|ConvertFrom-Json;if($DesktopEvaluation -and [IO.Path]::GetFileName($cfg.folder) -ne 'Sistema-Apuracao-NFs-Desktop-Avaliacao-Sync'){throw 'Pasta oficial recusada no ambiente de avaliacao'};return $cfg }
 return $null
}
function Get-AutoSyncMinutes {
 $file=Join-Path $dataDir 'auto-sync.json'
 if (Test-Path -LiteralPath $file) { $value=([IO.File]::ReadAllText($file) | ConvertFrom-Json).minutes; if ($value -in @(0,1,5,10,15,30)) { return [int]$value } }
 return 0
}
function Set-AutoSyncMinutes($Minutes) {
 if ($Minutes -isnot [int] -and $Minutes -isnot [long]) { throw 'Intervalo invalido' }
 if ($Minutes -notin @(0,1,5,10,15,30)) { throw 'Intervalo invalido' }
 Write-AtomicJson (Join-Path $dataDir 'auto-sync.json') ([pscustomobject]@{minutes=$Minutes})
 return Get-SyncStatus
}
function Get-SyncStatus {
 $config=Get-SyncConfig;$syncBase=$null;$current=$null;$revision=0;$lastSuccessAt=$null
 $localStateFile=Join-Path $dataDir 'estado.json';if(Test-Path -LiteralPath $localStateFile){$current=[IO.File]::ReadAllText($localStateFile)|ConvertFrom-Json;$revision=$current.revision}
 $localBaseFile=Join-Path $dataDir 'sync-base.json';if($config -and (Test-Path -LiteralPath $localBaseFile)){$candidate=[IO.File]::ReadAllText($localBaseFile)|ConvertFrom-Json;if($candidate.folder -eq $config.folder){$syncBase=$candidate;$lastSuccessAt=$candidate.at}}
 $dirty=($null -ne $current -and (!$syncBase -or (Get-StateFingerprint $current) -ne $syncBase.fingerprint))
 return @{configured=($null -ne $config);folder=$(if ($config) {$config.folder} else {''});dataFolder=$dataDir;cloudConfirmed=$false;autoMinutes=(Get-AutoSyncMinutes);lastSuccessAt=$lastSuccessAt;dirty=$dirty;revision=$revision}
}
function Set-SyncFolder([string]$Folder) {
 if (!$Folder -or ![IO.Path]::IsPathRooted($Folder) -or !(Test-Path -LiteralPath $Folder -PathType Container)) { throw 'Informe uma pasta existente do Google Drive no Explorador de Arquivos.' }
 $full=[IO.Path]::GetFullPath($Folder).TrimEnd('\')
 $namespace=if($DesktopEvaluation){'Sistema-Apuracao-NFs-Desktop-Avaliacao-Sync'}else{'Sistema-Apuracao-NFs-Sync'};if($DesktopEvaluation -and [IO.Path]::GetFileName($full) -eq 'Sistema-Apuracao-NFs-Sync'){throw 'Avaliacao: selecione o Meu Drive, nao a pasta oficial.'};$target=if([IO.Path]::GetFileName($full) -eq $namespace){$full}else{Join-Path $full $namespace}
 New-Item -ItemType Directory -Path $target -Force | Out-Null
 Write-AtomicJson (Join-Path $dataDir 'sync-config.json') ([pscustomobject]@{folder=$target})
 return Get-SyncStatus
}
function Save-SyncBase([string]$Folder,[string]$Head,[string]$Fingerprint) {
 Write-AtomicJson (Join-Path $dataDir 'sync-base.json') ([pscustomobject]@{folder=$Folder;head=$Head;fingerprint=$Fingerprint;at=[DateTime]::UtcNow.ToString('o')})
}
function Save-SyncedState($State,[long]$Revision) {
 $State.revision=$Revision
 Assert-State $State
 $previous=$null;if(Test-Path -LiteralPath $stateFile){$previous=[IO.File]::ReadAllText($stateFile)|ConvertFrom-Json}
 Assert-EditionTransition $previous $State -Synced
 if (Test-Path -LiteralPath $stateFile) { Copy-Item -LiteralPath $stateFile -Destination (Join-Path $backupDir ((Get-Date -Format 'yyyyMMdd-HHmmss')+'-'+[Guid]::NewGuid().ToString('N')+'.json')) }
 $auditTransaction=[Guid]::NewGuid().ToString('N')
 Write-FinancialAudit $previous $State 'prepared' $auditTransaction
 Write-AtomicJson $stateFile $State
 Write-FinancialAudit $previous $State 'committed' $auditTransaction
}
function Read-SyncSnapshot([string]$Path,[string]$Id) {
 $file=Get-Item -Force -LiteralPath $Path
 if ($Id -notmatch "^[a-f0-9]{64}$" -or $file.Length -gt 35000000) { throw "Arquivo inesperado no historico. Sincronizacao interrompida sem substituir dados." }
 $node=[IO.File]::ReadAllText($file.FullName) | ConvertFrom-Json
 if ($node.format -ne 1 -or $node.payload -isnot [string] -or (Get-TextHash $node.payload) -ne $Id) { throw "Copia de sincronizacao incompleta ou corrompida. Aguarde o Drive; dados locais preservados." }
 $payload=$node.payload | ConvertFrom-Json
 if ($payload.parent -and $payload.parent -notmatch "^[a-f0-9]{64}$") { throw "Historico invalido" }
 Assert-State $payload.state
 return $payload
}
function Assert-SyncGraph($Nodes) {
 $done=@{}
 foreach ($id in @($Nodes.Keys)) {
  $seen=@{};$trail=[Collections.Generic.List[string]]::new();$walk=$id
  while ($walk -and !$done.ContainsKey($walk)) {
   if (!$Nodes.ContainsKey($walk)) { throw "Faltam copias anteriores. Aguarde o Drive terminar de baixar o historico." }
   if ($seen.ContainsKey($walk)) { throw "Ciclo no historico" }
   $seen[$walk]=$true;$trail.Add($walk);$walk=$Nodes[$walk].parent
  }
  foreach ($visited in $trail) { $done[$visited]=$true }
 }
}
function Invoke-AppSync($ExpectedRevision) {
 $config=Get-SyncConfig
 if (!$config) { throw 'Configure primeiro a pasta do Google Drive.' }
 $folder=$config.folder
 if (!(Test-Path -LiteralPath $folder -PathType Container)) { throw 'Pasta indisponivel. Abra o Google Drive para computador e tente novamente. Dados locais preservados.' }
 $current=$null; $revision=0
 if (Test-Path -LiteralPath $stateFile) { $current=[IO.File]::ReadAllText($stateFile) | ConvertFrom-Json; Assert-State $current; $revision=$current.revision }
 if (!(Test-SafeInteger $ExpectedRevision) -or $ExpectedRevision -ne $revision) { throw 'Outra aba alterou os dados. Recarregue antes de sincronizar.' }
 $fingerprint=Get-StateFingerprint $current
 $baseInfo=$null; $baseFile=Join-Path $dataDir 'sync-base.json'
 if (Test-Path -LiteralPath $baseFile) { $baseInfo=[IO.File]::ReadAllText($baseFile) | ConvertFrom-Json; if ($baseInfo.folder -ne $folder) { $baseInfo=$null } }
 # Arquivos tem nome unico por conteudo; nenhuma copia remota e sobrescrita.
 $files=@(Get-ChildItem -LiteralPath $folder -Filter '*.json' -File)
 if ($files.Count -gt 10000 -or ($files | Measure-Object Length -Sum).Sum -gt 5368709120) { throw 'Historico excede 10.000 copias ou 5 GB. Dados preservados; requer manutencao assistida.' }
 $nodes=@{}; $parents=@{}
 # Valida uma copia por vez e retém apenas a ancestralidade, nao todos os estados.
 foreach ($file in $files) {
  $payload=Read-SyncSnapshot $file.FullName $file.BaseName
  $nodes[$file.BaseName]=[pscustomobject]@{parent=$payload.parent;path=$file.FullName}
  if ($payload.parent) { $parents[$payload.parent]=$true }
  $payload=$null
 }
 Assert-SyncGraph $nodes
 $heads=@($nodes.Keys | Where-Object { !$parents.ContainsKey($_) })
 if ($heads.Count -gt 1) { return @{status='conflict';message='Ha alteracoes independentes de mais de um computador. Nenhum dado foi substituido. Preserve as copias para conciliacao.';heads=$heads} }
 $head=if ($heads.Count) {$heads[0]} else {''}
 if ($baseInfo -and $baseInfo.head -and !$nodes.ContainsKey($baseInfo.head)) { throw 'Historico local ainda nao aparece nesta pasta. Aguarde o Drive; nao sera publicado outro inicio.' }
 if ($head) {
  $remote=(Read-SyncSnapshot $nodes[$head].path $head).state; $remoteFingerprint=Get-StateFingerprint $remote
  if ($fingerprint -eq $remoteFingerprint) { Save-SyncBase $folder $head $fingerprint; return @{status='unchanged';message='Dados iguais na pasta de sincronizacao. Confira o status do Google Drive para confirmar o envio a nuvem.'} }
  if (!$baseInfo -or $head -ne $baseInfo.head) {
   $dirty=$null -ne $current -and (!$baseInfo -or $fingerprint -ne $baseInfo.fingerprint)
   if ($dirty) { return @{status='conflict';message='Este computador e a pasta possuem alteracoes diferentes. Nenhuma copia foi sobrescrita. E necessaria conciliacao.'} }
   if ($baseInfo -and $baseInfo.head) { $ancestor=$head;while ($ancestor -and $ancestor -ne $baseInfo.head) {$ancestor=$nodes[$ancestor].parent};if (!$ancestor) { throw 'Historicos diferentes. Dados preservados.' } }
   Save-SyncedState $remote ($revision+1)
   Save-SyncBase $folder $head $remoteFingerprint
   return @{status='downloaded';message='Dados recebidos da pasta de sincronizacao. A copia anterior foi preservada localmente.'}
  }
 }
 if ($null -eq $current) { return @{status='empty';message='Nao ha dados locais nem copias disponiveis nesta pasta.'} }
 $payload=ConvertTo-Json -InputObject ([pscustomobject]@{parent=$head;at=[DateTime]::UtcNow.ToString('o');nonce=[Guid]::NewGuid().ToString('N');state=$current}) -Depth 100 -Compress
 $id=Get-TextHash $payload
 Write-AtomicJson (Join-Path $folder ($id+'.json')) ([pscustomobject]@{format=1;payload=$payload})
 Save-SyncBase $folder $id $fingerprint
 return @{status='published';message='Copia gravada na pasta do Drive. Aguarde o Drive confirmar o envio antes de trocar de computador.'}
}
