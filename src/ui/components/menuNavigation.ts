/** Move among enabled commands in a single menu level. */
export function focusMenuCommand(items: HTMLButtonElement[], key: string) {
  if (!items.length) return;
  const current = items.findIndex(item => item === document.activeElement);
  const index = key === "Home" ? 0 : key === "End" ? items.length - 1
    : key === "ArrowDown" ? (current + 1) % items.length
    : current <= 0 ? items.length - 1 : current - 1;
  items[index].focus();
}
