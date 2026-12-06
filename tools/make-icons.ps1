# Generates the app icons (PNG) with System.Drawing. Run: powershell -File tools/make-icons.ps1
# "Chalk & Iron" palette: plate-yellow tile with a graphite barbell, the same mark as the in-app logo
# (icons.js 'barbell': 24-unit grid, round caps). Full-bleed so iOS/Android can round or mask the corners.
Add-Type -AssemblyName System.Drawing
$dir = Join-Path $PSScriptRoot '..\app\icons'
New-Item -ItemType Directory -Force $dir | Out-Null

$yellow   = [System.Drawing.Color]::FromArgb(242, 193, 78)   # --accent  #f2c14e
$graphite = [System.Drawing.Color]::FromArgb(20, 21, 24)     # --bg      #141518

foreach ($size in 180, 192, 512) {
  # draw at 4x and scale down for clean anti-aliased edges
  $big = $size * 4
  $bmp = New-Object System.Drawing.Bitmap $big, $big
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear($yellow)

  # glyph spans x 2.3..21.7 of the 24-unit grid (incl. round caps); make it ~62% of the icon width
  $u = 0.62 * $big / 19.4
  $ox = ($big - 24 * $u) / 2; $oy = ($big - 24 * $u) / 2
  $pen = New-Object System.Drawing.Pen ($graphite, [float](2.4 * $u))
  $pen.StartCap = 'Round'; $pen.EndCap = 'Round'
  $line = { param($x1, $y1, $x2, $y2) $g.DrawLine($pen, [float]($ox + $x1 * $u), [float]($oy + $y1 * $u), [float]($ox + $x2 * $u), [float]($oy + $y2 * $u)) }
  & $line 6.5 12 17.5 12    # bar
  & $line 6.5 6.5 6.5 17.5  # inner plates
  & $line 17.5 6.5 17.5 17.5
  & $line 3.5 9 3.5 15      # outer plates
  & $line 20.5 9 20.5 15

  $out = New-Object System.Drawing.Bitmap $size, $size
  $g2 = [System.Drawing.Graphics]::FromImage($out)
  $g2.InterpolationMode = 'HighQualityBicubic'; $g2.PixelOffsetMode = 'HighQuality'
  $g2.DrawImage($bmp, 0, 0, $size, $size)
  $out.Save((Join-Path $dir "icon-$size.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g2.Dispose(); $out.Dispose(); $pen.Dispose(); $g.Dispose(); $bmp.Dispose()
}
"icons written to $dir"
