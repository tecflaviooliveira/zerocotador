import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { test } from "node:test";
import { BrowserEpson } from "../web/webusb.js";

const catalog = JSON.parse(execFileSync(process.env.PHP_BIN || "php", [
  "-n", "-r", "$_GET['dados'] = 'webusb'; require 'web/index.php';",
], { encoding: "utf8" }));

class SimulatedDevice {
  vendorId = 0x04b8;
  opened = false;
  replies = [];
  writes = [];

  constructor(model) {
    this.model = model;
    this.profile = catalog.families[catalog.models[model].family];
    this.cells = new Map(this.profile.waste_reset.map(([address]) => [address, 31]));
    for (const [index, group] of this.profile.page_counter.entries()) {
      group.forEach((address, byte) => this.cells.set(address, ((2238 + index) >> (8 * (group.length - byte - 1))) & 255));
    }
    const alt = { alternateSetting: 0, interfaceClass: 0xff, endpoints: [
      { endpointNumber: 1, direction: "in", type: "bulk", packetSize: 64 },
      { endpointNumber: 2, direction: "out", type: "bulk", packetSize: 64 },
    ] };
    this.configurations = [{ configurationValue: 1, interfaces: [
      { interfaceNumber: 1, alternate: alt, alternates: [alt] },
    ] }];
  }

  async open() { this.opened = true; }
  async selectConfiguration() { this.configuration = this.configurations[0]; }
  async claimInterface(iface) { assert.equal(iface, 1); }
  async releaseInterface() {}
  async close() { this.opened = false; }

  reply(socket, payload) {
    const size = payload.length + 6;
    this.replies.push(Uint8Array.from([socket, socket, size >> 8, size & 255, 1, 0, ...payload]));
  }

  async transferIn(endpoint, length) {
    assert.equal(endpoint, 1);
    assert.equal(length, 64);
    const packet = this.replies.shift();
    assert.ok(packet, "Unexpected empty transfer");
    const data = packet.subarray(0, length);
    if (packet.length > length) this.replies.unshift(packet.subarray(length));
    return { status: "ok", data: new DataView(data.buffer, data.byteOffset, data.byteLength) };
  }

  async transferOut(endpoint, data) {
    assert.equal(endpoint, 2);
    const command = data.slice(6);
    if (data[3] === 0x1b) {
      this.reply(0, []);
    } else if (data[0] === 0) {
      if (command[0] === 0) {
        this.reply(0, command[1] === 0x10 ? [0x80, 0, 0x10] : [0x80, 1, 0x10]);
      } else {
        if (command[0] === 1) assert.equal(command.length, 11);
        this.reply(0, [command[0] + 0x80, 0]);
      }
    } else if (command[0] === 100 && command[1] === 105) {
      this.reply(2, new TextEncoder().encode("MFG:EPSON;MDL:" + this.model + " Series;CLS:PRINTER;" +
        "DES:Epson multifunction printer test device;"));
    } else {
      assert.deepEqual([...command.slice(4, 6)], this.profile.read_key.slice(0, 2));
      const address = command[9] | (command[10] << 8);
      let response;
      if (command[6] === 0x41) {
        response = "EE:" + address.toString(16).padStart(4, "0") +
          (this.cells.get(address) ?? 0).toString(16).padStart(2, "0") + ";";
      } else {
        assert.equal(command[6], 0x42);
        this.writes.push([address, command[11]]);
        this.cells.set(address, command[11]);
        response = this.refuse === address ? "||:NA;" : "||:OK;";
        if (this.refuse === address) this.refuse = null;
      }
      this.reply(2, new TextEncoder().encode(response));
    }
    return { status: "ok", bytesWritten: data.length };
  }
}

function setup(name) {
  const device = new SimulatedDevice(name);
  const controller = new BrowserEpson({
    async requestDevice(options) {
      assert.deepEqual(options, { filters: [{ vendorId: 0x04b8 }] });
      return device;
    },
  }, catalog);
  return { device, controller };
}

test("L3250 waits through empty USB transfers and reads the pad counters", async () => {
  const { device, controller } = setup("L3250");
  const reply = device.reply.bind(device);
  device.reply = (socket, data) => {
    if (socket === 2) {
      for (let i = 0; i < 5; i++) device.replies.push(new Uint8Array());
    }
    reply(socket, data);
  };
  const progress = [];
  const reading = await controller.read(device, value => progress.push(value));
  assert.deepEqual(reading.pages.values, [4477]);
  assert.ok(reading.pads.length > 0);
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 100);
  assert.ok(progress.every((value, i) => !i || value >= progress[i - 1]));
  assert.deepEqual(device.writes, []);
});

test("chooser, EEPROM read and verified reset using WebUSB", async () => {
  const { device, controller } = setup("L3150");
  assert.equal(await controller.choose(), device);
  const reading = await controller.read(device);
  assert.equal(reading.pads[0].value, 11777);
  assert.deepEqual(reading.pages.values, [2238, 2239, 2240]);
  assert.deepEqual(device.writes, []);
  const payload = { challenge: reading.challenge, maintenanceDone: true };
  const result = await controller.reset(device, payload);
  assert.deepEqual(result.after.map((pad) => pad.value), [0, 0]);
  assert.equal(Object.hasOwn(result, "backup"), false);
  assert.deepEqual(device.writes, device.profile.waste_reset);
  assert.equal(device.opened, false);
  await assert.rejects(controller.reset(device, payload), /confirmação expirou/);
  assert.deepEqual((await controller.read(device)).pages.values, [2238, 2239, 2240]);
});

test("stale reads and missing consent cannot write", async () => {
  const { device, controller } = setup("L3250");
  let reading = await controller.read(device);
  await assert.rejects(controller.reset(device, { challenge: reading.challenge }), /confirmação expirou/);
  reading = await controller.read(device);
  device.cells.set(0x100, 255);
  await assert.rejects(controller.reset(device, { challenge: reading.challenge, maintenanceDone: true }), /EEPROM mudaram/);
  assert.deepEqual(device.writes, []);
  reading = await controller.read(device);
  await controller.reset(device, { challenge: reading.challenge, maintenanceDone: true });
  assert.equal(device.cells.get(0x100), 254);
});

test("partially applied reset is recovered during the same USB session", async () => {
  const { device, controller } = setup("L3150");
  const previous = new Map(device.cells);
  const reading = await controller.read(device);
  device.refuse = 0x31;
  await assert.rejects(controller.reset(device, { challenge: reading.challenge, maintenanceDone: true }),
    /valores anteriores foram conferidos/);
  assert.deepEqual(device.cells, previous);
  assert.equal(device.opened, false);
});

test("USB identification for the requested Epson models", async () => {
  for (const model of "L110 L120 L121 L130 L200 L210 L220 L300 L310 L350 L355 L365 L375 L380 L395 L396 L455 L475 L495 L555 L565 L575 L3110 L3150 L3160 L4150 L4160 L5190 L1210 L1250 L3210 L3250 L3251 L3260 L4260 L5290 L800 L805 L810 L850 L1300 L1800 L8050 L18050 M100 M105 M200 M205 M1100 M1120 M2140".split(" ")) {
    const { device, controller } = setup(catalog.models[model] ? model : "L365");
    device.model = model;
    const result = await controller.read(device);
    assert.equal(result.model, model);
    if (["L4150", "L5290"].includes(model)) {
      assert.equal(result.pads.length, model === "L4150" ? 2 : 3);
      assert.ok(result.pages.values.length);
    }
    if (catalog.models[model]) assert.ok(result.challenge);
    else assert.deepEqual(result, { model, usbOnly: true, challenge: null });
    assert.deepEqual(device.writes, []);
    assert.equal(device.opened, false);
  }
});

test("L455 reads with WebUSB using only the printer interface", async () => {
  const { device, controller } = setup("L455");
  device.productId = 0x08c2;
  const interfaces = device.configurations[0].interfaces;
  interfaces.unshift({ ...interfaces[0], interfaceNumber: 0 });
  const claim = device.claimInterface.bind(device);
  const claimed = [];
  device.claimInterface = async iface => {
    claimed.push(iface);
    await claim(iface);
  };

  const result = await controller.read(device);

  assert.equal(result.model, "L455");
  assert.deepEqual(claimed, [1]);
  assert.deepEqual(device.writes, []);
});

function retrySetup() {
  const usb = new EventTarget();
  const device = new SimulatedDevice("L455");
  device.productId = 0x08c2;
  device.serialNumber = "selected";
  usb.getDevices = async () => [device];
  const controller = new BrowserEpson(usb, catalog);
  const stop = new AbortController();
  return { usb, device, controller, stop };
}

test("a busy L455 is closed and reopened before reading, with no automatic reset", async () => {
  const { device, controller, stop } = retrySetup();
  let claims = 0;
  device.claimInterface = async iface => {
    assert.equal(iface, 1);
    if (++claims !== 2) throw new DOMException("Unable to claim interface", "NetworkError");
  };
  const { reading } = await controller.readUntilConnected(device, {
    signal: stop.signal,
    onRetry({ attempt, seconds }) {
      assert.equal(attempt, 1);
      assert.equal(seconds, 1);
      assert.equal(device.opened, false);
    },
  });
  assert.equal(reading.model, "L455");
  assert.equal(claims, 2);
  assert.deepEqual(device.writes, []);
  await assert.rejects(controller.reset(device, { challenge: reading.challenge, maintenanceDone: true }),
    /acesso indisponível/);
  assert.equal(claims, 3);
  assert.deepEqual(device.writes, []);
});

test("reconnection matches the selected serial and skips a second L455", async () => {
  const { usb, device, controller, stop } = retrySetup();
  const other = retrySetup().device;
  other.serialNumber = "other";
  let otherOpens = 0;
  other.open = async () => { otherOpens++; };
  const reconnected = retrySetup().device;
  device.open = async () => { throw new DOMException("Disconnected", "NotFoundError"); };
  let attached = [other];
  usb.getDevices = async () => attached;
  const delays = [];
  const result = await controller.readUntilConnected(device, {
    signal: stop.signal,
    onRetry({ attempt, seconds }) {
      delays.push(seconds);
      if (attempt === 5) attached = [other, reconnected];
      if (attempt > 5) assert.fail("unexpected extra retry");
      queueMicrotask(() => usb.dispatchEvent(Object.assign(new Event("connect"), { device: reconnected })));
    },
  });
  assert.deepEqual(delays, [1, 2, 4, 8, 8]);
  assert.equal(otherOpens, 0);
  assert.equal(result.device, reconnected);
  assert.equal(result.reading.model, "L455");
  assert.deepEqual(reconnected.writes, []);
});

test("stopping a retry or revoking permission ends USB access", async () => {
  const { device, controller, stop } = retrySetup();
  device.claimInterface = async () => { throw new Error("Unable to claim interface"); };
  await assert.rejects(controller.readUntilConnected(device, {
    signal: stop.signal,
    onRetry: () => queueMicrotask(() => stop.abort()),
  }), { name: "AbortError" });
  assert.equal(device.opened, false);
  device.claimInterface = async () => { throw new DOMException("Blocked", "SecurityError"); };
  await assert.rejects(controller.readUntilConnected(device, {
    signal: new AbortController().signal,
    onRetry: () => assert.fail("permission errors must stop retries"),
  }), { name: "SecurityError" });
  assert.equal(device.opened, false);
  assert.deepEqual(device.writes, []);
});
