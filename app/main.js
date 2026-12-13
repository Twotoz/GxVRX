import { ViewRouter } from "./ui/view-router.js";
import { AdbClient, AdbError } from "./adb/client.js";
import { Goggles, GOGGLES, UnsupportedFirmwareError } from "./device/goggles.js";
import { adbInterfaceNumber } from "./usb/descriptor.js";
import { UsbLink, UsbLinkError } from "./usb/link.js";
import { LogView } from "./ui/log-view.js";
import { N3App } from "./ui/n3-app.js";
import { StatusPanel } from "./ui/status-panel.js";

const DEVICE_FILTERS = [
  { vendorId: GOGGLES.vendorId, productId: GOGGLES.productIdStock },
  { vendorId: GOGGLES.vendorId, productId: GOGGLES.productIdDiagnostic },
];

/** Marker file whose presence starts the goggles with a root shell on USB. */
const ADB_FLAG_FILE = "/data/enable_uvc";

const STEP_LABELS = {
  inject: "Marker file command sent.",
  flush: "Filesystem flushed.",
  restore: "Original network name written back.",
  verify: "Verifying the network name...",
};

const ENABLE_CONFIRMATION =
  `This creates ${ADB_FLAG_FILE} on the goggles, which keeps root ADB enabled permanently.\n\n` +
  "Only use this on firmware V01.05, on a device you own.\n\nContinue?";

const STOCK_CONFIRMATION =
  `This removes ${ADB_FLAG_FILE} and reboots the goggles, so they start in their normal USB mode.\n\n` +
  "Root ADB will be off afterwards. Continue?";

const textDecoder = new TextDecoder();

// Tells the stylesheet and the loader check in index.html that scripts are running.
document.documentElement.classList.add("js");
window.gxvrxReady = true;

class App {
  #log;
  #status;
  #buttons;
  #link = null;
  #goggles = null;
  #busy = false;
  #canEnable = false;

  constructor({ log, status, buttons, unsupportedWarning }) {
    this.#log = new LogView(log);
    this.#status = new StatusPanel(status, ["device", "firmware", "ssid", "adb"]);
    this.#buttons = buttons;

    buttons.connect.addEventListener("click", () => this.#run(() => this.#connect()));
    buttons.inspect.addEventListener("click", () => this.#run(() => this.#inspect()));
    buttons.enable.addEventListener("click", () => this.#confirmEnable());
    buttons.verifyAdb.addEventListener("click", () => this.#run(() => this.#verifyAdb()));
    buttons.stock.addEventListener("click", () => this.#confirmReturnToStock());
    window.addEventListener("beforeunload", () => this.#link?.close());

    if ("usb" in navigator) {
      this.#log.info("Ready. Connect the goggles over USB-C and press Connect.");
    } else {
      unsupportedWarning.hidden = false;
      this.#log.error("WebUSB is not available. Open this page in Chrome or Edge.");
    }
    this.#renderButtons();
  }

  #confirmEnable() {
    if (window.confirm(ENABLE_CONFIRMATION)) this.#run(() => this.#enable());
  }

  #confirmReturnToStock() {
    if (window.confirm(STOCK_CONFIRMATION)) this.#run(() => this.#returnToStock());
  }

  async #connect() {
    const device = await this.#pickDevice();
    if (!device) return;

    if (device.productId === GOGGLES.productIdDiagnostic) {
      // In diagnostic mode the goggles only speak ADB. The firmware commands
      // would arrive there as noise and upset the ADB daemon, so send nothing.
      this.#showMode(device);
      this.#log.info("Firmware and network name are only readable in normal USB mode. Nothing was sent to the goggles.");
      return;
    }
    await this.#attach(device);
    await this.#inspect();
  }

  /**
   * Shows which USB mode the chosen goggles are in, without talking to them.
   * Diagnostic mode exposes an ADB interface; normal mode does not.
   */
  #showMode(device) {
    const diagnostic = adbInterfaceNumber(device) !== null;
    const product = `0x${device.productId.toString(16).padStart(4, "0")}`;
    const name = `${device.productName || "Goggles"} (${product})`;
    this.#status.set("device", diagnostic ? `${name}, diagnostic mode` : `${name}, normal mode`, "positive");
    // These are only readable in normal mode, so do not show stale values.
    this.#status.reset("firmware", "ssid");
    if (diagnostic) {
      this.#status.set("adb", "active (interface present)", "positive");
      this.#log.success(`ADB interface found on ${name}: root ADB is enabled.`);
    } else {
      this.#status.set("adb", "off", "warning");
      this.#log.warning(`${name} is in normal USB mode and exposes no ADB interface.`);
    }
  }

  /** Shows the browser's device picker. Returns null when the user cancels it. */
  async #pickDevice() {
    try {
      return await navigator.usb.requestDevice({ filters: DEVICE_FILTERS });
    } catch (error) {
      if (error?.name === "NotFoundError") {
        this.#log.info("No device selected.");
        return null;
      }
      throw error;
    }
  }

  async #attach(device) {
    const stock = device.productId === GOGGLES.productIdStock;
    await this.#link?.close();
    const product = `0x${device.productId.toString(16).padStart(4, "0")}`;
    const name = `${device.productName || "Goggles"} (${product})`;
    this.#log.info(`Found ${name}. Opening USB interface...`);
    this.#link = await UsbLink.open(device, { preferredInterface: stock ? GOGGLES.stockStreamInterface : null });
    this.#link.onDisconnect(() => this.#onDisconnect());
    this.#goggles = new Goggles(this.#link);
    this.#goggles.onFrame(({ direction, bytes }) => this.#log.frame(direction, bytes));

    this.#status.set("device", name, "positive");
    this.#status.reset("firmware", "ssid", "adb");
    this.#log.info(
      `Connected on interface ${this.#link.interfaceNumber}, endpoints IN ${this.#link.endpointIn} / OUT ${this.#link.endpointOut}`,
    );
  }

  #onDisconnect() {
    this.#log.warning("Goggles disconnected.");
    this.#link = null;
    this.#goggles = null;
    this.#canEnable = false;
    this.#status.set("device", "not connected", "negative");
    this.#status.reset("firmware", "ssid", "adb");
    this.#renderButtons();
  }

  async #inspect() {
    const firmware = await this.#goggles.getFirmware();
    const ssid = await this.#goggles.readSsid();
    const tone = firmware.supportsInjection ? "positive" : "warning";

    this.#status.set("firmware", firmware.fullVersion, tone);
    this.#status.set("ssid", textDecoder.decode(ssid));
    if (firmware.supportsInjection) {
      this.#log.success(`Firmware ${firmware.version} supports the procedure.`);
      this.#status.set("adb", "ready to enable");
    } else {
      this.#log.warning(`Firmware ${firmware.fullVersion} is not affected. The procedure requires V01.05.`);
      this.#status.set("adb", "unsupported firmware", "warning");
    }
    this.#canEnable = firmware.supportsInjection;
  }

  async #verifyAdb() {
    const device = await this.#pickDevice();
    if (device) this.#showMode(device);
  }

  async #enable() {
    this.#status.set("adb", "working...");
    try {
      const result = await this.#goggles.enablePersistentAdb({
        onStep: (step) => this.#log.info(STEP_LABELS[step]),
      });
      this.#status.set("ssid", result.ssid);
      this.#status.set("adb", "likely active", "positive");
      this.#log.success("Procedure finished. Press Verify ADB to confirm.");
    } catch (error) {
      this.#status.set("adb", "failed", "negative");
      throw error;
    }
  }

  /**
   * Removes the marker file over ADB and reboots the goggles, so they start
   * in normal USB mode again.
   */
  async #returnToStock() {
    const device = await this.#pickDevice();
    if (!device) return;
    const adbNumber = adbInterfaceNumber(device);
    if (adbNumber === null) {
      this.#log.error("These goggles expose no ADB interface, so there is nothing to remove. They are already in normal USB mode.");
      this.#status.set("adb", "not active", "warning");
      return;
    }

    let rebootRequested = false;
    const link = await UsbLink.open(device, { preferredInterface: adbNumber });
    link.onDisconnect(() => {
      this.#log.info(rebootRequested ? "Goggles are rebooting into normal USB mode." : "Goggles disconnected.");
    });

    try {
      const client = new AdbClient(link);
      client.onPacket(({ direction, bytes }) => this.#log.frame(direction, bytes));
      const { banner } = await client.connect();
      this.#log.info(`ADB connected on interface ${adbNumber}: ${banner.split("\0")[0].split("\n")[0]}`);
      this.#status.set("device", `${device.productName || "Goggles"} (diagnostic mode)`, "positive");

      await client.shell(`rm -f ${ADB_FLAG_FILE} && sync`);
      const check = await client.shell(`[ -e ${ADB_FLAG_FILE} ] && echo STILL_THERE || echo REMOVED`);
      if (!check.includes("REMOVED")) throw new AdbError("The marker file is still present after removing it.");

      this.#status.set("adb", "removed, rebooting", "warning");
      rebootRequested = true;
      // The goggles drop the connection while rebooting, so no answer is expected.
      await client.shell("reboot").catch(() => {});
      this.#log.success("Marker file removed and reboot requested. The goggles start in normal USB mode.");
    } catch (error) {
      if (error instanceof AdbError && /handshake/.test(error.message)) {
        this.#log.error("The goggles did not answer ADB. Try again. If it keeps failing, unplug the USB cable, plug it back in, and press Return to stock mode without pressing Connect first.");
      }
      throw error;
    } finally {
      // The one-shot disconnect listener is left in place on purpose: it still
      // has to report the reboot once the goggles drop off the bus.
      await link.close().catch(() => {});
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
    this.#buttons.inspect.disabled = !attached;
    this.#buttons.enable.disabled = !attached || !this.#canEnable;
    this.#buttons.verifyAdb.disabled = !idle || !usb;
    this.#buttons.stock.disabled = !idle || !usb;
  }
}

function describeError(error) {
  if (error instanceof UnsupportedFirmwareError) return `Cannot enable root ADB: ${error.message}`;
  if (error instanceof UsbLinkError) return `USB error: ${error.message}`;
  if (error instanceof AdbError) return `ADB error: ${error.message}`;
  return error?.message ?? String(error);
}

document.addEventListener("DOMContentLoaded", () => {
  const byId = (id) => document.getElementById(id);

  new ViewRouter({
    links: document.querySelectorAll("[data-view-link]"),
    views: document.querySelectorAll("[data-view]"),
  });

  new App({
    log: byId("log"),
    status: document.querySelector("[data-status]"),
    unsupportedWarning: byId("unsupportedWarning"),
    buttons: {
      connect: byId("btn-connect"),
      inspect: byId("btn-inspect"),
      enable: byId("btn-enable"),
      verifyAdb: byId("btn-verify-adb"),
      stock: byId("btn-stock"),
    },
  });

  new N3App({
    log: byId("n3-log"),
    status: document.querySelector("[data-n3-status]"),
    unsupportedWarning: byId("n3UnsupportedWarning"),
    buttons: {
      connect: byId("n3-connect"),
      probe: byId("n3-probe"),
      enable: byId("n3-enable"),
      verify: byId("n3-verify"),
      stock: byId("n3-stock"),
    },
  });
});
