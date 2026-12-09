<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/conector/Bridge.php';

final class SimulatedUsb implements UsbPipe
{
    public array $cells;
    public array $writes = [];
    public ?int $loseConfirmation = null;
    private array $replies = [];

    public function __construct(public string $model)
    {
        [, $profile] = resolveModel($model);
        $this->cells = array_fill_keys(array_keys($profile['waste_reset']), 31);
        foreach ($profile['page_counter'] as $index => $group) {
            foreach ($group as $byte => $address) {
                $this->cells[$address] = ((2238 + $index) >> (8 * (count($group) - 1 - $byte))) & 255;
            }
        }
    }

    public function write(string $data): void
    {
        if ($data === D4::ENTER) {
            $this->replies[] = D4::packet(0, '');
            return;
        }
        $command = substr($data, 6);
        if ($data[0] === "\0") {
            $opcode = ord($command[0]);
            $payload = $opcode === 0
                ? ($command[1] === "\x10" ? "\x80\0\x10" : "\x80\x01\x10")
                : chr(0x80 + $opcode) . "\0";
            $this->replies[] = D4::packet(0, $payload);
            return;
        }
        if (str_starts_with($command, 'di')) {
            $this->replies[] = D4::packet(2, "MFG:EPSON;MDL:{$this->model} Series;CLS:PRINTER;");
            return;
        }
        [, $profile] = resolveModel($this->model);
        check(substr($command, 4, 2) === pack('C*', ...$profile['read_key']), 'Chave de leitura inesperada.');
        $address = unpack('v', substr($command, 9, 2))[1];
        if ($command[6] === 'A') {
            $this->replies[] = D4::packet(2, sprintf('EE:%04X%02X;', $address, $this->cells[$address] ?? 0));
            return;
        }
        $value = ord($command[11]);
        $this->writes[] = [$address, $value];
        $this->cells[$address] = $value;
        if ($this->loseConfirmation === $address) {
            $this->loseConfirmation = null;
            return;
        }
        $this->replies[] = D4::packet(2, '||:OK;');
    }

    public function read(int $timeoutMs): string
    {
        return array_shift($this->replies) ?? '';
    }

    public function close(): void {}
}

final class SimulatedBackend
{
    public function __construct(public readonly SimulatedUsb $pipe) {}

    public function withPrinter(string $id, callable $operation): mixed
    {
        $session = new D4($this->pipe);
        try {
            $session->open();
            return $operation(Epson::identify($session));
        } finally {
            $session->close();
        }
    }
}

function check(bool $condition, string $message): void
{
    if (!$condition) {
        throw new RuntimeException($message);
    }
}

function expectRefusal(callable $operation, string $reason): void
{
    try {
        $operation();
    } catch (PrinterError $error) {
        check(str_contains($error->getMessage(), $reason), $error->getMessage());
        return;
    }
    throw new RuntimeException('O cenário de falha foi aceito.');
}

$folder = sys_get_temp_dir() . '/epson-php-test-' . bin2hex(random_bytes(8));
mkdir($folder);
try {
    check(hostedSite('https://EXEMPLO.com.br:443/epson/?a=1') ===
        ['https://exemplo.com.br/epson/?a=1', 'https://exemplo.com.br'], 'Origem HTTPS incorreta.');
    expectRefusal(static fn () => hostedSite('http://exemplo.com.br'), 'HTTPS');
    expectRefusal(static fn () => hostedSite('https://exemplo.com.br\@outro.com'), 'HTTPS');
    foreach (modelNames() as $model) {
        [$name, $profile] = resolveModel($model);
        new Epson(new D4(new SimulatedUsb('L3150')), $name, $profile, '');
    }
    $id = str_repeat('a', 24);
    $usb = new SimulatedUsb('L3150');
    $bridge = new BridgeActions(new SimulatedBackend($usb), $folder, $folder);
    foreach (profiles()['usbOnly'] as $model) {
        $usb->model = $model;
        $result = $bridge->read($id);
        check($result === ['model' => $model, 'usbOnly' => true, 'challenge' => null], $model);
        check(!$usb->writes, 'Identificação gravou na impressora.');
    }
    $usb->model = 'L3150';
    $initial = $usb->cells;
    $read = $bridge->read($id);
    check($read['pads'][0]['value'] === 11777, 'Peso do contador incorreto.');
    check($read['pages']['values'] === [2238, 2239, 2240], 'Contadores de páginas incorretos.');
    check($usb->writes === [], 'Uma leitura gravou a EEPROM.');
    $payload = ['model' => 'L3150', 'challenge' => $read['challenge'], 'maintenanceDone' => true];
    expectRefusal(fn () => $bridge->reset($id, array_replace($payload, ['maintenanceDone' => false])), 'manutenção física');
    $reset = $bridge->reset($id, $payload);
    check($reset['after'][0]['value'] === 0 && $reset['after'][1]['value'] === 0, 'Reset incorreto.');
    $backup = json_decode(file_get_contents("$folder/{$reset['backup']}"), true, flags: JSON_THROW_ON_ERROR);
    check($backup['eeprom']['0x0030'] === 31, 'Backup incorreto.');
    check($bridge->read($id)['pages']['values'] === [2238, 2239, 2240], 'O reset alterou as páginas.');
    expectRefusal(fn () => $bridge->reset($id, $payload), 'expirou');

    $usb->cells = $initial;
    $read = $bridge->read($id);
    $payload['challenge'] = $read['challenge'];
    $usb->loseConfirmation = 0x31;
    expectRefusal(fn () => $bridge->reset($id, $payload), 'valores anteriores foram verificados');
    check($usb->cells === $initial, 'Falha de gravação deixou alterações parciais.');

    $usb = new SimulatedUsb('L3250');
    $bridge = new BridgeActions(new SimulatedBackend($usb), $folder, $folder);
    $read = $bridge->read($id);
    $usb->cells[0x100] = 255;
    $payload = ['model' => 'L3250', 'challenge' => $read['challenge'], 'maintenanceDone' => true];
    expectRefusal(fn () => $bridge->reset($id, $payload), 'dados da EEPROM mudaram');
    check($usb->writes === [], 'EEPROM alterada após leitura desatualizada.');
    $payload['challenge'] = $bridge->read($id)['challenge'];
    $bridge->reset($id, $payload);
    check($usb->cells[0x100] === 254, 'Máscara de conclusão incorreta.');
    echo count(modelNames()) . " perfis, D4, leitura, backup, reset, verificação e recuperação conferidos.\n";
} finally {
    foreach (glob("$folder/*") as $file) {
        unlink($file);
    }
    rmdir($folder);
}
