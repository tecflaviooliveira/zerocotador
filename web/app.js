"use strict";

const $ = (id) => document.getElementById(id);
const formatter = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const confirmDialog = $("confirm");
const connectorMatch = /^#conector=([A-Za-z0-9_-]{43})$/.exec(location.hash);
const sessionKey = "epson.connector." + location.pathname;
const installedKey = "epson.windows.connected";
let connectorToken = connectorMatch?.[1] || "";
try {
  if (connectorToken) sessionStorage.setItem(sessionKey, connectorToken);
  else connectorToken = sessionStorage.getItem(sessionKey) || "";
} catch { /* A sessão atual também funciona sem armazenamento. */ }
const windowsBase = "http://127.0.0.1:8766";
const connectorBase = connectorToken ? windowsBase : "";
const directUsb = document.querySelector('meta[name="epson-mode"]').content === "webusb" && !connectorToken;
const windowsPanel = directUsb && /Windows/i.test(navigator.userAgent) &&
  location.origin === "https://hilly-salmon-gnu-49.hostingersite.com" && location.pathname.startsWith("/web/");

if (connectorMatch) history.replaceState(null, "", location.pathname + location.search);

let session;
let report;
let busy = false;
let deviceCount = 0;
let webUsb;
let printer;
let usbRead;
let windowsScanComplete = false;

async function api(path, payload) {
  const options = { cache: "no-store", headers: {} };
  if (connectorToken) {
    options.headers["X-Local-Token"] = connectorToken;
    options.targetAddressSpace = "loopback";
  }
  if (payload) {
    options.method = "POST";
    options.headers["Content-Type"] = "application/json";
    if (!connectorToken) options.headers["X-Local-Token"] = session.token;
    options.body = JSON.stringify(payload);
  }
  let response;
  try {
    response = await fetch(connectorBase + path, options);
  } catch {
    throw new Error(connectorToken
      ? "Confira se o Conector USB Epson está na bandeja do Windows e se o navegador permite acesso local."
      : "O serviço local está indisponível. Abra Iniciar.cmd e recarregue o painel.");
  }
  if (connectorToken && response.status === 403) {
    if (path === "/api/session" && !connectorMatch) await connectThroughWindows();
    throw new Error("A sessão terminou. Abra o painel pelo ícone do Conector USB Epson na bandeja do Windows.");
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "A operação não pôde ser concluída.");
  return result;
}

function enableControls() {
  $("scan").disabled = busy || (directUsb && !windowsPanel && !webUsb);
  $("devices").disabled = busy;
  const canRead = directUsb ? printer : session && $("devices").value;
  $("read").disabled = usbRead ? usbRead.signal.aborted : busy || !canRead;
  $("read").textContent = usbRead ? "Parar tentativas" : "Ler contadores";
  $("reset").disabled = busy || !report?.challenge;
}

function notice(message = "", kind = "progress", progress = null) {
  const feedback = $("feedback");
  if (!usbRead) $("winusb-help").hidden = true;
  $("feedback-message").textContent = message;
  const row = $("feedback-progress-row");
  const bar = $("feedback-progress");
  const fill = $("feedback-progress-fill");
  const value = $("feedback-progress-value");
  row.hidden = !message || (typeof progress !== "number" && progress !== true);
  bar.classList.toggle("is-indeterminate", progress === true);
  if (typeof progress === "number") {
    const percent = Math.max(0, Math.min(100, Math.round(progress)));
    fill.style.width = percent + "%";
    value.textContent = percent + "%";
    bar.setAttribute("aria-valuenow", String(percent));
    bar.setAttribute("aria-valuetext", "Reset " + percent + "%");
  } else {
    fill.style.width = progress === true ? "32%" : "0%";
    value.textContent = "";
    bar.removeAttribute("aria-valuenow");
    bar.setAttribute("aria-valuetext", progress === true ? "Operação em andamento" : "");
  }
  feedback.dataset.kind = kind;
  feedback.hidden = !message;
}

async function run(task) {
  if (busy) return;
  busy = true;
  enableControls();
  try {
    await task();
  } catch (error) {
    if (directUsb && (error.name === "SecurityError" || error.name === "NotAllowedError")) {
      notice("O navegador bloqueou a USB. Confira a permissão deste site e selecione a Epson novamente.", "error");
      return;
    }
    if (directUsb && /Windows/i.test(navigator.userAgent) &&
        /indisponível para WebUSB|claim interface|não conseguiu abrir a Epson/i.test(error.message)) {
      notice(error.message, "error");
      $("winusb-l455").hidden = printer?.productId !== 0x08c2;
      $("winusb-help").hidden = false;
      return;
    }
    notice(error.message, "error");
  } finally {
    busy = false;
    enableControls();
  }
}

function clearReading() {
  report = null;
  $("device-model").hidden = true;
  $("reading").hidden = true;
  $("counter-empty").hidden = false;
}

function setConnection() {
  const text = deviceCount === 1 ? "1 dispositivo encontrado" : deviceCount + " dispositivos encontrados";
  $("connection").textContent = deviceCount ? text : "Aguardando impressora";
}

function showDevices(devices, selected) {
  const options = devices.map((device) => {
    const label = device.pid ? device.name + " (produto " + device.pid + ")" : device.name;
    return new Option(label, device.id);
  });
  $("devices").replaceChildren(...options);
  if (devices.some((device) => device.id === selected)) $("devices").value = selected;
  deviceCount = devices.length;
  $("device-picker").hidden = deviceCount === 0;
  $("device-empty").hidden = deviceCount > 0;
  $("device-title").textContent = "Nenhuma Epson conectada";
  $("device-help").textContent = "Ligue a impressora, conecte o cabo USB e clique em Selecionar impressora.";
  setConnection();
}

async function scan() {
  notice("");
  await run(async () => {
    if (connectorToken) {
      let permission = "prompt";
      try {
        permission = (await navigator.permissions.query({ name: "loopback-network" })).state;
      } catch {
        // Older browsers trigger the permission prompt from the connection attempt.
      }
      if (permission === "denied") {
        $("device-title").textContent = "Acesso local bloqueado";
        $("device-help").textContent = "Nas permissões deste site no navegador, permita o acesso à rede local e tente novamente.";
        $("scan").textContent = "Tentar novamente";
        notice("O acesso ao conector local foi negado nas permissões do navegador.", "error");
        return;
      }
    }
    if (!session) {
      session = await api("/api/session");
      if (Array.isArray(session.models)) {
        $("usb-only").textContent = (session.usbOnly || []).join(", ");
        const items = session.models.map((name) => {
          const entry = document.createElement("li");
          entry.textContent = name;
          return entry;
        });
        $("model-list").replaceChildren(...items);
        $("model-count").textContent = "(" + items.length + ")";
      }
    }
    const selected = $("devices").value;
    clearReading();
    const result = await api("/api/devices");
    showDevices(result.devices, selected);
    if (result.devices.length > 1 && !result.devices.some(device => device.id === selected)) {
      $("devices").add(new Option("Selecione uma impressora", ""), 0);
      $("devices").value = "";
      notice("Selecione a impressora na lista do Windows.");
    }
    if (connectorToken) {
      windowsScanComplete = true;
      try { localStorage.setItem(installedKey, "yes"); } catch { /* O acesso manual continua disponível. */ }
      $("scan").textContent = "Atualizar impressoras";
    }
    if ($("devices").value) await readCounters();
  });
}

function prepareConnector() {
  showDevices([]);
  $("device-title").textContent = "Conectando ao Windows";
  $("device-help").textContent = "Se o navegador solicitar acesso à rede local, clique em Permitir.";
  $("scan").textContent = "Tentar novamente";
  scan();
}

function showWebPrinter(device) {
  printer = device;
  showDevices([{ id: "webusb", name: device.productName || "Epson USB",
    pid: device.productId.toString(16).toUpperCase().padStart(4, "0") }], "webusb");
}

function chooseUsb() {
  run(async () => {
    clearReading();
    notice("");
    try {
      showWebPrinter(await webUsb.choose());
    } catch (error) {
      if (error.name === "NotFoundError") {
        notice("Nenhuma Epson foi selecionada. Confira o cabo e a disponibilidade da interface USB no Windows.");
        return;
      }
      throw new Error("O navegador recusou a seleção USB. Confira as permissões USB nas configurações do site.");
    }
    await readCounters();
  });
}

async function prepareWebUsb() {
  showDevices([]);
  if (!window.isSecureContext) {
    notice("Abra o painel pelo endereço HTTPS para usar a USB.", "error");
    return;
  }
  if (!navigator.usb?.requestDevice) {
    if (windowsPanel) enableControls();
    else notice("Use Chrome ou Edge atualizado, em uma janela do navegador com acesso WebUSB.", "error");
    return;
  }
  try {
    const configUrl = new URL("./index.php", location.href);
    configUrl.searchParams.set("dados", "webusb");
    const [{ BrowserEpson }, response] = await Promise.all([
      import("./webusb.js?v=usb-retry-1"), fetch(configUrl),
    ]);
    if (!response.ok) throw new Error("Catálogo indisponível.");
    webUsb = new BrowserEpson(navigator.usb, await response.json());
    navigator.usb.addEventListener("disconnect", (event) => {
      if (event.device !== printer) return;
      printer = null;
      clearReading();
      showDevices([]);
      notice(usbRead ? "Aguardando a reconexão da mesma Epson. Confira o cabo USB."
        : "A impressora foi desconectada. Reconecte o cabo e selecione-a novamente.");
      enableControls();
    });
  } catch {
    notice("Não foi possível carregar os perfis USB. Recarregue o painel.", "error");
  }
  enableControls();
}

function renderPads(pads) {
  const entries = pads.map((pad) => {
    const element = document.createElement("div");
    element.className = "pad";
    const heading = document.createElement("div");
    heading.className = "pad-heading";
    const name = document.createElement("span");
    const amount = document.createElement("strong");
    const caption = document.createElement("small");
    name.textContent = pad.name;
    amount.textContent = pad.percent == null ? formatter.format(pad.value) : formatter.format(pad.percent) + "%";
    caption.textContent = pad.limit ? formatter.format(pad.value) + " / " + formatter.format(pad.limit) + " unidades"
      : "Limite indisponível";
    heading.append(name, amount);
    element.append(heading);
    if (pad.percent != null) {
      const progress = document.createElement("progress");
      progress.setAttribute("aria-label", pad.name);
      progress.max = 100;
      progress.value = Math.min(pad.percent, 100);
      element.classList.toggle("over-limit", pad.percent >= 100);
      element.append(progress);
    }
    element.append(caption);
    return element;
  });
  $("pad-data").replaceChildren(...entries);
}

function renderReading(data) {
  $("device-model").textContent = "Epson " + data.model;
  $("device-model").hidden = false;
  const selected = $("devices").selectedOptions[0];
  if (selected) selected.textContent = "Epson " + data.model;
  if (data.usbOnly) return;
  $("counter-empty").hidden = true;
  $("reading").hidden = false;
  $("pages-label").textContent = data.pages?.label || "Contador de páginas";
  $("pages-value").textContent = data.pages ? formatter.format(data.pages.values.reduce((total, value) => total + value, 0))
    : data.pagesError ? "Leitura indisponível" : "Sem dados para este modelo";
  const pageError = $("pages-error");
  const detail = typeof data.pagesError === "string" ? data.pagesError : "";
  pageError.textContent = detail;
  pageError.hidden = !detail;
  renderPads(data.pads);
}

function restartPanel() {
  try {
    sessionStorage.removeItem(sessionKey);
  } catch { /* O painel também pode ser reiniciado sem armazenamento. */ }
  location.reload();
}

$("reset-complete").addEventListener("close", restartPanel);

function openWindowsApp() {
  $("connection-options").close();
  notice("Autorize a abertura do Conector USB Epson. Se necessário, volte a Selecionar impressora para baixar o instalador.");
  location.assign("epsonreset://conectar/");
}

function showInstallSteps() {
  $("install-step").textContent = "Abra ConectorUSB.msi em Downloads, conclua a instalação e depois clique em Abrir conector.";
  $("launch-windows").textContent = "Abrir conector";
  $("already-installed").hidden = true;
  $("download-msi").hidden = false;
}

$("already-installed").addEventListener("click", openWindowsApp);
$("download-msi").addEventListener("click", showInstallSteps);
$("launch-windows").addEventListener("click", () => {
  if (!$("already-installed").hidden) {
    $("download-msi").click();
    return;
  }
  openWindowsApp();
});
$("use-webusb").addEventListener("click", () => {
  $("connection-options").close();
  chooseUsb();
});

$("scan").addEventListener("click", () => {
  if (windowsPanel) {
    let connectedBefore = false;
    try { connectedBefore = localStorage.getItem(installedKey) === "yes"; } catch { /* Primeira conexão. */ }
    const downloadFirst = !connectedBefore && !$("installer-download").hidden;
    $("already-installed").hidden = !downloadFirst;
    $("download-msi").hidden = downloadFirst;
    $("launch-windows").textContent = "Conectar pelo Windows";
    $("install-step").textContent = connectedBefore ? "Conector já usado neste navegador."
      : "No primeiro acesso, clique em Conectar pelo Windows para baixar o instalador.";
    $("use-webusb").disabled = !webUsb;
    $("connection-options").showModal();
    return;
  }
  if (windowsScanComplete) {
    restartPanel();
    return;
  }
  if (directUsb) chooseUsb();
  else scan();
});
$("devices").addEventListener("change", () => {
  clearReading();
  notice("");
  enableControls();
  if ($("devices").value) run(readCounters);
});

$("read").addEventListener("click", () => {
  if (usbRead) {
    usbRead.abort();
    enableControls();
    notice("Encerrando a tentativa de conexão.");
    return;
  }
  run(readCounters);
});

window.addEventListener("pagehide", () => usbRead?.abort());

async function readWebPrinter(selected) {
  usbRead = new AbortController();
  enableControls();
  try {
    const { device, reading } = await webUsb.readUntilConnected(selected, {
      signal: usbRead.signal,
      onProgress: (_percent, detail) => {
        if (detail && !usbRead.signal.aborted) notice(detail);
      },
      onRetry: ({ attempt, seconds, message }) => {
        const windows = /Windows/i.test(navigator.userAgent);
        const hint = windows && attempt >= 3 && message.includes("indisponível para WebUSB")
          ? " Confira o driver em “Como liberar o acesso USB no Windows”." : "";
        notice(`Tentativa ${attempt}. ${message} Nova tentativa em ${seconds} s.${hint}`);
        if (windows) {
          $("winusb-l455").hidden = selected.productId !== 0x08c2;
          $("winusb-help").hidden = false;
        }
      },
    });
    showWebPrinter(device);
    return reading;
  } catch (error) {
    if (!usbRead.signal.aborted) throw error;
    notice("Tentativas interrompidas.");
    return null;
  } finally {
    usbRead = null;
  }
}

async function readCounters() {
  clearReading();
  notice("Identificando a impressora pela USB. Aguarde.");
  report = directUsb
    ? await readWebPrinter(printer)
    : await api("/api/read", { id: $("devices").value });
  if (!report) return;
  renderReading(report);
  if (report.usbOnly) notice("Epson " + report.model + " identificada pela USB. Leitura de contadores e reset indisponíveis para este modelo.");
  else if (report.pagesError) notice("Leitura parcial. Confira o aviso no contador de páginas.", "error");
  else if (directUsb) notice("Leitura concluída.", "success");
  else notice("");
}

$("reset").addEventListener("click", () => {
  if (!report?.challenge || busy) return;
  $("confirm-model").textContent = "Epson " + report.model;
  $("maintenance-done").checked = false;
  $("apply").disabled = true;
  confirmDialog.showModal();
});

$("maintenance-done").addEventListener("change", () => {
  $("apply").disabled = !$("maintenance-done").checked;
});

$("cancel").addEventListener("click", () => confirmDialog.close());

$("confirm-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!report?.challenge || !$("maintenance-done").checked || busy) return;
  const payload = { id: $("devices").value, model: report.model, challenge: report.challenge, maintenanceDone: true };
  confirmDialog.close();
  run(async () => {
    report.challenge = null;
    const message = directUsb ? "Gravando e verificando a EEPROM. Mantenha a impressora ligada."
      : "Salvando o backup e verificando a gravação. Mantenha a impressora ligada.";
    notice(message, "progress", 0);
    try {
      const reset = directUsb ? await webUsb.reset(printer, payload, percent => notice(message, "progress", percent)) : await api("/api/reset", payload);
      renderPads(reset.after);
      const result = reset.changed ? "Reset verificado na EEPROM. Desligue e ligue a impressora pelo botão de energia."
        : "Os contadores já estavam nos valores do perfil.";
      const details = directUsb ? "" : " Backup salvo em " + session.backupFolder + "\\" + reset.backup + ".";
      notice(result + details, "success", 100);
      $("reset-complete").showModal();
    } catch (error) {
      clearReading();
      throw error;
    }
  });
});

async function connectThroughWindows() {
  // An online connector rejects anonymous sessions but permits its configured
  // panel to read this response. Only a top-level visit can renew the token.
  try {
    const response = await fetch(windowsBase + "/api/session", {
      cache: "no-store", targetAddressSpace: "loopback", redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (response.status !== 403 ||
        (await response.json()).error !== "Abra o painel pelo Conector Epson no Windows.") return false;
  } catch {
    return false;
  }
  location.assign(windowsBase + "/");
  return true;
}

if (connectorToken) {
  document.querySelector("footer span:last-child").textContent = "Windows · USBPRINT";
  document.title = "Epson Reset Online · Windows";
}

if (directUsb) {
  prepareWebUsb();
} else if (connectorToken) {
  prepareConnector();
} else {
  scan();
}
