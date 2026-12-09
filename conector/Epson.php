<?php
declare(strict_types=1);

require_once __DIR__ . '/D4.php';

const BACKUP_LABEL = '%LOCALAPPDATA%\\EpsonResetLocal\\backups';

function profiles(): array
{
    static $data;
    return $data ??= json_decode(file_get_contents(dirname(__DIR__) . '/models.json'), true, flags: JSON_THROW_ON_ERROR);
}

function modelKey(string $name): string
{
    $name = preg_replace('/[^A-Z0-9]/', '', strtoupper($name));
    return preg_replace('/^EPSON|SERIES$/', '', $name);
}

function resolveModel(string $reported): array
{
    $key = modelKey($reported);
    $matches = [];
    foreach (profiles()['models'] as $name => $entry) {
        if ($key === modelKey($name) || $key === modelKey($entry['reported'])) {
            $matches[$name] = $entry['family'];
        }
    }
    if (count(array_unique($matches)) !== 1) {
        throw new PrinterError("O modelo $reported ainda não tem um perfil de manutenção compatível.");
    }
    foreach ($matches as $name => $family) {
        if (modelKey($name) === $key) {
            return [$name, profiles()['families'][$family]];
        }
    }
    return [array_key_first($matches), profiles()['families'][reset($matches)]];
}

function backupFolder(): string
{
    $local = getenv('LOCALAPPDATA') ?: sys_get_temp_dir();
    return $local . DIRECTORY_SEPARATOR . 'EpsonResetLocal' . DIRECTORY_SEPARATOR . 'backups';
}

function modelNames(): array
{
    $names = array_keys(profiles()['models']);
    natsort($names);
    return array_values($names);
}

final class UsbIdentification
{
    public function __construct(public readonly string $model) {}
}

final class Epson
{
    public readonly array $targets;
    public readonly array $masks;
    public readonly array $addresses;
    private string $key;
    private string $writeKey;
    private int $width;

    public function __construct(
        private readonly D4 $link,
        public readonly string $model,
        private readonly array $profile,
        public readonly string $identity
    ) {
        $this->key = pack('C*', ...array_slice($profile['read_key'], 0, 2));
        $this->writeKey = implode('', array_map(static fn ($char) => $char === "\0" ? $char : chr(ord($char) + 1),
            str_split($profile['write_key'])));
        $this->width = $profile['sendlen'] ?? 2;
        $this->targets = $profile['waste_reset'];
        $masks = [];
        foreach ($profile['waste_reset_close'] ?? [] as $command) {
            if (!preg_match('/^(0x[0-9a-f]+)\s+(\$\w+)$/i', $command['query'], $match)) {
                throw new PrinterError('O perfil usa uma finalização de reset incompatível.');
            }
            [, $address, $variable] = $match;
            $var = preg_quote($variable, '/');
            if (!preg_match("/^$var\s*:\s*$var\s+(0x[0-9a-f]+)\s+&$/i", $command['var'], $mask)
                || preg_split('/\s+/', trim($command['write'])) !== [$address, $variable]) {
                throw new PrinterError('O perfil usa uma finalização de reset incompatível.');
            }
            $masks[hexdec($address)] = hexdec($mask[1]);
        }
        $this->masks = $masks;
        $writes = array_keys($this->targets + $this->masks);
        $pages = array_merge(...$profile['page_counter']);
        $addresses = $writes;
        foreach ($profile['waste_counters'] as $counter) {
            $addresses = array_merge($addresses, $counter['addresses'], array_column($counter['extra'] ?? [], 'address'));
        }
        $addresses = array_values(array_unique($addresses));
        sort($addresses, SORT_NUMERIC);
        if (strlen($this->key) !== 2 || strlen($this->writeKey) !== 8 || !$this->targets
            || !in_array($this->width, [1, 2], true) || array_intersect($writes, $pages)) {
            throw new PrinterError('O perfil de manutenção tem dados inconsistentes.');
        }
        $this->addresses = $addresses;
    }

    public static function identify(D4 $link): self|UsbIdentification
    {
        $identity = $link->command('di', "\x01", 4);
        if (!preg_match('/\bMFG:\s*(?:SEIKO\s+)?EPSON\s*;/i', $identity)
            || !preg_match('/\bMDL:\s*([^;\r\n]+);/i', $identity, $reported)) {
            throw new PrinterError('A impressora não confirmou fabricante e modelo pelo canal de serviço.');
        }
        $name = trim(iconv('ISO-8859-1', 'UTF-8', $reported[1]));
        $key = modelKey($name);
        if (in_array($key, profiles()['usbOnly'], true)) {
            return new UsbIdentification($key);
        }
        [$model, $profile] = resolveModel($name);
        return new self($link, $model, $profile, base64_encode($identity));
    }

    private function address(int $address): string
    {
        if ($address < 0 || $address >= (1 << (8 * $this->width))) {
            throw new PrinterError('O perfil contém um endereço inválido.');
        }
        return pack($this->width === 2 ? 'v' : 'C', $address);
    }

    public function read(int $address): int
    {
        $reply = $this->link->command('||', $this->key . "\x41\xBE\xA0" . $this->address($address));
        if (!preg_match('/EE:([a-fA-F0-9]{2}|[a-fA-F0-9]{4})([a-fA-F0-9]{2});/', $reply, $match)
            || hexdec($match[1]) !== $address) {
            throw new PrinterError(sprintf('A impressora não retornou uma leitura válida da EEPROM (0x%04X).', $address));
        }
        return hexdec($match[2]);
    }

    public function writeVerified(int $address, int $value): void
    {
        $data = $this->key . "\x42\xBD\x21" . $this->address($address) . chr($value) . $this->writeKey;
        $reply = $this->link->command('||', $data);
        if (str_contains($reply, ':NA;')) {
            throw new PrinterError(sprintf('A impressora recusou a gravação em 0x%04X.', $address));
        }
        if (!str_contains($reply, ':OK;') || $this->read($address) !== $value) {
            throw new PrinterError(sprintf('A gravação em 0x%04X ficou sem confirmação.', $address));
        }
    }

    public function snapshot(): array
    {
        $cells = [];
        foreach ($this->addresses as $address) {
            $cells[$address] = $this->read($address);
        }
        return $cells;
    }

    public function pads(array $cells): array
    {
        $rows = [];
        foreach ($this->profile['waste_counters'] as $index => $counter) {
            $value = 0;
            foreach ($counter['addresses'] as $byte => $address) {
                $value += $cells[$address] << (8 * $byte);
            }
            foreach ($counter['extra'] ?? [] as $flag) {
                $value += (($cells[$flag['address']] & $flag['mask']) >> $flag['shift']) * $flag['weight'];
            }
            $limit = $counter['max'];
            $rows[] = ['name' => $index ? 'Almofada ' . ($index + 1) : 'Almofada principal',
                'value' => $value, 'limit' => $limit, 'percent' => $limit ? round($value * 100 / $limit, 2) : null];
        }
        return $rows;
    }

    public function pages(): ?array
    {
        $values = [];
        foreach ($this->profile['page_counter'] as $group) {
            $count = 0;
            foreach ($group as $address) {
                $count = ($count << 8) | $this->read($address);
            }
            $values[] = $count;
        }
        if ($this->profile['page_counter_combine'] ?? false) {
            $total = array_sum($values);
            if (!$total) {
                throw new PrinterError('Os registros de páginas coloridas e em preto retornaram zero. O total não pôde ser confirmado.');
            }
            $values = [$total];
        }
        return $values ? ['label' => $this->profile['page_counter_label'], 'values' => $values] : null;
    }

    public function resetPads(array $previous, string $folder): array
    {
        $backup = $this->saveBackup($previous, $folder);
        $attempted = [];
        $expected = [];
        $update = function (int $address, int $value, int $current) use (&$attempted, &$expected): void {
            $expected[$address] = $value;
            if ($current !== $value) {
                $attempted[] = $address;
                $this->writeVerified($address, $value);
            }
        };
        try {
            foreach ($this->targets as $address => $value) {
                $update($address, $value, $previous[$address]);
            }
            foreach ($this->masks as $address => $mask) {
                $current = $this->read($address);
                $update($address, $current & $mask, $current);
            }
            $after = $this->snapshot();
            foreach ($expected as $address => $value) {
                if ($after[$address] !== $value) {
                    throw new PrinterError('A leitura final difere dos valores de reset do perfil.');
                }
            }
        } catch (Throwable $error) {
            $restored = true;
            foreach (array_unique(array_reverse($attempted)) as $address) {
                try {
                    if ($this->read($address) !== $previous[$address]) {
                        $this->writeVerified($address, $previous[$address]);
                    }
                } catch (Throwable) {
                    $restored = false;
                }
            }
            $status = $restored ? 'Os valores anteriores foram verificados.'
                : 'A EEPROM pode ter sido alterada parcialmente. Confira o backup antes de tentar de novo.';
            throw new PrinterError("Reset interrompido. $status Backup $backup.", previous: $error);
        }
        return ['before' => $this->pads($previous), 'after' => $this->pads($after),
            'backup' => $backup, 'changed' => count($attempted) > 0];
    }

    private function saveBackup(array $previous, string $folder): string
    {
        if (!is_dir($folder) && !@mkdir($folder, 0700, true)) {
            throw new PrinterError('Não foi possível criar a pasta de backups.');
        }
        $time = new DateTimeImmutable('now', new DateTimeZone('UTC'));
        $name = $this->model . '-' . $time->format('Ymd-His-u') . 'Z.json';
        $eeprom = [];
        foreach ($previous as $address => $value) {
            $eeprom[sprintf('0x%04X', $address)] = $value;
        }
        $data = json_encode(['model' => $this->model, 'time' => $time->format(DATE_ATOM),
            'deviceId' => rtrim(iconv('ISO-8859-1', 'UTF-8', base64_decode($this->identity)), "\0\x0c\r\n"),
            'eeprom' => $eeprom], JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR);
        $file = @fopen($folder . DIRECTORY_SEPARATOR . $name, 'xb');
        if (!$file) {
            throw new PrinterError('Não foi possível criar o backup da EEPROM.');
        }
        try {
            if (fwrite($file, $data) !== strlen($data) || !fflush($file) || !fsync($file)) {
                throw new PrinterError('Não foi possível concluir o backup da EEPROM.');
            }
        } finally {
            fclose($file);
        }
        return $name;
    }
}

final class EpsonUsb
{
    public function __construct(private readonly WindowsUsb $windows) {}

    public function devices(): array
    {
        $rows = [];
        foreach ($this->windows->devices() as $id => $device) {
            // A interface 03 da L5290 é o fax e não responde ao canal D4.
            if ($device['pid'] === '1185' && stripos($device['path'], '&mi_03#') !== false) {
                continue;
            }
            $name = match ($device['pid']) {
                '1185' => 'Epson L5290 Series',
                '1135' => 'Epson L4150 Series',
                default => 'Epson USB · ' . (count($rows) + 1),
            };
            $rows[] = ['id' => $id, 'name' => $name, 'pid' => $device['pid']];
        }
        return $rows;
    }

    public function withPrinter(string $id, callable $operation): mixed
    {
        $device = $this->windows->devices()[$id] ?? null;
        if (!$device) {
            throw new PrinterError('A impressora saiu da USB. Conecte o cabo e busque novamente.');
        }
        $path = $device['path'];
        $candidates = array_unique([preg_replace('/mi_0[012](?=#)/i', 'mi_01', $path), $path,
            preg_replace('/mi_0[012](?=#)/i', 'mi_00', $path), preg_replace('/mi_0[012](?=#)/i', 'mi_02', $path)]);
        foreach ($candidates as $candidate) {
            $session = null;
            try {
                $session = new D4(new WindowsUsbPipe($this->windows, $candidate));
                $session->open();
            } catch (PrinterError $last) {
                $session?->close();
                continue;
            }
            try {
                return $operation(Epson::identify($session));
            } finally {
                $session->close();
            }
        }
        throw $last;
    }
}
