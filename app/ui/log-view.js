const LEVEL_CLASS = { info: "", success: "log-success", warning: "log-warning", error: "log-error" };

export function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(" ");
}

/** Scrollable, timestamped event log. */
export class LogView {
  #element;

  constructor(element) {
    this.#element = element;
  }

  info(message) {
    this.#append("info", message);
  }

  success(message) {
    this.#append("success", message);
  }

  warning(message) {
    this.#append("warning", message);
  }

  error(message) {
    this.#append("error", message);
  }

  frame(direction, bytes) {
    const arrow = direction === "sent" ? ">" : "<";
    this.#append("frame", `${arrow} ${toHex(bytes)}`, "log-frame");
  }

  #append(level, message, customClass = LEVEL_CLASS[level]) {
    const time = new Date().toLocaleTimeString("en-GB");
    const line = document.createElement("div");
    line.className = customClass ?? "";
    line.textContent = `[${time}] ${message}`;
    this.#element.appendChild(line);
    this.#element.scrollTop = this.#element.scrollHeight;
    if (level === "success" || level === "error") this.#element.closest("details")?.setAttribute("open", "");
  }
}
