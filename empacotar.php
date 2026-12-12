<?php
declare(strict_types=1);

$root = __DIR__;
$dist = $root . '/dist';
$runtime = $argv[1] ?? $root . '/runtime';
$phpRuntime = ['php.exe', 'php8.dll', 'ext/php_ffi.dll', 'license.txt', 'readme-redist-bins.txt'];
$assets = ['painel.html', 'app.css', 'app.js'];

if (!is_dir($dist)) {
    mkdir($dist);
}

function makeZip(string $path, callable $populate): void
{
    $temp = dirname($path) . '/.build-' . bin2hex(random_bytes(6)) . '.zip';
    try {
        $zip = new PharData($temp);
        $populate($zip);
        $zip->compressFiles(Phar::GZ);
        unset($zip);
        if (!rename($temp, $path)) {
            throw new RuntimeException("Não foi possível substituir $path.");
        }
    } finally {
        if (is_file($temp)) {
            unlink($temp);
        }
    }
    echo $path . PHP_EOL;
}

if (isset($argv[1])) {
    foreach ($phpRuntime as $file) {
        if (!is_file("$runtime/$file")) {
            fwrite(STDERR, "Falta $file no runtime PHP do Windows. Informe a pasta extraída.\n");
            exit(1);
        }
    }
    makeZip("$dist/Conector-Epson-Windows.zip", static function (PharData $zip) use ($root, $runtime, $phpRuntime, $assets): void {
        foreach (['Iniciar.cmd', 'Iniciar-Conector.cmd', 'README.md', 'LICENSE', 'LICENSE-epson-usb', 'models.json'] as $file) {
            $zip->addFile("$root/$file", $file);
        }
        foreach (['Usb.php', 'D4.php', 'Epson.php', 'Bridge.php', 'router.php', 'iniciar.php'] as $file) {
            $zip->addFile("$root/conector/$file", "conector/$file");
        }
        foreach ($assets as $file) {
            $zip->addFile("$root/web/$file", "web/$file");
        }
        foreach ($phpRuntime as $file) {
            $zip->addFile("$runtime/$file", "runtime/$file");
        }
    });
}

makeZip("$dist/Painel-Epson-PHP.zip", static function (PharData $zip) use ($root, $assets): void {
    if (is_file("$root/dist/ConectorUSB.msi")) {
        $zip->addFile("$root/dist/ConectorUSB.msi", 'ConectorUSB.msi');
    }
    foreach (['index.php', 'webusb.js', ...$assets] as $file) {
        $zip->addFile("$root/web/$file", $file);
    }
    foreach (['LICENSE', 'LICENSE-epson-usb'] as $file) {
        $zip->addFile("$root/$file", $file);
    }
    $zip->addFile("$root/models.json", 'modelos.json');
});
