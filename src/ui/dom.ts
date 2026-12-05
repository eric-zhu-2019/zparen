/**
 * The element an event came from, or null. An element in the right panel's own
 * window is not an instance of this window's Element, so `instanceof` misses it.
 */
export function elementOf(target: EventTarget | null): Element | null {
  return target && typeof (target as Element).closest === "function" ? (target as Element) : null;
}
