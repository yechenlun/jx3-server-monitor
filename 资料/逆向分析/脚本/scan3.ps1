# Byte-level pattern search + context dump. ASCII-only source (no Chinese literals).
param(
    [Parameter(Mandatory=$true)][string]$Root,
    [Parameter(Mandatory=$true)][string]$OutFile,
    [Parameter(Mandatory=$true)][int[]]$CodePoints,
    [int]$Before = 1200,
    [int]$After  = 2600
)
$ErrorActionPreference='Stop'
$gbk = [System.Text.Encoding]::GetEncoding(936)
$char = -join ($CodePoints | ForEach-Object { [char]$_ })

function Find-All([byte[]]$hay, [byte[]]$needle) {
    $res = New-Object System.Collections.ArrayList
    $n = $needle.Length
    if ($n -eq 0 -or $hay.Length -lt $n) { return $res }
    $limit = $hay.Length - $n
    for ($i = 0; $i -le $limit; $i++) {
        if ($hay[$i] -ne $needle[0]) { continue }
        $ok = $true
        for ($j = 1; $j -lt $n; $j++) { if ($hay[$i+$j] -ne $needle[$j]) { $ok = $false; break } }
        if ($ok) { [void]$res.Add($i); $i += $n - 1 }
    }
    return $res
}

$sb = New-Object System.Text.StringBuilder
[void]$sb.AppendLine("KEY=" + $char)

$files = Get-ChildItem -LiteralPath $Root -Recurse -File -ErrorAction SilentlyContinue |
         Where-Object { $_.Length -gt 0 -and $_.Length -lt 80MB }

foreach ($f in $files) {
    $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
    $variants = @(
        @('GBK', $gbk.GetBytes($char)),
        @('U16', [System.Text.Encoding]::Unicode.GetBytes($char)),
        @('U8',  [System.Text.Encoding]::UTF8.GetBytes($char))
    )
    foreach ($pair in $variants) {
        $encName = $pair[0]; $pat = $pair[1]
        $offs = Find-All $bytes $pat
        if ($offs.Count -eq 0) { continue }
        [void]$sb.AppendLine("=== FILE=" + $f.Name + " ENC=" + $encName + " HITS=" + $offs.Count)
        foreach ($o in $offs) {
            [void]$sb.AppendLine("--- OFFSET=" + $o)
            $s = [Math]::Max(0, $o - $Before)
            $e = [Math]::Min($bytes.Length, $o + $pat.Length + $After)
            $slice = New-Object byte[] ($e - $s)
            [Array]::Copy($bytes, $s, $slice, 0, $e - $s)
            $dec = switch ($encName) {
                'GBK' { $gbk.GetString($slice) }
                'U16' { [System.Text.Encoding]::Unicode.GetString($slice) }
                'U8'  { [System.Text.Encoding]::UTF8.GetString($slice) }
            }
            $dec = ($dec -replace '[\x00-\x08\x0B\x0C\x0E-\x1F]', '.')
            [void]$sb.AppendLine($dec)
            [void]$sb.AppendLine('')
        }
    }
}
[System.IO.File]::WriteAllText($OutFile, $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
Write-Host ("DONE out=" + $OutFile)
