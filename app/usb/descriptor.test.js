import { test } from "node:test";
import assert from "node:assert/strict";
import { findStreamInterface, supportsAdb } from "./descriptor.js";

/** Builds a device whose configurations match the shape WebUSB exposes. */
function deviceWithInterfaces(interfaces) {
  return {
    configurations: [
      {
        configurationValue: 1,
        interfaces: interfaces.map(({ number, endpoints = [], ...fields }) => ({
          interfaceNumber: number,
          alternates: [{ alternateSetting: 0, endpoints, ...fields }],
        })),
      },
    ],
  };
}

const BULK_PAIR = [
  { type: "bulk", direction: "in", endpointNumber: 0x84 },
  { type: "bulk", direction: "out", endpointNumber: 0x04 },
];

test("supportsAdb accepts the standard ADB descriptor reported by the goggles", () => {
  // Values read from a Goggles2 in diagnostic mode (PID 0x0021, interface 2).
  const goggles = deviceWithInterfaces([
    { number: 0, interfaceClass: 0x0e, interfaceSubclass: 0x03, interfaceProtocol: 0x01 },
    { number: 2, interfaceClass: 0xff, interfaceSubclass: 0x42, interfaceProtocol: 0x01, endpoints: BULK_PAIR },
  ]);
  assert.equal(supportsAdb(goggles), true);
});

test("supportsAdb accepts the shortened descriptor", () => {
  const device = deviceWithInterfaces([{ number: 1, interfaceClass: 0x42, interfaceSubclass: 0x01 }]);
  assert.equal(supportsAdb(device), true);
});

test("supportsAdb rejects devices without an ADB interface", () => {
  const stock = deviceWithInterfaces([
    { number: 0, interfaceClass: 0xe0, interfaceSubclass: 0x01, interfaceProtocol: 0x03 },
    { number: 2, interfaceClass: 0x08, interfaceSubclass: 0x06, interfaceProtocol: 0x50 },
    { number: 4, interfaceClass: 0xff, interfaceSubclass: 0x43, interfaceProtocol: 0x01, endpoints: BULK_PAIR },
  ]);
  assert.equal(supportsAdb(stock), false);
});

test("findStreamInterface prefers the requested interface", () => {
  const device = deviceWithInterfaces([
    { number: 3, endpoints: BULK_PAIR },
    { number: 4, endpoints: BULK_PAIR },
  ]);
  assert.equal(findStreamInterface(device, 4).interfaceNumber, 4);
  assert.equal(findStreamInterface(device).interfaceNumber, 3, "falls back to the first bulk pair");
});

test("findStreamInterface needs both a bulk IN and a bulk OUT endpoint", () => {
  const incomplete = deviceWithInterfaces([
    { number: 1, endpoints: [{ type: "bulk", direction: "in", endpointNumber: 0x81 }] },
  ]);
  assert.equal(findStreamInterface(incomplete, 1), null);

  const device = deviceWithInterfaces([
    { number: 1, endpoints: [{ type: "bulk", direction: "in", endpointNumber: 0x81 }] },
    { number: 2, endpoints: [{ type: "interrupt", direction: "in", endpointNumber: 0x82 }, ...BULK_PAIR] },
  ]);
  // Interface 1 has no bulk OUT, so the request falls back to interface 2.
  assert.deepEqual(findStreamInterface(device, 1), {
    configurationValue: 1,
    interfaceNumber: 2,
    alternateSetting: 0,
    endpointIn: 0x84,
    endpointOut: 0x04,
  });
});
