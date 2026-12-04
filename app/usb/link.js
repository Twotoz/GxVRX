import { findStreamInterface } from "./descriptor.js";

const TRANSFER_SIZE = 4096;
const CLAIM_ATTEMPTS = 5;
const CLAIM_RETRY_DELAY_MS = 2000;

export class UsbLinkError extends Error {}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Owns a claimed USB bulk interface. Writes raw bytes and exposes received
 * bytes as timed reads. A read that times out keeps its pending transfer so
 * late data is delivered by the next read instead of being dropped.
 */
export class UsbLink {
  #device;
  #stream;
  #pendingRead = null;

  constructor(device, stream) {
    this.#device = device;
    this.#stream = stream;
  }

  static async open(device, { preferredInterface = null } = {}) {
    const stream = findStreamInterface(device, preferredInterface);
    if (!stream) throw new UsbLinkError("No bulk interface found on this device.");

    let lastError;
    for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt += 1) {
      try {
        return await claim(device, stream);
      } catch (error) {
        lastError = error;
        await delay(CLAIM_RETRY_DELAY_MS);
      }
    }
    throw new UsbLinkError(
      `Could not claim USB interface ${stream.interfaceNumber}. Another program may be using it, or the interface has no WinUSB-compatible driver.`,
      { cause: lastError },
    );
  }

  get interfaceNumber() {
    return this.#stream.interfaceNumber;
  }

  get endpointIn() {
    return this.#stream.endpointIn;
  }

  get endpointOut() {
    return this.#stream.endpointOut;
  }

  get isOpen() {
    return this.#device.opened;
  }

  onDisconnect(handler) {
    this.#device.addEventListener("disconnect", handler, { once: true });
  }

  async write(bytes) {
    const result = await this.#device.transferOut(this.#stream.endpointOut, bytes);
    if (result.status !== "ok") throw new UsbLinkError(`USB write failed with status "${result.status}".`);
  }

  async read(timeoutMs) {
    this.#pendingRead ??= this.#device.transferIn(this.#stream.endpointIn, TRANSFER_SIZE);
    const result = await Promise.race([this.#pendingRead, delay(timeoutMs).then(() => null)]);
    if (result === null) return null;
    this.#pendingRead = null;
    if (result.status !== "ok" || !result.data) throw new UsbLinkError(`USB read failed with status "${result.status}".`);
    return new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength);
  }

  async close() {
    if (!this.#device.opened) return;
    await this.#device.releaseInterface(this.#stream.interfaceNumber).catch(() => {});
    await this.#device.close().catch(() => {});
  }
}

async function claim(device, stream) {
  try {
    if (!device.opened) await device.open();
    const active = device.configuration?.configurationValue;
    if (active !== stream.configurationValue) await device.selectConfiguration(stream.configurationValue);
    await device.claimInterface(stream.interfaceNumber);
    if (stream.alternateSetting !== 0) await device.selectAlternateInterface(stream.interfaceNumber, stream.alternateSetting);
  } catch (error) {
    if (device.opened) await device.close().catch(() => {});
    throw error;
  }
  return new UsbLink(device, stream);
}
