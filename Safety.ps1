function Test-RecoveryCopy($Snapshot) {
 $beforeLive=if(Test-Path -LiteralPath $stateFile){(Get-AppFileHash -LiteralPath $stateFile -Algorithm SHA256).Hash}else{''}
 try {
  Assert-State $Snapshot
  $root=Join-Path $dataDir 'Diagnostics';foreach($dir in @($root,(Join-Path $root 'RecoveryTests'))){if(Test-Path -LiteralPath $dir){if((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Pasta de teste nao pode ser atalho de sistema'}}else{New-Item -ItemType Directory -Path $dir|Out-Null}}
  $isolated=Join-Path (Join-Path $root 'RecoveryTests') ([Guid]::NewGuid().ToString('N'));New-Item -ItemType Directory -Path $isolated|Out-Null
  $expected=Get-UpdateDataSummary $Snapshot;$copy=Join-Path $isolated 'estado.json';Write-AtomicJson $copy $Snapshot;$restored=[IO.File]::ReadAllText($copy)|ConvertFrom-Json;Assert-State $restored
  $comparison=Compare-UpdateData $expected (Get-UpdateDataSummary $restored)
  $afterLive=if(Test-Path -LiteralPath $stateFile){(Get-AppFileHash -LiteralPath $stateFile -Algorithm SHA256).Hash}else{''}
  if($beforeLive -ne $afterLive){throw 'A base ativa mudou durante o teste; resultado inconclusivo'}
  $report=[pscustomobject]@{status=$comparison.status;at=[DateTime]::UtcNow.ToString('o');testFolder=$isolated;activeBaseUnchanged=$true;comparison=$comparison;scope='Copia JSON restaurada e relida em pasta isolada. Nao testa PDFs originais nem substitui a base ativa.'};Write-AtomicJson (Join-Path $isolated 'resultado.json') $report;return $report
 }catch{return [pscustomobject]@{status='FALHOU';at=[DateTime]::UtcNow.ToString('o');error=$_.Exception.Message;activeBaseUnchanged=($beforeLive -eq $(if(Test-Path -LiteralPath $stateFile){(Get-AppFileHash -LiteralPath $stateFile -Algorithm SHA256).Hash}else{''}));scope='A base ativa nao foi restaurada nem substituida pelo teste'}}
}
function Get-LastDataCheck {
 $status=Get-UpdateStatus
 if($status.id -match '^[a-f0-9]{32}$'){$file=Join-Path $dataDir ('Updates\Requests\'+$status.id+'\data-check.json');if(Test-Path -LiteralPath $file){$report=[IO.File]::ReadAllText($file)|ConvertFrom-Json;if($status.status -in @('failed','rolled_back')){return @{status='FALHOU';message=('Atualizacao nao concluida: '+$status.message);comparison=$report;at=$report.at}};Add-Member -InputObject $report -NotePropertyName message -NotePropertyValue 'Comparacao da inicializacao protegida; alteracoes feitas depois do uso nao fazem parte desta prova.' -Force;return $report}}
 if($status.dataCheck){return $status.dataCheck}
 return @{status='NAO TESTADO';message='Nao ha comparacao detalhada registrada para a ultima atualizacao.'}
}
