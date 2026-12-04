// Run with: node --test app/**/*.test.js  (or: npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeFrame, FrameDecoder, crc8, crc16 } from "./duml.js";
import { Goggles, UnsupportedFirmwareError } from "../device/goggles.js";

// Independent bit-by-bit reference of the two CRCs.
function referenceCrc(bytes, polynomial, initial) {
  let crc = initial;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ polynomial : crc >>> 1;
  }
  return crc;
}

const getVersion = encodeFrame({ sender: 0x2a, receiver: 0xbc, sequence: 0x9000, commandSet: 0x00, commandId: 0x01 });

test("checksums match the reference implementation", () => {
  const sample = new Uint8Array([1, 0, 255, 7, 0x55, 0x8c]);
  assert.equal(crc8(sample), referenceCrc(sample, 0x8c, 0x77) & 0xff);
  assert.equal(crc16(sample), referenceCrc(sample, 0x8408, 0x3692) & 0xffff);
});

test("frame layout", () => {
  assert.equal(getVersion[0], 0x55);
  const length = getVersion[1] | ((getVersion[2] & 0x03) << 8);
  assert.equal(length, 13);
  assert.equal(getVersion[2] & 0x04, 0x04);
  assert.equal(getVersion[3], referenceCrc(getVersion.subarray(0, 3), 0x8c, 0x77) & 0xff);
  assert.deepEqual([...getVersion.subarray(4, 11)], [0x2a, 0xbc, 0x00, 0x90, 0x40, 0x00, 0x01]);
  const body = referenceCrc(getVersion.subarray(0, 11), 0x8408, 0x3692) & 0xffff;
  assert.equal(getVersion[11] | (getVersion[12] << 8), body);
});

test("payload is placed between header and checksum", () => {
  const payload = new Uint8Array([3, 0x61, 0x62, 0x63]);
  const frame = encodeFrame({ sender: 1, receiver: 2, sequence: 0x1234, commandSet: 7, commandId: 8, payload });
  assert.equal(frame.length, 17);
  assert.deepEqual([...frame.subarray(11, 15)], [...payload]);
  assert.equal(frame[6] | (frame[7] << 8), 0x1234);
});

function reply(payload, commandSet = 0, commandId = 1) {
  return encodeFrame({ sender: 0xbc, receiver: 0x2a, sequence: 0, commandSet, commandId, payload });
}

test("decoder handles split frames, noise and telemetry", () => {
  const decoder = new FrameDecoder();
  const noise = new Uint8Array([0x00, 0x12, 0x34]);
  const telemetry = reply(new Uint8Array(8), 0x00, 0x81);
  const wanted = reply(new Uint8Array(22).fill(9));
  const stream = new Uint8Array([...noise, ...telemetry, ...wanted]);

  decoder.append(stream.subarray(0, 5));
  assert.equal(decoder.next(), null);
  decoder.append(stream.subarray(5, 22));
  assert.equal(decoder.next(), null);
  decoder.append(stream.subarray(22));

  const first = decoder.next();
  assert.equal(first.commandId, 0x81);
  assert.equal(first.payload.length, 8);
  const second = decoder.next();
  assert.deepEqual([...second.payload], Array(22).fill(9));
  assert.equal(second.raw.length, 35);
  assert.equal(decoder.next(), null);
});

test("decoder drops frames with a corrupt checksum", () => {
  const decoder = new FrameDecoder();
  const corrupt = reply(new Uint8Array(4));
  corrupt[12] ^= 0xff;
  const good = reply(new Uint8Array(4));
  decoder.append(new Uint8Array([...corrupt, ...good]));
  assert.equal(decoder.next().payload.length, 4);
  assert.equal(decoder.next(), null);
});

/** Link stub that answers each written frame from a scripted list. */
class FakeLink {
  replies = [];
  written = [];
  async write(frame) {
    this.written.push(frame);
    const next = this.replies.shift();
    if (!next) throw new Error(`unexpected write for command ${frame[9]}/${frame[10]}`);
    this.chunk = next;
  }
  async read() {
    const chunk = this.chunk;
    this.chunk = null;
    return chunk ?? null;
  }
}

function versionReply(minor) {
  const payload = new Uint8Array(22);
  payload[19] = minor;
  return reply(payload);
}

function ssidReply(name) {
  return reply(new Uint8Array([0, name.length, ...new TextEncoder().encode(name)]), 7, 7);
}

function ack() {
  return reply(new Uint8Array([0]), 7, 8);
}

test("enablePersistentAdb writes marker, flushes and restores the network name", async () => {
  const link = new FakeLink();
  link.replies = [versionReply(70), ssidReply("TEST-NETWORK"), ack(), ack(), ack(), ssidReply("TEST-NETWORK")];
  const steps = [];
  const result = await new Goggles(link).enablePersistentAdb({ onStep: (step) => steps.push(step) });

  assert.equal(result.ssid, "TEST-NETWORK");
  assert.deepEqual(steps, ["inject", "flush", "restore", "verify"]);
  assert.equal(link.written.length, 6);

  const names = link.written.slice(2, 5).map((frame) => new TextDecoder().decode(frame.subarray(12, frame.length - 2)));
  assert.deepEqual(names, ["'\ntouch /data/enable_uvc\n'", "'\nsync\n'", "TEST-NETWORK"]);
});

test("enablePersistentAdb refuses firmware that is not affected", async () => {
  const link = new FakeLink();
  link.replies = [versionReply(81)];
  await assert.rejects(
    new Goggles(link).enablePersistentAdb(),
    (error) => error instanceof UnsupportedFirmwareError && link.written.length === 1,
  );
});

test("enablePersistentAdb fails when the network name is not restored", async () => {
  const link = new FakeLink();
  link.replies = [versionReply(70), ssidReply("TEST-NETWORK"), ack(), ack(), ack(), ssidReply("OTHER")];
  await assert.rejects(new Goggles(link).enablePersistentAdb(), /not restored/);
});
