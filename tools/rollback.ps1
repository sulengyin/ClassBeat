# ClassBeat 回滚工具（PRR-01 REL-02）
#
# 用途：某次更新后程序起不来 / 大屏内容明显错误时，退回到上一个已验证版本。
# 班级数据写在 %APPDATA%\ClassBeat，覆盖安装不会删除，回滚后原样读回。
#
# 用法（在 PowerShell 里）：
#   powershell -ExecutionPolicy Bypass -File tools\rollback.ps1 0.5.38
#
# 参数 Version：要回退到的版本号，不带 v。可到 GitHub Releases 页面查看历史版本。

param(
    [Parameter(Mandatory = $true)]
    [string]$Version
)

$ErrorActionPreference = 'Stop'
$repo = 'sulengyin/ClassBeat'
$tag = "v$Version"
$name = "ClassBeat_${Version}_x64-setup.exe"
$out = Join-Path $env:TEMP $name

# 教室大屏通常连不上 GitHub 原地址，先走国内加速域名，失败再回原地址。
$urls = @(
    "https://ghfast.top/https://github.com/$repo/releases/download/$tag/$name",
    "https://github.com/$repo/releases/download/$tag/$name"
)

$downloaded = $false
foreach ($u in $urls) {
    try {
        Write-Host "正在下载 $tag 安装包：$u"
        Invoke-WebRequest -Uri $u -OutFile $out -UseBasicParsing -TimeoutSec 120
        $downloaded = $true
        break
    } catch {
        Write-Warning "这个地址取不到：$($_.Exception.Message)"
    }
}
if (-not $downloaded) {
    throw "下载失败。请手动到 https://github.com/$repo/releases/tag/$tag 下载 $name 后双击安装。"
}

$item = Get-Item $out
if ($item.Length -lt 1MB) {
    throw "安装包只有 $([math]::Round($item.Length/1KB)) KB，明显不对，已停止。"
}
Write-Host "安装包 $name · $([math]::Round($item.Length/1MB,2)) MB"

Write-Host "正在覆盖安装（班级数据保留）…"
$p = Start-Process -FilePath $out -ArgumentList '/S' -PassThru -Wait
if ($p.ExitCode -ne 0) {
    throw "安装器返回 $($p.ExitCode)，请手动双击 $out 安装。"
}

Write-Host "回滚完成。请打开 ClassBeat，在大屏「⋯ → 关于」确认版本号为 $Version。"
Write-Host "确认前先不要点「检查更新」，否则可能再次升到刚回滚掉的版本。"
