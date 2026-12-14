$ErrorActionPreference = 'Stop'
Push-Location (Split-Path $PSScriptRoot)
try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    New-Item -ItemType Directory -Force dist | Out-Null
    $path = Join-Path $PWD 'dist/portable.zip'
    $stream = [IO.File]::Create($path)
    try {
        $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create)
        foreach ($file in @('models.json','LICENSE','LICENSE-epson-usb','runtime/php.exe','runtime/php8.dll',
            'runtime/ext/php_ffi.dll','runtime/license.txt','runtime/readme-redist-bins.txt',
            'conector/Bridge.php','conector/D4.php','conector/Epson.php','conector/Usb.php','conector/router.php')) {
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Resolve-Path $file).Path,$file) | Out-Null
        }
    } finally {
        if ($zip) { $zip.Dispose() }
        $stream.Dispose()
    }
    & "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /codepage:65001 /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /resource:dist\portable.zip,portable.zip /out:dist\ConectorUSB.exe windows\Conector.cs
    if ($LASTEXITCODE) { throw 'Falha ao compilar' }
    $test = Start-Process -FilePath "$PWD\dist\ConectorUSB.exe" -ArgumentList '--test' -WindowStyle Hidden -Wait -PassThru
    if ($test.ExitCode) { throw "Falha no teste do conector ($($test.ExitCode)). Verifique a porta 8766." }
    Copy-Item dist/ConectorUSB.exe windows/ConectorUSB.exe
    Get-FileHash windows/ConectorUSB.exe
} finally {
    Pop-Location
}
