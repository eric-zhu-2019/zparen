/**
 * The element an event came from, or null. An element in the right panel's own
 * window is not an instance of this window's Element, so `instanceof` misses it.
 */
export function elementOf(target: EventTarget | null): Element | null {
  return target && typeof (target as Element).closest === "function" ? (target as Element) : null;
}

/**
 * Copies TEXT with the clipboard of the window that holds ELEMENT. WebKit lets
 * only the clicked window write the clipboard, and the right panel can have its
 * own window.
 */
export async function copyFrom(element: Element, text: string): Promise<void> {
  await (element.ownerDocument.defaultView?.navigator ?? navigator).clipboard.writeText(text);
}
