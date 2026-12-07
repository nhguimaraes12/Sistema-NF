if(!$DesktopEvaluation){throw 'A copia de avaliacao nao substitui a base principal.'}
if($headers['origin'] -ne $url.TrimEnd('/')){throw 'Origem recusada'}
$length=[int]$headers['content-length'];if($length -lt 1 -or $length -gt 31000000){throw 'Copia vazia ou excede 30 MB'}
$input=New-Object byte[] $length;$offset=0
while($offset -lt $length){$n=$stream.Read($input,$offset,$length-$offset);if($n -le 0){throw 'Copia incompleta'};$offset+=$n}
$copy=[Text.Encoding]::UTF8.GetString($input)|ConvertFrom-Json;Assert-State $copy
$sourceFingerprint=Get-StateFingerprint $copy
$revision=0;if(Test-Path -LiteralPath $stateFile){$old=[IO.File]::ReadAllText($stateFile)|ConvertFrom-Json;$revision=$old.revision;[IO.File]::Copy($stateFile,(Join-Path $backupDir ('antes-copia-'+[Guid]::NewGuid().ToString('N')+'.json')),$false)}
$copy.revision=$revision+1
if((Get-StateFingerprint $copy) -ne $sourceFingerprint){throw 'Conteudo da copia divergiu'}
Write-AtomicJson $stateFile $copy
$saved=[IO.File]::ReadAllText($stateFile)|ConvertFrom-Json;Assert-State $saved
if((Get-StateFingerprint $saved) -ne $sourceFingerprint){throw 'Conferencia da copia falhou'}
$summary=Get-UpdateDataSummary $saved
$mime='application/json; charset=utf-8';$bytes=[Text.Encoding]::UTF8.GetBytes((@{status='PASSOU';counts=$summary.counts;sourceFingerprint=$sourceFingerprint;copiedFingerprint=(Get-StateFingerprint $saved)}|ConvertTo-Json -Depth 12 -Compress))
