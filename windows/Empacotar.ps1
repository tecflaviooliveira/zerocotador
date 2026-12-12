param([Parameter(Mandatory)][string]$WixTools)
$ErrorActionPreference = 'Stop'
$WixTools = (Resolve-Path -LiteralPath $WixTools).Path
Push-Location (Split-Path $PSScriptRoot)
try {
    New-Item -ItemType Directory -Path dist -Force | Out-Null
    & "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /codepage:65001 /out:dist\ConectorUSB.exe windows\Conector.cs
    if ($LASTEXITCODE) { throw 'Erro na compilação do conector.' }
    & "$WixTools\candle.exe" -nologo -out dist\Conector.wixobj windows\Conector.wxs
    if ($LASTEXITCODE) { throw 'Erro na definição do instalador.' }
    & "$WixTools\light.exe" -nologo -spdb -out dist\ConectorUSB.msi dist\Conector.wixobj
    if ($LASTEXITCODE) { throw 'Erro na criação do MSI.' }
}
finally {
    Pop-Location
}
