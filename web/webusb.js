// Epson maintenance over WebUSB and IEEE 1284.4. Printer data stays in the browser.
const VENDOR = 0x04b8;
const ENTER = new TextEncoder().encode("\0\0\0\x1b\x01@EJL 1284.4\n@EJL\n@EJL\n");
const decoder = new TextDecoder("windows-1252");
const RESET_TTL = 300_000;
const pendingAccess = new WeakSet();

class UsbAccessError extends Error {}

function samePrinter(selected, candidate) {
  return selected === candidate || Boolean(selected.serialNumber &&
    selected.vendorId === candidate.vendorId && selected.productId === candidate.productId &&
    selected.serialNumber === candidate.serialNumber);
}

function waitForRetry(usb, selected, seconds, signal) {
  return new Promise(resolve => {
    function connected(event) {
      if (samePrinter(selected, event.device)) finish();
    }
    function finish() {
      clearTimeout(timer);
      usb.removeEventListener("connect", connected);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    const timer = setTimeout(finish, seconds * 1000);
    usb.addEventListener("connect", connected);
    signal.addEventListener("abort", finish);
    if (signal.aborted) finish();
  });
}

function bytes(...parts) {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function deadline(promise, ms, expired) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(expired), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function waitForUsbAccess(device, operation, release, message) {
  const timeout = Symbol("timeout");
  if (await deadline(operation, 8000, timeout) !== timeout) return;
  // A late open or claim must never release a newer session on this device.
  pendingAccess.add(device);
  operation.then(release).catch(() => {}).finally(() => pendingAccess.delete(device));
  throw new UsbAccessError(message);
}

function packet(socket, data, credit = 1) {
  const size = data.length + 6;
  return bytes([socket, socket, size >> 8, size & 255, credit, 0], data);
}

function reportProgress(callback, percent, detail) {
  try {
    callback(percent, detail);
  } catch {
    // UI progress must not interrupt a printer operation.
  }
}

function candidates(configuration) {
  const result = [];
  for (const iface of configuration.interfaces) {
    for (const alt of iface.alternates) {
      if (alt.interfaceClass !== 0xff && alt.interfaceClass !== 7) continue;
      const input = alt.endpoints.find((ep) => ep.type === "bulk" && ep.direction === "in");
      const output = alt.endpoints.find((ep) => ep.type === "bulk" && ep.direction === "out");
      if (input && output) result.push({ iface: iface.interfaceNumber, alt: alt.alternateSetting, input, output,
        vendor: alt.interfaceClass === 0xff });
    }
  }
  return result.sort((a, b) => Number(b.vendor) - Number(a.vendor));
}

class UsbPipe {
  constructor(device, port, signal) {
    this.device = device;
    this.port = port;
    this.signal = signal;
  }

  async write(data) {
    this.signal?.throwIfAborted();
    if (this.stalled) throw new Error("A transferência USB anterior ficou sem confirmação.");
    const result = await deadline(this.device.transferOut(this.port.output.endpointNumber, data), 3000, null);
    if (!result) {
      this.stalled = true;
      throw new UsbAccessError("A transferência USB de saída não respondeu a tempo.");
    }
    if (result.status !== "ok" || result.bytesWritten !== data.length) {
      this.stalled = true;
      throw new UsbAccessError("A impressora recusou ou recebeu apenas parte dos dados USB.");
    }
  }

  async read(ms) {
    this.signal?.throwIfAborted();
    // WebUSB has no per-transfer cancellation. Reuse a pending read across waiting periods.
    this.pending ??= this.device.transferIn(this.port.input.endpointNumber, this.port.input.packetSize);
    let result;
    try {
      result = await deadline(this.pending, ms, null);
    } catch (error) {
      this.pending = null;
      throw error;
    }
    if (!result) return new Uint8Array();
    this.pending = null;
    if (result.status !== "ok" || !result.data) throw new UsbAccessError("A leitura USB foi interrompida.");
    return new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength);
  }
}

class D4 {
  constructor(pipe) {
    this.pipe = pipe;
    this.buffer = new Uint8Array();
    this.revision = 0x20;
  }

  async receive(ms) {
    const end = performance.now() + ms;
    while (true) {
      if (this.buffer.length >= 6) {
        const size = this.buffer[2] * 256 + this.buffer[3];
        if (size < 6) throw new Error("A impressora enviou um pacote D4 inválido.");
        if (this.buffer.length >= size) {
          const reply = { socket: this.buffer[0], data: this.buffer.slice(6, size) };
          this.buffer = this.buffer.slice(size);
          return reply;
        }
      }
      const left = Math.ceil(end - performance.now());
      if (left <= 0) return null;
      const chunk = await this.pipe.read(left);
      // A Epson pode enviar várias transferências vazias antes do pacote D4.
      if (!chunk.length) continue;
      this.buffer = bytes(this.buffer, chunk);
    }
  }

  send(socket, data, credit) {
    return this.pipe.write(packet(socket, data, credit));
  }

  async controlReply(code) {
    const end = performance.now() + 2500;
    while (performance.now() < end) {
      const reply = await this.receive(end - performance.now());
      if (!reply) break;
      if (reply.socket === 0 && reply.data[0] === code) return reply.data;
    }
    return null;
  }

  async open() {
    await this.pipe.write(ENTER);
    await this.receive(300);
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.send(0, [0, this.revision]);
      const reply = await this.controlReply(0x80);
      if (!reply || reply.length < 3 || reply[0] !== 0x80) break;
      if (reply[1] === 0) {
        this.initialized = true;
        break;
      }
      if (reply[2] === this.revision || ![0x10, 0x20].includes(reply[2])) break;
      this.revision = reply[2];
    }
    if (!this.initialized) throw new UsbAccessError("A impressora não respondeu à abertura do canal de manutenção.");
    const channel = [1, 2, 2, 1, 0, 1, 0, 0, 0];
    if (this.revision === 0x10) channel.push(0, 0);
    await this.send(0, channel);
    const reply = await this.controlReply(0x81);
    if (reply?.[0] !== 0x81 || reply[1] !== 0) throw new Error("A impressora recusou o canal de manutenção.");
  }

  async command(name, payload, tries = 3) {
    const credit = this.revision === 0x10 ? [4, 2, 2, 0, 128, 255, 255] : [4, 2, 2, 0, 8];
    await this.send(0, credit);
    for (let attempt = 0; attempt < 4; attempt++) {
      const reply = await this.receive(1500);
      if (!reply || reply.data[0] === 0x84) break;
    }
    await this.send(0, [3, 2, 2, 0, 8]);
    await this.receive(1200);
    await this.send(2, bytes([name.charCodeAt(0), name.charCodeAt(1), payload.length & 255, payload.length >> 8],
      payload), 8);
    for (let attempt = 0; attempt < tries; attempt++) {
      const reply = await this.receive(2000);
      if (reply?.socket === 2 && reply.data.length) return decoder.decode(reply.data);
    }
    return "";
  }

  async finish() {
    if (!this.initialized) return;
    try {
      await this.send(0, [8]);
      await this.receive(500);
    } catch {
      // The device can disappear during an operation. The caller closes the USB handle.
    }
  }
}

function modelKey(name) {
  return name.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^EPSON|SERIES$/g, "");
}

function matchModel(catalog, reported) {
  const key = modelKey(reported);
  const matches = Object.entries(catalog.models).filter(([name, data]) =>
    key === modelKey(name) || key === modelKey(data.reported));
  if (new Set(matches.map(([, data]) => data.family)).size !== 1) {
    throw new Error("O modelo " + reported + " ainda não tem um perfil de manutenção compatível.");
  }
  const [name, data] = matches.find(([name]) => key === modelKey(name)) ?? matches[0];
  return [name, catalog.families[data.family]];
}

function masks(profile) {
  return (profile.waste_reset_close ?? []).map((entry) => {
    const query = /^(0x[0-9a-f]+)\s+(\$\w+)$/i.exec(entry.query ?? "");
    const op = /^(\$\w+)\s*:\s*(\$\w+)\s+(0x[0-9a-f]+)\s+&$/i.exec(entry.var ?? "");
    if (!query || !op || op[1] !== query[2] || op[2] !== query[2] ||
        entry.write?.trim().split(/\s+/).join(" ") !== query[1] + " " + query[2]) {
      throw new Error("O perfil usa uma finalização de reset incompatível.");
    }
    return [Number(query[1]), Number(op[3])];
  });
}

class Eeprom {
  constructor(link, model, profile, identity, onProgress = () => {}) {
    this.link = link;
    this.model = model;
    this.profile = profile;
    this.identity = identity;
    this.key = profile.read_key.slice(0, 2);
    this.writeKey = Array.from(profile.write_key, (char) => char === "\0" ? 0 : (char.charCodeAt(0) + 1) & 255);
    this.width = profile.sendlen ?? 2;
    this.targets = profile.waste_reset;
    this.masks = masks(profile);
    const targets = [...this.targets, ...this.masks];
    const pageAddresses = new Set(profile.page_counter.flat());
    if (this.key.length !== 2 || this.writeKey.length !== 8 || ![1, 2].includes(this.width) ||
        !this.targets.length || targets.some(([address, value]) => pageAddresses.has(address) ||
          !Number.isInteger(value) || value < 0 || value > 255)) {
      throw new Error("O perfil de manutenção tem dados inconsistentes.");
    }
    this.addresses = [...new Set([
      ...targets.map(([address]) => address),
      ...profile.waste_counters.flatMap((counter) =>
        [...counter.addresses, ...(counter.extra ?? []).map((flag) => flag.address)]),
    ])].sort((a, b) => a - b);
    this.progressTotal = this.addresses.length + profile.page_counter.reduce((total, group) => total + group.length, 0);
    this.progressDone = 0;
    this.probe = null;
    this.onProgress = onProgress;
    this.reportProgress();
  }

  reportProgress() {
    const percent = Math.min(99, Math.round(this.progressDone * 100 / this.progressTotal));
    const current = Math.min(this.progressDone, this.progressTotal);
    reportProgress(this.onProgress, percent,
      `EEPROM: ${current} de ${this.progressTotal} bytes lidos.`);
  }

  address(address) {
    if (!Number.isInteger(address) || address < 0 || address >= 2 ** (8 * this.width)) {
      throw new Error("O perfil contém um endereço de EEPROM inválido.");
    }
    return this.width === 1 ? [address] : [address & 255, address >> 8];
  }

  async read(address) {
    const reply = await this.link.command("||", [...this.key, 0x41, 0xbe, 0xa0, ...this.address(address)]);
    const match = /EE:([0-9a-f]{2}|[0-9a-f]{4})([0-9a-f]{2});/i.exec(reply);
    if (!match || parseInt(match[1], 16) !== address) {
      const response = reply.trim() ? " Resposta incompatível com o endereço solicitado." : " Tempo de resposta esgotado.";
      throw new Error("A impressora não retornou uma leitura válida da EEPROM (0x" +
        address.toString(16) + ")." + response);
    }
    const value = parseInt(match[2], 16);
    this.progressDone++;
    this.reportProgress();
    return value;
  }

  async writeVerified(address, value) {
    const reply = await this.link.command("||",
      [...this.key, 0x42, 0xbd, 0x21, ...this.address(address), value, ...this.writeKey]);
    if (!reply.includes(":OK;") || reply.includes(":NA;") || await this.read(address) !== value) {
      throw new Error("A impressora não confirmou a gravação na EEPROM.");
    }
  }

  async snapshot() {
    const cells = new Map();
    // Only the initial snapshot can reuse the probe. Verification always reads the device.
    const probe = this.probe;
    this.probe = null;
    for (const address of this.addresses) cells.set(address, probe?.address === address ? probe.value : await this.read(address));
    return cells;
  }

  levels(cells) {
    return this.profile.waste_counters.map((counter, index) => {
      const base = counter.addresses.reduce((n, address, byte) => n + cells.get(address) * 256 ** byte, 0);
      const value = (counter.extra ?? []).reduce((n, flag) =>
        n + ((cells.get(flag.address) & flag.mask) >> flag.shift) * flag.weight, base);
      return { name: index ? "Almofada " + (index + 1) : "Almofada principal", value, limit: counter.max,
        percent: counter.max ? Math.round(value * 10000 / counter.max) / 100 : null };
    });
  }

  async pages() {
    const values = [];
    for (let index = 0; index < this.profile.page_counter.length; index++) {
      const group = this.profile.page_counter[index];
      let count = 0;
      for (const address of group) {
        try {
          count = count * 256 + await this.read(address);
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new Error("Falha ao ler o contador de páginas " + (index + 1) +
            " no endereço EEPROM 0x" + address.toString(16).padStart(4, "0") + ": " + detail, { cause: error });
        }
      }
      values.push(count);
    }
    if (this.profile.page_counter_combine) {
      const total = values.reduce((sum, value) => sum + value, 0);
      if (!total) throw new Error("Os registros de páginas coloridas e em preto retornaram zero. O total não pôde ser confirmado.");
      return { label: this.profile.page_counter_label, values: [total] };
    }
    return values.length ? { label: this.profile.page_counter_label, values } : null;
  }

  async reset(previous, onProgress) {
    const expected = new Map();
    const attempted = new Set();
    let completed = 0;
    const total = this.targets.length + this.masks.length;
    const update = async (address, value, current) => {
      expected.set(address, value);
      if (value !== current) {
        attempted.add(address);
        await this.writeVerified(address, value);
      }
      reportProgress(onProgress, 25 + Math.round(++completed * 50 / total));
    };
    try {
      for (const [address, value] of this.targets) await update(address, value, previous.get(address));
      for (const [address, mask] of this.masks) {
        const current = await this.read(address);
        await update(address, current & mask, current);
      }
      const after = await this.snapshot();
      if ([...expected].some(([address, value]) => after.get(address) !== value)) {
        throw new Error("A leitura final difere dos valores de reset do perfil.");
      }
      return { after: this.levels(after), changed: attempted.size > 0 };
    } catch (error) {
      let recovered = true;
      for (const address of [...attempted].reverse()) {
        try {
          if (await this.read(address) !== previous.get(address)) {
            await this.writeVerified(address, previous.get(address));
          }
        } catch {
          recovered = false;
        }
      }
      const advice = recovered ? "Os valores anteriores foram conferidos."
        : "O estado da EEPROM ficou incerto. Reconecte e leia os contadores antes de repetir.";
      throw new Error("Reset interrompido. " + advice, { cause: error });
    }
  }
}

async function withPrinter(device, catalog, action, onProgress = () => {}, signal) {
  if (!device || device.vendorId !== VENDOR) throw new Error("Selecione uma impressora Epson.");
  if (pendingAccess.has(device)) throw new UsbAccessError("Aguardando a liberação da interface USB. Reconecte o cabo.");
  let last;
  let accessed = false;
  const failures = [];
  try {
    reportProgress(onProgress, 0, "Abrindo dispositivo USB.");
    try {
      await waitForUsbAccess(device, device.open(), () => device.close(), "A Epson não abriu em 8 segundos.");
    } catch (error) {
      if (error instanceof UsbAccessError || error.name === "SecurityError" || error.name === "NotAllowedError") throw error;
      throw new UsbAccessError("O navegador não conseguiu abrir a Epson.", { cause: error });
    }
    signal?.throwIfAborted();
    if (!device.configuration) {
      const configuration = device.configurations.find((config) => candidates(config).length);
      if (!configuration) throw new Error("A Epson não expôs uma interface USB compatível.");
      reportProgress(onProgress, 0, "Preparando a interface USB.");
      await device.selectConfiguration(configuration.configurationValue);
    }
    let ports = candidates(device.configuration);
    if (device.productId === 0x08c2) {
      // L455: the printer function is interface 1 of the composite USB device.
      ports = ports.filter(port => port.iface === 1);
    } else if (device.productId === 0x118a) {
      // L3250: EPSON Utility is interface 2. Interface 0 belongs to the scanner.
      ports.sort((a, b) => Number(b.iface === 2) - Number(a.iface === 2));
      if (ports[0]?.iface === 2) ports = ports.filter(port => port.iface !== 0);
    }
    if (!ports.length) throw new Error("A Epson não expôs uma interface USB compatível.");
    for (const port of ports) {
      signal?.throwIfAborted();
      let link;
      let claimed = false;
      let identity;
      let reported;
      try {
        reportProgress(onProgress, 0, `Reservando a interface USB ${port.iface}.`);
        await waitForUsbAccess(device, device.claimInterface(port.iface), () => device.releaseInterface(port.iface),
          `A interface USB ${port.iface} não respondeu em 8 segundos.`);
        claimed = true;
        accessed = true;
        signal?.throwIfAborted();
        const active = device.configuration.interfaces.find((entry) => entry.interfaceNumber === port.iface);
        if (active.alternate.alternateSetting !== port.alt) {
          reportProgress(onProgress, 0, `Configurando interface USB ${port.iface}.`);
          await device.selectAlternateInterface(port.iface, port.alt);
        }
        link = new D4(new UsbPipe(device, port, signal));
        reportProgress(onProgress, 0, "Iniciando o canal de manutenção Epson.");
        await link.open();
        reportProgress(onProgress, 0, "Identificando a impressora pelo USB.");
        identity = await link.command("di", [1], 4);
        reported = /\bMDL:\s*([^;\r\n]+);/i.exec(identity)?.[1];
        if (!/\bMFG:\s*(?:SEIKO\s+)?EPSON\s*;/i.test(identity) || !reported) {
          throw new Error("A impressora não confirmou fabricante e modelo pelo canal de serviço.");
        }
      } catch (error) {
        await link?.finish();
        if (claimed) await device.releaseInterface(port.iface).catch(() => {});
        signal?.throwIfAborted();
        if (pendingAccess.has(device) || error.name === "SecurityError" || error.name === "NotAllowedError") throw error;
        failures.push("Interface " + port.iface + ": " + (claimed ? error.message : "acesso indisponível para WebUSB."));
        last = error;
        continue;
      }
      let eeprom;
      try {
        const key = modelKey(reported.trim());
        if (catalog.usbOnly?.includes(key)) {
          eeprom = { model: key, usbOnly: true, challenge: null };
        } else {
          eeprom = new Eeprom(link, ...matchModel(catalog, reported.trim()), identity, onProgress);
          const firstAddress = eeprom.addresses[0];
          reportProgress(onProgress, 0,
            `Validando EEPROM na interface USB ${port.iface}, endereço 0x${firstAddress.toString(16)}.`);
          eeprom.probe = { address: firstAddress, value: await eeprom.read(firstAddress) };
        }
      } catch (error) {
        failures.push("Interface " + port.iface + ": " + error.message);
        last = error;
        await link.finish();
        if (claimed) await device.releaseInterface(port.iface).catch(() => {});
        continue;
      }
      try {
        return await action(eeprom);
      } finally {
        await link.finish();
        // Release the interface so a pending bulk read cannot hold device.close() open.
        if (claimed) await device.releaseInterface(port.iface).catch(() => {});
      }
    }
  } finally {
    if (device.opened) await device.close().catch(() => {});
  }
  const Failure = accessed && !(last instanceof UsbAccessError) ? Error : UsbAccessError;
  throw new Failure("Falha na comunicação USB. " + failures.join(" • "), { cause: last });
}

export class BrowserEpson {
  #pending;

  constructor(usb, catalog) {
    this.usb = usb;
    this.catalog = catalog;
  }

  async choose() {
    this.#pending = null;
    return this.usb.requestDevice({ filters: [{ vendorId: VENDOR }] });
  }

  async readUntilConnected(selected, { signal, onRetry, onProgress }) {
    let device = selected;
    let attempt = 1;
    for (;;) {
      signal.throwIfAborted();
      let message = "Impressora desconectada. Reconecte o cabo USB da mesma Epson.";
      if (device) {
        try {
          const reading = await this.read(device, onProgress, signal);
          signal.throwIfAborted();
          return { device, reading };
        } catch (error) {
          signal.throwIfAborted();
          const disconnected = [error, error.cause].some(reason =>
            reason?.name === "NetworkError" || reason?.name === "NotFoundError");
          if (!(error instanceof UsbAccessError) && !disconnected) throw error;
          message = error.message;
        }
      }
      const seconds = 2 ** Math.min(attempt - 1, 3);
      onRetry({ attempt, seconds, message });
      await waitForRetry(this.usb, selected, seconds, signal);
      signal.throwIfAborted();
      const devices = await this.usb.getDevices();
      signal.throwIfAborted();
      const matches = devices.filter(candidate => samePrinter(selected, candidate));
      if (matches.length > 1 || (!matches.length && !selected.serialNumber)) {
        throw new Error("Selecione a impressora novamente para confirmar qual Epson usar.");
      }
      device = matches[0];
      attempt++;
    }
  }

  async read(device, onProgress = () => {}, signal) {
    this.#pending = null;
    const result = await withPrinter(device, this.catalog, async (printer) => {
      if (printer.usbOnly) return printer;
      const cells = await printer.snapshot();
      let pages = null;
      let pagesError = "";
      try {
        pages = await printer.pages();
      } catch (error) {
        pagesError = error instanceof Error ? error.message : String(error);
      }
      signal?.throwIfAborted();
      const challenge = crypto.randomUUID();
      this.#pending = { challenge, device, cells, identity: printer.identity, expires: performance.now() + RESET_TTL };
      return { model: printer.model, pads: printer.levels(cells), pages, pagesError, challenge };
    }, onProgress, signal);
    if (!result.usbOnly && !result.pagesError) reportProgress(onProgress, 100, "Leitura concluída.");
    return result;
  }

  async reset(device, { challenge, maintenanceDone }, onProgress = () => {}) {
    const pending = this.#pending;
    this.#pending = null;
    if (maintenanceDone !== true || !pending || pending.device !== device || pending.challenge !== challenge ||
        pending.expires <= performance.now()) {
      throw new Error("A confirmação expirou ou a impressora mudou. Leia os contadores novamente.");
    }
    return withPrinter(device, this.catalog, async (printer) => {
      if (printer.identity !== pending.identity) throw new Error("A impressora mudou. Leia os contadores novamente.");
      const current = await printer.snapshot();
      if ([...current].some(([address, value]) => pending.cells.get(address) !== value)) {
        throw new Error("Os dados da EEPROM mudaram. Leia os contadores novamente.");
      }
      reportProgress(onProgress, 25);
      return printer.reset(current, onProgress);
    });
  }
}
