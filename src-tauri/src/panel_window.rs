//! The right panel in a window of its own. The page opens it with
//! `window.open` and renders the panel into it, so the panel keeps the page's
//! state. The window sticks to the main window's right edge and goes with it,
//! until it is dragged away. Dropped near that edge again, it sticks again.

use std::sync::Mutex;
use std::time::Duration;

use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Runtime, Url, WebviewUrl, Window, WindowEvent};

use crate::window_state::Frame;

/// How the panel window's label starts. Each window gets a new one, so a
/// window still closing never stands in for the next.
const LABEL: &str = "panel";
/// The space between the main window and the panel stuck to it, as macOS
/// leaves between tiled windows, so each shows its own border, corners and shadow.
const GAP: f64 = 8.0;
/// A panel dropped with its left edge this close to where it sticks, sticks.
const SNAP: f64 = 32.0;
/// How long a moved panel must rest before it sticks, so a drag that passes the edge does not stop there.
const SETTLE: Duration = Duration::from_millis(250);
/// The panel's width when the page asks for none.
const WIDTH: f64 = 380.0;

/// Whether the panel window sticks to the main window, and where it was when it did not.
pub struct Dock(Mutex<DockState>);

struct DockState {
    attached: bool,
    /// The main window's frame when the panel was last put beside it.
    main: Option<Frame>,
    /// Counts the moves of the panel, so only the last one settles.
    moves: u64,
    /// Where the panel was last left on its own, to open there again.
    alone: Option<Frame>,
    /// The panel window's label, and how many have opened.
    label: Option<String>,
    opened: u64,
    /// Whether there is room for the panel stuck beside the main window, as the page was last told.
    room: bool,
}

impl Default for Dock {
    fn default() -> Self {
        Dock(Mutex::new(DockState { attached: true, main: None, moves: 0, alone: None, label: None, opened: 0, room: true }))
    }
}

/// The frame of a panel WIDTH wide stuck to MAIN's right edge, `GAP` away: top to top, and as tall.
pub fn beside(main: Frame, width: f64) -> Frame {
    Frame { x: main.x + main.width + GAP, y: main.y, width, height: main.height }
}

/// Whether PANEL is where `beside` puts it.
pub fn stuck(main: Frame, panel: Frame) -> bool {
    (panel.x - (main.x + main.width + GAP)).abs() < 1.5 && (panel.y - main.y).abs() < 1.5
}

/// Whether PANEL is close enough to MAIN's right edge to stick: its left edge
/// within `SNAP` points of where it sticks, and the two side by side.
pub fn near(main: Frame, panel: Frame) -> bool {
    (panel.x - (main.x + main.width + GAP)).abs() <= SNAP && panel.y < main.y + main.height && panel.y + panel.height > main.y
}

/// A window's outer frame, title bar included, in points.
fn outer<R: Runtime>(window: &Window<R>) -> Option<Frame> {
    let scale = window.scale_factor().ok()?;
    let at = window.outer_position().ok()?.to_logical::<f64>(scale);
    let size = window.outer_size().ok()?.to_logical::<f64>(scale);
    Some(Frame { x: at.x, y: at.y, width: size.width, height: size.height })
}

/// The height of a window's title bar, in points.
fn chrome<R: Runtime>(window: &Window<R>) -> f64 {
    let (Ok(scale), Ok(o), Ok(i)) = (window.scale_factor(), window.outer_size(), window.inner_size()) else { return 0.0 };
    (o.to_logical::<f64>(scale).height - i.to_logical::<f64>(scale).height).max(0.0)
}

/// Puts PANEL beside MAIN, as tall as it. Returns MAIN's frame.
fn place<R: Runtime>(main: &Window<R>, panel: &Window<R>) -> Option<Frame> {
    let (m, p) = (outer(main)?, outer(panel)?);
    let f = beside(m, p.width);
    let _ = panel.set_position(LogicalPosition::new(f.x, f.y));
    let _ = panel.set_size(LogicalSize::new(f.width, f.height - chrome(panel)));
    Some(m)
}

/// Makes PANEL a child of MAIN, which macOS moves with it, or a window of its own again.
#[cfg(target_os = "macos")]
fn set_child<R: Runtime>(main: &Window<R>, panel: &Window<R>, child: bool) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    let (Ok(m), Ok(p)) = (main.ns_window(), panel.ns_window()) else { return };
    let (m, p) = (m as *mut AnyObject, p as *mut AnyObject);
    // SAFETY: both are live NSWindows, and window events run on the main thread.
    unsafe {
        if child {
            // NSWindowAbove.
            let _: () = msg_send![m, addChildWindow: p, ordered: 1isize];
        } else {
            let _: () = msg_send![m, removeChildWindow: p];
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn set_child<R: Runtime>(_main: &Window<R>, _panel: &Window<R>, _child: bool) {}

/// The window of the webview window LABEL.
fn window_of<R: Runtime>(app: &AppHandle<R>, label: &str) -> Option<Window<R>> {
    app.get_webview_window(label).map(|w| w.as_ref().window())
}

/// The panel window, while one is open.
fn panel_of<R: Runtime>(app: &AppHandle<R>) -> Option<Window<R>> {
    let label = app.try_state::<Dock>()?.0.lock().unwrap().label.clone()?;
    window_of(app, &label)
}

fn fullscreen<R: Runtime>(window: &Window<R>) -> bool {
    window.is_fullscreen().unwrap_or(false)
}

/// Whether MAIN fills its screen, zoomed or full screen, so a panel stuck to it has no room.
fn fills_screen<R: Runtime>(main: &Window<R>) -> bool {
    fullscreen(main) || main.is_maximized().unwrap_or(false)
}

/// Tells the page, with a `panel-room` event, when room for the panel's own
/// window comes or goes: there is none while the main window fills the screen,
/// zoomed or full screen. Without it, the page shows the panel in the main window.
fn check_room<R: Runtime>(app: &AppHandle<R>, main: &Window<R>) {
    let Some(dock) = app.try_state::<Dock>() else { return };
    let room = !fills_screen(main);
    {
        let mut s = dock.0.lock().unwrap();
        if s.room == room {
            return;
        }
        s.room = room;
    }
    let _ = app.emit("panel-room", room);
}

/// Lets the page open the panel window from a key or a timer too, not only
/// from a click. `open` refuses every other window.
pub fn allow_window_open<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    #[cfg(target_os = "macos")]
    let _ = window.with_webview(|webview| {
        use objc2::msg_send;
        use objc2::runtime::AnyObject;
        let view = webview.inner() as *mut AnyObject;
        // SAFETY: `view` is the live WKWebView, and this runs on the main thread.
        unsafe {
            let config: *mut AnyObject = msg_send![view, configuration];
            let prefs: *mut AnyObject = msg_send![config, preferences];
            let _: () = msg_send![prefs, setJavaScriptCanOpenWindowsAutomatically: true];
        }
    });
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

/// Opens the panel window the page asked for with `window.open("about:blank")`.
/// It opens beside the main window, or where it was last left on its own.
/// Every other window the page asks for is refused.
pub fn open<R: Runtime>(app: &AppHandle<R>, url: Url, features: NewWindowFeatures) -> NewWindowResponse<R> {
    if url.as_str() != "about:blank" {
        return NewWindowResponse::Deny;
    }
    // A window still closing, when the page closed one and opened the next at once.
    if let Some(old) = panel_of(app) {
        let _ = old.destroy();
    }
    let Some(main) = window_of(app, "main") else { return NewWindowResponse::Deny };
    if fills_screen(&main) {
        return NewWindowResponse::Deny;
    }
    let width = features.size().map(|s| s.width).unwrap_or(WIDTH);
    let dock = app.state::<Dock>();
    let label = {
        let mut s = dock.0.lock().unwrap();
        s.opened += 1;
        format!("{LABEL}-{}", s.opened)
    };
    let builder = tauri::WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .window_features(features)
        .title("ZParen")
        .min_inner_size(280.0, 200.0)
        .inner_size(width, 600.0)
        .visible(false)
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
        });
    let Ok(window) = builder.build() else { return NewWindowResponse::Deny };
    let panel = window.as_ref().window();
    let (attached, alone) = {
        let mut s = dock.0.lock().unwrap();
        s.label = Some(label);
        (s.attached || s.alone.is_none() || fullscreen(&main), s.alone)
    };
    match alone {
        Some(f) if !attached => {
            let _ = panel.set_position(LogicalPosition::new(f.x, f.y));
            let _ = panel.set_size(LogicalSize::new(f.width, f.height - chrome(&panel)));
        }
        _ => {
            let m = place(&main, &panel);
            set_child(&main, &panel, true);
            let mut s = dock.0.lock().unwrap();
            s.attached = true;
            s.main = m;
        }
    }
    let _ = panel.show();
    NewWindowResponse::Create { window }
}

/// Keeps the panel window beside the main window while it sticks, lets it go
/// when it is dragged away, and sticks it again when it is dropped near the edge.
pub fn track<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    let app = window.app_handle();
    if window.label() == "main" && matches!(event, WindowEvent::Resized(_)) {
        check_room(app, window);
    }
    let (Some(main), Some(panel), Some(dock)) = (window_of(app, "main"), panel_of(app), app.try_state::<Dock>()) else { return };
    let attached = dock.0.lock().unwrap().attached;
    let label = if window.label() == panel.label() { LABEL } else { window.label() };
    match (label, event) {
        ("main", WindowEvent::Moved(_) | WindowEvent::Resized(_)) if attached && !fills_screen(&main) => {
            let m = place(&main, &panel);
            dock.0.lock().unwrap().main = m;
        }
        (LABEL, WindowEvent::Moved(_)) => {
            let (Some(m), Some(p)) = (outer(&main), outer(&panel)) else { return };
            if attached {
                if stuck(m, p) {
                    dock.0.lock().unwrap().main = Some(m);
                    return;
                }
                // The main window changed, and moved its child with it: a resize from its left edge.
                if dock.0.lock().unwrap().main != Some(m) {
                    let m = place(&main, &panel);
                    dock.0.lock().unwrap().main = m;
                    return;
                }
                // The main window did not change, so the panel was dragged away.
                set_child(&main, &panel, false);
            }
            let n = {
                let mut s = dock.0.lock().unwrap();
                s.attached = false;
                s.alone = Some(p);
                s.moves += 1;
                s.moves
            };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(SETTLE).await;
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || settle(&handle, n));
            });
        }
        (LABEL, WindowEvent::Resized(_)) if !attached => {
            if let Some(p) = outer(&panel) {
                dock.0.lock().unwrap().alone = Some(p);
            }
        }
        _ => {}
    }
}

/// After move N of the panel, if no other move came, sticks it when it is near the main window's edge.
fn settle<R: Runtime>(app: &AppHandle<R>, n: u64) {
    let (Some(main), Some(panel), Some(dock)) = (window_of(app, "main"), panel_of(app), app.try_state::<Dock>()) else { return };
    let (Some(m), Some(p)) = (outer(&main), outer(&panel)) else { return };
    {
        let s = dock.0.lock().unwrap();
        if s.moves != n || s.attached || !near(m, p) || fills_screen(&main) {
            return;
        }
    }
    let m = place(&main, &panel);
    set_child(&main, &panel, true);
    let mut s = dock.0.lock().unwrap();
    s.attached = true;
    s.main = m;
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAIN: Frame = Frame { x: 100.0, y: 50.0, width: 1200.0, height: 800.0 };

    #[test]
    fn the_panel_sticks_to_the_right_edge_top_to_top() {
        let f = beside(MAIN, 380.0);
        assert_eq!(f, Frame { x: 1308.0, y: 50.0, width: 380.0, height: 800.0 }, "with a gap, as between tiled windows");
        assert!(stuck(MAIN, f));
        assert!(!stuck(MAIN, Frame { x: 1300.0, ..f }), "against the edge");
        assert!(!stuck(MAIN, Frame { x: 1318.0, ..f }), "moved away");
        assert!(!stuck(MAIN, Frame { y: 90.0, ..f }), "moved down");
    }

    #[test]
    fn a_panel_dropped_near_the_edge_sticks() {
        let f = beside(MAIN, 380.0);
        assert!(near(MAIN, Frame { x: 1320.0, y: 200.0, ..f }), "a little right of the edge, lower down");
        assert!(near(MAIN, Frame { x: 1280.0, ..f }), "a little over the main window");
        assert!(near(MAIN, Frame { x: 1300.0, ..f }), "against the edge");
        assert!(!near(MAIN, Frame { x: 1400.0, ..f }), "too far right");
        assert!(!near(MAIN, Frame { x: 1300.0, y: 900.0, ..f }), "below the main window");
        assert!(!near(MAIN, Frame { x: 400.0, ..f }), "over the middle of it");
    }
}
