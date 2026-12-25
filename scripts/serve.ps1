# 排班台 · 本地服务器
#
# 零依赖：只用 Windows 自带的 PowerShell HttpListener 把 dist/ 跑起来。
# 不需要装 Node.js、不需要联网、不需要管理员权限。
#
# 用法：双击项目根目录的「启动排班台.cmd」

$ErrorActionPreference = 'Stop'

$root  = Split-Path -Parent $PSScriptRoot          # 项目根目录
$dist  = Join-Path $root 'dist'
$index = Join-Path $dist 'index.html'

if (-not (Test-Path $index)) {
  Write-Host ''
  Write-Host '  找不到 dist\index.html' -ForegroundColor Red
  Write-Host '  这个文件夹里还没有构建产物。' -ForegroundColor Yellow
  Write-Host '  如果你拷的是完整源码，请在这个文件夹打开命令行执行：' -ForegroundColor Yellow
  Write-Host '      npm install' -ForegroundColor Cyan
  Write-Host '      npm run build' -ForegroundColor Cyan
  Write-Host ''
  Read-Host '  按回车键关闭'
  exit 1
}

# ---- 找一个没人占用的端口（默认 4173）----
$listener = $null
$port = 0
foreach ($p in 4173..4199) {
  $try = $null
  try {
    $try = New-Object System.Net.HttpListener
    $try.Prefixes.Add("http://localhost:$p/")
    $try.Start()
    $listener = $try
    $port = $p
    break
  } catch {
    if ($try) { try { $try.Stop() } catch {} }
  }
}

if (-not $listener) {
  Write-Host ''
  Write-Host '  4173~4199 端口都被占用了，请先关掉别的排班台窗口再试。' -ForegroundColor Red
  Write-Host ''
  Read-Host '  按回车键关闭'
  exit 1
}

# ---- 文件类型 ----
$types = @{
  '.html'  = 'text/html; charset=utf-8'
  '.js'    = 'text/javascript; charset=utf-8'
  '.mjs'   = 'text/javascript; charset=utf-8'
  '.css'   = 'text/css; charset=utf-8'
  '.json'  = 'application/json; charset=utf-8'
  '.svg'   = 'image/svg+xml'
  '.png'   = 'image/png'
  '.jpg'   = 'image/jpeg'
  '.jpeg'  = 'image/jpeg'
  '.gif'   = 'image/gif'
  '.ico'   = 'image/x-icon'
  '.webp'  = 'image/webp'
  '.woff'  = 'font/woff'
  '.woff2' = 'font/woff2'
  '.ttf'   = 'font/ttf'
  '.map'   = 'application/json; charset=utf-8'
}

$url = "http://localhost:$port/"

function Send-Response($ctx, [byte[]]$bytes, [string]$type, [int]$status) {
  $ctx.Response.StatusCode = $status
  $ctx.Response.ContentType = $type
  $ctx.Response.ContentLength64 = $bytes.Length
  $ctx.Response.Headers['Cache-Control'] = 'no-store'
  if ($bytes.Length -gt 0) { $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length) }
}

# ---- 首次运行：自动在桌面建快捷方式 ----
try {
  $shortcutPath = Join-Path ([Environment]::GetFolderPath('Desktop')) '排班台.lnk'
  if (-not (Test-Path $shortcutPath)) {
    $shell = New-Object -ComObject WScript.Shell
    $lnk = $shell.CreateShortcut($shortcutPath)
    $lnk.TargetPath = Join-Path $root '启动排班台.cmd'
    $lnk.WorkingDirectory = $root
    $lnk.Description = '排班台 · 本地版（双击启动）'
    $lnk.Save()
    Write-Host '  已在桌面创建快捷方式「排班台」' -ForegroundColor DarkGreen
  }
} catch {
  # 建快捷方式失败不影响使用，静默跳过
}

Write-Host ''
Write-Host '  ┌────────────────────────────────────────┐' -ForegroundColor DarkYellow
Write-Host '  │  排班台已启动                          │' -ForegroundColor DarkYellow
Write-Host '  └────────────────────────────────────────┘' -ForegroundColor DarkYellow
Write-Host ''
Write-Host "  地址：$url" -ForegroundColor Cyan
Write-Host '  浏览器已经帮你打开了，直接用就行。' -ForegroundColor Gray
Write-Host ''
Write-Host '  · 数据存在这台电脑的浏览器里，换电脑要用「导出页 → 导出 JSON 备份」' -ForegroundColor DarkGray
Write-Host '  · 这个黑窗口不要关，关了排班台就停了' -ForegroundColor DarkGray
Write-Host '  · 要退出：在这个窗口按 Ctrl+C，或直接关掉窗口' -ForegroundColor DarkGray
Write-Host ''

Start-Sleep -Milliseconds 400
Start-Process $url

# ---- 主循环 ----
while ($listener.IsListening) {
  try {
    $ctx = $listener.GetContext()
    $rel = $ctx.Request.Url.AbsolutePath.TrimStart('/')
    if ($rel -eq '') { $rel = 'index.html' }
    $rel = [uri]::UnescapeDataString($rel)

    $full = Join-Path $dist ($rel -replace '/', '\')
    if (-not $full.StartsWith($dist, [StringComparison]::OrdinalIgnoreCase)) {
      throw '非法路径'
    }
    if (-not (Test-Path -LiteralPath $full) -or (Get-Item -LiteralPath $full).PSIsContainer) {
      # 找不到资源：只有「浏览器直接打开一个页面」才回首页。
      # 静态资源（js/css/字体）必须回 404 —— 否则浏览器会把 HTML 当 JS 执行，
      # 结果是整页白屏，控制台只报一句语法错误，看不出真实原因。
      $accept = [string]$ctx.Request.Headers['Accept']
      if ($accept -like '*text/html*') { $full = $index } else { throw "找不到文件：$rel" }
    }

    $ext = [IO.Path]::GetExtension($full).ToLower()
    $type = if ($types.ContainsKey($ext)) { $types[$ext] } else { 'application/octet-stream' }
    $bytes = [IO.File]::ReadAllBytes($full)
    Send-Response $ctx $bytes $type 200
  } catch {
    try {
      $body = [Text.Encoding]::UTF8.GetBytes('404 Not Found')
      Send-Response $ctx $body 'text/plain; charset=utf-8' 404
    } catch {}
  } finally {
    try { $ctx.Response.Close() } catch {}
  }
}
