<?php
declare(strict_types=1);

require_once __DIR__ . '/Epson.php';

const BRIDGE_ADDRESS = '127.0.0.1:8766';

function token(): string
{
    return rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
}

function hostedSite(string $value): array
{
    $url = trim($value);
    $parts = parse_url($url);
    $scheme = strtolower($parts['scheme'] ?? '');
    $host = strtolower($parts['host'] ?? '');
    $local = $scheme === 'http' && in_array($host, ['localhost', '127.0.0.1'], true);
    if ((!$local && $scheme !== 'https') || !preg_match('/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/D', $host)
        || isset($parts['user']) || isset($parts['pass']) || isset($parts['fragment'])
        || preg_match('/[\s\\\\\x00-\x1f\x7f]/', $url)) {
        throw new PrinterError('Informe a URL HTTPS completa do painel publicado.');
    }
    $port = $parts['port'] ?? ($scheme === 'https' ? 443 : 80);
    $origin = "$scheme://$host";
    if ($port !== ($scheme === 'https' ? 443 : 80)) {
        $origin .= ':' . $port;
    }
    return [$origin . ($parts['path'] ?? '/') . (isset($parts['query']) ? '?' . $parts['query'] : ''), $origin];
}

final class BridgeActions
{
    public function __construct(private readonly object $usb, private readonly string $state,
        private readonly ?string $backups = null) {}

    public function read(string $id): array
    {
        return $this->usb->withPrinter($id, function (Epson $device) use ($id): array {
            $snapshot = $device->snapshot();
            $pages = null;
            $pagesError = false;
            try {
                $pages = $device->pages();
            } catch (PrinterError) {
                $pagesError = true;
            }
            $challenge = token();
            $record = json_encode(['expires' => time() + 300, 'token' => $challenge,
                'model' => $device->model, 'identity' => $device->identity, 'snapshot' => $snapshot], JSON_THROW_ON_ERROR);
            if (@file_put_contents($this->file($id), $record) !== strlen($record)) {
                throw new PrinterError('Não foi possível registrar a leitura para confirmar o reset.');
            }
            return ['model' => $device->model, 'pads' => $device->pads($snapshot), 'pages' => $pages,
                'pagesError' => $pagesError, 'challenge' => $challenge];
        });
    }

    public function reset(string $id, array $payload): array
    {
        $challenge = $payload['challenge'] ?? null;
        if (!is_string($challenge) || ($payload['maintenanceDone'] ?? null) !== true) {
            throw new PrinterError('Confirme a manutenção física das almofadas.');
        }
        $file = $this->file($id);
        $record = is_file($file) ? json_decode(file_get_contents($file), true) : null;
        if (!$record || $record['expires'] <= time() || !hash_equals($record['token'], $challenge)
            || ($payload['model'] ?? null) !== $record['model']) {
            throw new PrinterError('A confirmação expirou ou o modelo mudou. Leia os contadores novamente.');
        }
        if (!unlink($file)) {
            throw new PrinterError('Não foi possível validar a confirmação de uso único.');
        }
        return $this->usb->withPrinter($id, function (Epson $device) use ($record): array {
            if ($device->model !== $record['model'] || $device->identity !== $record['identity']) {
                throw new PrinterError('A identidade da impressora mudou. Leia os contadores novamente.');
            }
            $snapshot = $device->snapshot();
            if ($snapshot !== $record['snapshot']) {
                throw new PrinterError('Os dados da EEPROM mudaram. Leia os contadores novamente.');
            }
            return $device->resetPads($snapshot, $this->backups ?? backupFolder());
        });
    }

    private function file(string $id): string
    {
        if (!preg_match('/^[a-f0-9]{24}$/D', $id)) {
            throw new PrinterError('Selecione uma impressora USB válida.');
        }
        return $this->state . DIRECTORY_SEPARATOR . $id . '.json';
    }
}

function reply(int $status, array $body): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
}

function serveBridge(string $address, string $state, string $accessToken, string $site, callable $usb): void
{
    ignore_user_abort(true);
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: DENY');
    header('Referrer-Policy: no-referrer');
    header("Content-Security-Policy: default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");

    $path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
    $routes = ['/api/session' => 'GET', '/api/devices' => 'GET', '/api/read' => 'POST', '/api/reset' => 'POST'];
    $expected = $routes[$path] ?? null;
    if (($_SERVER['HTTP_HOST'] ?? '') !== $address || $state === '' || $accessToken === '') {
        reply(403, ['error' => 'Use o endereço local aberto pelo conector.']);
        return;
    }
    // Only a top-level visit can reopen the panel chosen at connector startup.
    if ($site !== '' && $path === '/' && $method === 'GET'
        && ($_SERVER['HTTP_SEC_FETCH_DEST'] ?? '') === 'document') {
        [$panel, $allowed] = hostedSite(getenv('EPSON_PANEL_URL') ?: $site . '/web/');
        if ($allowed === $site) {
            header('Content-Type: text/html; charset=utf-8');
            $link = htmlspecialchars($panel . '#conector=' . $accessToken, ENT_QUOTES, 'UTF-8');
            echo '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Conector Epson</title>'
                . '<h1>Conector Epson para Windows</h1><p>Abra o painel autorizado para usar a impressora USB.</p>'
                . '<a rel="noreferrer" href="' . $link . '">Conectar ao painel em ' . htmlspecialchars($site) . '</a></html>';
            return;
        }
    }
    if ($site !== '' && $origin === $site) {
        header("Access-Control-Allow-Origin: $site");
        header('Vary: Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
        if ($method === 'OPTIONS') {
            $headers = strtolower($_SERVER['HTTP_ACCESS_CONTROL_REQUEST_HEADERS'] ?? '');
            $headers = array_filter(array_map('trim', explode(',', $headers)));
            if ($expected === ($_SERVER['HTTP_ACCESS_CONTROL_REQUEST_METHOD'] ?? '')
                && !array_diff($headers, ['content-type', 'x-local-token'])) {
                header('Access-Control-Allow-Methods: ' . $expected);
                header('Access-Control-Allow-Headers: Content-Type, X-Local-Token');
                http_response_code(204);
                return;
            }
        }
    }
    if ($site === '' && $method === 'GET') {
        $assets = ['/' => ['painel.html', 'text/html'], '/app.css' => ['app.css', 'text/css'],
            '/app.js' => ['app.js', 'text/javascript']];
        if (isset($assets[$path])) {
            [$file, $type] = $assets[$path];
            header("Content-Type: $type; charset=utf-8");
            readfile(dirname(__DIR__) . '/web/' . $file);
            return;
        }
    }
    if ($method !== $expected) {
        reply($method === 'OPTIONS' ? 403 : 404, ['error' => 'Operação inexistente ou conexão recusada.']);
        return;
    }
    if (($site !== '' || $method === 'POST') &&
        ($origin !== ($site ?: "http://$address") || !hash_equals($accessToken, $_SERVER['HTTP_X_LOCAL_TOKEN'] ?? ''))) {
        reply(403, ['error' => 'Abra o painel pelo Conector Epson no Windows.']);
        return;
    }
    if ($path === '/api/session') {
        reply(200, $site !== '' ? ['backupFolder' => BACKUP_LABEL] : [
            'backupFolder' => backupFolder(), 'token' => $accessToken, 'models' => modelNames(),
        ]);
        return;
    }
    if ($method === 'POST') {
        $type = strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0]));
        $raw = file_get_contents('php://input', length: 2049);
        $data = is_string($raw) && strlen($raw) <= 2048 && $type === 'application/json' ? json_decode($raw, true) : null;
        $id = $data['id'] ?? null;
        if (!is_string($id) || !preg_match('/^[a-f0-9]{24}$/D', $id)) {
            reply(400, ['error' => 'Selecione uma impressora USB válida.']);
            return;
        }
    }
    $lock = @fopen($state . DIRECTORY_SEPARATOR . 'usb.lock', 'c');
    if (!$lock) {
        reply(503, ['error' => 'O conector não conseguiu abrir o controle local da USB.']);
        return;
    }
    try {
        if (!flock($lock, LOCK_EX | LOCK_NB)) {
            reply(409, ['error' => 'Há outra operação USB em andamento. Aguarde a conclusão.']);
            return;
        }
        $backend = $usb();
        if ($path === '/api/devices') {
            reply(200, ['devices' => $backend->devices()]);
        } else {
            $actions = new BridgeActions($backend, $state);
            reply(200, $path === '/api/read' ? $actions->read($id) : $actions->reset($id, $data));
        }
    } catch (PrinterError $error) {
        reply(409, ['error' => $error->getMessage()]);
    } catch (Throwable $error) {
        error_log($error->getMessage());
        reply(503, ['error' => 'O conector encontrou um erro ao comunicar-se com o Windows.']);
    } finally {
        fclose($lock);
    }
}
