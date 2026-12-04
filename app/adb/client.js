import { COMMAND, MAX_PAYLOAD, PROTOCOL_VERSION, PacketDecoder, encodePacket } from "./protocol.js";

/** Banner of a client that supports only the plain shell service. */
const HOST_BANNER = "host::\0";
const CONNECT_TIMEOUT_MS = 4000;
const SHELL_TIMEOUT_MS = 10000;
/** Device answers are at most this size, header included, on older daemons. */
const READ_SIZE = 4096;

export class AdbError extends Error {}

/** The device asks for key authentication, which this client does not implement. */
export class AdbAuthError extends AdbError {}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Minimal ADB client over an open USB link. Supports the handshake and the
 * plain shell service, which is all a device without authentication needs.
 */
export class AdbClient {
  #link;
  #decoder = new PacketDecoder();
  #nextLocalId = 1;
  #connected = false;
  #listeners = new Set();
  #connectTimeoutMs;
  #shellTimeoutMs;

  constructor(link, { connectTimeoutMs = CONNECT_TIMEOUT_MS, shellTimeoutMs = SHELL_TIMEOUT_MS } = {}) {
    this.#link = link;
    this.#connectTimeoutMs = connectTimeoutMs;
    this.#shellTimeoutMs = shellTimeoutMs;
  }

  /** Registers a listener that receives every packet as ({ direction, bytes }). */
  onPacket(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Performs the handshake. Resolves with the banner the device announces. */
  async connect() {
    this.#send(COMMAND.CONNECT, PROTOCOL_VERSION, MAX_PAYLOAD, textEncoder.encode(HOST_BANNER));
    const reply = await this.#receive([COMMAND.CONNECT, COMMAND.AUTH], this.#connectTimeoutMs);

    if (reply.command === COMMAND.AUTH) {
      throw new AdbAuthError("The device requires ADB key authentication, which this tool cannot provide.");
    }
    this.#connected = true;
    return { banner: textDecoder.decode(reply.data), maxPayload: reply.arg1 || READ_SIZE };
  }

  /** Runs `command` in a shell and resolves with everything it prints. */
  async shell(command, timeoutMs = this.#shellTimeoutMs) {
    if (!this.#connected) throw new AdbError("Not connected.");
    const localId = this.#nextLocalId;
    this.#nextLocalId += 1;
    this.#send(COMMAND.OPEN, localId, 0, textEncoder.encode(`shell:${command}\0`));

    // Stream ids travel as (sender's id, receiver's id), so the sides swap.
    let remoteId = null;
    const output = [];
    while (true) {
      const packet = await this.#receive(Object.values(COMMAND), timeoutMs, `No answer to "${command}".`);

      if (remoteId === null) {
        // The device answers the open request with an accept carrying its own id.
        if (packet.command === COMMAND.OKAY && packet.arg1 === localId) remoteId = packet.arg0;
        continue;
      }
      if (packet.arg0 !== remoteId || packet.arg1 !== localId) continue;

      if (packet.command === COMMAND.WRITE) {
        output.push(packet.data);
        this.#send(COMMAND.OKAY, localId, remoteId);
      } else if (packet.command === COMMAND.CLOSE) {
        this.#send(COMMAND.CLOSE, localId, remoteId);
        return textDecoder.decode(concat(output));
      }
    }
  }

  #send(command, arg0, arg1, data) {
    const packet = encodePacket({ command, arg0, arg1, data });
    this.#emit("sent", packet);
    return this.#link.write(packet);
  }

  #emit(direction, bytes) {
    for (const listener of this.#listeners) listener({ direction, bytes });
  }

  async #receive(acceptedCommands, timeoutMs, timeoutMessage = "The device did not answer the ADB handshake.") {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      const packet = this.#decoder.next();
      if (packet) {
        this.#emit("received", encodePacket(packet));
        if (acceptedCommands.includes(packet.command)) return packet;
        continue;
      }
      const chunk = await this.#link.read(Math.max(50, deadline - performance.now()));
      if (chunk?.length) this.#decoder.append(chunk);
    }
    throw new AdbError(timeoutMessage);
  }
}

function concat(chunks) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
