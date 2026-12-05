# Сборка установщика Stepchess Auto-Solver (Windows).
# Нужен только встроенный .NET Framework 4.x (csc.exe) — ничего ставить не требуется.
#
#   powershell -ExecutionPolicy Bypass -File installer/build.ps1
#
# Результат: dist\StepchessAutoSolver-<версия>-setup.zip
#   ├─ StepchessAutoSetup.exe   (мастер установки, payload внутри)
#   └─ УСТАНОВКА.txt

$ErrorActionPreference = 'Stop'
$root  = Split-Path -Parent $PSScriptRoot
$ver   = (Get-Content (Join-Path $root 'manifest.json') -Raw | ConvertFrom-Json).version
$csc   = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$fw    = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319'

if (-not (Test-Path $csc)) { throw "не найден csc.exe: $csc" }

$build = Join-Path $root 'build'
$stage = Join-Path $build 'payload'
$dist  = Join-Path $root 'dist'
if (Test-Path $build) { Remove-Item $build -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null
New-Item -ItemType Directory -Path $dist  -Force | Out-Null

# --- 1. payload: только файлы расширения ------------------------------------
$items = @('manifest.json', 'background', 'content', 'offscreen', 'popup', 'engine', 'icons', 'README.md', 'CHANGELOG.md')
foreach ($i in $items) {
  $src = Join-Path $root $i
  if (Test-Path $src) { Copy-Item $src -Destination $stage -Recurse -Force }
}
if (-not (Test-Path (Join-Path $stage 'manifest.json'))) { throw 'payload: нет manifest.json' }

$payload = Join-Path $build 'payload.zip'
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $payload, [System.IO.Compression.CompressionLevel]::Optimal, $false)
"payload: {0:N2} MB" -f ((Get-Item $payload).Length / 1MB)

# --- 2. иконка exe (PNG -> ICO) ---------------------------------------------
Add-Type -AssemblyName System.Drawing
function New-Ico([string]$png, [string]$ico) {
  $bytes = [System.IO.File]::ReadAllBytes($png)
  $img = [System.Drawing.Image]::FromFile($png)
  $w = [byte]$img.Width
  $h = [byte]$img.Height
  $img.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter($ms)
  $bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]1)
  $bw.Write($w); $bw.Write($h); $bw.Write([Byte]0); $bw.Write([Byte]0)
  $bw.Write([UInt16]1); $bw.Write([UInt16]32)
  $bw.Write([UInt32]$bytes.Length); $bw.Write([UInt32]22)
  $bw.Write($bytes); $bw.Flush()
  [System.IO.File]::WriteAllBytes($ico, $ms.ToArray())
  $bw.Dispose(); $ms.Dispose()
}
$ico = Join-Path $build 'app.ico'
New-Ico (Join-Path $root 'icons\icon48.png') $ico

# --- 3. компиляция установщика ----------------------------------------------
$exe = Join-Path $build 'StepchessAutoSetup.exe'
$cargs = @('/nologo', '/target:winexe', '/platform:anycpu', '/optimize+')
$cargs += "/out:$exe"
$cargs += "/resource:$payload,payload.zip"
$cargs += "/win32icon:$ico"
foreach ($dll in 'System.dll','System.Core.dll','System.Drawing.dll','System.Windows.Forms.dll','System.IO.Compression.dll','System.IO.Compression.FileSystem.dll') {
  $cargs += "/r:" + (Join-Path $fw $dll)
}
$cargs += (Join-Path $PSScriptRoot 'StepchessAutoSetup.cs')

Write-Host "csc ..."
$out = & $csc @cargs 2>&1
if ($out) { $out | Out-String | Write-Host }
if (-not (Test-Path $exe)) { throw 'компиляция не удалась' }
"exe: {0:N2} MB" -f ((Get-Item $exe).Length / 1MB)

# --- 4. архив для раздачи ---------------------------------------------------
$readme = @"
Stepchess Auto-Solver — установка расширения
============================================

1. Распакуйте архив в любую папку.
2. Запустите StepchessAutoSetup.exe.
3. Выберите браузер (Chrome, Edge, Яндекс Браузер, Opera, Vivaldi, Brave, Chromium).
4. Нажмите «Установить и открыть браузер».
5. В открывшейся странице расширений:
      • включите «Режим разработчика» (Developer mode);
      • нажмите «Загрузить распакованное» (Load unpacked);
      • выберите папку, которую покажет установщик
        (%LOCALAPPDATA%\StepchessAutoSolver\extension).

Почему нельзя совсем автоматически
----------------------------------
Chrome и Edge намеренно запрещают установку расширений в обход официального
магазина (защита от вредоносных расширений), поэтому загрузить распакованное
расширение программно нельзя — остаются два клика вручную.

Официальный способ без этих кликов — публикация в Chrome Web Store
(или MS Edge Add-ons): тогда установка идёт одним нажатием из магазина.

После установки
---------------
Откройте задачу на stepchess.ru — справа снизу появится панель
«Stepchess Auto» с кнопкой «Авторешение».

Удаление
--------
«Параметры → Приложения → Stepchess Auto-Solver»,
либо: "%LOCALAPPDATA%\StepchessAutoSolver\StepchessAutoSetup.exe" --uninstall
Само расширение после этого нужно убрать на странице расширений браузера.
"@
$readmePath = Join-Path $build 'УСТАНОВКА.txt'
[System.IO.File]::WriteAllText($readmePath, $readme, (New-Object System.Text.UTF8Encoding($true)))

$stageDist = Join-Path $build 'dist'
New-Item -ItemType Directory -Path $stageDist -Force | Out-Null
Copy-Item $exe $stageDist
Copy-Item $readmePath $stageDist
$zip = Join-Path $dist ("StepchessAutoSolver-{0}-setup.zip" -f $ver)
if (Test-Path $zip) { Remove-Item $zip -Force }
[System.IO.Compression.ZipFile]::CreateFromDirectory($stageDist, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
"архив: {0}  ({1:N2} MB)" -f $zip, ((Get-Item $zip).Length / 1MB)
