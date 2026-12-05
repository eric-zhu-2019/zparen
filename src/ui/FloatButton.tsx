import { toggleRightWindow, useSettings } from "../settings";
import { useStore } from "../store";
import { Icon } from "./Icon";

/**
 * The right panel's button that moves it to a window of its own, or back into
 * the main window. While the main window fills the screen, there is no room
 * for that window, and the button is not shown.
 */
export function FloatButton() {
  const own = useSettings((s) => s.rightWindow);
  const room = useStore((s) => s.panelRoom);
  if (!room) return null;
  const label = own ? "Move the panel back into the main window" : "Move the panel to its own window";
  return (
    <button className="icon-btn" title={label} aria-label={label} onClick={toggleRightWindow}>
      <Icon name={own ? "dock" : "float"} size={13} />
    </button>
  );
}
