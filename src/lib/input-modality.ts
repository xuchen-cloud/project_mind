/** One listener set per document, shared by the main and recording WebViews. */
const installed = new WeakSet<Document>();
const navigationKeys = new Set(["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Escape", "Enter", " "]);

export function installInputModality(doc: Document = document): void {
  // The DOM marker also survives module replacement during development.
  if (installed.has(doc) || doc.documentElement.hasAttribute("data-input-modality")) return;
  installed.add(doc);
  const set = (mode: "pointer" | "keyboard") => { doc.documentElement.dataset.inputModality = mode; };
  set("pointer");
  doc.addEventListener("pointerdown", () => set("pointer"), true);
  doc.addEventListener("keydown", event => {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    const editing = target instanceof Element && !!target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
    if (event.key === "Tab" || (!editing && navigationKeys.has(event.key))) set("keyboard");
  }, true);
}
