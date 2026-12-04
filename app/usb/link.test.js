// Run with: npm test
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { UsbLink } from "./link.js";

// The retry delay is real time; keep the tests quick by failing only once.
const STREAM = { configurationValue: 1, interfaceNumber: 4, alternateSetting: 0, endpointIn: 0x84, endpointOut: 0x04 };

/** Minimal stand-in for a WebUSB device exposing one bulk interface. */
function fakeDevice({ failClaims = 0, productName = "Goggles", serialNumber = "G2-TEST" } = {}) {
  const alternate = {
    alternateSetting: STREAM.alternateSetting,
    endpoints: [
      { type: "bulk", direction: "in", endpointNumber: STREAM.endpointIn },
      { type: "bulk", direction: "out", endpointNumber: STREAM.endpointOut },
    ],
  };
  const calls = { open: 0, close: 0, claim: 0, release: 0, written: [], transfers: [] };
  let failures = failClaims;
  return {
    calls,
    vendorId: 0x2ca3,
    productId: 0x0020,
    productName,
    serialNumber,
    opened: false,
    configuration: { configurationValue: 1 },
    configurations: [{ configurationValue: 1, interfaces: [{ interfaceNumber: 4, alternates: [alternate] }] }],
    async open() { calls.open += 1; this.opened = true; },
    async close() { calls.close += 1; this.opened = false; },
    async selectConfiguration() {},
    async claimInterface() {
      calls.claim += 1;
      if (failures > 0) {
        failures -= 1;
        throw new DOMException("The requested interface implements a protected class", "SecurityError");
      }
    },
    async releaseInterface() { calls.release += 1; },
    async transferOut(endpoint, bytes) {
      calls.written.push([...bytes]);
      return { status: "ok" };
    },
    transferIn() {
      return new Promise((resolve) => calls.transfers.push(resolve));
    },
  };
}

function fakeUsbBus() {
  const listeners = new Set();
  return {
    addEventListener(type, listener) { assert.equal(type, "disconnect"); listeners.add(listener); },
    removeEventListener(type, listener) { listeners.delete(listener); },
    emit(device) { for (const listener of [...listeners]) listener({ device }); },
    get listenerCount() { return listeners.size; },
  };
}

let bus;
beforeEach(() => {
  bus = fakeUsbBus();
  Object.defineProperty(globalThis, "navigator", { value: { usb: bus }, configurable: true, writable: true });
});

test("open claims the preferred interface and reports its endpoints", async () => {
  const device = fakeDevice();
  const link = await UsbLink.open(device, { preferredInterface: 4 });

  assert.equal(link.interfaceNumber, 4);
  assert.equal(link.endpointIn, 0x84);
  assert.equal(link.endpointOut, 0x04);
  assert.equal(link.isOpen, true);
  assert.equal(device.calls.claim, 1);
});

test("open retries when the interface is busy and reports which interface failed", async () => {
  const flaky = fakeDevice({ failClaims: 1 });
  const link = await UsbLink.open(flaky, { preferredInterface: 4, retryDelayMs: 1 });
  assert.equal(flaky.calls.claim, 2);
  assert.equal(link.isOpen, true);

  const stuck = fakeDevice({ failClaims: 99 });
  stuck.open = async () => {};
  stuck.close = async () => {};
  await assert.rejects(
    UsbLink.open(stuck, { preferredInterface: 4, retryDelayMs: 1 }),
    (error) => /Could not open USB interface 4/.test(error.message) && /zadig\.akeo\.ie/.test(error.message),
  );
});

test("open fails when the device has no bulk interface", async () => {
  const device = fakeDevice();
  device.configurations = [];
  await assert.rejects(UsbLink.open(device), /No bulk interface/);
});

test("write rejects a failed transfer", async () => {
  const device = fakeDevice();
  const link = await UsbLink.open(device, { preferredInterface: 4 });
  device.transferOut = async () => ({ status: "stall" });
  await assert.rejects(link.write(new Uint8Array([0x55])), /status "stall"/);
});

test("a read that times out does not lose the pending transfer", async () => {
  const device = fakeDevice();
  const link = await UsbLink.open(device, { preferredInterface: 4 });

  assert.equal(await link.read(20), null);
  assert.equal(device.calls.transfers.length, 1, "a timed-out read must reuse its transfer");

  device.calls.transfers[0]({ status: "ok", data: new DataView(new Uint8Array([0x55, 1, 2]).buffer) });
  assert.deepEqual([...(await link.read(200))], [0x55, 1, 2]);
  assert.equal(device.calls.transfers.length, 1);
});

test("onDisconnect fires only for this device and only once", async () => {
  const device = fakeDevice();
  const link = await UsbLink.open(device, { preferredInterface: 4 });
  let fired = 0;
  link.onDisconnect(() => { fired += 1; });

  bus.emit(fakeDevice({ productName: "Other goggles", serialNumber: "G2-OTHER" }));
  assert.equal(fired, 0, "another device must not trigger the handler");

  // A fresh object for the same physical goggles must still be recognised.
  bus.emit(fakeDevice());
  bus.emit(fakeDevice());
  assert.equal(fired, 1);
  assert.equal(bus.listenerCount, 0);
});

test("close releases the interface", async () => {
  const device = fakeDevice();
  const link = await UsbLink.open(device, { preferredInterface: 4 });
  await link.close();
  assert.equal(device.calls.release, 1);
  assert.equal(device.calls.close, 1);
  assert.equal(link.isOpen, false);
});

