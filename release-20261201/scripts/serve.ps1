# 排班台 · 本地服务器（Win7 / PowerShell 2.0 兼容版）
#
# 零依赖：只用 Windows 自带的 PowerShell + .NET 把 dist/ 跑起来。
# 不需要装 Node.js、不需要联网、不需要管理员权限。
# 兼容 PS2.0（Win7 自带）：JSON 不做解析，数据原文透传（字符串操作），
# 避开 ConvertFrom/To-Json（PS3.0+ 才有）与 JavaScriptSerializer 的循环引用坑。
#
# 用法：双击项目根目录的「启动排班台.cmd」

$ErrorActionPreference = 'Stop'

# 控制台输出保护层：Win7 老式控制台在 65001 代码页下写中文会抛 0x1F 硬错误把进程搞崩。
# 用 Say 包一层，写失败就吞掉，绝不让"显示不了字"拖垮整个服务器。
function Say {
  param(
    [Parameter(Position=0)][string]$Text = '',
    [ConsoleColor]$ForegroundColor
  )
  try {
    if ($ForegroundColor) { Write-Host $Text -ForegroundColor $ForegroundColor }
    else { Write-Host $Text }
  } catch {
    # 控制台输出失败时静默：服务器继续跑，浏览器照常能打开页面
  }
}

# ---- 从 JSON 文本里提取字段（不解析，纯正则，PS2.0 原生支持）----
function Get-JsonStr([string]$json, [string]$key) {
  $m = [regex]::Match($json, '"' + [regex]::Escape($key) + '"\s*:\s*"([^"]*)"')
  if ($m.Success) { return $m.Groups[1].Value }
  return $null
}
function Get-JsonNum([string]$json, [string]$key) {
  $m = [regex]::Match($json, '"' + [regex]::Escape($key) + '"\s*:\s*(-?\d+)')
  if ($m.Success) { return [long]$m.Groups[1].Value }
  return $null
}
# 把一段文本转成 JSON 字符串字面量（用于错误消息里的特殊字符转义）
function Json-Escape([string]$s) {
  if ($null -eq $s) { return '' }
  return $s.Replace('\', '\\').Replace('"', '\"').Replace("`r", '\r').Replace("`n", '\n')
}

# ---- 定位 Chrome（Win7 上默认浏览器可能是 IE9，必须指定 Chrome 打开）----
function Find-Chrome {
  foreach ($key in @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe',
    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe'
  )) {
    try {
      $v = (Get-ItemProperty $key -ErrorAction Stop).'(default)'
      if ($v -and (Test-Path -LiteralPath $v)) { return $v }
    } catch {}
  }
  foreach ($c in @(
    "${env:ProgramFiles}\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "${env:LOCALAPPDATA}\Google\Chrome\Application\chrome.exe"
  )) {
    if ($c -and (Test-Path -LiteralPath $c)) { return $c }
  }
  return $null
}

# PS2.0 兼容：$PSScriptRoot 在 PS2.0 的 .ps1 里是 null（仅 .psm1 有效，PS3.0 才全脚本支持），
# 改用 $MyInvocation.MyCommand.Path 取脚本自身路径，PS2.0 起就支持。
$scriptPath = $MyInvocation.MyCommand.Path
if (-not $scriptPath) { $scriptPath = $PSCommandPath }
$scriptDir = Split-Path -Parent $scriptPath
$root  = Split-Path -Parent $scriptDir             # 项目根目录（scripts 的上一级）
$dist  = Join-Path $root 'dist'
# 发布目录不再保存产物副本：同级找不到 dist 时，改用上一级（仓库根）的 dist
if (-not (Test-Path (Join-Path $dist 'index.html'))) {
  $parentDist = Join-Path (Split-Path -Parent $root) 'dist'
  if (Test-Path (Join-Path $parentDist 'index.html')) { $dist = $parentDist }
}
$index = Join-Path $dist 'index.html'

# 顶层错误日志：万一这台机器上还有别的 PS2.0/.NET 兼容问题，自动写日志到程序目录，方便排查
trap {
  $errLog = Join-Path $scriptDir '启动错误日志.txt'
  try {
    $msg = "[" + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + "] " + $_.Exception.ToString()
    [IO.File]::AppendAllText($errLog, $msg + "`r`n`r`n", (New-Object Text.UTF8Encoding($true)))
    Say ''
    Say '  出错了，详情已写入日志：' -ForegroundColor Red
    Say "  $errLog" -ForegroundColor Yellow
    Say ''
  } catch {}
  break
}

if (-not (Test-Path $index)) {
  Say ''
  Say '  找不到 dist\index.html' -ForegroundColor Red
  Say '  这个文件夹里还没有构建产物。' -ForegroundColor Yellow
  Say ''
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
  Say ''
  Say '  4173~4199 端口都被占用了，请先关掉别的排班台窗口再试。' -ForegroundColor Red
  Say ''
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

# ---- 接口令牌：每次启动随机生成，写进 dist ----
$archiveToken = [guid]::NewGuid().ToString('N')
[IO.File]::WriteAllText((Join-Path $dist 'archive-token.txt'), $archiveToken)

function Send-Response($ctx, [byte[]]$bytes, [string]$type, [int]$status) {
  $ctx.Response.StatusCode = $status
  $ctx.Response.ContentType = $type
  $ctx.Response.ContentLength64 = $bytes.Length
  $ctx.Response.Headers['Cache-Control'] = 'no-store'
  if ($bytes.Length -gt 0) { $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length) }
}
function Send-Json($ctx, [string]$jsonText, [int]$status) {
  Send-Response $ctx ([Text.Encoding]::UTF8.GetBytes($jsonText)) 'application/json; charset=utf-8' $status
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
    Say '  已在桌面创建快捷方式「排班台」' -ForegroundColor DarkGreen
  }
} catch {
  # 建快捷方式失败不影响使用，静默跳过
}

Say ''
Say '  排班台已启动（Win7 / PS2.0 兼容版）' -ForegroundColor DarkYellow
Say ''
Say "  地址：$url" -ForegroundColor Cyan
$chrome = Find-Chrome
if ($chrome) {
  Say "  已用 Chrome 打开：$chrome" -ForegroundColor Gray
} else {
  Say '  未找到 Chrome，将用默认浏览器打开（若白屏请设 Chrome 为默认）' -ForegroundColor Yellow
}
Say ''
Say '  · 数据存在程序目录同级的「排班台数据\排班数据.json」，换电脑把它一起拷走' -ForegroundColor DarkGray
Say '  · 这个黑窗口不要关，关了排班台就停了' -ForegroundColor DarkGray
Say '  · 要退出：在这个窗口按 Ctrl+C，或直接关掉窗口' -ForegroundColor DarkGray
Say ''

Start-Sleep -Milliseconds 400
if ($chrome) {
  Start-Process $chrome $url
} else {
  Start-Process $url
}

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
        if ((Get-JsonStr $bodyText 'token') -ne $archiveToken) { throw '令牌无效' }
        $month = Get-JsonStr $bodyText 'month'
        if ($month -notmatch '^\d{4}-\d{2}$') { throw '月份格式非法' }
        $name = Get-JsonStr $bodyText 'name'
        $safeName = [IO.Path]::GetFileName($name)
        if ([string]::IsNullOrWhiteSpace($safeName)) { throw '文件名非法' }
        $dir = Get-JsonStr $bodyText 'dir'
        $baseDir = if ([string]::IsNullOrWhiteSpace($dir)) { Join-Path (Split-Path $root -Parent) '排班归档' } else { $dir }
        $baseDir = [IO.Path]::GetFullPath($baseDir)
        $monthDir = Join-Path $baseDir $month
        [IO.Directory]::CreateDirectory($monthDir) | Out-Null
        $target = Join-Path $monthDir $safeName
        $base64 = Get-JsonStr $bodyText 'base64'
        [IO.File]::WriteAllBytes($target, [Convert]::FromBase64String($base64))
        Send-Json $ctx ('{"ok":true,"path":"' + (Json-Escape $target) + '"}') 200
      } catch {
        Send-Json $ctx ('{"ok":false,"error":"' + (Json-Escape $_.Exception.Message) + '"}') 500
      } finally {
        try { $ctx.Response.Close() } catch {}
      }
      continue
    }

    # ---- 数据文件接口：排班数据存到程序目录同级的「排班台数据」文件夹 ----
    # 数据原文透传：POST 去掉 token 加 ok:true 存盘，GET 原样返回。不解析 JSON，无损。
    if ($ctx.Request.Url.AbsolutePath -eq '/api/data') {
      $dataDir  = Join-Path (Split-Path -Parent $root) '排班台数据'
      $dataFile = Join-Path $dataDir '排班数据.json'
      try {
        if ($ctx.Request.HttpMethod -eq 'GET') {
          if (Test-Path -LiteralPath $dataFile) {
            $raw = [IO.File]::ReadAllText($dataFile, [Text.Encoding]::UTF8)
            Send-Response $ctx ([Text.Encoding]::UTF8.GetBytes($raw)) 'application/json; charset=utf-8' 200
          } else {
            Send-Json $ctx '{"ok":false}' 200
          }
        } elseif ($ctx.Request.HttpMethod -eq 'POST') {
          $reader = New-Object IO.StreamReader($ctx.Request.InputStream, [Text.Encoding]::UTF8)
          $bodyText = $reader.ReadToEnd()
          $reader.Close()
          if ((Get-JsonStr $bodyText 'token') -ne $archiveToken) { throw '令牌无效' }
          # 去掉 token 字段，在开头补 ok:true → 存盘文本就是合法的 {ok,savedAt,data}
          $stored = [regex]::Replace($bodyText, '"token"\s*:\s*"[^"]*"\s*,\s*', '')
          $stored = $stored -replace '^\s*\{\s*', '{"ok":true,'
          # savedAt 缺失或无效时补当前时间戳
          $savedAt = Get-JsonNum $stored 'savedAt'
          if ($null -eq $savedAt -or $savedAt -le 0) {
            # .NET 3.5 兼容：ToUnixTimeMilliseconds 是 .NET4.6 才有，Win7 默认 3.5，手动算
            $epoch = New-Object DateTime 1970,1,1,0,0,0
            $now = [long](([DateTime]::UtcNow - $epoch).TotalMilliseconds)
            if ($stored -match '"savedAt"') {
              $stored = [regex]::Replace($stored, '"savedAt"\s*:\s*-?\d+', "`"savedAt`":$now")
            } else {
              $stored = $stored -replace '^\s*\{\s*', "{`"savedAt`":$now,"
            }
          }
          [IO.Directory]::CreateDirectory($dataDir) | Out-Null
          $tmp = $dataFile + '.tmp'
          [IO.File]::WriteAllText($tmp, $stored, (New-Object Text.UTF8Encoding($false)))
          Move-Item -LiteralPath $tmp -Destination $dataFile -Force
          Send-Json $ctx ('{"ok":true,"path":"' + (Json-Escape $dataFile) + '"}') 200
        } else {
          Send-Json $ctx '{"ok":false}' 405
        }
      } catch {
        Send-Json $ctx ('{"ok":false,"error":"' + (Json-Escape $_.Exception.Message) + '"}') 500
      } finally {
        try { $ctx.Response.Close() } catch {}
      }
      continue
    }

    $rel = $ctx.Request.Url.AbsolutePath.TrimStart('/')
    if ($rel -eq '') { $rel = 'index.html' }
    $rel = [uri]::UnescapeDataString($rel)

    $full = [IO.Path]::GetFullPath((Join-Path $dist ($rel -replace '/', '\')))
    $distFull = [IO.Path]::GetFullPath($dist)
    if (-not $full.StartsWith($distFull, [StringComparison]::OrdinalIgnoreCase)) {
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
      Send-Response $ctx ([Text.Encoding]::UTF8.GetBytes('404 Not Found')) 'text/plain; charset=utf-8' 404
    } catch {}
  } finally {
    try { $ctx.Response.Close() } catch {}
  }
}
