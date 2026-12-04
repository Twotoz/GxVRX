const NEUTRAL = "—";

/** The four status tiles shown above the actions. */
export class StatusPanel {
  #tiles;

  constructor(root, names) {
    this.#tiles = {};
    for (const name of names) {
      this.#tiles[name] = root.querySelector(`[data-tile="${name}"]`);
    }
  }

  set(name, text, tone = "") {
    const tile = this.#tiles[name];
    tile.querySelector("[data-value]").textContent = text;
    tile.dataset.tone = tone;
  }

  reset(...names) {
    for (const name of names) this.set(name, NEUTRAL);
  }
}
