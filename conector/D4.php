<?php
declare(strict_types=1);

require_once __DIR__ . '/Usb.php';

/** IEEE 1284.4 transport and the EPSON-CTRL channel. */
final class D4
{
    public const ENTER = "\x00\x00\x00\x1b\x01@EJL 1284.4\n@EJL\n@EJL\n";
    private string $buffer = '';
    private int $revision = 0x20;
    private bool $initialized = false;

    public function __construct(private readonly UsbPipe $pipe) {}

    public static function packet(int $socket, string $payload, int $credit = 1): string
    {
        return pack('CCnCC', $socket, $socket, strlen($payload) + 6, $credit, 0) . $payload;
    }

    private function receive(int $timeout): ?array
    {
        $deadline = hrtime(true) + $timeout * 1_000_000;
        while (true) {
            if (strlen($this->buffer) >= 6) {
                $size = unpack('n', substr($this->buffer, 2, 2))[1];
                if ($size < 6) {
                    $this->buffer = '';
                    throw new PrinterError('A impressora respondeu com um pacote USB inválido.');
                }
                if (strlen($this->buffer) >= $size) {
                    $reply = [ord($this->buffer[0]), substr($this->buffer, 6, $size - 6)];
                    $this->buffer = substr($this->buffer, $size);
                    return $reply;
                }
            }
            $left = (int)ceil(($deadline - hrtime(true)) / 1_000_000);
            if ($left <= 0) {
                return null;
            }
            // Uma transferência vazia pode anteceder os dados ou separar fragmentos.
            $bytes = $this->pipe->read($left);
            $this->buffer .= $bytes;
        }
    }

    private function send(int $socket, string $data, int $credit = 1): void
    {
        $this->pipe->write(self::packet($socket, $data, $credit));
    }

    public function open(): void
    {
        for ($drains = 0; $drains < 8 && $this->pipe->read(300) !== ''; $drains++) {
            // Discard bytes left by a previous client before entering packet mode.
        }
        $this->pipe->write(self::ENTER);
        usleep(200_000);
        $this->receive(2500);
        for ($attempt = 0; $attempt < 3; $attempt++) {
            $this->send(0, "\0" . chr($this->revision));
            $reply = $this->receive(2500)[1] ?? '';
            if (strlen($reply) < 3 || $reply[0] !== "\x80") {
                break;
            }
            if ($reply[1] === "\0") {
                $this->initialized = true;
                break;
            }
            $alternate = ord($reply[2]);
            if ($alternate === $this->revision || !in_array($alternate, [0x10, 0x20], true)) {
                break;
            }
            $this->revision = $alternate;
        }
        if (!$this->initialized) {
            throw new PrinterError('A impressora não respondeu à abertura da sessão USB D4.');
        }
        $data = pack('CCCnnn', 1, 2, 2, 0x100, 0x100, 0);
        $this->send(0, $this->revision === 0x10 ? $data . "\0\0" : $data);
        $reply = $this->receive(2500)[1] ?? '';
        if (!str_starts_with($reply, "\x81\0")) {
            throw new PrinterError('A impressora recusou o canal de serviço USB.');
        }
    }

    public function command(string $name, string $payload, int $tries = 3): string
    {
        $credit = $this->revision === 0x10 ? pack('CCCnn', 4, 2, 2, 0x80, 0xffff) : pack('CCCn', 4, 2, 2, 8);
        $this->send(0, $credit);
        for ($attempt = 0; $attempt < 4; $attempt++) {
            $reply = $this->receive(1500);
            if ($reply === null || str_starts_with($reply[1], "\x84")) {
                break;
            }
        }
        $this->send(0, pack('CCCn', 3, 2, 2, 8));
        $this->receive(1200);
        $this->send(2, $name . pack('v', strlen($payload)) . $payload, 8);
        for ($attempt = 0; $attempt < $tries; $attempt++) {
            $reply = $this->receive(2000);
            if ($reply !== null && $reply[0] === 2 && $reply[1] !== '') {
                return $reply[1];
            }
        }
        return '';
    }

    public function close(): void
    {
        try {
            if ($this->initialized) {
                $this->send(0, "\x08");
                $this->receive(500);
            }
        } catch (PrinterError) {
            // Release the OS handle even when a disconnected printer cannot answer D4 Exit.
        } finally {
            $this->pipe->close();
        }
    }
}
