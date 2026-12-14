<?php
declare(strict_types=1);

header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: no-referrer');
header('Permissions-Policy: usb=(self)');
header("Content-Security-Policy: default-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");

if (!in_array($_SERVER['REQUEST_METHOD'] ?? 'GET', ['GET', 'HEAD'], true)) {
    header('Allow: GET, HEAD');
    http_response_code(405);
    exit;
}

$catalog = __DIR__ . '/modelos.json';
if (!is_readable($catalog)) {
    $catalog = dirname(__DIR__) . '/models.json';
}
$template = __DIR__ . '/painel.html';
if (!is_readable($template) || !is_readable($catalog)) {
    http_response_code(500);
    exit('O pacote do painel está incompleto.');
}

$profiles = json_decode(file_get_contents($catalog), true, flags: JSON_THROW_ON_ERROR);
if (!isset($profiles['models'], $profiles['families'])) {
    http_response_code(500);
    exit('Atualize todos os arquivos do pacote do painel.');
}
if (($_GET['dados'] ?? '') === 'webusb') {
    header('Content-Type: application/json; charset=utf-8');
    foreach ($profiles['families'] as &$family) {
        // Explicit pairs preserve the model's EEPROM write order in JavaScript.
        $family['waste_reset'] = array_map(
            static fn ($address, $value) => [(int)$address, $value],
            array_keys($family['waste_reset']),
            array_values($family['waste_reset'])
        );
    }
    unset($family);
    echo json_encode($profiles, JSON_THROW_ON_ERROR);
    exit;
}
$names = array_keys($profiles['models']);
natsort($names);
$items = '';
foreach ($names as $name) {
    $items .= '<li>' . htmlspecialchars($name, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</li>';
}

echo strtr(file_get_contents($template), [
    'Epson Reset Local' => 'Epson Reset Online',
    'Painel local de manutenção' => 'Painel online de manutenção',
    'name="epson-mode" content="local"' => 'name="epson-mode" content="webusb"',
    'src="./app.js"' => 'src="./app.js?v=online-3"',
    'href="./app.css"' => 'href="./app.css?v=otg-1"',
    'Buscando impressoras' => 'Aguardando impressora',
    'O Windows está verificando os dispositivos conectados.' => 'Conecte a Epson por USB e autorize o acesso no navegador.',
    'Selecione a impressora conectada por cabo USB.' => 'Use Chrome ou Edge no computador ou Chrome no Android com USB OTG. O reset depende do acesso USB autorizado pelo sistema.',
    'Verificando serviço local' => 'Aguardando impressora',
    'Windows · USBPRINT' => 'USB pelo navegador',
    ' O reset grava os contadores e salva um backup local da EEPROM.' => '',
    '<small id="model-count"></small>' => '<small id="model-count">(' . count($names) . ')</small>',
    '<span id="usb-only"></span>' => '<span id="usb-only">' . htmlspecialchars(implode(', ', $profiles['usbOnly'] ?? [])) . '</span>',
    '<!-- lista-modelos -->' => $items,
]);
