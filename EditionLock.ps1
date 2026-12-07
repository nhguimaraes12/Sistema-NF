function Assert-EditionState($s) {
 foreach ($key in @('editionLocks','editionLog')) { if ($null -ne $s.$key -and $s.$key -isnot [array]) { throw 'Dados de fechamento invalidos' } }
 $ids=@{}; $last=@{}
 foreach ($entry in $s.editionLog) {
  if ($null -eq $entry -or $entry.id -isnot [string] -or !$entry.id -or $ids.ContainsKey($entry.id) -or $entry.extraction -isnot [string] -or $entry.extraction -notmatch '^\d+$' -or $entry.type -notin @('close','reopen') -or $entry.token -isnot [string] -or !$entry.token -or $entry.at -isnot [string] -or $entry.reason -isnot [string] -or ($entry.type -eq 'reopen' -and $entry.reason.Trim().Length -lt 3)) { throw 'Historico de fechamento invalido' }
  $date=[DateTime]::MinValue;if (![DateTime]::TryParse($entry.at,[ref]$date)) { throw 'Data de fechamento invalida' }
  $ids[$entry.id]=$true; $last[$entry.extraction]=$entry
 }
 $extractions=@{}
 foreach ($lock in $s.editionLocks) {
  if ($lock.extraction -isnot [string] -or $lock.extraction -notmatch '^\d+$' -or $extractions.ContainsKey($lock.extraction) -or $lock.token -isnot [string] -or !$lock.token -or !$last.ContainsKey($lock.extraction) -or $last[$lock.extraction].type -ne 'close' -or $last[$lock.extraction].token -ne $lock.token -or $last[$lock.extraction].at -ne $lock.at) { throw 'Trava sem fechamento correspondente' }
  $extractions[$lock.extraction]=$true
 }
 foreach ($e in $last.Keys) { if ($last[$e].type -eq 'close' -and !$extractions.ContainsKey($e)) { throw 'Fechamento removido sem reabertura' } }
}
function Get-PendingExtraction($p) { if ($p.detected.extraction) { return [string]$p.detected.extraction };if ($p.suggest.extraction) { return [string]$p.suggest.extraction };return [string]$p.expectedExtraction }
function Get-EditionSlice($s,[string]$Extraction) {
 $rows=@($s.records | Where-Object extraction -eq $Extraction | Sort-Object id);$ids=@{};foreach ($r in $rows) {$ids[$r.id]=$true}
 return [pscustomobject]@{records=$rows;invoices=@($s.invoices | Where-Object {$_.recordId -and $ids.ContainsKey($_.recordId)} | Sort-Object id);imports=@($s.imports | Where-Object {$_.recordId -and $ids.ContainsKey($_.recordId)});pending=@($s.pending | Where-Object {(Get-PendingExtraction $_) -eq $Extraction});nfPending=@($s.nfPending | Where-Object {(Get-PendingExtraction $_) -eq $Extraction});deletedApuracoes=@($s.deletedApuracoes | Where-Object {$_.record.extraction -eq $Extraction})}
}
function Assert-EditionTransition($Before,$Next,[switch]$Synced) {
 Assert-EditionState $Next
 if ($null -eq $Before) { return }
 $oldLog=@($Before.editionLog | Where-Object {$null -ne $_});$newLog=@($Next.editionLog | Where-Object {$null -ne $_})
 if ($newLog.Count -lt $oldLog.Count) { throw 'Historico de fechamento nao pode ser removido. Atualize os dois computadores.' }
 for ($i=0;$i -lt $oldLog.Count;$i++) { if ((ConvertTo-Canonical $oldLog[$i]) -ne (ConvertTo-Canonical $newLog[$i])) { throw 'Historico de fechamento nao pode ser substituido' } }
 foreach ($lock in $Before.editionLocks) {
  $active=@($Next.editionLocks | Where-Object extraction -eq $lock.extraction)
  $reopened=$false;for ($i=$oldLog.Count;$i -lt $newLog.Count;$i++) { $entry=$newLog[$i];if ($entry.type -eq 'reopen' -and $entry.token -eq $lock.token -and $entry.extraction -eq $lock.extraction -and $entry.reason.Trim().Length -ge 3) {$reopened=$true} }
  $same=(ConvertTo-Canonical (Get-EditionSlice $Before $lock.extraction)) -eq (ConvertTo-Canonical (Get-EditionSlice $Next $lock.extraction))
  if (!$reopened) {
   if ($active.Count -ne 1 -or (ConvertTo-Canonical $active[0]) -ne (ConvertTo-Canonical $lock) -or !$same) { throw "Extracao $($lock.extraction) fechada. Reabra com motivo antes de alterar." }
  } elseif (!$Synced -and ($active.Count -gt 0 -or !$same)) { throw 'Primeiro reabra o sorteio; corrija os dados em uma gravacao posterior.' }
 }
}
