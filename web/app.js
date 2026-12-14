"use strict";

const $ = (id) => document.getElementById(id);
const formatter = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const confirmDialog = $("confirm");
let report;
let busy = false;
let deviceCount = 0;
let webUsb;
let printer;

const android = /Android/i.test(navigator.userAgent);
function showUsbHelp() {
  $("otg").hidden = false;
  if (android) {
    $("otg-title").textContent = "Conectar pelo Android";
    $("otg-open").hidden = true;
  } else if (location.origin === "https://hilly-salmon-gnu-49.hostingersite.com" &&
      /^\/web\/(index\.php)?$/.test(location.pathname)) {
    $("otg-qr").hidden = false;
    $("otg-open").textContent = "Leia o QR Code e abra o painel no Chrome do celular.";
  }
}

function enableControls() {
  $("scan").disabled = busy || !webUsb;
  $("devices").disabled = busy;
  $("read").disabled = busy || !printer;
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

function chooseUsb() {
  run(async () => {
    clearReading();
    notice("");
    try {
      printer = await webUsb.choose();
    } catch (error) {
      if (error.name === "NotFoundError") {
        showUsbHelp();
        notice("Nenhuma Epson foi selecionada. Confira o cabo e a disponibilidade da interface USB no dispositivo.");
        return;
      }
      throw new Error("O navegador recusou a seleção USB. Confira as permissões USB nas configurações do site.");
    }
    showDevices([{ id: "webusb", name: printer.productName || "Epson USB",
      pid: printer.productId.toString(16).toUpperCase().padStart(4, "0") }], "webusb");
    await readCounters();
  });
}

async function prepareWebUsb() {
  showDevices([]);
  if (android) showUsbHelp();
  if (!window.isSecureContext) {
    notice("Abra o painel pelo endereço HTTPS para usar a USB.", "error");
    return;
  }
  if (!navigator.usb?.requestDevice) {
    if (!android) showUsbHelp();
    notice("Use Chrome ou Edge atualizado, em uma janela do navegador com acesso WebUSB.", "error");
    return;
  }
  try {
    const configUrl = new URL("./index.php", location.href);
    configUrl.searchParams.set("dados", "webusb");
    const [{ BrowserEpson }, response] = await Promise.all([
      import("./webusb.js?v=utility-4"), fetch(configUrl),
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
  location.reload();
}

$("reset-complete").addEventListener("close", restartPanel);

$("scan").addEventListener("click", chooseUsb);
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
  const selected = printer;
  if (!selected) return;
  try {
    const data = await webUsb.read(selected, (_percent, detail) => {
      if (selected === printer) notice(detail ? message + " " + detail : message);
    });
    if (selected !== printer) return;
    report = data;
    $("otg").hidden = true;
  } catch (error) {
    if (selected !== printer) return;
    if (!/não conseguiu abrir a Epson|interface USB compatível|Falha na comunicação USB|claim interface/i.test(error.message)) throw error;
    showUsbHelp();
    notice(error.message + " Feche outros programas e abas que usam a Epson, aguarde o fim das impressões e clique em Ler contadores. Se o sistema bloquear todas as interfaces USB compatíveis, o reset pelo site ficará indisponível.", "error");
    return;
  }
  renderReading(report);
  if (report.usbOnly) notice("Epson " + report.model + " identificada pela USB. Leitura de contadores e reset indisponíveis para este modelo.");
  else if (report.pagesError) notice("Leitura parcial. Confira o aviso no contador de páginas.", "error");
  else notice("Leitura concluída.", "success");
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
    const message = "Gravando e verificando a EEPROM. Mantenha a impressora ligada.";
    notice(message, "progress", 0);
    try {
      const reset = await webUsb.reset(printer, payload, percent => notice(message, "progress", percent));
      renderPads(reset.after);
      const result = reset.changed ? "Reset verificado na EEPROM. Desligue e ligue a impressora pelo botão de energia."
        : "Os contadores já estavam nos valores do perfil.";
      notice(result, "success", 100);
      $("reset-complete").showModal();
    } catch (error) {
      clearReading();
      throw error;
    }
  });
});

prepareWebUsb();
