import { test } from "node:test";
import assert from "node:assert/strict";
import { COMMAND, HEADER_LENGTH, PacketDecoder, crc32, encodePacket } from "./protocol.js";
import { AdbAuthError, AdbClient, AdbError } from "./client.js";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Decodes a wire packet for inspection in the tests. */
function decode(packet) {
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  return {
    command: view.getUint32(0, true),
    arg0: view.getUint32(4, true),
    arg1: view.getUint32(8, true),
    length: view.getUint32(12, true),
    checksum: view.getUint32(16, true),
    magic: view.getUint32(20, true),
    data: textDecoder.decode(packet.subarray(HEADER_LENGTH)),
  };
}

/**
 * Link stub that behaves like an ADB daemon. Every answer is queued as raw
 * bytes and handed out in small pieces, so the decoder is exercised too.
 */
class FakeDeviceLink {
  received = [];
  #chunks = [];

  queue(...packets) {
    for (const packet of packets) {
      const bytes = encodePacket(packet);
      // Split header and payload across transfers, as a real bus may do.
      this.#chunks.push(bytes.subarray(0, 7), bytes.subarray(7, HEADER_LENGTH), bytes.subarray(HEADER_LENGTH));
    }
  }

  async write(bytes) {
    const packet = decode(bytes);
    this.received.push(packet);
    this.onPacket?.(packet);
  }

  async read(timeoutMs) {
    if (this.#chunks.length) return this.#chunks.shift();
    await new Promise((resolve) => setTimeout(resolve, Math.min(timeoutMs, 5)));
    return null;
  }

  async close() {}
}

/** Answers the handshake and, when output is given, shell requests with that output. */
function emulateDaemon(link, output) {
  const remoteId = 2;
  link.onPacket = (packet) => {
    if (packet.command === COMMAND.CONNECT) {
      link.queue({ command: COMMAND.CONNECT, arg0: 0x01000001, arg1: 4096, data: textEncoder.encode("device::features=cmd\0state=device\n") });
    }
    if (packet.command === COMMAND.OPEN && output !== undefined) {
      // The daemon addresses its answers as (its own stream id, our stream id).
      link.queue({ command: COMMAND.OKAY, arg0: remoteId, arg1: packet.arg0 });
      link.queue({ command: COMMAND.WRITE, arg0: remoteId, arg1: packet.arg0, data: textEncoder.encode(output) });
      link.queue({ command: COMMAND.CLOSE, arg0: remoteId, arg1: packet.arg0 });
    }
  };
}

const OPTIONS = { connectTimeoutMs: 200, shellTimeoutMs: 200 };

test("crc32 matches the reference value", () => {
  assert.equal(crc32(textEncoder.encode("123456789")), 0xcbf43926);
});

test("encodePacket lays out the header and payload", () => {
  const data = textEncoder.encode("shell:id\0");
  const packet = decode(encodePacket({ command: COMMAND.OPEN, arg0: 1, arg1: 0, data }));
  assert.equal(packet.command, COMMAND.OPEN);
  assert.equal(packet.arg0, 1);
  assert.equal(packet.arg1, 0);
  assert.equal(packet.length, data.length);
  assert.equal(packet.checksum, crc32(data));
  assert.equal(packet.magic, (packet.command ^ 0xffffffff) >>> 0);
  assert.equal(packet.data, "shell:id\0");
});

test("PacketDecoder skips garbage and rejects a wrong checksum", () => {
  const decoder = new PacketDecoder();
  const good = encodePacket({ command: COMMAND.OKAY, arg0: 1, arg1: 2 });
  const corrupt = encodePacket({ command: COMMAND.WRITE, data: textEncoder.encode("x") });
  corrupt[16] ^= 0xff;
  decoder.append(new Uint8Array([0x00, 0x55, ...corrupt, 0x13, ...good]));

  const packet = decoder.next();
  assert.equal(packet.command, COMMAND.OKAY);
  assert.equal(packet.arg1, 2);
  assert.equal(decoder.next(), null);
});

test("connect sends the handshake and reads the device banner", async () => {
  const link = new FakeDeviceLink();
  emulateDaemon(link);
  const result = await new AdbClient(link, OPTIONS).connect();

  const sent = link.received[0];
  assert.equal(sent.command, COMMAND.CONNECT);
  assert.equal(sent.arg0, 0x01000001);
  assert.equal(sent.data, "host::\0");
  assert.match(result.banner, /^device::features=/);
  assert.equal(result.maxPayload, 4096);
});

test("connect reports a device that asks for key authentication", async () => {
  const link = new FakeDeviceLink();
  link.onPacket = () => link.queue({ command: COMMAND.AUTH, arg0: 1, arg1: 0, data: new Uint8Array(20) });
  await assert.rejects(new AdbClient(link, OPTIONS).connect(), AdbAuthError);
});

test("connect times out when the device stays silent", async () => {
  const link = new FakeDeviceLink();
  await assert.rejects(new AdbClient(link, { connectTimeoutMs: 60 }).connect(), /did not answer the ADB handshake/);
});

test("shell opens a stream, acknowledges output and closes it", async () => {
  const link = new FakeDeviceLink();
  emulateDaemon(link, "REMOVED\n");
  const client = new AdbClient(link, OPTIONS);
  await client.connect();
  link.received.length = 0;

  const command = "[ -e /data/enable_uvc ] && echo STILL_THERE || echo REMOVED";
  assert.equal(await client.shell(command), "REMOVED\n");

  assert.deepEqual(link.received.map((packet) => packet.command), [COMMAND.OPEN, COMMAND.OKAY, COMMAND.CLOSE]);
  assert.equal(link.received[0].data, `shell:${command}\0`);
  assert.equal(link.received[1].arg0, 1, "OKAY names our local stream id");
  assert.equal(link.received[1].arg1, 2, "OKAY names the remote stream id");
  assert.equal(link.received[2].arg0, 1);
  assert.equal(link.received[2].arg1, 2);
});

test("consecutive shell commands use distinct stream ids", async () => {
  const link = new FakeDeviceLink();
  emulateDaemon(link, "");
  const client = new AdbClient(link, OPTIONS);
  await client.connect();
  await client.shell("rm -f /data/enable_uvc && sync");
  await client.shell("reboot");

  const opens = link.received.filter((packet) => packet.command === COMMAND.OPEN);
  assert.deepEqual(opens.map((packet) => packet.arg0), [1, 2]);
});

test("shell times out when the stream is never accepted", async () => {
  const link = new FakeDeviceLink();
  emulateDaemon(link);
  const client = new AdbClient(link, { connectTimeoutMs: 200, shellTimeoutMs: 60 });
  await client.connect();
  await assert.rejects(client.shell("id"), (error) => error instanceof AdbError && /No answer to "id"/.test(error.message));
});

test("shell refuses to run before the handshake", async () => {
  await assert.rejects(new AdbClient(new FakeDeviceLink()).shell("id"), /Not connected/);
});
