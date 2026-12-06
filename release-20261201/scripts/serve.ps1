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

# ---- 归档接口令牌：每次启动随机生成，写进 dist ----
# 恶意网站能跨站发「简单请求」但读不到回包（无 CORS 头），
# 所以令牌放在同源才能读到的文件里；/api/save 校验令牌，挡掉跨站 blind write。
$archiveToken = [guid]::NewGuid().ToString('N')
[IO.File]::WriteAllText((Join-Path $dist 'archive-token.txt'), $archiveToken)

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
Write-Host '  · 数据存在程序目录同级的「排班台数据\排班数据.json」，换电脑把它一起拷走' -ForegroundColor DarkGray
Write-Host '  · 这个黑窗口不要关，关了排班台就停了' -ForegroundColor DarkGray
Write-Host '  · 要退出：在这个窗口按 Ctrl+C，或直接关掉窗口' -ForegroundColor DarkGray
Write-Host ''

Start-Sleep -Milliseconds 400
Start-Process $url

# ---- 主循环 ----
while ($listener.IsListening) {
  try {
    $ctx = $listener.GetContext()

    # ---- 归档保存接口：把 xlsx 写到 归档文件夹\月份\ 下 ----
    if ($ctx.Request.Url.AbsolutePath -eq '/api/save' -and $ctx.Request.HttpMethod -eq 'POST') {
      try {
        $reader = New-Object IO.StreamReader($ctx.Request.InputStream, [Text.Encoding]::UTF8)
        $bodyText = $reader.ReadToEnd()
        $reader.Close()
        $payload = $bodyText | ConvertFrom-Json
        if ([string]$payload.token -ne $archiveToken) { throw '令牌无效' }
        if ([string]$payload.month -notmatch '^\d{4}-\d{2}$') { throw '月份格式非法' }
        $baseDir = if ([string]::IsNullOrWhiteSpace([string]$payload.dir)) { Join-Path (Split-Path $root -Parent) '排班归档' } else { [string]$payload.dir }
        # 归档目录取规范化绝对路径；拒绝含 .. 的相对写法
        $baseDir = [IO.Path]::GetFullPath($baseDir)
        $safeName = [IO.Path]::GetFileName([string]$payload.name)
        if ([string]::IsNullOrWhiteSpace($safeName)) { throw '文件名非法' }
        $monthDir = Join-Path $baseDir ([string]$payload.month)
        [IO.Directory]::CreateDirectory($monthDir) | Out-Null
        $target = Join-Path $monthDir $safeName
        [IO.File]::WriteAllBytes($target, [Convert]::FromBase64String([string]$payload.base64))
        $json = [Text.Encoding]::UTF8.GetBytes((@{ ok = $true; path = $target } | ConvertTo-Json -Compress))
        Send-Response $ctx $json 'application/json; charset=utf-8' 200
      } catch {
        try {
          $json = [Text.Encoding]::UTF8.GetBytes((@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress))
          Send-Response $ctx $json 'application/json; charset=utf-8' 500
        } catch {}
      } finally {
        try { $ctx.Response.Close() } catch {}
      }
      continue
    }

    # ---- 数据文件接口：排班数据存到程序目录同级的「排班台数据」文件夹 ----
    # 这样反复启动、换端口都读同一份数据；更新程序只替换程序文件夹，不动这个数据文件夹。
    if ($ctx.Request.Url.AbsolutePath -eq '/api/data') {
      try {
        $dataDir  = Join-Path (Split-Path -Parent $root) '排班台数据'
        $dataFile = Join-Path $dataDir '排班数据.json'
        if ($ctx.Request.HttpMethod -eq 'GET') {
          if (Test-Path -LiteralPath $dataFile) {
            $raw = [IO.File]::ReadAllText($dataFile, [Text.Encoding]::UTF8)
            $obj = $raw | ConvertFrom-Json
            if ($null -ne $obj.savedAt -and $null -ne $obj.data) {
              $json = [Text.Encoding]::UTF8.GetBytes((@{ ok = $true; path = $dataFile; savedAt = [long]$obj.savedAt; data = $obj.data } | ConvertTo-Json -Depth 50 -Compress))
            } else {
              $json = [Text.Encoding]::UTF8.GetBytes((@{ ok = $true; path = $dataFile; savedAt = 0; data = $obj } | ConvertTo-Json -Depth 50 -Compress))
            }
          } else {
            $json = [Text.Encoding]::UTF8.GetBytes((@{ ok = $false; path = $dataFile } | ConvertTo-Json -Compress))
          }
          Send-Response $ctx $json 'application/json; charset=utf-8' 200
        } elseif ($ctx.Request.HttpMethod -eq 'POST') {
          $reader = New-Object IO.StreamReader($ctx.Request.InputStream, [Text.Encoding]::UTF8)
          $bodyText = $reader.ReadToEnd()
          $reader.Close()
          $payload = $bodyText | ConvertFrom-Json
          if ([string]$payload.token -ne $archiveToken) { throw '令牌无效' }
          if ($null -eq $payload.data) { throw '数据为空' }
          [IO.Directory]::CreateDirectory($dataDir) | Out-Null
          $savedAt = 0
          if ($null -ne $payload.savedAt) { $savedAt = [long]$payload.savedAt }
          if ($savedAt -le 0) { $savedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
          $doc = @{ savedAt = $savedAt; data = $payload.data }
          $text = $doc | ConvertTo-Json -Depth 50
          $tmp = $dataFile + '.tmp'
          [IO.File]::WriteAllText($tmp, $text, (New-Object Text.UTF8Encoding($false)))
          Move-Item -LiteralPath $tmp -Destination $dataFile -Force
          $json = [Text.Encoding]::UTF8.GetBytes((@{ ok = $true; path = $dataFile } | ConvertTo-Json -Compress))
          Send-Response $ctx $json 'application/json; charset=utf-8' 200
        } else {
          Send-Response $ctx ([Text.Encoding]::UTF8.GetBytes('{"ok":false}')) 'application/json; charset=utf-8' 405
        }
      } catch {
        try {
          $json = [Text.Encoding]::UTF8.GetBytes((@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress))
          Send-Response $ctx $json 'application/json; charset=utf-8' 500
        } catch {}
      } finally {
        try { $ctx.Response.Close() } catch {}
      }
      continue
    }

    $rel = $ctx.Request.Url.AbsolutePath.TrimStart('/')
    if ($rel -eq '') { $rel = 'index.html' }
    $rel = [uri]::UnescapeDataString($rel)

    # 先规范化再比较：Join-Path 不消解 '..'，直接 StartsWith 会被穿越绕过
    $full = [IO.Path]::GetFullPath((Join-Path $dist ($rel -replace '/', '\')))
    $distFull = [IO.Path]::GetFullPath($dist)
    if (-not $full.StartsWith($distFull, [StringComparison]::OrdinalIgnoreCase)) {
      throw '非法路径'
    }
    if (-not (Test-Path -LiteralPath $full) -or (Get-Item -LiteralPath $full).PSIsContainer) {
      $full = $index   # 找不到就回首页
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
