# 排班台 · 创建桌面快捷方式
#
# 在桌面和「开始菜单」各建一个「排班台」快捷方式，双击即可启动。
# 首次运行「启动排班台.cmd」时会自动建桌面快捷方式，这��脚本可以随时手动再跑一次。

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$cmd  = Join-Path $root '启动排班台.cmd'

if (-not (Test-Path $cmd)) { Write-Host '找不到 启动排班台.cmd' -ForegroundColor Red; Read-Host '按回车关闭'; exit 1 }

$shell = New-Object -ComObject WScript.Shell

function New-Shortcut([string]$dir, [string]$name) {
  $lnk = $shell.CreateShortcut((Join-Path $dir ($name + '.lnk')))
  $lnk.TargetPath       = $cmd
  $lnk.WorkingDirectory = $root
  $lnk.Description      = '排班台 · 本地版（双击启动）'
  $lnk.WindowStyle      = 1
  $lnk.Save()
  Write-Host "  已创建：$dir\$name.lnk" -ForegroundColor DarkGreen
}

New-Shortcut ([Environment]::GetFolderPath('Desktop')) '排班台'

$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
if (Test-Path $startMenu) { New-Shortcut $startMenu '排班台' }

Write-Host ''
Write-Host '  快捷方式已就绪，双击即可启动排班台。' -ForegroundColor Cyan
Read-Host '  按回车键关闭'
