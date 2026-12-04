/**
 * Wire format of the Android Debug Bridge (ADB).
 *
 * Every message is a 24-byte header followed by a payload:
 *   0      command
 *   4      argument 0 (depends on the command)
 *   8      argument 1 (depends on the command)
 *   12     payload length
 *   16     payload checksum (sum of the payload bytes, or 0 to skip the check)
 *   20     command with all bits inverted, used to recognise a header
 * All integers are unsigned 32-bit little endian.
 */

export const COMMAND = Object.freeze({
  CONNECT: 0x4e584e43,
  OPEN: 0x4e45504f,
  OKAY: 0x59414b4f,
  CLOSE: 0x45534c43,
  WRITE: 0x45545257,
  AUTH: 0x48545541,
});

export const PROTOCOL_VERSION = 0x01000001;
export const HEADER_LENGTH = 24;
/** Payload a client may announce; the device answer decides what is really used. */
export const MAX_PAYLOAD = 256 * 1024;
const MAGIC_MASK = 0xffffffff;

/** The checksum is the plain sum of the payload bytes, despite its CRC32 name. */
export function checksum(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 1) sum = (sum + bytes[i]) >>> 0;
  return sum;
}

export function encodePacket({ command, arg0 = 0, arg1 = 0, data = new Uint8Array(0) }) {
  const packet = new Uint8Array(HEADER_LENGTH + data.byteLength);
  const view = new DataView(packet.buffer);
  view.setUint32(0, command, true);
  view.setUint32(4, arg0 >>> 0, true);
  view.setUint32(8, arg1 >>> 0, true);
  view.setUint32(12, data.byteLength, true);
  view.setUint32(16, checksum(data), true);
  view.setUint32(20, command ^ MAGIC_MASK, true);
  packet.set(data, HEADER_LENGTH);
  return packet;
}

/** Incremental decoder that resynchronises after bytes that are not a header. */
export class PacketDecoder {
  #buffer = new Uint8Array(0);

  append(chunk) {
    const merged = new Uint8Array(this.#buffer.length + chunk.length);
    merged.set(this.#buffer, 0);
    merged.set(chunk, this.#buffer.length);
    this.#buffer = merged;
  }

  next() {
    while (this.#buffer.length >= HEADER_LENGTH) {
      const view = new DataView(this.#buffer.buffer, this.#buffer.byteOffset, HEADER_LENGTH);
      const command = view.getUint32(0, true);
      const length = view.getUint32(12, true);
      const isValid = view.getUint32(20, true) === (command ^ MAGIC_MASK) >>> 0 && length <= MAX_PAYLOAD;
      if (!isValid) {
        this.#buffer = this.#buffer.subarray(1);
        continue;
      }
      if (this.#buffer.length < HEADER_LENGTH + length) return null;
      const packet = this.#buffer.subarray(0, HEADER_LENGTH + length);
      this.#buffer = this.#buffer.subarray(HEADER_LENGTH + length);
      const data = packet.slice(HEADER_LENGTH);
      const declaredChecksum = view.getUint32(16, true);
      if (declaredChecksum !== 0 && declaredChecksum !== checksum(data)) continue;
      return { command, arg0: view.getUint32(4, true), arg1: view.getUint32(8, true), data };
    }
    return null;
  }
}
