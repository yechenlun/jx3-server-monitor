# Dump a byte range decoded as GBK with line wrapping. ASCII-only source.
param(
    [Parameter(Mandatory=$true)][string]$File,
    [Parameter(Mandatory=$true)][int]$Start,
    [Parameter(Mandatory=$true)][int]$Length,
    [Parameter(Mandatory=$true)][string]$OutFile,
    [int]$Wrap = 180
)
$ErrorActionPreference='Stop'
$fs = [System.IO.File]::OpenRead($File)
[void]$fs.Seek($Start, [System.IO.SeekOrigin]::Begin)
$buf = New-Object byte[] $Length
$read = $fs.Read($buf, 0, $Length)
$fs.Close()
$text = [System.Text.Encoding]::GetEncoding(936).GetString($buf, 0, $read)
$text = ($text -replace '[\x00-\x08\x0B\x0C\x0E-\x1F]', '.')
$sb = New-Object System.Text.StringBuilder
for ($i = 0; $i -lt $text.Length; $i += $Wrap) {
    $len = [Math]::Min($Wrap, $text.Length - $i)
    [void]$sb.AppendLine(("[" + ($Start + $i) + "] " + $text.Substring($i, $len)))
}
[System.IO.File]::WriteAllText($OutFile, $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
Write-Host ("DONE read=" + $read)
