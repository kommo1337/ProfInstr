param(
    [Parameter(Mandatory = $true)][string]$PdfPath,
    [Parameter(Mandatory = $true)][string]$OutDir,
    [int]$MaxPages = 6
)
[Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType=WindowsRuntime] | Out-Null
Add-Type -AssemblyName System.Runtime.WindowsRuntime

function Await-Op($AsyncOp) {
    $m = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and -not $_.IsGenericMethod -and $_.GetParameters().Count -eq 1
    })[0]
    $task = $m.Invoke($null, @($AsyncOp))
    $task.Wait()
}

function Await-Result($AsyncOp, [Type]$ResultType) {
    $m = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1
    })[0]
    $task = $m.MakeGenericMethod($ResultType).Invoke($null, @($AsyncOp))
    $task.Wait()
    return $task.Result
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$file = Await-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync((Resolve-Path $PdfPath).Path)) ([Windows.Storage.StorageFile])
$doc = Await-Result ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
$count = [int]$doc.PageCount
Write-Host "PDF_PAGES=$count"
$limit = [Math]::Min($count, $MaxPages)
for ($i = 0; $i -lt $limit; $i++) {
    $page = $doc.GetPage([uint32]$i)
    $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
    $opts = New-Object Windows.Data.Pdf.PdfPageRenderOptions
    $opts.DestinationWidth = [uint32]1240
    Await-Op ($page.RenderToStreamAsync($stream, $opts))

    $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
    [void](Await-Result ($reader.LoadAsync([uint32]$stream.Size)) ([System.UInt32]))
    $bytes = New-Object byte[] ($stream.Size)
    $reader.ReadBytes($bytes)
    $outFile = Join-Path $OutDir ("page-" + ($i + 1) + ".png")
    [System.IO.File]::WriteAllBytes($outFile, $bytes)

    $reader.Dispose()
    $stream.Dispose()
    $page.Dispose()
    Write-Host "RENDERED $outFile"
}
