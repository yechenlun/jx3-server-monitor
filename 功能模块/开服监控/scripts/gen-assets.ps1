# 生成程序所需的提示音素材（可重复执行，覆盖同名文件）
# 提示音：约 0.45 秒的双声短促提示音 WAV（16 位单声道 44100Hz）
# 图标不在此生成，请运行：node scripts\gen-icon.js
#
# 用法：powershell -ExecutionPolicy Bypass -File scripts\gen-assets.ps1

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$assets = Join-Path $root 'assets'
New-Item -ItemType Directory -Path $assets -Force | Out-Null

# ------------------------------ 图标 ------------------------------

# 图标已迁移到 scripts\gen-icon.js（纯 Node 实现，可同时产出 PNG、ICO 与标题栏遮罩，
# 且不受 PowerShell 编码影响）。本脚本不再生成图标，避免同一批素材两处维护。

# ------------------------------ 提示音 ------------------------------

$sampleRate = 44100
$duration = 0.45
$sampleCount = [int]($sampleRate * $duration)
$dataSize = $sampleCount * 2

$stream = New-Object System.IO.MemoryStream
$writer = New-Object System.IO.BinaryWriter($stream)
$ascii = [System.Text.Encoding]::ASCII

$writer.Write($ascii.GetBytes('RIFF'))
$writer.Write([int](36 + $dataSize))
$writer.Write($ascii.GetBytes('WAVE'))
$writer.Write($ascii.GetBytes('fmt '))
$writer.Write([int]16)                  # fmt 块长度
$writer.Write([int16]1)                 # PCM
$writer.Write([int16]1)                 # 单声道
$writer.Write([int]$sampleRate)
$writer.Write([int]($sampleRate * 2))   # 字节率
$writer.Write([int16]2)                 # 块对齐
$writer.Write([int16]16)                # 位深
$writer.Write($ascii.GetBytes('data'))
$writer.Write([int]$dataSize)

for ($i = 0; $i -lt $sampleCount; $i++) {
    $t = $i / $sampleRate
    # 两段短音：0–0.18 秒 880Hz，0.22–0.45 秒 1174Hz，中间留白
    if ($t -lt 0.18) {
        $freq = 880.0
        $local = $t / 0.18
    } elseif ($t -ge 0.22) {
        $freq = 1174.0
        $local = ($t - 0.22) / 0.23
    } else {
        $freq = 0.0
        $local = 1.0
    }

    if ($freq -eq 0.0) {
        $sample = 0.0
    } else {
        # 指数衰减包络，避免尾音拖沓（避免参考程序“声音过燥过长”的问题）
        $envelope = [Math]::Exp(-4.0 * $local)
        $sample = [Math]::Sin(2 * [Math]::PI * $freq * $t) * 0.42 * $envelope
    }

    $writer.Write([int16]([Math]::Round($sample * 32767)))
}

$writer.Flush()
[System.IO.File]::WriteAllBytes((Join-Path $assets 'alert.wav'), $stream.ToArray())
$writer.Dispose()
$stream.Dispose()
Write-Host '已生成提示音 alert.wav'

Write-Host ''
Get-ChildItem -LiteralPath $assets | Select-Object Name, Length | Format-Table -AutoSize
