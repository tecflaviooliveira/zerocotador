<?php
declare(strict_types=1);

header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: no-referrer');
header("Content-Security-Policy: default-src 'self'; connect-src 'self' http://127.0.0.1:8766; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");

if (!in_array($_SERVER['REQUEST_METHOD'] ?? 'GET', ['GET', 'HEAD'], true)) {
    header('Allow: GET, HEAD');
    http_response_code(405);
    exit;
}

$catalog = __DIR__ . '/modelos.json';
$template = __DIR__ . '/painel.html';
if (!is_readable($template)) {
    http_response_code(500);
    exit('O arquivo painel.html está ausente.');
}

$names = [];
if (is_readable($catalog)) {
    $names = json_decode(file_get_contents($catalog), true) ?? [];
} elseif (is_readable(dirname(__DIR__) . '/models.json')) {
    $profiles = json_decode(file_get_contents(dirname(__DIR__) . '/models.json'), true) ?? [];
    $names = array_keys($profiles['models'] ?? []);
}
natsort($names);
$items = '';
foreach ($names as $name) {
    $items .= '<li>' . htmlspecialchars($name, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</li>';
}

echo strtr(file_get_contents($template), [
    'Epson Reset Local' => 'Epson Reset Online',
    'Painel local de manutenção' => 'Painel online de manutenção',
    'name="epson-mode" content="local"' => 'name="epson-mode" content="online"',
    '<small id="model-count"></small>' => '<small id="model-count">(' . count($names) . ')</small>',
    '<!-- lista-modelos -->' => $items,
]);
