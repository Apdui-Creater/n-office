//! 홈 화면과 문서 창. 홈은 하나뿐이고, 문서와 묶음은 언제나 따로 창을 연다.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::bounds::LastBounds;
use crate::bundles::Bundles;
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
    /// 창마다 보여 주는 묶음과, 그 묶음을 저장한 때. 고쳐서 다시 저장한 묶음은 다른 것으로 친다.
    bundles: Mutex<HashMap<String, (u64, Option<u64>)>>,
    /// 창을 찾고 정하는 동안 잡는다. 두 번 눌러도 창이 둘 열리지 않게 한다. 창을 만지는 동안에는 잡지 않는다.
    choosing: Mutex<()>,
}

/// 문서나 묶음을 보일 창
enum Choice {
    /// 이미 보여 주고 있다.
    Showing(String),
    /// 비어 있던 창에 맡겼다.
    Reused(String),
    /// 이제 만들어야 한다.
    New(String),
}

impl Tasks {
    fn give(&self, label: &str, task: Task) {
        self.waiting.lock().unwrap().insert(label.to_owned(), task);
    }

    /// 저장한 그대로의 묶음을 보여 주는 창. 없으면 새 창에 맡긴다.
    fn choose_bundle(&self, id: u64, saved: Option<u64>, present: bool) -> Choice {
        let _choosing = self.choosing.lock().unwrap();
        let task = Task { bundle: Some(id), present };
        let mut bundles = self.bundles.lock().unwrap();
        if let Some((label, _)) = bundles.iter().find(|(_, shown)| **shown == (id, saved)) {
            if present {
                self.give(label, task);
            }
            return Choice::Showing(label.clone());
        }
        let label = next_label();
        bundles.insert(label.clone(), (id, saved));
        self.give(&label, task);
        Choice::New(label)
    }

    /// 문서를 보여 주는 창. 없으면 `empty` 창이나 새 창에 맡긴다.
    fn choose_document(&self, documents: &Documents, path: PathBuf, empty: impl FnOnce() -> Option<String>, present: bool) -> Choice {
        let _choosing = self.choosing.lock().unwrap();
        let task = Task { bundle: None, present };
        if let Some(label) = documents.window_showing(&path) {
            if present {
                self.give(&label, task);
            }
            return Choice::Showing(label);
        }
        let choice = empty().map_or_else(|| Choice::New(next_label()), Choice::Reused);
        let (Choice::Reused(label) | Choice::New(label) | Choice::Showing(label)) = &choice;
        documents.assign(label, path);
        self.give(label, task);
        choice
    }

    pub fn forget(&self, label: &str) {
        self.waiting.lock().unwrap().remove(label);
        self.bundles.lock().unwrap().remove(label);
    }
}

fn next_label() -> String {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    format!("{WORK}{}", NEXT.fetch_add(1, Ordering::Relaxed))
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

/// 정한 창을 보여 준다. 할 일은 이미 맡겨 두어, 화면이 뜨자마자 그 일을 한다.
fn show(app: &AppHandle, choice: Choice, present: bool) {
    let (label, event) = match choice {
        Choice::New(label) => {
            if let Err(error) = open(app, &label) {
                eprintln!("창을 열지 못함: {error}");
                app.state::<Documents>().forget(&label);
                app.state::<Tasks>().forget(&label);
            }
            return;
        }
        Choice::Showing(label) => (label, present.then_some("task")),
        Choice::Reused(label) => (label, Some("document")),
    };
    // 아직 만드는 중이면 창이 없다. 다 뜨면 맡긴 일을 스스로 가져간다.
    let Some(window) = app.get_webview_window(&label) else { return };
    let _ = front(&window);
    if let Some(event) = event {
        let _ = app.emit_to(window.label(), event, ());
    }
}

/// 이미 열린 문서는 그 창을 앞으로 가져오고, 아니면 새 창에 연다.
/// 문서를 열지 못해 비어 있는 `from` 창이면 그 창에 연다. 홈은 언제나 그대로 둔다. `present` 는 첫 문서만 발표한다.
pub fn open_paths(app: &AppHandle, paths: Vec<PathBuf>, from: Option<&str>, present: bool) {
    let (documents, benches, tasks) = (app.state::<Documents>(), app.state::<Benches>(), app.state::<Tasks>());
    for (i, path) in images::one_per_folder(paths).into_iter().enumerate() {
        let path = std::path::absolute(&path).unwrap_or(path);
        let present = present && i == 0;
        let empty = || from.filter(|label| *label != HOME && documents.of(label).is_none() && !benches.is_open(label)).map(str::to_owned);
        show(app, tasks.choose_document(&documents, path, empty, present), present);
    }
}

#[tauri::command(async)]
pub fn show_home(app: AppHandle) -> tauri::Result<()> {
    home(&app)
}

/// 저장한 묶음을 이어서 볼 창을 연다. 저장한 그대로 보고 있으면 그 창을 앞으로 가져온다.
#[tauri::command(async)]
pub fn view_bundle(app: AppHandle, tasks: State<Tasks>, bundles: State<Bundles>, id: u64, present: bool) {
    show(&app, tasks.choose_bundle(id, bundles.saved_at(id), present), present);
}

/// 이 창이 뜨고 나서 할 일. 한 번만 준다.
#[tauri::command]
pub fn take_task(window: WebviewWindow, tasks: State<Tasks>) -> Option<Task> {
    tasks.waiting.lock().unwrap().remove(window.label())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn label(choice: &Choice) -> (&str, &str) {
        match choice {
            Choice::Showing(label) => ("showing", label),
            Choice::Reused(label) => ("reused", label),
            Choice::New(label) => ("new", label),
        }
    }

    #[test]
    fn a_bundle_gets_one_window_until_it_is_saved_again() {
        let tasks = Tasks::default();
        let first = tasks.choose_bundle(7, Some(1), false);
        let (kind, window) = label(&first);
        assert_eq!(kind, "new");
        // 창이 아직 뜨지 않았어도 둘째 창을 만들지 않는다.
        assert_eq!(label(&tasks.choose_bundle(7, Some(1), true)), ("showing", window));
        assert_eq!(tasks.waiting.lock().unwrap().remove(window), Some(Task { bundle: Some(7), present: true }));
        let edited = tasks.choose_bundle(7, Some(2), false);
        assert_eq!(label(&edited).0, "new");
        assert_eq!(label(&tasks.choose_bundle(7, Some(2), false)), ("showing", label(&edited).1));
        tasks.forget(label(&edited).1);
        assert_eq!(label(&tasks.choose_bundle(7, Some(2), false)).0, "new");
    }

    #[test]
    fn a_document_gets_one_window() {
        let (tasks, documents) = (Tasks::default(), Documents::default());
        let path = PathBuf::from("a.hwp");
        let first = tasks.choose_document(&documents, path.clone(), || None, false);
        assert_eq!(label(&first).0, "new");
        assert_eq!(label(&tasks.choose_document(&documents, path, || None, false)), ("showing", label(&first).1));
        assert_eq!(label(&tasks.choose_document(&documents, "b.hwp".into(), || Some("doc-9".into()), false)), ("reused", "doc-9"));
    }

    #[test]
    fn home_is_a_document_window_but_panels_are_not() {
        assert!(is_document(HOME));
        assert!(!is_document("panel-help"));
    }
}
