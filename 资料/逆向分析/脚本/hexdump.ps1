# Hex + GBK dump of a byte range. ASCII-only source.
param(
    [Parameter(Mandatory=$true)][string]$File,
    [Parameter(Mandatory=$true)][int]$Start,
    [Parameter(Mandatory=$true)][int]$Length,
    [Parameter(Mandatory=$true)][string]$OutFile
)
$ErrorActionPreference='Stop'
$fs = [System.IO.File]::OpenRead($File)
[void]$fs.Seek($Start, [System.IO.SeekOrigin]::Begin)
$buf = New-Object byte[] $Length
$read = $fs.Read($buf, 0, $Length)
$fs.Close()
$gbk = [System.Text.Encoding]::GetEncoding(936)
$sb = New-Object System.Text.StringBuilder
for ($i = 0; $i -lt $read; $i += 16) {
    $n = [Math]::Min(16, $read - $i)
    $hex = @()
    $asc = ''
    for ($j = 0; $j -lt $n; $j++) {
        $b = $buf[$i+$j]
        $hex += ('{0:X2}' -f $b)
        if ($b -ge 32 -and $b -lt 127) { $asc += [char]$b } else { $asc += '.' }
    }
    $addr = '{0:X8}' -f ($Start + $i)
    [void]$sb.AppendLine(($addr + '  ' + ($hex -join ' ').PadRight(48) + '  ' + $asc))
    $g = $gbk.GetString($buf, $i, $n) -replace '[\x00-\x08\x0B\x0C\x0E-\x1F]', '.'
    [void]$sb.AppendLine((' ' * 10 + 'GBK> ' + $g))
}
[System.IO.File]::WriteAllText($OutFile, $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
Write-Host ("DONE read=" + $read)
