# Extract URLs and domains from binaries. ASCII-only source.
param(
    [Parameter(Mandatory=$true)][string]$Root,
    [Parameter(Mandatory=$true)][string]$OutFile
)
$ErrorActionPreference = 'Stop'
$gbk  = [System.Text.Encoding]::GetEncoding(936)
$utf16 = [System.Text.Encoding]::Unicode
$utf8  = [System.Text.Encoding]::UTF8

$sb = New-Object System.Text.StringBuilder
$urlRe = [regex]'(?i)\b(?:https?|ftp)://[A-Za-z0-9\-\._~:/?#\[\]@!$&''()*+,;=%]{3,200}'
$domRe = [regex]'(?i)\b[a-z0-9][a-z0-9\-]{1,40}\.(?:com|cn|net|org|top|xyz|vip|cc|io)(?:\.[a-z]{2})?\b'
$noise = '^(?:www\.)?(?:microsoft|windows|adobe|schemas|w3|xmlsoap|verisign|digicert|globalsign|sectigo|thawte|entrust|comodo|example|localhost|sourceforge|gnu|openssl|zlib|python|nodejs|electron|chromium|google|gstatic|mozilla|apache|json|ietf|iana|unicode)\.'

$files = Get-ChildItem -LiteralPath $Root -Recurse -File -ErrorAction SilentlyContinue |
         Where-Object { $_.Length -gt 0 -and $_.Length -lt 80MB }

foreach ($f in $files) {
    $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
    foreach ($pair in @(@('GBK',$gbk), @('U16',$utf16), @('U8',$utf8))) {
        $enc = $pair[0]
        $text = $pair[1].GetString($bytes)
        $found = @{}
        foreach ($m in $urlRe.Matches($text)) { $found[$m.Value] = 1 }
        if ($enc -eq 'GBK') {
            foreach ($m in $domRe.Matches($text)) {
                $v = $m.Value.ToLower()
                if ($v -notmatch $noise) { $found[$v] = 1 }
            }
        }
        if ($found.Count -gt 0) {
            [void]$sb.AppendLine("### FILE=" + $f.Name + " ENC=" + $enc)
            foreach ($k in ($found.Keys | Sort-Object)) { [void]$sb.AppendLine("   " + $k) }
            [void]$sb.AppendLine('')
        }
    }
}
[System.IO.File]::WriteAllText($OutFile, $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
Write-Host ("DONE out=" + $OutFile)
