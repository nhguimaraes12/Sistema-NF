function Get-AppFileHash([Parameter(Mandatory=$true)][string]$LiteralPath,[ValidateSet('SHA256')][string]$Algorithm='SHA256') {
 $stream=$null;$sha=$null
 try {
  $stream=[IO.File]::OpenRead([IO.Path]::GetFullPath($LiteralPath));$sha=[Security.Cryptography.SHA256]::Create()
  return [pscustomobject]@{Algorithm='SHA256';Hash=([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','');Path=$LiteralPath}
 } finally {if($stream){$stream.Dispose()};if($sha){$sha.Dispose()}}
}
function Test-UpdateInteger($v) { return (($v -is [int] -or $v -is [long] -or $v -is [double] -or $v -is [decimal]) -and $v -ge 0 -and $v -le 9007199254740991 -and [Math]::Floor([double]$v) -eq $v) }
function Get-UpdateTrust([string]$Directory=$base) {
 $file=Join-Path $Directory 'UpdateTrust.json'
 $trust=[IO.File]::ReadAllText($file)|ConvertFrom-Json
 if ($trust.format -ne 1 -or $trust.protocol -ne 1 -or $trust.dataSchema -ne 1 -or $trust.version -notmatch '^\d+\.\d+\.\d+$' -or $trust.channel -ne 'candidate' -or $trust.publicKeyXml -isnot [string]) { throw 'Configuracao de atualizacao invalida' }
 return $trust
}
function Assert-UpdateChild([string]$Parent,[string]$Child) {
 $parentFull=[IO.Path]::GetFullPath($Parent).TrimEnd('\')+'\'
 $full=[IO.Path]::GetFullPath($Child)
 if (!$full.StartsWith($parentFull,[StringComparison]::OrdinalIgnoreCase)) { throw 'Caminho de atualizacao fora da pasta permitida' }
 return $full
}
function Get-UpdateStore {
 $full=[IO.Path]::GetFullPath($dataDir).TrimEnd('\')
 if (!$full -or $full -eq [IO.Path]::GetPathRoot($full).TrimEnd('\')) { throw 'Base de dados invalida para atualizacao' }
 return [IO.Directory]::GetParent($full).FullName
}
function Quote-UpdateArgument([string]$Value) {
 if ($Value -match '["\x00-\x1f]' -or $Value.EndsWith('\')) { throw 'Argumento de processo invalido' }
 return '"'+$Value+'"'
}
function Read-UpdateManifest([string]$Manifest,$Trust) {
 $info=Get-Item -LiteralPath $Manifest
 if ($info.Length -gt 65536) { throw 'Manifesto de atualizacao excede limite' }
 $text=[IO.File]::ReadAllText($info.FullName)
 $envelope=$text|ConvertFrom-Json
 if ($envelope.payload -isnot [string] -or $envelope.signature -isnot [string]) { throw 'Manifesto sem assinatura' }
 $rsa=[Security.Cryptography.RSACryptoServiceProvider]::new();$rsa.PersistKeyInCsp=$false
 try {
  $rsa.FromXmlString($Trust.publicKeyXml)
  $valid=$rsa.VerifyData([Text.Encoding]::UTF8.GetBytes($envelope.payload),'SHA256',[Convert]::FromBase64String($envelope.signature))
  if (!$valid) { throw 'Assinatura de atualizacao recusada' }
 } finally { $rsa.Dispose() }
 $p=$envelope.payload|ConvertFrom-Json
 if ($p.format -ne 1 -or $p.version -notmatch '^\d+\.\d+\.\d+$' -or $p.channel -ne $Trust.channel -or $p.dataSchema -ne $Trust.dataSchema -or $p.root -ne 'Sistema-Apuracao-NFs' -or $p.minProtocol -ne 1 -or $p.package -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,180}\.zip$' -or $p.sha256 -notmatch '^[a-f0-9]{64}$' -or !(Test-UpdateInteger $p.bytes) -or $p.bytes -lt 1 -or $p.bytes -gt 50000000 -or $p.notes -isnot [array] -or $p.notes.Count -gt 12) { throw 'Versao, formato ou pacote de atualizacao incompativel' }
 foreach ($note in $p.notes) { if ($note -isnot [string] -or $note.Length -gt 500) { throw 'Notas de atualizacao invalidas' } }
 return @{release=$p;digest=(Get-TextHash $text);manifestText=$text}
}
function Get-UpdateCheck {
 $trust=Get-UpdateTrust
 $config=Get-SyncConfig
 if (!$config) { return @{status='not_configured';current=$trust.version;message='Configure primeiro a pasta do Drive no balao Sincronizacao.'} }
 $folder=Join-Path $config.folder 'Atualizacoes-Navegador-V2'
 $manifest=Join-Path $folder 'manifesto.json'
 if (!(Test-Path -LiteralPath $manifest -PathType Leaf)) { return @{status='unavailable';current=$trust.version;message='A publicacao ainda nao chegou a pasta local. Aguarde o Google Drive terminar de baixar.'} }
 $verified=Read-UpdateManifest $manifest $trust
 $p=$verified.release
 $newer=[version]$p.version -gt [version]$trust.version
 return @{status=$(if($newer){'available'}else{'current'});current=$trust.version;version=$p.version;digest=$verified.digest;notes=$p.notes;message=$(if($newer){'Nova versao disponivel.'}else{'Voce ja esta na versao publicada ou em uma mais recente.'})}
}
function Assert-UpdatePackage([string]$Package,$Release) {
 $file=Get-Item -LiteralPath $Package
 if ($file.Length -ne $Release.bytes -or $file.Length -gt 50000000 -or (Get-AppFileHash -LiteralPath $Package -Algorithm SHA256).Hash.ToLowerInvariant() -ne $Release.sha256) { throw 'Pacote incompleto ou diferente do publicado. Aguarde o Drive e tente novamente.' }
 Add-Type -AssemblyName System.IO.Compression.FileSystem
 $archive=[IO.Compression.ZipFile]::OpenRead($file.FullName)
 try {
  if ($archive.Entries.Count -gt 1500) { throw 'Pacote com arquivos demais' }
  $names=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);$total=[long]0
  foreach ($entry in $archive.Entries) {
   $name=$entry.FullName
   if (!$name.StartsWith('Sistema-Apuracao-NFs/',[StringComparison]::Ordinal) -or $name -match '[\\:\x00-\x1f]|(^|/)\.\.?(/|$)|(^|/)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|/|$)|[. ](/|$)|^Sistema-Apuracao-NFs/(Dados|NOTAS FISCAIS)(/|$)' -or !$names.Add($name) -or (($entry.ExternalAttributes -shr 16) -band 61440) -eq 40960) { throw 'Caminho ou tipo de arquivo recusado no ZIP' }
   $total+=$entry.Length
   if ($entry.Length -gt 25000000 -or $total -gt 100000000) { throw 'Pacote descompactado excede limite' }
   if ($entry.Name -and [IO.Path]::GetExtension($entry.Name) -notin @('.html','.js','.cjs','.mjs','.css','.txt','.md','.csv','.json','.jpeg','.jpg','.png','.ps1','.bat','.cmd')) { throw 'Extensao inesperada no pacote' }
  }
  foreach ($required in @('Servidor.ps1','INICIAR_APP.bat','Iniciar.ps1','core.js','app.js','Sync.ps1','EditionLock.ps1','UpdateTrust.json','Updater.ps1','Updates.ps1')) { if (!$names.Contains('Sistema-Apuracao-NFs/'+$required)) { throw "Arquivo obrigatorio ausente: $required" } }
 } finally { $archive.Dispose() }
}
function Expand-UpdatePackage([string]$Package,[string]$Destination,$Release,$Trust) {
 Assert-UpdatePackage $Package $Release
 if (Test-Path -LiteralPath $Destination) { throw 'A pasta de destino da atualizacao ja existe' }
 New-Item -ItemType Directory -Path $Destination | Out-Null
 $archive=[IO.Compression.ZipFile]::OpenRead($Package)
 try { foreach ($entry in $archive.Entries) {
  $target=Assert-UpdateChild $Destination (Join-Path $Destination $entry.FullName.Replace('/','\'))
  if (!$entry.Name) { New-Item -ItemType Directory -Path $target -Force | Out-Null;continue }
  New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($target)) -Force | Out-Null
  [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$target,$false)
 } } finally { $archive.Dispose() }
 $installed=Join-Path $Destination 'Sistema-Apuracao-NFs';$nextTrust=Get-UpdateTrust $installed
 if ($nextTrust.publicKeyXml -ne $Trust.publicKeyXml -or $nextTrust.version -ne $Release.version -or $nextTrust.dataSchema -ne $Trust.dataSchema) { throw 'Identidade ou versao do pacote nao corresponde ao manifesto' }
 foreach ($script in (Get-ChildItem -LiteralPath $installed -Filter '*.ps1' -File)) { $tokens=$null;$errors=$null;[Management.Automation.Language.Parser]::ParseFile($script.FullName,[ref]$tokens,[ref]$errors)|Out-Null;if($errors.Count){throw "Script com sintaxe invalida: $($script.Name)"} }
 return $installed
}
function Get-UpdateStatus {
 $file=Join-Path $dataDir 'Updates\status.json'
 if (Test-Path -LiteralPath $file) { return [IO.File]::ReadAllText($file)|ConvertFrom-Json }
 return @{status='idle'}
}
function Set-UpdateStatus([string]$Status,[string]$Message,$Extra=@{}) {
 $folder=Join-Path $dataDir 'Updates';New-Item -ItemType Directory -Path $folder -Force|Out-Null
 $value=@{status=$Status;message=$Message;at=[DateTime]::UtcNow.ToString('o')};foreach($key in $Extra.Keys){$value[$key]=$Extra[$key]}
 if($UpdateWorkerMode){$value.workerProcessId=$PID;$value.workerStartedAt=[Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().ToString('o')}
 Write-AtomicJson (Join-Path $folder 'status.json') $value
}
function Backup-AndSyncBeforeUpdate([string]$RequestDir,[long]$Revision) {
 $before=Join-Path $RequestDir 'BeforeSync';New-Item -ItemType Directory -Path $before|Out-Null
 foreach($name in @('estado.json','sync-config.json','sync-base.json','auto-sync.json','ultimo-estado.json','financial-audit.jsonl')) {
  $from=Join-Path $dataDir $name
  if(Test-Path -LiteralPath $from){[IO.File]::Copy($from,(Join-Path $before $name),$false)}
 }
 $result=Invoke-AppSync $Revision
 if($result.status -notin @('published','unchanged','downloaded','empty')){throw ('Atualizacao interrompida: '+$result.message)}
 return $result
}
function Get-UpdateDataSummary($State) {
 if($null -eq $State){return [pscustomobject]@{exists=$false;fingerprint='';counts=[pscustomobject]@{companies=0;records=0;invoices=0;imports=0;events=0;pending=0;nfPending=0;archived=0;locks=0};totals=@()}}
 foreach($name in @('records','invoices','events','imports')){if($State.$name -isnot [array]){throw ('Lista invalida para comparar: '+$name)}}
 $companies=@{};foreach($c in @($State.companies)+@($State.records)+@($State.deletedApuracoes|ForEach-Object{$_.record})){if($c -and $c.cnpj){$companies[[string]$c.cnpj]=$true}}
 $groups=@{};foreach($r in $State.records){$key=[string]$r.extraction+' / '+[string]$r.taker;if(!$groups.ContainsKey($key)){$groups[$key]=@{group=$key;records=0;apuracao=[Numerics.BigInteger]::Zero;pix=[Numerics.BigInteger]::Zero;bonus=[Numerics.BigInteger]::Zero;extra=[Numerics.BigInteger]::Zero;invoices=[Numerics.BigInteger]::Zero}};$g=$groups[$key];$g.records++
  foreach($field in @('apuracao','pix','bonus','extra')){if($null -ne $r.$field){if(!(Test-UpdateInteger $r.$field)){throw 'Valor invalido para comparar'};$g[$field]+=[Numerics.BigInteger]::Parse(([decimal]$r.$field).ToString('0',[Globalization.CultureInfo]::InvariantCulture))}}
 }
 foreach($i in $State.invoices){if(!(Test-UpdateInteger $i.amount)){throw 'Valor de nota invalido para comparar'};$record=$State.records|Where-Object id -eq $i.recordId|Select-Object -First 1;if($record){$key=[string]$record.extraction+' / '+[string]$record.taker;$groups[$key].invoices+=[Numerics.BigInteger]::Parse(([decimal]$i.amount).ToString('0',[Globalization.CultureInfo]::InvariantCulture))}}
 $totals=@(foreach($key in @($groups.Keys|Sort-Object)){$g=$groups[$key];[pscustomobject]@{group=$key;records=$g.records;apuracaoCents=[string]$g.apuracao;pixCents=[string]$g.pix;bonusCents=[string]$g.bonus;extraCents=[string]$g.extra;invoiceCents=[string]$g.invoices}})
 return [pscustomobject]@{exists=$true;fingerprint=(Get-TextHash (ConvertTo-Canonical $State));counts=[pscustomobject]@{companies=$companies.Count;records=@($State.records).Count;invoices=@($State.invoices).Count;imports=@($State.imports).Count;events=@($State.events).Count;pending=@($State.pending|Where-Object{$null -ne $_}).Count;nfPending=@($State.nfPending|Where-Object{$null -ne $_}).Count;archived=@($State.deletedApuracoes|Where-Object{$null -ne $_}).Count;locks=@($State.editionLocks|Where-Object{$null -ne $_}).Count};totals=$totals}
}
function Compare-UpdateData($Before,$After) {
 $different=[Collections.Generic.List[string]]::new()
 if($Before.exists -ne $After.exists){$different.Add('existencia da base')}
 foreach($p in $Before.counts.PSObject.Properties){if($p.Value -ne $After.counts.($p.Name)){$different.Add('quantidade: '+$p.Name)}}
 if((ConvertTo-Canonical $Before.totals) -ne (ConvertTo-Canonical $After.totals)){$different.Add('valores por extracao e tomador')}
 if($Before.fingerprint -ne $After.fingerprint){$different.Add('conteudo completo, valores ou vinculos')}
 return [pscustomobject]@{status=$(if($different.Count){'FALHOU'}else{'PASSOU'});at=[DateTime]::UtcNow.ToString('o');before=$Before;after=$After;differences=@($different);scope='Dados JSON completos; PDFs originais nao incluidos'}
}
function Get-StartupDataCheck {
 if(!$UpdateTicket){return $null};if($UpdateTicket -notmatch '^[a-f0-9]{32}$'){throw 'Identificador de verificacao invalido'}
 $requestDir=Assert-UpdateChild (Join-Path $dataDir 'Updates\Requests') (Join-Path $dataDir ('Updates\Requests\'+$UpdateTicket));$reportFile=Join-Path $requestDir 'data-check.json'
 if(Test-Path -LiteralPath $reportFile){return [IO.File]::ReadAllText($reportFile)|ConvertFrom-Json}
 $before=$null;$after=$null;$backup=Join-Path $requestDir 'Backup\estado.json';if(Test-Path -LiteralPath $backup){$before=[IO.File]::ReadAllText($backup)|ConvertFrom-Json};if(Test-Path -LiteralPath $stateFile){$after=[IO.File]::ReadAllText($stateFile)|ConvertFrom-Json;Assert-State $after}
 $result=Compare-UpdateData (Get-UpdateDataSummary $before) (Get-UpdateDataSummary $after);Write-AtomicJson $reportFile $result;return $result
}

function Prepare-AppUpdate($Request) {
 $current=$null;$revision=0
 if(Test-Path -LiteralPath $stateFile){$current=[IO.File]::ReadAllText($stateFile)|ConvertFrom-Json;Assert-State $current;$revision=$current.revision}
 if(!(Test-UpdateInteger $Request.revision) -or $Request.revision -ne $revision){throw 'Os dados mudaram em outra aba. Recarregue antes de atualizar.'}
 $check=Get-UpdateCheck
 if($check.status -ne 'available' -or $Request.digest -ne $check.digest -or $Request.version -ne $check.version){throw 'A publicacao mudou ou nao ha versao nova. Verifique novamente.'}
 $trust=Get-UpdateTrust;$config=Get-SyncConfig;$folder=Join-Path $config.folder 'Atualizacoes-Navegador-V2'
 $verified=Read-UpdateManifest (Join-Path $folder 'manifesto.json') $trust;$release=$verified.release
 if($verified.digest -ne $Request.digest -or $release.version -ne $Request.version){throw 'A publicacao mudou durante a verificacao. Consulte novamente.'}
 $package=Join-Path $folder $release.package
 Assert-UpdatePackage $package $release
 $id=[Guid]::NewGuid().ToString('N');$requests=Join-Path $dataDir 'Updates\Requests';New-Item -ItemType Directory -Path $requests -Force|Out-Null
 $requestDir=Assert-UpdateChild $requests (Join-Path $requests $id);New-Item -ItemType Directory -Path $requestDir|Out-Null
 $localPackage=Join-Path $requestDir 'package.zip';[IO.File]::Copy($package,$localPackage,$false);Assert-UpdatePackage $localPackage $release
 [IO.File]::WriteAllText((Join-Path $requestDir 'manifesto.json'),$verified.manifestText,[Text.UTF8Encoding]::new($false))
 Write-AtomicJson (Join-Path $requestDir 'UpdateTrust.json') $trust
 $staged=Expand-UpdatePackage $localPackage (Join-Path $requestDir 'validation') $release $trust
 $syncResult=Backup-AndSyncBeforeUpdate $requestDir $revision
 if(Test-Path -LiteralPath $stateFile){$current=[IO.File]::ReadAllText($stateFile)|ConvertFrom-Json;Assert-State $current;$revision=$current.revision}
 $backup=Join-Path $requestDir 'Backup';New-Item -ItemType Directory -Path $backup|Out-Null
 $hashes=@{};foreach($name in @('estado.json','sync-config.json','sync-base.json','auto-sync.json','ultimo-estado.json','financial-audit.jsonl')){ $from=Join-Path $dataDir $name;if(Test-Path -LiteralPath $from){[IO.File]::Copy($from,(Join-Path $backup $name),$false);$hashes[$name]=(Get-AppFileHash -LiteralPath $from -Algorithm SHA256).Hash} }
 $store=Get-UpdateStore;$pointer=Join-Path $store 'current-install.json';if(Test-Path -LiteralPath $pointer){[IO.File]::Copy($pointer,(Join-Path $backup 'current-install.json'),$false)}
 # Copia os PDFs monitorados para nao desaparecerem da lista na nova instalacao.
 $noteCopy=Join-Path $requestDir 'Notes';New-Item -ItemType Directory -Path $noteCopy|Out-Null
 if(Test-Path -LiteralPath $notesDir){foreach($note in Get-ChildItem -LiteralPath $notesDir -Filter '*.pdf' -File){[IO.File]::Copy($note.FullName,(Join-Path $noteCopy $note.Name),$false)}}
 foreach($helper in @('Updater.ps1','Updates.ps1','Sync.ps1')){[IO.File]::Copy((Join-Path $base $helper),(Join-Path $requestDir $helper),$false)}
 $baseline=Get-UpdateDataSummary $current;Write-AtomicJson (Join-Path $requestDir 'data-before.json') $baseline
 $job=[pscustomobject]@{dataSummary=$baseline;format=1;id=$id;dataDir=$dataDir;store=$store;requestDir=$requestDir;previousInstall=$base;previousVersion=$trust.version;parentProcessId=$PID;port=$Port;revision=$revision;version=$release.version;backup=$backup;hashes=$hashes}
 $jobFile=Join-Path $requestDir 'request.json';Write-AtomicJson $jobFile $job
 Set-UpdateStatus 'prepared' 'Pacote verificado, backup criado e dados sincronizados com a pasta local do Drive.' @{id=$id;version=$release.version;backup=$backup}
 return @{jobFile=$jobFile;id=$id;version=$release.version;backup=$backup;previousInstall=$base}
}
function Start-AppUpdateWorker([string]$JobFile) {
 $helper=Join-Path ([IO.Path]::GetDirectoryName($JobFile)) 'Updater.ps1'
 $arguments='-NoProfile -ExecutionPolicy Bypass -File '+(Quote-UpdateArgument $helper)+' -RequestFile '+(Quote-UpdateArgument $JobFile)
 $worker=Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments -WindowStyle Hidden -PassThru -ErrorAction Stop
 $header=[IO.File]::ReadAllText($JobFile)|ConvertFrom-Json
 Set-UpdateStatus 'waiting' 'Aguardando encerramento do servidor anterior...' @{id=$header.id;version=$header.version;workerProcessId=$worker.Id;workerStartedAt=$worker.StartTime.ToUniversalTime().ToString('o')}
 return $worker.Id
}
function Get-AppRuntime {
 $dataCheck=Get-StartupDataCheck;if($dataCheck -and $dataCheck.status -ne 'PASSOU'){throw 'A comparacao dos dados apos atualizar falhou. A versao nao sera liberada.'}
 $trust=Get-UpdateTrust;$status=Get-UpdateStatus;$ready=$true
 if($UpdateTicket){$ready=($status.id -eq $UpdateTicket -and $status.status -eq 'complete')}
 $revision=0;if(Test-Path -LiteralPath $stateFile){$s=[IO.File]::ReadAllText($stateFile)|ConvertFrom-Json;$revision=$s.revision}
 return @{version=$trust.version;ready=$ready;revision=$revision;updateStatus=$status.status;dataCheck=$dataCheck}
}
function Assert-UpdateReady { if($UpdateTicket -and !(Get-AppRuntime).ready){throw 'Atualizacao em conclusao. Aguarde antes de alterar dados.'} }
