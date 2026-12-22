//! 발표할 때의 창과 모니터. 문서 창은 발표자 화면이 되고, 청중 화면은 새 창으로 띄운다.
//! 모니터가 하나면 문서 창이 청중 화면이 된다.

use std::collections::HashMap;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Monitor, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// 청중 화면 창 이름은 발표하는 문서 창 이름 앞에 이것을 붙인 것이다.
const AUDIENCE: &str = "audience-";

#[derive(Debug, PartialEq, Serialize)]
pub struct Screen {
    name: String,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
    primary: bool,
    /// 이 창이 있는 모니터
    current: bool,
}

/// 발표 중인 문서 창마다, 화면을 띄운 모니터
#[derive(Default)]
pub struct Shows(Mutex<HashMap<String, Placed>>);

#[derive(Clone, Default, PartialEq)]
struct Placed {
    main: Option<Place>,
    audience: Option<Place>,
}

/// 이름이 같아도 자리나 해상도가 바뀌면 다시 맞춘다.
#[derive(Clone, PartialEq)]
struct Place {
    name: String,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

impl Place {
    fn of(monitor: &Monitor) -> Self {
        let (position, size) = (monitor.position(), monitor.size());
        Self { name: name_of(monitor), x: position.x, y: position.y, width: size.width, height: size.height }
    }
}

fn name_of(monitor: &Monitor) -> String {
    monitor.name().cloned().unwrap_or_default()
}

fn audience_label(main: &str) -> String {
    format!("{AUDIENCE}{main}")
}

/// 발표에 쓰이는 창이면, 그 발표를 이끄는 문서 창 이름
pub fn main_label<'a>(app: &AppHandle, label: &'a str) -> Option<&'a str> {
    let main = label.strip_prefix(AUDIENCE).unwrap_or(label);
    app.state::<Shows>().0.lock().unwrap().contains_key(main).then_some(main)
}

pub fn is_audience(label: &str) -> bool {
    label.starts_with(AUDIENCE)
}

/// 문서 창이 닫히면 청중 화면도 닫는다.
pub fn forget(app: &AppHandle, label: &str) {
    if app.state::<Shows>().0.lock().unwrap().remove(label).is_some() {
        close_audience(app, label);
    }
}

fn close_audience(app: &AppHandle, main: &str) {
    if let Some(audience) = app.get_webview_window(&audience_label(main)) {
        let _ = audience.destroy();
    }
}

#[tauri::command]
pub fn screens(window: WebviewWindow) -> tauri::Result<Vec<Screen>> {
    let primary = window.primary_monitor()?.map(|m| Place::of(&m));
    let current = window.current_monitor()?.map(|m| Place::of(&m));
    let screens = window.available_monitors()?;
    Ok(screens
        .iter()
        .map(|monitor| {
            let place = Some(Place::of(monitor));
            Screen {
                name: name_of(monitor),
                x: monitor.position().x,
                y: monitor.position().y,
                width: monitor.size().width,
                height: monitor.size().height,
                scale: monitor.scale_factor(),
                primary: place == primary,
                current: place == current,
            }
        })
        .collect())
}

/// 이미 전체 화면인 창을 옮기면 원래 창 크기를 잊으므로, 먼저 원래대로 돌린다.
fn fill(window: &WebviewWindow, monitor: &Monitor) -> tauri::Result<()> {
    if window.is_fullscreen()? {
        window.set_fullscreen(false)?;
    }
    window.set_fullscreen_on_monitor(monitor.position().cast())
}

/// 문서 창과 청중 화면을 고른 모니터에 전체 화면으로 띄운다. 발표 중에 다시 부르면 자리를 바꾼다.
/// `audience` 가 없으면 청중 화면을 감춘다. 다시 띄울 때 문서를 새로 읽지 않으려고 닫지는 않는다.
#[tauri::command(async)]
pub fn place_show(app: AppHandle, window: WebviewWindow, main: String, audience: Option<String>) -> Result<(), String> {
    place(&app, &window, &main, audience.as_deref()).map_err(|e| e.to_string())
}

fn place(app: &AppHandle, window: &WebviewWindow, main: &str, audience: Option<&str>) -> tauri::Result<()> {
    let monitors = window.available_monitors()?;
    let find = |name: &str| monitors.iter().find(|m| name_of(m) == name);
    let main = find(main);
    let audience = audience.and_then(find);
    let next = Placed { main: main.map(Place::of), audience: audience.map(Place::of) };
    let label = window.label();
    let before = app.state::<Shows>().0.lock().unwrap().insert(label.to_owned(), next.clone()).unwrap_or_default();

    let shown = app.get_webview_window(&audience_label(label));
    match (audience, shown) {
        (Some(monitor), Some(shown)) => {
            if before.audience != next.audience {
                fill(&shown, monitor)?;
                shown.show()?;
            }
        }
        (Some(monitor), None) => {
            let made = WebviewWindowBuilder::new(app, audience_label(label), WebviewUrl::App("audience.html".into()))
                .title("N-office 청중 화면")
                .decorations(false)
                .skip_taskbar(true)
                .focused(false)
                .visible(false)
                .build()?;
            fill(&made, monitor)?;
            made.show()?;
        }
        (None, Some(shown)) => shown.hide()?,
        (None, None) => {}
    }
    if let Some(monitor) = main.filter(|_| before.main != next.main) {
        fill(window, monitor)?;
    }
    window.set_focus()
}

/// 문서 창을 원래 크기와 자리로 돌리고 청중 화면을 닫는다.
#[tauri::command(async)]
pub fn end_show(app: AppHandle, window: WebviewWindow) -> tauri::Result<()> {
    forget(&app, window.label());
    window.set_fullscreen(false)?;
    window.set_focus()
}

/// 발표를 끝내고 닫겠다고 답했을 때 쓴다.
#[tauri::command]
pub fn close_window(window: WebviewWindow) -> tauri::Result<()> {
    window.destroy()
}

/// 발표 중이면 창을 닫지 않고 발표를 이끄는 창에 물어보게 한다. 닫아도 되면 false.
pub fn hold_close(app: &AppHandle, label: &str) -> bool {
    let Some(main) = main_label(app, label) else { return false };
    let _ = app.emit_to(main, "close-asked", ());
    true
}
