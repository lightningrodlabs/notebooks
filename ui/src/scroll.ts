/** The nearest container around `el` that the user can scroll, also outside its shadow roots. */
export function scrollPane(el: Element): HTMLElement | null {
  let e: Element | null = el;
  while (e) {
    if (e instanceof HTMLElement && /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight) return e;
    const root = e.getRootNode();
    e = e.assignedSlot ?? e.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return null;
}
