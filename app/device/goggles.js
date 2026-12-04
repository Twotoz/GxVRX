import { encodeFrame, FrameDecoder } from "../protocol/duml.js";

/** USB identities of the goggles in stock mode and in diagnostic mode. */
export const GOGGLES = Object.freeze({
  vendorId: 0x2ca3,
  productIdStock: 0x0020,
  productIdDiagnostic: 0x0021,
  stockStreamInterface: 4,
});

/** Module addresses on the internal bus. */
const MODULE = Object.freeze({ host: 0x2a, camera: 0xbc, wireless: 0x1b });

/** Command set / id pairs used by this application. */
const COMMAND = Object.freeze({
  getVersion: { set: 0x00, id: 0x01 },
  getSsid: { set: 0x07, id: 0x07 },
  setSsid: { set: 0x07, id: 0x08 },
});

/** Periodic traffic that never answers a request and must be ignored. */
const TELEMETRY = new Set(["00:81", "09:43"]);

/** Firmware builds keyed by the minor field of the version reply. */
const FIRMWARE_BUILDS = new Map([
  [70, { version: "V01.05", full: "10.00.70.96", supportsInjection: true }],
  [81, { version: "V01.14", full: "10.00.81.97", supportsInjection: false }],
]);

const DEFAULT_REPLY_TIMEOUT_MS = 2000;
const VERSION_REPLY_LENGTH = 22;
const VERSION_MINOR_OFFSET = 19;
const MAX_SSID_LENGTH = 32;

/** Marker file whose presence keeps a root shell available on the USB interface. */
const PERSISTENT_ADB_FLAG = "/data/enable_uvc";

export class GogglesError extends Error {}
export class UnsupportedFirmwareError extends GogglesError {}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * High-level operations on the goggles over the diagnostic channel.
 * Emits `frame` events ({ direction, bytes }) for every frame sent or received.
 */
export class Goggles {
  #link;
  #decoder = new FrameDecoder();
  #sequence = 0x6000;
  #listeners = new Set();

  constructor(link) {
    this.#link = link;
  }

  onFrame(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async getFirmware() {
    const reply = await this.#request(MODULE.camera, COMMAND.getVersion);
    if (!reply || reply.length < VERSION_REPLY_LENGTH) {
      throw new GogglesError("The firmware version could not be read.");
    }
    const minor = reply[VERSION_MINOR_OFFSET];
    const build = FIRMWARE_BUILDS.get(minor);
    return {
      minor,
      version: build?.version ?? `unknown (${minor})`,
      fullVersion: build?.full ?? `10.00.${minor}.??`,
      supportsInjection: build?.supportsInjection ?? false,
    };
  }

  async readSsid() {
    const reply = await this.#request(MODULE.wireless, COMMAND.getSsid);
    if (!reply || reply.length <= 2) throw new GogglesError("The network name could not be read.");
    const length = reply[1];
    const name = reply.slice(2, 2 + length);
    assertSafeSsid(name);
    return name;
  }

  async writeSsid(name) {
    if (name.byteLength === 0 || name.byteLength > MAX_SSID_LENGTH) {
      throw new GogglesError("The network name must be between 1 and 32 bytes.");
    }
    const payload = new Uint8Array(1 + name.byteLength);
    payload[0] = name.byteLength;
    payload.set(name, 1);
    return this.#request(MODULE.wireless, COMMAND.setSsid, payload);
  }

  /**
   * Creates the marker file that keeps root ADB enabled across reboots.
   * The wireless module interpolates the network name into a shell command
   * without escaping, so a name containing quotes and line breaks is executed.
   */
  async enablePersistentAdb({ onStep = () => {} } = {}) {
    const firmware = await this.getFirmware();
    if (!firmware.supportsInjection) {
      throw new UnsupportedFirmwareError(`firmware ${firmware.version} is not affected, V01.05 is required.`);
    }
    const originalName = await this.readSsid();

    onStep("inject");
    await this.writeSsid(textEncoder.encode(`'\ntouch ${PERSISTENT_ADB_FLAG}\n'`));
    await sleep(500);

    onStep("flush");
    await this.writeSsid(textEncoder.encode("'\nsync\n'"));
    await sleep(400);

    onStep("restore");
    await this.writeSsid(originalName);

    onStep("verify");
    const restored = await this.readSsid();
    if (!sameBytes(restored, originalName)) {
      throw new GogglesError("The network name was not restored. Set it back manually on the goggles.");
    }
    return { firmware, ssid: textDecoder.decode(originalName) };
  }

  async #request(module, { set, id }, payload) {
    const sequence = this.#sequence;
    this.#sequence = (this.#sequence + 1) & 0xffff;
    const frame = encodeFrame({
      sender: MODULE.host,
      receiver: module,
      sequence,
      commandSet: set,
      commandId: id,
      payload,
    });
    await this.#link.write(frame);
    this.#emit("sent", frame);
    return this.#awaitReply(set, id, DEFAULT_REPLY_TIMEOUT_MS);
  }

  async #awaitReply(commandSet, commandId, timeoutMs) {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      const frame = this.#decoder.next();
      if (!frame) {
        const chunk = await this.#link.read(Math.max(50, deadline - performance.now()));
        if (chunk?.length) this.#decoder.append(chunk);
        continue;
      }
      this.#emit("received", frame.raw);
      if (TELEMETRY.has(key(frame.commandSet, frame.commandId))) continue;
      if (frame.commandSet === commandSet && frame.commandId === commandId) return frame.payload;
    }
    return null;
  }

  #emit(direction, bytes) {
    for (const listener of this.#listeners) listener({ direction, bytes });
  }
}

function assertSafeSsid(name) {
  const text = textDecoder.decode(name);
  if (name.byteLength === 0 || name.byteLength > MAX_SSID_LENGTH || /['\r\n]/.test(text)) {
    throw new GogglesError(`The network name "${text}" has an unexpected format.`);
  }
}

function sameBytes(a, b) {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

function key(commandSet, commandId) {
  return [commandSet, commandId].map((value) => value.toString(16).padStart(2, "0")).join(":");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
