//! 홈 화면과 문서 창. 홈은 하나뿐이고, 문서와 묶음은 언제나 따로 창을 연다.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::bounds::LastBounds;
use crate::images::{self, Benches};
use crate::Documents;

/// 문서를 다루는 창의 이름 앞에 붙는다. 청중 화면과 도움말 같은 창은 다른 이름을 쓴다.
const WORK: &str = "doc-";
/// 화면 쪽도 이 이름을 보고 홈인지 안다.
const HOME: &str = "doc-home";

pub fn is_document(label: &str) -> bool {
    label.starts_with(WORK)
}

/// 새 창이 뜨고 나서 할 일
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Task {
    /// 이어서 볼 묶음의 번호. 없으면 배정한 문서를 연다.
    bundle: Option<u64>,
    /// 열고 나서 발표를 시작한다.
    present: bool,
}

#[derive(Default)]
pub struct Tasks {
    waiting: Mutex<HashMap<String, Task>>,
    /// 창마다 보여 주는 묶음
    bundles: Mutex<HashMap<String, u64>>,
}

impl Tasks {
    fn give(&self, label: &str, task: Task) {
        self.waiting.lock().unwrap().insert(label.to_owned(), task);
        if let Some(id) = task.bundle {
            self.bundles.lock().unwrap().insert(label.to_owned(), id);
        }
    }

    fn window_of(&self, bundle: u64) -> Option<String> {
        self.bundles.lock().unwrap().iter().find(|(_, id)| **id == bundle).map(|(label, _)| label.clone())
    }

    pub fn forget(&self, label: &str) {
        self.waiting.lock().unwrap().remove(label);
        self.bundles.lock().unwrap().remove(label);
    }
}

fn front(window: &WebviewWindow) -> tauri::Result<()> {
    window.unminimize()?;
    window.set_focus()
}

fn open(app: &AppHandle, label: &str) -> tauri::Result<()> {
    let first = !app.webview_windows().keys().any(|label| is_document(label));
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::default())
        .title("N-Vkit")
        .inner_size(1100.0, 800.0)
        .min_inner_size(480.0, 360.0)
        // 자리와 크기를 맞춘 뒤에 보여야 창이 튀지 않는다.
        .visible(false)
        .build()?;
    if let Err(error) = app.state::<LastBounds>().restore(&window, first) {
        eprintln!("창 자리를 되살리지 못함: {error}");
    }
    window.show()?;
    window.set_focus()
}

/// 홈을 앞으로 가져오거나, 닫았으면 새로 연다.
pub fn home(app: &AppHandle) -> tauri::Result<()> {
    match app.get_webview_window(HOME) {
        Some(window) => front(&window),
        None => open(app, HOME),
    }
}

/// 문서나 묶음을 볼 창. 할 일을 먼저 정해야 화면이 뜨자마자 그 일을 한다.
fn viewer(app: &AppHandle, path: Option<PathBuf>, task: Task) {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let label = format!("{WORK}{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let (documents, tasks) = (app.state::<Documents>(), app.state::<Tasks>());
    if let Some(path) = path {
        documents.assign(&label, path);
    }
    tasks.give(&label, task);
    if let Err(error) = open(app, &label) {
        eprintln!("창을 열지 못함: {error}");
        documents.forget(&label);
        tasks.forget(&label);
    }
}

/// 이미 열린 문서는 그 창을 앞으로 가져오고, 아니면 새 창에 연다.
/// 문서를 열지 못해 비어 있는 `from` 창이면 그 창에 연다. 홈은 언제나 그대로 둔다. `present` 는 첫 문서만 발표한다.
pub fn open_paths(app: &AppHandle, paths: Vec<PathBuf>, from: Option<&str>, present: bool) {
    let documents = app.state::<Documents>();
    let benches = app.state::<Benches>();
    let tasks = app.state::<Tasks>();
    for (i, path) in images::one_per_folder(paths).into_iter().enumerate() {
        let path = std::path::absolute(&path).unwrap_or(path);
        let task = Task { bundle: None, present: present && i == 0 };
        if let Some(window) = documents.window_showing(&path).and_then(|label| app.get_webview_window(&label)) {
            let _ = front(&window);
            if task.present {
                tasks.give(window.label(), task);
                let _ = app.emit_to(window.label(), "task", ());
            }
            continue;
        }
        match from.filter(|label| *label != HOME && documents.of(label).is_none() && !benches.is_open(label)) {
            Some(label) => {
                documents.assign(label, path);
                tasks.give(label, task);
                let _ = app.emit_to(label, "document", ());
            }
            None => viewer(app, Some(path), task),
        }
    }
}

#[tauri::command(async)]
pub fn show_home(app: AppHandle) -> tauri::Result<()> {
    home(&app)
}

/// 저장한 묶음을 이어서 볼 창을 연다. 이미 보고 있으면 그 창을 앞으로 가져온다. `changed` 는 방금 고친 묶음이다.
#[tauri::command(async)]
pub fn view_bundle(app: AppHandle, tasks: State<Tasks>, id: u64, present: bool, changed: bool) -> tauri::Result<()> {
    let task = Task { bundle: Some(id), present };
    match tasks.window_of(id).filter(|_| !changed).and_then(|label| app.get_webview_window(&label)) {
        Some(window) => {
            front(&window)?;
            if present {
                tasks.give(window.label(), task);
                app.emit_to(window.label(), "task", ())?;
            }
        }
        None => viewer(&app, None, task),
    }
    Ok(())
}

/// 이 창이 뜨고 나서 할 일. 한 번만 준다.
#[tauri::command]
pub fn take_task(window: WebviewWindow, tasks: State<Tasks>) -> Option<Task> {
    tasks.waiting.lock().unwrap().remove(window.label())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_task_is_given_once_and_the_bundle_is_remembered_until_the_window_closes() {
        let tasks = Tasks::default();
        tasks.give("doc-1", Task { bundle: Some(7), present: false });
        assert!(tasks.waiting.lock().unwrap().remove("doc-1").is_some());
        assert_eq!(tasks.window_of(7).as_deref(), Some("doc-1"));
        tasks.give("doc-1", Task { bundle: None, present: true });
        assert_eq!(tasks.window_of(7).as_deref(), Some("doc-1"));
        tasks.forget("doc-1");
        assert_eq!(tasks.window_of(7), None);
        assert!(tasks.waiting.lock().unwrap().is_empty());
    }

    #[test]
    fn home_is_a_document_window_but_panels_are_not() {
        assert!(is_document(HOME));
        assert!(!is_document("panel-help"));
    }
}
