//! 도움말, 설정, 정보처럼 문서와 따로 뜨는 창. 종류마다 하나만 연다.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const PANEL: &str = "panel-";

/// 화면 쪽은 창 이름을 보고 무엇을 그릴지 정한다.
#[tauri::command(async)]
pub fn open_panel(app: AppHandle, window: WebviewWindow, kind: &str) -> Result<(), String> {
    let (title, width, height) = match kind {
        "help" => ("도움말", 760.0, 720.0),
        "settings" => ("설정", 520.0, 700.0),
        "about" => ("정보", 520.0, 640.0),
        _ => return Err("모르는 창".into()),
    };
    open(&app, &window, &format!("{PANEL}{kind}"), &format!("N-Vkit {title}"), width, height).map_err(|e| e.to_string())
}

fn open(app: &AppHandle, from: &WebviewWindow, label: &str, title: &str, width: f64, height: f64) -> tauri::Result<()> {
    if let Some(shown) = app.get_webview_window(label) {
        shown.unminimize()?;
        return shown.set_focus();
    }
    let made = WebviewWindowBuilder::new(app, label, WebviewUrl::App("panel.html".into()))
        .title(title)
        .inner_size(width, height)
        .min_inner_size(360.0, 300.0)
        .maximizable(false)
        .visible(false)
        .build()?;
    if let Err(error) = place(&made, from) {
        eprintln!("창 자리를 맞추지 못함: {error}");
    }
    made.show()?;
    made.set_focus()
}

/// 부른 창이 있는 모니터의 한가운데에, 화면보다 크지 않게 둔다.
fn place(made: &WebviewWindow, from: &WebviewWindow) -> tauri::Result<()> {
    let Some(monitor) = from.current_monitor()? else { return made.center() };
    let area = monitor.work_area();
    // 배율이 다른 모니터로 옮기면 크기가 바뀌므로 먼저 옮긴다.
    made.set_position(area.position)?;
    let (outer, inner) = (made.outer_size()?, made.inner_size()?);
    let frame = outer.height - inner.height;
    if outer.height > area.size.height {
        made.set_size(tauri::PhysicalSize::new(inner.width, area.size.height - frame))?;
    }
    let outer = made.outer_size()?;
    let middle = |start: i32, whole: u32, part: u32| start + (whole.saturating_sub(part) / 2) as i32;
    made.set_position(tauri::PhysicalPosition::new(
        middle(area.position.x, area.size.width, outer.width),
        middle(area.position.y, area.size.height, outer.height),
    ))
}

/// 문서 창이 모두 닫히면 따로 뜬 창도 닫아 프로그램을 끝낸다.
pub fn close_alone(app: &AppHandle, closed: &str) {
    let windows = app.webview_windows();
    if windows.keys().any(|label| label != closed && crate::windows::is_document(label)) {
        return;
    }
    for (label, window) in windows {
        if label != closed && label.starts_with(PANEL) {
            let _ = window.destroy();
        }
    }
}
