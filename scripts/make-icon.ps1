Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 1024, 1024
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.Clear([System.Drawing.ColorTranslator]::FromHtml('#F3F7FF'))
$brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush((New-Object System.Drawing.Rectangle(120,100,780,820)), ([System.Drawing.ColorTranslator]::FromHtml('#4FC3FF')), ([System.Drawing.ColorTranslator]::FromHtml('#0750C8')), 70)
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$path.AddBezier(512, 90, 320, 330, 180, 470, 180, 660)
$path.AddBezier(180, 660, 180, 845, 330, 930, 512, 930)
$path.AddBezier(512, 930, 694, 930, 844, 845, 844, 660)
$path.AddBezier(844, 660, 844, 470, 704, 330, 512, 90)
$g.FillPath($brush, $path)
$pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(210,255,255,255)), 34
$g.DrawArc($pen, 300, 430, 160, 280, 110, 95)
$bmp.Save('C:\ProfInstr\src-tauri\app-icon.png', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
