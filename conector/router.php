<?php
declare(strict_types=1);

require_once __DIR__ . '/Bridge.php';

serveBridge(BRIDGE_ADDRESS, getenv('EPSON_PHP_STATE') ?: '', getenv('EPSON_PHP_TOKEN') ?: '',
    getenv('EPSON_PHP_ORIGIN') ?: '', static fn () => new EpsonUsb(new WindowsUsb()));
