# Generates the app icons (PNG) with System.Drawing. Run: powershell -File tools/make-icons.ps1
Add-Type -AssemblyName System.Drawing
$dir = Join-Path $PSScriptRoot '..\app\icons'
New-Item -ItemType Directory -Force $dir | Out-Null
foreach ($size in 180, 192, 512) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::FromArgb(17, 20, 24))
  $s = $size / 100.0
  $red = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 90, 78))
  $white = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(238, 241, 244))
  # dumbbell: bar + plates
  $g.FillRectangle($white, [float](22*$s), [float](46*$s), [float](56*$s), [float](8*$s))
  $g.FillRectangle($red, [float](14*$s), [float](30*$s), [float](10*$s), [float](40*$s))
  $g.FillRectangle($red, [float](76*$s), [float](30*$s), [float](10*$s), [float](40*$s))
  $g.FillRectangle($red, [float](26*$s), [float](36*$s), [float](7*$s), [float](28*$s))
  $g.FillRectangle($red, [float](67*$s), [float](36*$s), [float](7*$s), [float](28*$s))
  $bmp.Save((Join-Path $dir "icon-$size.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}
"icons written to $dir"
