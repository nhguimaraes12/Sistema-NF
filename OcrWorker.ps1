param([string]$ImagePath,[string]$OutputPath,[string]$ImageDirectory)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null=[Windows.Storage.FileAccessMode,Windows.Storage,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$asTask=[System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object{$_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'}|Select-Object -First 1
function Await($Operation,[Type]$Type){$method=$asTask.MakeGenericMethod($Type);$task=$method.Invoke($null,@($Operation));$task.Wait();return $task.Result}
$engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if(!$engine){throw 'Nenhum idioma de OCR disponivel no Windows'}
function Read-OcrImage([string]$ImagePath) {
$file=Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync([IO.Path]::GetFullPath($ImagePath))) ([Windows.Storage.StorageFile])
$stream=Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$bitmap=$null
try {
$decoder=Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap=Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$result=Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$words=@();foreach($line in $result.Lines){foreach($w in $line.Words){$b=$w.BoundingRect;$words+=@{text=$w.Text;x=$b.X;y=$b.Y;width=$b.Width;height=$b.Height}}}
return @{language=$engine.RecognizerLanguage.LanguageTag;width=$bitmap.PixelWidth;height=$bitmap.PixelHeight;text=$result.Text;words=$words}
}finally{if($bitmap){$bitmap.Dispose()};$stream.Dispose()}
}
if($ImageDirectory){
 $readings=@(Get-ChildItem -LiteralPath $ImageDirectory -Filter 'recorte-*.png' -File | Sort-Object Name | ForEach-Object {Read-OcrImage $_.FullName})
 $out=@{readings=$readings}
}else{$out=Read-OcrImage $ImagePath}
[IO.File]::WriteAllText([IO.Path]::GetFullPath($OutputPath),(ConvertTo-Json $out -Depth 10 -Compress),[Text.UTF8Encoding]::new($false))
