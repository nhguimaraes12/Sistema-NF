param([string]$InstallRoot='')
$ErrorActionPreference='Stop'
if(!$InstallRoot){$InstallRoot=Join-Path $env:LOCALAPPDATA 'Sistema-Apuracao-NFs-V2'}
$root=[IO.Path]::GetFullPath($InstallRoot).TrimEnd('\')
$pointer=Join-Path $root 'current-install.json'
if(!(Test-Path -LiteralPath $pointer -PathType Leaf)){throw 'Instalacao V2 nao encontrada.'}
$current=[IO.File]::ReadAllText($pointer)|ConvertFrom-Json
$app=[IO.Path]::GetFullPath($current.path).TrimEnd('\')
if(!$app.StartsWith((Join-Path $root 'Versions')+'\',[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($app) -ne 'Sistema-Apuracao-NFs'){throw 'Caminho da instalacao invalido.'}
$walk=$app;while($walk){if((Get-Item -Force -LiteralPath $walk).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Caminho com redirecionamento nao permitido.'};$next=Split-Path $walk -Parent;if($next -eq $walk){break};$walk=$next}
$data=Join-Path $root 'Dados';$guard=$null
try{
 try{$guard=[IO.File]::Open((Join-Path $data 'aplicativo.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}catch{throw 'Feche a janela CMD do sistema e tente novamente. Nenhum arquivo foi alterado.'}
 $target=Join-Path $app 'Sync.ps1'
 $old=(Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
 if($old -eq '39705bf13d5f5415e574a31898e01ebbea0a1db89610110de62ba65dc488d59a'){Write-Host 'Reparo ja aplicado. Reabra o sistema e clique Verificar atualizacao.';return}
 if($old -ne '5aed2d77f403050800dc65b4e0d2507f156629a60c6c8c1c1ac63048b0618da5'){throw 'Versao do sincronizador diferente da prevista. Nada foi substituido.'}
 $envelope=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'manifesto.json'))|ConvertFrom-Json
 $rsa=[Security.Cryptography.RSACryptoServiceProvider]::new();$rsa.PersistKeyInCsp=$false
 try{$rsa.FromXmlString('<RSAKeyValue><Modulus>u2SxPLwrKCbmjxolmzhdIUYFNPdyic4DcI2T8OflPDrQogUXJFitIpNeHb71s7S4iXEwGaGF8ZTc2JnanemnKwNEDNMTTeskhSSFOcKH3offQtrDcLPRL7NL3mb83jLpSgYyial8WwFt27sSsjFDUZij5r+OQq6tKqty+t7PcTTetkBZg4bCleXrxa/E6Pk503esS8/NvWZzbycR4dP3TPMc1d+shBGFfdFwB6MJyWFNf+mhn5+5/BhaqP6NP6S9LInpx8tCVXu0bfRp9Nnf0J5xPQgIrErExJkkkyiXmCdfB69y+os4Suk6ZJSjo+lajEGLyZgDGWGSOJDYFTcblasAaFwZiXA0T3ZRbG7Hfd1H7MaZJeDmLYN0jAGzVn0NMUQKOW8L4mddW1TfrQjz0VmqOnlIKDPNZhN74xhOIVN1jT1kfEZVHeo2Rfhe03Dh6W0wO+CV1QQFAX2sq26fNQRYrjLfF9uUVdzYWYXJYL8hSfPjncP9I8ESJVLETGKK1dRI32cam76bLsLDL6iF2YB0nHIkexsyrwGN136DCHJeAOuqpbyKCg8WEadBNt4e4/RHlZdKDbEpdPjeCr8AfWRiU/xduu5ABz3l1MtiUWt3nhAbX4p8SyOxFoHwgAapxav6JiqZd1d+jo3HhNYut05EKIUd3EWczvMeY7EBss0=</Modulus><Exponent>AQAB</Exponent></RSAKeyValue>');if(!$rsa.VerifyData([Text.Encoding]::UTF8.GetBytes($envelope.payload),'SHA256',[Convert]::FromBase64String($envelope.signature))){throw 'Assinatura invalida.'}}finally{$rsa.Dispose()}
 $release=$envelope.payload|ConvertFrom-Json
 if($release.version -ne '1.50.6' -or $release.package -ne 'Sistema-Apuracao-NFs-1.50.6.zip'){throw 'Pacote incorreto.'}
 $package=Join-Path $PSScriptRoot $release.package
 if((Get-Item -LiteralPath $package).Length -ne $release.bytes -or (Get-FileHash -LiteralPath $package).Hash.ToLowerInvariant() -ne $release.sha256){throw 'Pacote incompleto ou alterado.'}
 Add-Type -AssemblyName System.IO.Compression.FileSystem
 $zip=[IO.Compression.ZipFile]::OpenRead($package)
 try{$entry=$zip.GetEntry('Sistema-Apuracao-NFs/Sync.ps1');if(!$entry){throw 'Sincronizador ausente.'};$stream=$entry.Open();$memory=[IO.MemoryStream]::new();try{$stream.CopyTo($memory);$bytes=$memory.ToArray()}finally{$stream.Dispose();$memory.Dispose()}}finally{$zip.Dispose()}
 $sha=[Security.Cryptography.SHA256]::Create();try{$hash=([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
 if($hash -ne '39705bf13d5f5415e574a31898e01ebbea0a1db89610110de62ba65dc488d59a'){throw 'Sincronizador nao corresponde ao reparo.'}
 $backup=Join-Path $root ('Reparos\Sync-'+[DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')+'-'+[Guid]::NewGuid().ToString('N').Substring(0,8))
 [void][IO.Directory]::CreateDirectory($backup)
 foreach($name in @('estado.json','sync-base.json','sync-config.json','financial-audit.jsonl')){$from=Join-Path $data $name;if(Test-Path -LiteralPath $from){$to=Join-Path $backup $name;Copy-Item -LiteralPath $from -Destination $to;if((Get-FileHash -LiteralPath $from).Hash -ne (Get-FileHash -LiteralPath $to).Hash){throw 'Backup nao conferiu. Reparo cancelado.'}}}
 $temp=Join-Path $backup 'Sync-novo.tmp';[IO.File]::WriteAllBytes($temp,$bytes)
 [IO.File]::Replace($temp,$target,(Join-Path $backup 'Sync-anterior.ps1'))
 Write-Host 'Reparo aplicado. Copias preservadas em:' $backup
 Write-Host 'Reabra INICIAR_APP.bat. Sincronize e clique Verificar atualizacao para instalar 1.50.6.'
}finally{if($guard){$guard.Dispose()}}
