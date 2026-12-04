/**
 * Codec for the DUML v1 framing used on the USB diagnostic channel.
 *
 * Frame layout (little endian where multi-byte):
 *   0      start of frame (0x55)
 *   1..2   frame length including CRC, bit 10 marks a valid header
 *   3      CRC8 over bytes 0..2
 *   4      sender address
 *   5      receiver address
 *   6..7   sequence number
 *   8      flags
 *   9      command set
 *   10     command id
 *   11..   payload
 *   last 2 CRC16 over everything before it
 */

export const FRAME_SOF = 0x55;
export const HEADER_LENGTH = 11;
export const CRC_LENGTH = 2;
export const FRAME_OVERHEAD = HEADER_LENGTH + CRC_LENGTH;
export const MIN_FRAME_LENGTH = FRAME_OVERHEAD;
export const MAX_FRAME_LENGTH = 1024;
const HEADER_VALID_BIT = 1 << 10;
const LENGTH_MASK = 0x3ff;
const DEFAULT_FLAGS = 0x40;

const CRC8_POLYNOMIAL = 0x8c;
const CRC8_INITIAL = 0x77;
const CRC16_POLYNOMIAL = 0x8408;
const CRC16_INITIAL = 0x3692;

function buildTable(bits, polynomial) {
  const table = new Uint32Array(256);
  for (let value = 0; value < 256; value += 1) {
    let current = value;
    for (let bit = 0; bit < 8; bit += 1) {
      current = current & 1 ? (current >>> 1) ^ polynomial : current >>> 1;
    }
    table[value] = current;
  }
  return table;
}

const CRC8_TABLE = buildTable(8, CRC8_POLYNOMIAL);
const CRC16_TABLE = buildTable(16, CRC16_POLYNOMIAL);

function checksum(bytes, table, initial, mask) {
  let crc = initial;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return crc & mask;
}

export function crc8(bytes) {
  return checksum(bytes, CRC8_TABLE, CRC8_INITIAL, 0xff);
}

export function crc16(bytes) {
  return checksum(bytes, CRC16_TABLE, CRC16_INITIAL, 0xffff);
}

export function encodeFrame({ sender, receiver, sequence, commandSet, commandId, payload = new Uint8Array(0) }) {
  const length = FRAME_OVERHEAD + payload.byteLength;
  const lengthField = (length & LENGTH_MASK) | HEADER_VALID_BIT;
  const frame = new Uint8Array(length);
  frame[0] = FRAME_SOF;
  frame[1] = lengthField & 0xff;
  frame[2] = (lengthField >>> 8) & 0xff;
  frame[3] = crc8(frame.subarray(0, 3));
  frame[4] = sender & 0xff;
  frame[5] = receiver & 0xff;
  frame[6] = sequence & 0xff;
  frame[7] = (sequence >>> 8) & 0xff;
  frame[8] = DEFAULT_FLAGS;
  frame[9] = commandSet & 0xff;
  frame[10] = commandId & 0xff;
  frame.set(payload, HEADER_LENGTH);
  const bodyChecksum = crc16(frame.subarray(0, length - CRC_LENGTH));
  frame[length - 2] = bodyChecksum & 0xff;
  frame[length - 1] = (bodyChecksum >>> 8) & 0xff;
  return frame;
}

function decodeFrame(bytes) {
  return {
    sender: bytes[4],
    receiver: bytes[5],
    sequence: bytes[6] | (bytes[7] << 8),
    flags: bytes[8],
    commandSet: bytes[9],
    commandId: bytes[10],
    payload: bytes.slice(HEADER_LENGTH, bytes.length - CRC_LENGTH),
    raw: bytes.slice(),
  };
}

/** Incremental frame decoder that resynchronises after corrupted input. */
export class FrameDecoder {
  #buffer = new Uint8Array(0);

  append(chunk) {
    const merged = new Uint8Array(this.#buffer.length + chunk.length);
    merged.set(this.#buffer, 0);
    merged.set(chunk, this.#buffer.length);
    this.#buffer = merged;
  }

  next() {
    while (this.#buffer.length >= MIN_FRAME_LENGTH) {
      const start = this.#buffer.indexOf(FRAME_SOF);
      if (start < 0) {
        this.#buffer = new Uint8Array(0);
        return null;
      }
      if (start > 0) this.#buffer = this.#buffer.subarray(start);
      if (this.#buffer.length < 4) return null;

      const header = this.#buffer.subarray(0, 4);
      if (crc8(header.subarray(0, 3)) !== header[3]) {
        this.#buffer = this.#buffer.subarray(1);
        continue;
      }
      const length = (this.#buffer[1] | ((this.#buffer[2] & 0x03) << 8)) & LENGTH_MASK;
      if (length < MIN_FRAME_LENGTH || length > MAX_FRAME_LENGTH) {
        this.#buffer = this.#buffer.subarray(1);
        continue;
      }
      if (this.#buffer.length < length) return null;
      const candidate = this.#buffer.subarray(0, length);
      this.#buffer = this.#buffer.subarray(length);
      const expected = candidate[length - 2] | (candidate[length - 1] << 8);
      if (crc16(candidate.subarray(0, length - CRC_LENGTH)) !== expected) continue;
      return decodeFrame(candidate);
    }
    return null;
  }
}
