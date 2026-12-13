import { test } from "node:test";
import assert from "node:assert/strict";
import { FrameDecoder, encodeFrame } from "../protocol/duml.js";
import {
  BLACKBOX,
  ENABLE_ADB_COMMAND,
  INJECTION_CHECK,
  LOG_EXPORT,
  N3Session,
  N3Error,
  PROBE_STRING,
  buildLogExportPayload,
  describeReply,
  isN3Identity,
} from "./n3.js";

/** Link stub: records what was written and hands back queued replies. */
class FakeLink {
  written = [];
  #chunks = [];
  #answer;

  constructor(answer = () => null) {
    this.#answer = answer;
  }

  async write(bytes) {
    const decoder = new FrameDecoder();
    decoder.append(bytes);
    const frame = decoder.next();
    this.written.push(frame);
    const reply = this.#answer(frame);
    if (reply) this.#chunks.push(reply);
  }

  async read() {
    return this.#chunks.shift() ?? null;
  }
}

function replyFrame(request, { sender, receiver, commandSet, commandId, payload }) {
  return encodeFrame({
    sender: sender ?? request.receiver,
    receiver: receiver ?? request.sender,
    sequence: request.sequence,
    commandSet: commandSet ?? request.commandSet,
    commandId: commandId ?? request.commandId,
    payload,
  });
}

function identityReply(text) {
  const body = new TextEncoder().encode(text);
  const payload = new Uint8Array(2 + body.byteLength);
  payload[0] = 0x00;
  payload[1] = body.byteLength;
  payload.set(body, 2);
  return payload;
}

test("payload is 01 02 00 len string NUL", () => {
  assert.deepEqual(Array.from(buildLogExportPayload("foo")), [0x01, 0x02, 0x00, 0x03, 0x66, 0x6f, 0x6f, 0x00]);
});

test("payload rejects empty and oversized client strings", () => {
  assert.throws(() => buildLogExportPayload(""), N3Error);
  assert.throws(() => buildLogExportPayload("a".repeat(255)), N3Error);
  assert.equal(buildLogExportPayload("a".repeat(254)).byteLength, 259);
});

test("enable command fits the handler and carries the composition change", () => {
  assert.ok(ENABLE_ADB_COMMAND.startsWith(`${PROBE_STRING};`));
  assert.ok(ENABLE_ADB_COMMAND.length <= 254, "client string must stay below 255 bytes");
  assert.match(ENABLE_ADB_COMMAND, /setprop sys\.usb\.config rndis,mass_storage,bulk,acm,adb$/);
  assert.match(ENABLE_ADB_COMMAND, /setprop service\.adb\.root 1/);
});

test("identity marker distinguishes the N3", () => {
  assert.equal(isN3Identity(identityReply("zv300 gl Ver.02")), true);
  assert.equal(isN3Identity(identityReply("ZV300 GL")), true);
  assert.equal(isN3Identity(identityReply("goggles2 V01.05")), false);
  assert.equal(isN3Identity(new Uint8Array(22)), false);
  assert.equal(isN3Identity(null), false);
});

test("reply wording covers every documented code", () => {
  assert.match(describeReply(LOG_EXPORT.ok), /injected command ran/);
  assert.match(describeReply(LOG_EXPORT.shellRan), /handler is alive/);
  assert.match(describeReply(LOG_EXPORT.busy), /busy/);
  assert.match(describeReply(LOG_EXPORT.noHandler), /no log-export handler/);
  assert.match(describeReply(null), /no reply/);
  assert.match(describeReply(0x42), /unexpected reply 0x42/);
});

test("identify reads the model string from 00/01", async () => {
  const link = new FakeLink((request) =>
    replyFrame(request, { payload: identityReply("zv300 gl Ver.02") }),
  );
  const session = new N3Session(link);
  const identity = await session.identify(200);

  assert.equal(identity.isN3, true);
  assert.match(identity.text, /zv300/);
  assert.equal(link.written[0].sender, 0x2a);
  assert.equal(link.written[0].receiver, 0xbc);
  assert.equal(link.written[0].commandSet, 0x00);
  assert.equal(link.written[0].commandId, 0x01);
});

test("probe sends the blackbox frame from 0x0a and decodes e8", async () => {
  const link = new FakeLink((request) => replyFrame(request, { payload: Uint8Array.of(LOG_EXPORT.shellRan) }));
  const session = new N3Session(link);
  const result = await session.probe(200);

  assert.equal(result.code, LOG_EXPORT.shellRan);
  assert.match(result.status, /handler is alive/);

  const frame = link.written[0];
  assert.equal(frame.sender, BLACKBOX.sender);
  assert.equal(frame.receiver, BLACKBOX.receiver);
  assert.equal(frame.commandSet, BLACKBOX.commandSet);
  assert.equal(frame.commandId, BLACKBOX.commandId);
  assert.equal(frame.flags, 0x40);
  assert.deepEqual(Array.from(frame.payload), Array.from(buildLogExportPayload(PROBE_STRING)));
});

test("runCommand refuses a string without the dedup prefix", async () => {
  const session = new N3Session(new FakeLink());
  await assert.rejects(() => session.runCommand("setprop sys.usb.config none"), N3Error);
});

test("enableSessionAdb sends the one-line composition change", async () => {
  const link = new FakeLink((request) => replyFrame(request, { payload: Uint8Array.of(LOG_EXPORT.ok) }));
  const session = new N3Session(link);
  const result = await session.enableSessionAdb(200);

  assert.equal(result.code, LOG_EXPORT.ok);
  assert.deepEqual(Array.from(link.written[0].payload), Array.from(buildLogExportPayload(ENABLE_ADB_COMMAND)));
});

test("confirmInjection sends foo;true as a no-op check", async () => {
  const link = new FakeLink((request) => replyFrame(request, { payload: Uint8Array.of(LOG_EXPORT.ok) }));
  const session = new N3Session(link);
  const result = await session.confirmInjection(200);

  assert.equal(result.code, LOG_EXPORT.ok);
  assert.equal(INJECTION_CHECK, "foo;true");
  assert.deepEqual(Array.from(link.written[0].payload), Array.from(buildLogExportPayload("foo;true")));
});

test("a silent device reports no reply instead of throwing", async () => {
  const session = new N3Session(new FakeLink());
  const result = await session.probe(30);

  assert.equal(result.code, null);
  assert.equal(result.status, "no reply");
});

test("unrelated frames are ignored until the matching reply arrives", async () => {
  const link = new FakeLink((request) => {
    const telemetry = replyFrame(request, { commandSet: 0x00, commandId: 0x81, payload: Uint8Array.of(1, 2, 3) });
    const answer = replyFrame(request, { payload: Uint8Array.of(LOG_EXPORT.ok) });
    // Both land in one read, as the bus may deliver them together.
    const merged = new Uint8Array(telemetry.length + answer.length);
    merged.set(telemetry, 0);
    merged.set(answer, telemetry.length);
    return merged;
  });
  const session = new N3Session(link);
  const result = await session.probe(200);

  assert.equal(result.code, LOG_EXPORT.ok);
});
