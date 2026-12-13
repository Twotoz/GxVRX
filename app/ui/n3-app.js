import { AdbClient, AdbError } from "../adb/client.js";
import { adbInterfaceNumber } from "../usb/descriptor.js";
import { UsbLink, UsbLinkError } from "../usb/link.js";
import { LOG_EXPORT, N3_USB, N3Session } from "../device/n3.js";
import { LogView } from "./log-view.js";
import { StatusPanel } from "./status-panel.js";

const DEVICE_FILTER = { vendorId: N3_USB.vendorId, productId: N3_USB.productIdStock };

const ENABLE_CONFIRMATION =
  "This switches the N3's USB composition to rndis,mass_storage,bulk,acm,adb through the stock\n" +
  "dji_blackbox log-export handler, which runs the command as root.\n\n" +
  "The USB link will drop while the goggles re-enumerate. Root ADB lasts until the next power\n" +
  "cycle: this tool installs nothing that survives a reboot.\n\n" +
  "Only do this on firmware 01.00.0900 and on a device you own. Continue?";

const REBOOT_CONFIRMATION =
  "This reboots the goggles. They start in their normal USB mode and root ADB is gone.\n\nContinue?";

/**
 * The N3 view: identity, read-only handler probe, session-only root ADB and the
 * way back. Every step reports what the device answered instead of assuming it.
 */
export class N3App {
  #log;
  #status;
  #buttons;
  #link = null;
  #session = null;
  #busy = false;
  #injectionConfirmed = false;

  constructor({ log, status, buttons, unsupportedWarning }) {
    this.#log = new LogView(log);
    this.#status = new StatusPanel(status, ["device", "model", "handler", "adb"]);
    this.#buttons = buttons;

    buttons.connect.addEventListener("click", () => this.#run(() => this.#connect()));
    buttons.probe.addEventListener("click", () => this.#run(() => this.#probe()));
    buttons.enable.addEventListener("click", () => this.#confirmEnable());
    buttons.verify.addEventListener("click", () => this.#run(() => this.#verify()));
    buttons.stock.addEventListener("click", () => this.#confirmReboot());
    window.addEventListener("beforeunload", () => this.#link?.close());

    if ("usb" in navigator) {
      this.#log.info("Ready. Connect the N3 over USB-C and press Connect.");
    } else {
      unsupportedWarning.hidden = false;
      this.#log.error("WebUSB is not available. Open this page in Chrome or Edge.");
    }
    this.#renderButtons();
  }

  #confirmEnable() {
    if (window.confirm(ENABLE_CONFIRMATION)) this.#run(() => this.#enable());
  }

  #confirmReboot() {
    if (window.confirm(REBOOT_CONFIRMATION)) this.#run(() => this.#reboot());
  }

  async #connect() {
    const device = await this.#pick();
    if (!device) return;

    if (adbInterfaceNumber(device) !== null) {
      this.#status.set("device", describe(device), "positive");
      this.#status.set("adb", "active (ADB interface present)", "positive");
      this.#log.success("This boot already has root ADB. Nothing was sent.");
      return;
    }

    await this.#link?.close();
    this.#link = await UsbLink.open(device, { preferredInterface: N3_USB.stockStreamInterface });
    this.#link.onDisconnect(() => this.#onDisconnect());
    this.#session = new N3Session(this.#link);
    this.#session.onFrame(({ direction, bytes }) => this.#log.frame(direction, bytes));

    this.#status.set("device", describe(device), "positive");
    this.#status.reset("model", "handler", "adb");
    this.#log.info(
      `Connected on interface ${this.#link.interfaceNumber}, endpoints IN ${this.#link.endpointIn} / OUT ${this.#link.endpointOut}`,
    );

    const identity = await this.#session.identify();
    if (identity.isN3) {
      this.#status.set("model", identity.text, "positive");
      this.#log.success(`Identified as N3: ${identity.text}`);
    } else if (identity.text) {
      this.#status.set("model", identity.text, "warning");
      this.#log.warning(`This does not look like an N3 (identity "${identity.text}"). Use the Goggles2 view instead.`);
    } else {
      this.#status.set("model", "no identity reply", "warning");
      this.#log.warning("No identity reply. The handler probe below is read-only and still worth trying.");
    }
  }

  async #probe() {
    if (!this.#session) return;
    this.#status.set("handler", "probing...");

    const probe = await this.#session.probe();
    if (probe.code === null) {
      this.#status.set("handler", "no reply", "negative");
      this.#log.error("The log-export handler did not answer. Nothing was run.");
      return;
    }
    if (probe.code === LOG_EXPORT.noHandler) {
      this.#status.set("handler", "not present", "warning");
      this.#log.warning("No handler at 0x19/0x31. This firmware is not the mapped one.");
      return;
    }
    if (probe.code === LOG_EXPORT.busy) {
      this.#status.set("handler", "busy", "warning");
      this.#log.warning("The exporter is busy. Power-cycle the goggles and try again.");
      return;
    }

    this.#log.success(`Handler alive: ${probe.status}.`);
    this.#status.set("handler", probe.status, "positive");

    const check = await this.#session.confirmInjection();
    this.#injectionConfirmed = check.code === LOG_EXPORT.ok;
    if (this.#injectionConfirmed) {
      this.#status.set("handler", "alive, metacharacters execute", "positive");
      this.#log.success("Injection confirmed: the shell ran our command. Enable root ADB is now available.");
    } else {
      this.#status.set("handler", "alive, injection not confirmed", "warning");
      this.#log.warning(
        `The handler answered ${check.status}. Firmware 01.00.1000 and later filters shell characters, so the enable step would do nothing.`,
      );
    }
    this.#renderButtons();
  }

  async #enable() {
    if (!this.#session) return;
    this.#status.set("adb", "working...");
    this.#log.info("Sending the composition change. The USB link dropping is expected.");

    try {
      const result = await this.#session.enableSessionAdb();
      this.#log.info(`Handler replied: ${result.status}.`);
    } catch (error) {
      if (!(error instanceof UsbLinkError)) throw error;
      this.#log.info("USB link dropped while the command ran, as expected.");
    }

    this.#status.set("adb", "probably active, press Verify", "positive");
    this.#log.success("Command sent. Reconnect the cable if needed and press Verify ADB interface.");
  }

  async #verify() {
    const device = await this.#pick();
    if (!device) return;
    const adbNumber = adbInterfaceNumber(device);
    if (adbNumber === null) {
      this.#status.set("adb", "not active", "negative");
      this.#log.error("No ADB interface on these goggles. They are still in the stock composition.");
      return;
    }
    this.#status.set("device", describe(device), "positive");
    this.#status.set("adb", `active (interface ${adbNumber})`, "positive");
    this.#log.success(`Root ADB is active on interface ${adbNumber}. A reboot removes it.`);
  }

  async #reboot() {
    const device = await this.#pick();
    if (!device) return;
    const adbNumber = adbInterfaceNumber(device);
    if (adbNumber === null) {
      this.#log.info("These goggles expose no ADB interface. A power cycle also restores the stock mode.");
      this.#status.set("adb", "not active", "warning");
      return;
    }

    const link = await UsbLink.open(device, { preferredInterface: adbNumber });
    let rebootRequested = false;
    link.onDisconnect(() => {
      this.#log.info(rebootRequested ? "Goggles are rebooting into stock mode." : "Goggles disconnected.");
    });

    try {
      const client = new AdbClient(link);
      client.onPacket(({ direction, bytes }) => this.#log.frame(direction, bytes));
      const { banner } = await client.connect();
      this.#log.info(`ADB connected: ${banner.split("\0")[0].split("\n")[0]}`);
      rebootRequested = true;
      // The goggles drop the connection while rebooting, so no answer is expected.
      await client.shell("reboot").catch(() => {});
      this.#status.set("adb", "rebooting", "warning");
      this.#log.success("Reboot requested. The goggles start in the stock USB composition.");
    } catch (error) {
      if (error instanceof AdbError && /handshake/.test(error.message)) {
        this.#log.error("The goggles did not answer ADB. Unplug and plug the cable back in, then try again.");
      }
      throw error;
    } finally {
      await link.close().catch(() => {});
    }
  }

  #onDisconnect() {
    this.#log.warning("Goggles disconnected.");
    this.#link = null;
    this.#session = null;
    this.#injectionConfirmed = false;
    this.#status.set("device", "not connected", "negative");
    this.#status.reset("model", "handler");
    this.#renderButtons();
  }

  async #pick() {
    try {
      return await navigator.usb.requestDevice({ filters: [DEVICE_FILTER] });
    } catch (error) {
      if (error?.name === "NotFoundError") {
        this.#log.info("No device selected.");
        return null;
      }
      throw error;
    }
  }

  /** Runs one operation exclusively, with every button disabled until it settles. */
  async #run(operation) {
    if (this.#busy) return;
    this.#busy = true;
    this.#renderButtons();
    try {
      await operation();
    } catch (error) {
      this.#log.error(describeError(error));
    } finally {
      this.#busy = false;
      this.#renderButtons();
    }
  }

  #renderButtons() {
    const idle = !this.#busy;
    const attached = idle && this.#link?.isOpen === true;
    const usb = "usb" in navigator;
    this.#buttons.connect.disabled = !idle || !usb;
    this.#buttons.probe.disabled = !attached;
    this.#buttons.enable.disabled = !attached || !this.#injectionConfirmed;
    this.#buttons.verify.disabled = !idle || !usb;
    this.#buttons.stock.disabled = !idle || !usb;
  }
}

function describe(device) {
  const product = `0x${device.productId.toString(16).padStart(4, "0")}`;
  return `${device.productName || "Goggles"} (${product})`;
}

function describeError(error) {
  if (error instanceof UsbLinkError) return `USB error: ${error.message}`;
  if (error instanceof AdbError) return `ADB error: ${error.message}`;
  return error?.message ?? String(error);
}
