Add-Type -AssemblyName System.Drawing
$out = 'C:\ProfInstr\samples-test'
New-Item -ItemType Directory -Force -Path $out | Out-Null
foreach ($n in 1..2) {
  $bmp = New-Object System.Drawing.Bitmap 320, 240
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.ColorTranslator]::FromHtml($(if ($n -eq 1) { '#EAF2FF' } else { '#E9F8EF' })))
  $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($(if ($n -eq 1) { '#1267F2' } else { '#1D8756' })))
  $g.FillEllipse($brush, 70, 30, 180, 180)
  $g.FillRectangle($brush, 120, 60, 80, 170)
  $bmp.Save("$out\test-photo-$n.png", [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}
Write-Host "Test photos created"
