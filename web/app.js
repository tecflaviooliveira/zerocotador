"use strict";

const $ = (id) => document.getElementById(id);
const formatter = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const confirmDialog = $("confirm");
const online = document.querySelector('meta[name="epson-mode"]').content === "online";
const connector = "http://127.0.0.1:8766";
const storageKey = "epson-conector";

let session;
let report;
let busy = false;
let deviceCount = 0;
let pairingToken = online ? readPairing() : "";

function readPairing() {
  const prefix = "#conector=";
  if (location.hash.startsWith(prefix)) {
    const token = location.hash.slice(prefix.length);
    history.replaceState(null, "", location.pathname + location.search);
    if (/^[A-Za-z0-9_-]{43}$/.test(token)) {
      sessionStorage.setItem(storageKey, token);
      return token;
    }
  }
  return sessionStorage.getItem(storageKey) || "";
}

function disconnected() {
  session = null;
  clearReading();
  deviceCount = 0;
  $("devices").replaceChildren();
  $("device-picker").hidden = true;
  $("device-empty").hidden = false;
  $("device-title").textContent = "Aguardando o conector";
  $("device-help").textContent = "Inicie o conector do Windows e volte ao painel aberto por ele.";
  $("connection").textContent = "Conector não conectado";
  $("bridge-guide").hidden = false;
}

async function connectionError() {
  try {
    const permission = await navigator.permissions.query({ name: "loopback-network" });
    if (permission.state === "denied") {
      return "O navegador bloqueou o acesso local. Permita esse acesso nas configurações do site e clique em Buscar USB.";
    }
  } catch {
    // Older browsers may not recognize this permission name.
  }
  return "Abra o Conector Epson no Windows e permita o acesso local quando o navegador solicitar.";
}

async function api(path, payload) {
  const options = { cache: "no-store", headers: {} };
  if (online) {
    if (!pairingToken) {
      disconnected();
      throw new Error("Abra o painel pelo Conector Epson no Windows para conectar-se ao USB.");
    }
    options.credentials = "omit";
    options.redirect = "error";
    options.targetAddressSpace = "loopback";
    options.headers["X-Local-Token"] = pairingToken;
  }
  if (payload) {
    options.method = "POST";
    options.headers["Content-Type"] = "application/json";
    if (!online) options.headers["X-Local-Token"] = session.token;
    options.body = JSON.stringify(payload);
  }
  let response;
  try {
    response = await fetch(online ? connector + path : path, options);
  } catch {
    if (online) {
      disconnected();
      throw new Error(await connectionError());
    }
    throw new Error("O serviço local está indisponível. Abra Iniciar.cmd e recarregue o painel.");
  }
  const result = await response.json();
  if (online && response.status === 403) {
    sessionStorage.removeItem(storageKey);
    pairingToken = "";
    disconnected();
  }
  if (!response.ok) throw new Error(result.error || "A operação não pôde ser concluída.");
  return result;
}

function enableControls() {
  $("scan").disabled = busy;
  $("devices").disabled = busy;
  $("read").disabled = busy || !session || !$("devices").value;
  $("reset").disabled = busy || !report?.challenge;
}

function notice(message = "", kind = "progress") {
  const feedback = $("feedback");
  feedback.textContent = message;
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

async function scan() {
  notice("");
  await run(async () => {
    if (!session) {
      session = await api("/api/session");
      if (!online) {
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
    const options = result.devices.map((device) => {
      const label = device.pid ? device.name + " (produto " + device.pid + ")" : device.name;
      return new Option(label, device.id);
    });
    $("devices").replaceChildren(...options);
    if (result.devices.some((device) => device.id === selected)) $("devices").value = selected;
    deviceCount = result.devices.length;
    $("device-picker").hidden = deviceCount === 0;
    $("device-empty").hidden = deviceCount > 0;
    $("device-title").textContent = "Nenhuma Epson conectada";
    $("device-help").textContent = "Ligue a impressora, conecte o cabo USB e clique em Buscar USB.";
    $("bridge-guide").hidden = true;
    setConnection();
  });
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
  $("counter-empty").hidden = true;
  $("reading").hidden = false;
  $("pages-label").textContent = data.pages?.label || "Total de páginas impressas";
  $("pages-value").textContent = data.pages ? data.pages.values.map((value) => formatter.format(value)).join(" · ")
    : data.pagesError ? "Leitura indisponível" : "Sem dados para este modelo";
  renderPads(data.pads);
}

$("scan").addEventListener("click", scan);
$("devices").addEventListener("change", () => {
  clearReading();
  notice("");
  enableControls();
});

$("read").addEventListener("click", () => run(async () => {
  clearReading();
  notice("Lendo a EEPROM pela USB. Aguarde.");
  report = await api("/api/read", { id: $("devices").value });
  renderReading(report);
  notice("");
}));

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
    notice("Salvando o backup e verificando a gravação. Mantenha a impressora ligada.");
    try {
      const reset = await api("/api/reset", payload);
      renderPads(reset.after);
      const result = reset.changed ? "Reset verificado na EEPROM. Desligue e ligue a impressora pelo botão de energia."
        : "Os contadores já estavam nos valores do perfil.";
      notice(result + " Backup salvo em " + session.backupFolder + "\\" + reset.backup + ".", "success");
    } catch (error) {
      clearReading();
      throw error;
    }
  });
});

if (online) {
  disconnected();
  if (pairingToken) {
    $("device-help").textContent = "Clique em Buscar USB para conectar ao programa no Windows.";
  }
  enableControls();
} else {
  scan();
}
