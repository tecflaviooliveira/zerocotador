<?php
declare(strict_types=1);

class PrinterError extends RuntimeException {}

interface UsbPipe
{
    public function write(string $data): void;
    public function read(int $timeoutMs): string;
    public function close(): void;
}

/** USBPRINT through Win32, using the x64 layouts of SetupAPI and OVERLAPPED. */
final class WindowsUsb
{
    private FFI $setup;
    public readonly FFI $kernel;

    public function __construct()
    {
        if (PHP_OS_FAMILY !== 'Windows' || PHP_INT_SIZE !== 8 || !extension_loaded('FFI')) {
            throw new PrinterError('O conector requer PHP x64 com FFI no Windows.');
        }
        $this->setup = FFI::cdef(<<<'C'
            typedef struct { uint32_t Data1; uint16_t Data2, Data3; uint8_t Data4[8]; } GUID;
            typedef struct { uint32_t cbSize; GUID InterfaceClassGuid; uint32_t Flags; uintptr_t Reserved; } InterfaceData;
            intptr_t SetupDiGetClassDevsW(const GUID*, const uint16_t*, intptr_t, uint32_t);
            int SetupDiEnumDeviceInterfaces(intptr_t, void*, const GUID*, uint32_t, InterfaceData*);
            int SetupDiGetDeviceInterfaceDetailW(intptr_t, InterfaceData*, void*, uint32_t, uint32_t*, void*);
            int SetupDiDestroyDeviceInfoList(intptr_t);
            C, 'setupapi.dll');
        $this->kernel = FFI::cdef(<<<'C'
            typedef struct { uintptr_t Internal, InternalHigh; uint32_t Offset, OffsetHigh; intptr_t hEvent; } IO;
            intptr_t CreateFileW(const uint16_t*, uint32_t, uint32_t, void*, uint32_t, uint32_t, intptr_t);
            intptr_t CreateEventW(void*, int, int, const uint16_t*);
            int CloseHandle(intptr_t);
            uint32_t GetLastError(void);
            int ReadFile(intptr_t, void*, uint32_t, uint32_t*, IO*);
            int WriteFile(intptr_t, const void*, uint32_t, uint32_t*, IO*);
            uint32_t WaitForSingleObject(intptr_t, uint32_t);
            int GetOverlappedResult(intptr_t, IO*, uint32_t*, int);
            int CancelIoEx(intptr_t, IO*);
            int MultiByteToWideChar(uint32_t, uint32_t, const char*, int, uint16_t*, int);
            C, 'kernel32.dll');
    }

    public static function invalidHandle(int $handle): bool
    {
        return $handle === 0 || $handle === -1;
    }

    public function wide(string $text): FFI\CData
    {
        $size = $this->kernel->MultiByteToWideChar(65001, 8, $text, -1, null, 0);
        if ($size <= 0) {
            throw new PrinterError('O Windows recusou a conversão do caminho.');
        }
        $data = $this->kernel->new("uint16_t[$size]");
        if (!$this->kernel->MultiByteToWideChar(65001, 8, $text, -1, $data, $size)) {
            throw new PrinterError('O Windows recusou a conversão do caminho.');
        }
        return $data;
    }

    public function devices(): array
    {
        $guid = $this->setup->new('GUID');
        $guid->Data1 = 0x28D78FAD;
        $guid->Data2 = 0x5A12;
        $guid->Data3 = 0x11D1;
        FFI::memcpy($guid->Data4, hex2bin('AE5B0000F803A8C2'), 8);
        $set = $this->setup->SetupDiGetClassDevsW(FFI::addr($guid), null, 0, 0x12);
        if (self::invalidHandle($set)) {
            throw new PrinterError('O Windows não conseguiu consultar as interfaces USBPRINT.');
        }
        $paths = [];
        try {
            for ($index = 0; ; $index++) {
                $interface = $this->setup->new('InterfaceData');
                $interface->cbSize = FFI::sizeof($interface);
                if (!$this->setup->SetupDiEnumDeviceInterfaces($set, null, FFI::addr($guid), $index, FFI::addr($interface))) {
                    break;
                }
                $size = $this->setup->new('uint32_t');
                $interfacePtr = FFI::addr($interface);
                $this->setup->SetupDiGetDeviceInterfaceDetailW($set, $interfacePtr, null, 0, FFI::addr($size), null);
                $length = $size->cdata;
                if ($length < 8) {
                    continue;
                }
                $detail = $this->setup->new("uint8_t[$length]");
                FFI::memcpy($detail, pack('V', 8), 4);
                if (!$this->setup->SetupDiGetDeviceInterfaceDetailW($set, $interfacePtr, $detail, $length, null, null)) {
                    continue;
                }
                $path = rtrim((string)iconv('UTF-16LE', 'UTF-8', substr(FFI::string($detail, $length), 4)), "\0");
                if (preg_match('/vid_04b8&pid_([0-9a-f]{4})/i', $path, $match)) {
                    $id = substr(hash('sha256', strtolower($path)), 0, 24);
                    $paths[$id] = ['path' => $path, 'pid' => strtoupper($match[1])];
                }
            }
        } finally {
            $this->setup->SetupDiDestroyDeviceInfoList($set);
        }
        return $paths;
    }
}

final class WindowsUsbPipe implements UsbPipe
{
    private int $handle;

    public function __construct(private readonly WindowsUsb $windows, string $path)
    {
        $this->handle = $this->windows->kernel->CreateFileW(
            $this->windows->wide($path), 0xC0000000, 3, null, 3, 0x40000000, 0
        );
        if (WindowsUsb::invalidHandle($this->handle)) {
            throw new PrinterError('O Windows não abriu a USB. Confira o cabo, a fila de impressão e o Epson Status Monitor.');
        }
    }

    private function transfer(?string $data, int $size, int $timeout): string
    {
        $api = $this->windows->kernel;
        $event = $api->CreateEventW(null, 1, 0, null);
        if (WindowsUsb::invalidHandle($event)) {
            throw new PrinterError('O Windows não conseguiu iniciar a transferência USB.');
        }
        try {
            $io = $api->new('IO');
            $io->hEvent = $event;
            $transferred = $api->new('uint32_t');
            $buffer = $api->new("uint8_t[$size]");
            $reading = $data === null;
            if (!$reading) {
                FFI::memcpy($buffer, $data, $size);
            }
            $pointer = FFI::addr($io);
            $count = FFI::addr($transferred);
            $ok = $reading ? $api->ReadFile($this->handle, $buffer, $size, $count, $pointer)
                : $api->WriteFile($this->handle, $buffer, $size, $count, $pointer);
            if (!$ok) {
                if ($api->GetLastError() !== 997) {
                    throw new PrinterError('O Windows interrompeu a transferência USB.');
                }
                $wait = $api->WaitForSingleObject($event, $timeout);
                if ($wait !== 0) {
                    $api->CancelIoEx($this->handle, $pointer);
                    // The buffer and OVERLAPPED must survive until the driver completes the cancellation.
                    $completed = $api->GetOverlappedResult($this->handle, $pointer, $count, 1);
                    if (!$completed && $reading && $wait === 258 && $api->GetLastError() === 995) {
                        return '';
                    }
                    if (!$completed) {
                        throw new PrinterError('A transferência USB ficou sem confirmação.');
                    }
                } elseif (!$api->GetOverlappedResult($this->handle, $pointer, $count, 0)) {
                    throw new PrinterError('A transferência USB foi interrompida.');
                }
            }
            if (!$reading && $transferred->cdata !== $size) {
                throw new PrinterError('A impressora recebeu apenas parte da transferência USB.');
            }
            return $reading ? FFI::string($buffer, $transferred->cdata) : '';
        } finally {
            $api->CloseHandle($event);
        }
    }

    public function write(string $data): void
    {
        $this->transfer($data, strlen($data), 3000);
    }

    public function read(int $timeoutMs): string
    {
        return $this->transfer(null, 4096, $timeoutMs);
    }

    public function close(): void
    {
        if (!WindowsUsb::invalidHandle($this->handle)) {
            $this->windows->kernel->CloseHandle($this->handle);
            $this->handle = 0;
        }
    }
}
