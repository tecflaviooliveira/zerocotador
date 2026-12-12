@echo off
setlocal
if not exist "%~dp0runtime\php.exe" (
    echo Extraia o pacote Conector-Epson-Windows.zip antes de iniciar.
    pause
    exit /b 1
)
cd /d "%~dp0runtime"
if /i "%~1"=="--online" (
    if "%~2"=="" (
        php.exe -n -d extension_dir=ext -d extension=ffi -d ffi.enable=1 "%~dp0conector\iniciar.php" --online
    ) else (
        php.exe -n -d extension_dir=ext -d extension=ffi -d ffi.enable=1 "%~dp0conector\iniciar.php" --site="%~2"
    )
) else (
    php.exe -n -d extension_dir=ext -d extension=ffi -d ffi.enable=1 "%~dp0conector\iniciar.php"
)
if errorlevel 1 (
    echo.
    echo O conector requer Windows x64 e o Microsoft Visual C++ Redistributable.
    pause
    exit /b 1
)
