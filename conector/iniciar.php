<?php
declare(strict_types=1);

require_once __DIR__ . '/Bridge.php';

function startConnector(): void
{
    $windows = new WindowsUsb();
    $options = getopt('', ['online', 'site:', 'no-open']);
    $site = '';
    $url = 'http://' . BRIDGE_ADDRESS . '/';
    if (isset($options['site']) || array_key_exists('online', $options)) {
        if (!isset($options['site'])) {
            echo "Endereço HTTPS do painel Epson: ";
        }
        [$url, $site] = hostedSite($options['site'] ?? (string)fgets(STDIN));
    }

    $probe = @stream_socket_client('tcp://' . BRIDGE_ADDRESS, timeout: 0.2);
    if ($probe) {
        fclose($probe);
        throw new PrinterError('A porta local 8766 já está em uso. Feche a outra janela do Conector Epson.');
    }
    $state = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'epson-php-' . bin2hex(random_bytes(12));
    if (!mkdir($state, 0700)) {
        throw new PrinterError('Não foi possível criar a pasta temporária do conector.');
    }
    $accessToken = token();
    putenv("EPSON_PHP_STATE=$state");
    putenv("EPSON_PHP_ORIGIN=$site");
    putenv("EPSON_PANEL_URL=$url");
    putenv("EPSON_PHP_TOKEN=$accessToken");

    $command = [PHP_BINARY, '-n', '-d', 'extension_dir=ext', '-d', 'extension=ffi', '-d', 'ffi.enable=1',
        '-d', 'display_errors=0', '-S', BRIDGE_ADDRESS, '-t', __DIR__, __DIR__ . '/router.php'];
    $process = null;
    try {
        $process = proc_open($command, [STDIN, STDOUT, STDERR], $pipes, dirname(PHP_BINARY), null, ['bypass_shell' => true]);
        if (!is_resource($process)) {
            throw new PrinterError('Não foi possível iniciar o servidor PHP local.');
        }
        $ready = false;
        for ($attempt = 0; $attempt < 30; $attempt++) {
            if (!proc_get_status($process)['running']) {
                break;
            }
            $connection = @stream_socket_client('tcp://' . BRIDGE_ADDRESS, timeout: 0.15);
            if ($connection) {
                fclose($connection);
                $ready = true;
                break;
            }
            usleep(100_000);
        }
        if (!$ready) {
            throw new PrinterError('O servidor PHP local não iniciou na porta 8766.');
        }
        echo "Conector Epson PHP — $url\nMantenha esta janela aberta durante a manutenção.\n";
        if (!array_key_exists('no-open', $options)) {
            $shell = FFI::cdef('intptr_t ShellExecuteW(void*, const uint16_t*, const uint16_t*, const uint16_t*, const uint16_t*, int);',
                'shell32.dll');
            $launch = $site !== '' ? "$url#conector=$accessToken" : $url;
            if ($shell->ShellExecuteW(null, $windows->wide('open'), $windows->wide($launch), null, null, 1) <= 32) {
                echo "Abra este endereço no navegador: $launch\n";
            }
        }
        proc_close($process);
        $process = null;
    } finally {
        if (is_resource($process)) {
            proc_terminate($process);
            proc_close($process);
        }
        foreach (glob($state . DIRECTORY_SEPARATOR . '*') ?: [] as $file) {
            @unlink($file);
        }
        @rmdir($state);
    }
}

try {
    startConnector();
} catch (Throwable $error) {
    fwrite(STDERR, $error->getMessage() . PHP_EOL);
    exit(1);
}
