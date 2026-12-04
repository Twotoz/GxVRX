/**
 * Switches between the sidebar views. The active view is stored in the URL
 * hash (#goggles2, #goggles3) so links are shareable and the back button works.
 * The stylesheet shows the same views from the hash alone, so the tabs keep
 * working when scripts do not run.
 */
export class ViewRouter {
  #links;
  #views;

  constructor({ links, views }) {
    this.#links = [...links];
    this.#views = [...views];

    // Handle clicks here so the page does not jump to the anchor.
    for (const link of this.#links) {
      link.addEventListener("click", (event) => {
        event.preventDefault();
        window.history.pushState(null, "", link.hash);
        this.#apply();
      });
    }
    window.addEventListener("popstate", () => this.#apply());
    this.#apply();
  }

  #apply() {
    const requested = window.location.hash.slice(1);
    const name = this.#views.some((view) => view.dataset.view === requested)
      ? requested
      : this.#views[0].dataset.view;

    for (const view of this.#views) view.hidden = view.dataset.view !== name;
    for (const link of this.#links) {
      if (link.dataset.viewLink === name) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
  }
}
