"use strict";

const $ = (id) => document.getElementById(id);
const formatter = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const confirmDialog = $("confirm");
const connectorMatch = /^#conector=([A-Za-z0-9_-]{43})$/.exec(location.hash);
const sessionKey = "epson.connector." + location.pathname;
const selectionKey = sessionKey + ".printer";
let connectorToken = connectorMatch?.[1] || "";
try {
  if (connectorToken) sessionStorage.setItem(sessionKey, connectorToken);
  else connectorToken = sessionStorage.getItem(sessionKey) || "";
} catch { /* A sessão atual também funciona sem armazenamento. */ }
const windowsBase = "http://127.0.0.1:8766";
const connectorBase = connectorToken ? windowsBase : "";
const directUsb = document.querySelector('meta[name="epson-mode"]').content === "webusb" && !connectorToken;

if (connectorMatch) history.replaceState(null, "", location.pathname + location.search);

let session;
let report;
let busy = false;
let deviceCount = 0;
let webUsb;
let printer;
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
      ? "Confira se o ConectorUSB.exe está aberto e se o navegador permite acesso local."
      : "O serviço local está indisponível. Abra Iniciar.cmd e recarregue o painel.");
  }
  if (connectorToken && response.status === 403) {
    if (path === "/api/session" && !connectorMatch) await connectThroughWindows();
    throw new Error("A sessão terminou. Abra o painel novamente pelo ConectorUSB.exe.");
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "A operação não pôde ser concluída.");
  return result;
}

function enableControls() {
  $("scan").disabled = busy || (directUsb && !webUsb);
  $("devices").disabled = busy;
  $("read").disabled = busy || !(directUsb ? printer : session && $("devices").value);
  $("reset").disabled = busy || !report?.challenge;
}

function notice(message = "", kind = "progress", progress = null) {
  const feedback = $("feedback");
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
    if (connectorToken && /ConectorUSB\.exe/.test(error.message)) ($("portable") || {}).hidden = false;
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
        $("device-help").textContent = "Nas permissões deste site no Chrome, permita Rede local/Loopback e tente novamente.";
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
    let requestedPid;
    if (connectorToken) {
      try {
        requestedPid = sessionStorage.getItem(selectionKey);
        sessionStorage.removeItem(selectionKey);
      } catch { /* A lista continua disponível para seleção manual. */ }
    }
    const matches = requestedPid ? result.devices.filter(device => device.pid === requestedPid) : [];
    showDevices(result.devices, matches.length === 1 ? matches[0].id : selected);
    if (result.devices.length && (requestedPid ? matches.length !== 1 : result.devices.length > 1 && !selected)) {
      $("devices").add(new Option("Selecione uma impressora", ""), 0);
      $("devices").value = "";
      notice("Selecione a impressora na lista do Windows.");
    }
    if (connectorToken) {
      windowsScanComplete = true;
      $("scan").textContent = "Atualizar impressoras";
    }
    if ($("devices").value) await readCounters();
  });
}

async function prepareConnector() {
  showDevices([]);
  let permission = "prompt";
  try {
    permission = (await navigator.permissions.query({ name: "loopback-network" })).state;
  } catch {
    // Older browsers trigger the permission prompt from the connection attempt.
  }
  if (permission === "granted") {
    scan();
    return;
  }
  $("device-title").textContent = permission === "denied"
    ? "Acesso local bloqueado" : "Permissão de rede local necessária";
  $("device-help").textContent = permission === "denied"
    ? "Nas permissões deste site no Chrome, permita Rede local/Loopback e tente novamente."
    : "Clique em Permitir acesso local. O Chrome solicitará autorização para conectar ao conector deste computador.";
  $("scan").textContent = permission === "denied" ? "Tentar novamente" : "Permitir acesso local";
  enableControls();
}

function chooseUsb() {
  run(async () => {
    clearReading();
    notice("");
    try {
      printer = await webUsb.choose();
    } catch (error) {
      if (error.name === "NotFoundError") {
        notice("Nenhuma Epson foi selecionada. Confira o cabo e a disponibilidade da interface USB no Windows.");
        return;
      }
      throw new Error("O navegador recusou a seleção USB. Confira as permissões USB nas configurações do site.");
    }
    showDevices([{ id: "webusb", name: printer.productName || "Epson USB",
      pid: printer.productId.toString(16).toUpperCase().padStart(4, "0") }], "webusb");
    try {
      sessionStorage.setItem(selectionKey, printer.productId.toString(16).toUpperCase().padStart(4, "0"));
    } catch { /* A lista continua disponível para seleção manual. */ }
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
    if (/Windows/i.test(navigator.userAgent)) ($("portable") || {}).hidden = false;
    notice("Use Chrome ou Edge atualizado, em uma janela do navegador com acesso WebUSB.", "error");
    return;
  }
  try {
    const configUrl = new URL("./index.php", location.href);
    configUrl.searchParams.set("dados", "webusb");
    const [{ BrowserEpson }, response] = await Promise.all([
      import("./webusb.js?v=usb-models-2"), fetch(configUrl),
    ]);
    if (!response.ok) throw new Error("Catálogo indisponível.");
    webUsb = new BrowserEpson(navigator.usb, await response.json());
    navigator.usb.addEventListener("disconnect", (event) => {
      if (event.device !== printer) return;
      printer = null;
      clearReading();
      showDevices([]);
      notice("A impressora foi desconectada. Reconecte o cabo e selecione-a novamente.");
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
    sessionStorage.removeItem(selectionKey);
  } catch { /* O painel também pode ser reiniciado sem armazenamento. */ }
  location.reload();
}

$("reset-complete").addEventListener("close", restartPanel);

$("scan").addEventListener("click", () => {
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

$("read").addEventListener("click", () => run(readCounters));

async function readCounters() {
  clearReading();
  const message = "Identificando a impressora pela USB. Aguarde.";
  notice(message);
  ($("portable") || {}).hidden = true;
  if (directUsb) {
    try {
      report = await webUsb.read(printer, (_percent, detail) =>
        notice(detail ? message + " " + detail : message));
    } catch (error) {
      if (!/Windows/i.test(navigator.userAgent) ||
          !/não conseguiu abrir a Epson|interface USB compatível|Falha na comunicação USB|claim interface/i.test(error.message)) throw error;
      ($("portable") || {}).hidden = false;
      notice("O navegador não conseguiu acessar a Epson. Verificando o conector deste computador…");
      if (!await connectThroughWindows()) notice("Use o conector portátil para ler a impressora pelo Windows.", "error");
      return;
    }
  } else {
    report = await api("/api/read", { id: $("devices").value });
  }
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
