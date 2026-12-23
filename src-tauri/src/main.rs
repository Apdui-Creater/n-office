#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bounds;
mod bundles;
mod images;
mod index;
mod library;
mod notes;
mod panels;
mod print;
mod recent;
mod rename;
mod show;
mod store;
mod update;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;
use tauri::ipc::Response;
use tauri::{
    AppHandle, DragDropEvent, Emitter, Manager, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;

use bounds::LastBounds;
use bundles::Bundles;
use images::Benches;
use index::{Index, Stamp};
use notes::{Loaded, Notes, Writers};
use recent::{Listing, Recent, View};
use show::Shows;

const EXTENSIONS: &[&str] = &["hwp", "hwpx", "show", "pptx", "pdf", "docx", "xlsx", "xlsm"];
/// 열기 창에 보일 형식. 문서와 사진을 함께 고를 수 있다.
fn openable() -> Vec<&'static str> {
    [EXTENSIONS, images::EXTENSIONS].concat()
}

const NO_DOCUMENT: &str = "이 창에 문서가 없음";

/// 창 이름마다 그 창이 보여 주는 문서. 화면 쪽은 자기 창의 문서만 읽을 수 있다.
#[derive(Default)]
struct Documents(Mutex<HashMap<String, Opened>>);

struct Opened {
    path: PathBuf,
    /// 화면이 읽어 간 때의 파일 상태
    stamp: Option<Stamp>,
}

impl Documents {
    fn of(&self, label: &str) -> Option<PathBuf> {
        self.0.lock().unwrap().get(label).map(|opened| opened.path.clone())
    }

    fn window_showing(&self, path: &Path) -> Option<String> {
        let documents = self.0.lock().unwrap();
        documents.iter().find(|(_, opened)| opened.path == path).map(|(label, _)| label.clone())
    }

    fn assign(&self, label: &str, path: PathBuf) {
        self.0.lock().unwrap().insert(label.to_owned(), Opened { path, stamp: None });
    }

    fn mark_read(&self, label: &str, stamp: Option<Stamp>) {
        if let Some(opened) = self.0.lock().unwrap().get_mut(label) {
            opened.stamp = stamp;
        }
    }

    fn stamp(&self, label: &str) -> Option<Stamp> {
        self.0.lock().unwrap().get(label)?.stamp
    }

    fn forget(&self, label: &str) {
        self.0.lock().unwrap().remove(label);
    }
}

/// 문서를 보는 창의 이름 앞에 붙는다. 청중 화면과 도움말 같은 창은 다른 이름을 쓴다.
const DOCUMENT: &str = "doc-";

pub fn is_document(label: &str) -> bool {
    label.starts_with(DOCUMENT)
}

/// 새 창을 연다. 문서를 먼저 배정해야 화면이 뜨자마자 그 문서를 읽는다.
fn new_window(app: &AppHandle, path: Option<PathBuf>) -> tauri::Result<()> {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let label = format!("{DOCUMENT}{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let first = !app.webview_windows().keys().any(|label| is_document(label));
    if let Some(path) = path {
        app.state::<Documents>().assign(&label, path);
    }
    let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::default())
        .title("N-Vkit")
        .inner_size(1100.0, 800.0)
        .min_inner_size(480.0, 360.0)
        // 자리와 크기를 맞춘 뒤에 보여야 창이 튀지 않는다.
        .visible(false)
        .build();
    let window = match built {
        Ok(window) => window,
        Err(error) => {
            app.state::<Documents>().forget(&label);
            return Err(error);
        }
    };
    if let Err(error) = app.state::<LastBounds>().restore(&window, first) {
        eprintln!("창 자리를 되살리지 못함: {error}");
    }
    window.show()?;
    window.set_focus()
}

/// 이미 열린 문서는 그 창을 앞으로 가져온다. 아니면 비어 있는 `from` 창에, 그것도 아니면 새 창에 연다. `from` 창에 열었으면 참
fn open_paths(app: &AppHandle, paths: Vec<PathBuf>, from: Option<&str>) -> bool {
    let mut here = false;
    let documents = app.state::<Documents>();
    let benches = app.state::<Benches>();
    for path in images::one_per_folder(paths) {
        let path = std::path::absolute(&path).unwrap_or(path);
        if let Some(window) = documents
            .window_showing(&path)
            .and_then(|label| app.get_webview_window(&label))
        {
            let _ = window.unminimize();
            let _ = window.set_focus();
            continue;
        }
        // 사진 도구를 쓰는 창은 비어 있지 않다. 하던 저장이 끊기지 않게 새 창에 연다.
        match from.filter(|label| documents.of(label).is_none() && !benches.is_open(label)) {
            Some(label) => {
                documents.assign(label, path);
                let _ = app.emit_to(label, "document", ());
                here = true;
            }
            None => {
                if let Err(error) = new_window(app, Some(path)) {
                    eprintln!("창을 열지 못함: {error}");
                }
            }
        }
    }
    here
}

/// 실행할 때 넘어온 파일. 첫 항목은 프로그램 자신이다.
fn files_in(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<PathBuf> {
    args.into_iter()
        .skip(1)
        .map(|arg| cwd.join(arg))
        .filter(|path| path.is_file())
        .collect()
}

#[tauri::command]
fn document_name(window: WebviewWindow, documents: State<Documents>) -> Option<String> {
    let path = documents.of(window.label())?;
    let name = path.file_name()?.to_string_lossy().into_owned();
    let _ = window.set_title(&format!("{name} - N-Vkit"));
    Some(name)
}

#[tauri::command(async)]
fn read_document(window: WebviewWindow, documents: State<Documents>) -> Result<Response, String> {
    let path = documents.of(window.label()).ok_or(NO_DOCUMENT)?;
    documents.mark_read(window.label(), Stamp::of(&path));
    std::fs::read(path).map(Response::new).map_err(|e| e.to_string())
}

/// 창은 그대로 두고 문서만 뗀다. 다음 문서가 이 창에 열린다.
#[tauri::command]
fn release_document(window: WebviewWindow, documents: State<Documents>, writers: State<Writers>) {
    documents.forget(window.label());
    writers.release(window.label(), None);
    let _ = window.set_title("N-Vkit");
}

/// 기록을 끄면(`keep` 이 false) 목록에 올리지 않는다. 목록에 없는 문서는 보던 페이지도 저장하지 않는다.
#[tauri::command(async)]
fn remember_document(
    window: WebviewWindow,
    documents: State<Documents>,
    recent: State<Recent>,
    keep: bool,
) -> Result<Option<View>, String> {
    let path = documents.of(window.label()).ok_or(NO_DOCUMENT)?;
    if !keep {
        return Ok(None);
    }
    recent.open(&path).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn save_view(
    window: WebviewWindow,
    documents: State<Documents>,
    recent: State<Recent>,
    view: View,
) -> Result<(), String> {
    let path = documents.of(window.label()).ok_or(NO_DOCUMENT)?;
    recent.save(&path, view).map_err(|e| e.to_string())
}

#[tauri::command]
fn recent_documents(recent: State<Recent>) -> Vec<Listing> {
    recent.list()
}

/// 목록에 있는 문서만 연다. 파일이 없으면 false.
#[tauri::command(async)]
fn open_recent(app: AppHandle, window: WebviewWindow, recent: State<Recent>, path: PathBuf) -> bool {
    let found = recent.contains(&path) && path.is_file();
    if found {
        open_paths(&app, vec![path], Some(window.label()));
    }
    found
}

#[tauri::command]
fn relocate_recent(app: AppHandle, window: WebviewWindow, path: PathBuf) {
    let label = window.label().to_owned();
    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    app.dialog()
        .file()
        .set_parent(&window)
        .set_title(format!("{name} 위치 다시 지정"))
        .add_filter("문서와 사진", &openable())
        .add_filter("모든 파일", &["*"])
        .pick_file(move |picked| {
            let Some(found) = picked.and_then(|file| file.into_path().ok()) else { return };
            std::thread::spawn(move || {
                if let Err(error) = app.state::<Recent>().relocate(&path, &found) {
                    eprintln!("최근 문서를 고치지 못함: {error}");
                }
                open_paths(&app, vec![found], Some(&label));
            });
        });
}

#[tauri::command(async)]
fn remove_recent(recent: State<Recent>, path: PathBuf) -> Result<(), String> {
    recent.remove(&path).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn clear_recent(recent: State<Recent>) -> Result<(), String> {
    recent.clear().map_err(|e| e.to_string())
}

/// 노트를 쓰는 문서. `file` 은 묶음에 담은 파일의 번호이고, 없으면 이 창의 문서이다.
fn noted(window: &WebviewWindow, file: Option<usize>) -> Result<PathBuf, String> {
    let label = window.label();
    let path = match file {
        Some(id) => window.state::<Benches>().file(label, id),
        None => window.state::<Documents>().of(label),
    };
    Ok(path.ok_or(NO_DOCUMENT)?)
}

fn writable(window: &WebviewWindow, file: Option<usize>) -> Result<PathBuf, String> {
    let path = noted(window, file)?;
    if window.state::<Writers>().claim(&path, window.label()) { Ok(path) } else { Err("다른 창에서 고치는 노트".into()) }
}

#[derive(Serialize)]
struct Book {
    #[serde(flatten)]
    loaded: Loaded,
    /// 다른 창에서 고치고 있어 이 창에서는 볼 수만 있다.
    locked: bool,
}

/// `hash` 는 화면이 읽은 문서 내용의 고유값이다. 그사이 파일이 바뀌어도 화면에 뜬 문서와 맞는다.
#[tauri::command(async)]
fn load_notes(window: WebviewWindow, notes: State<Notes>, writers: State<Writers>, file: Option<usize>, hash: String) -> Result<Book, String> {
    let path = noted(&window, file)?;
    let loaded = notes.load(&path, &hash).map_err(|e| e.to_string())?;
    Ok(Book { loaded, locked: !writers.claim(&path, window.label()) })
}

#[tauri::command(async)]
fn save_notes(window: WebviewWindow, store: State<Notes>, file: Option<usize>, hash: String, notes: Value, cleared: u64) -> Result<bool, String> {
    let path = writable(&window, file)?;
    store.save(&path, &hash, notes, cleared).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn remove_notes(window: WebviewWindow, notes: State<Notes>, file: Option<usize>) -> Result<(), String> {
    let path = writable(&window, file)?;
    notes.remove(&path).map_err(|e| e.to_string())
}

/// 사용자가 고른 자리에 노트를 쓴다. 취소하면 false.
#[tauri::command(async)]
fn export_notes(app: AppHandle, window: WebviewWindow, name: String, text: String) -> Result<bool, String> {
    let kind = if name.ends_with(".txt") { ("텍스트", "txt") } else { ("N-Vkit 노트", "json") };
    let picked = app
        .dialog()
        .file()
        .set_parent(&window)
        .set_file_name(name)
        .add_filter(kind.0, &[kind.1])
        .blocking_save_file();
    let Some(path) = picked.and_then(|file| file.into_path().ok()) else { return Ok(false) };
    std::fs::write(path, text).map_err(|e| e.to_string())?;
    Ok(true)
}

/// 사용자가 고른 노트 파일의 내용. 취소하면 없다.
#[tauri::command(async)]
fn import_notes(app: AppHandle, window: WebviewWindow) -> Result<Option<String>, String> {
    let picked = app
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("N-Vkit 노트", &["json"])
        .blocking_pick_file();
    let Some(path) = picked.and_then(|file| file.into_path().ok()) else { return Ok(None) };
    std::fs::read_to_string(path).map(Some).map_err(|e| e.to_string())
}

/// 최근 문서, 노트, 묶음, 색인을 모두 지운다. 환경 설정과 원본 문서는 남긴다.
/// 하나를 지우지 못해도 나머지는 지우고, 지우지 못한 것을 돌려준다.
#[tauri::command(async)]
fn clear_records(app: AppHandle, recent: State<Recent>, notes: State<Notes>, bundles: State<Bundles>) -> Vec<&'static str> {
    let results = [
        ("recent", recent.clear().map_err(|e| e.to_string())),
        ("notes", notes.clear().map_err(|e| e.to_string())),
        ("bundles", bundles.clear().map_err(|e| e.to_string())),
        ("index", library::clear(&app)),
    ];
    // 열린 창은 들고 있던 노트를 버리고 다시 읽는다.
    let _ = app.emit("cleared", ());
    results
        .into_iter()
        .filter_map(|(name, result)| {
            result.inspect_err(|error| eprintln!("{name} 기록을 지우지 못함: {error}")).err()?;
            Some(name)
        })
        .collect()
}

/// 정보 창에 보여 줄 저장 위치
#[tauri::command]
fn data_folder(app: AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map_err(|e| e.to_string())
}

/// 고른 파일이 이 창에 열리면 참
#[tauri::command]
async fn pick_files(app: AppHandle, window: WebviewWindow) -> bool {
    let label = window.label().to_owned();
    let paths: Vec<_> = app
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("문서와 사진", &openable())
        .add_filter("모든 파일", &["*"])
        .blocking_pick_files()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|file| file.into_path().ok())
        .collect();
    // 창 만들기는 다른 스레드에서 해야 Windows 에서 멈추지 않는다.
    std::thread::spawn(move || open_paths(&app, paths, Some(&label))).join().unwrap_or(false)
}

fn main() {
    tauri::Builder::default()
        // 두 번째로 실행하면 파일만 먼저 켜진 프로그램에 넘기고 끝난다.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let app = app.clone();
            let paths = files_in(args, Path::new(&cwd));
            std::thread::spawn(move || {
                if paths.is_empty() {
                    let _ = new_window(&app, None);
                } else {
                    open_paths(&app, paths, None);
                }
            });
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(Documents::default())
        .manage(Shows::default())
        .manage(Benches::default())
        .manage(Writers::default())
        .manage(update::Updates::default())
        .invoke_handler(tauri::generate_handler![
            document_name,
            read_document,
            release_document,
            remember_document,
            save_view,
            recent_documents,
            open_recent,
            relocate_recent,
            remove_recent,
            clear_recent,
            pick_files,
            clear_records,
            data_folder,
            load_notes,
            save_notes,
            remove_notes,
            export_notes,
            import_notes,
            bundles::bundles,
            bundles::open_bundle,
            bundles::save_bundle,
            bundles::remove_bundle,
            bundles::mark_unsaved,
            bundles::title_bundle,
            library::index_status,
            library::enable_index,
            library::pause_index,
            library::exclude_folder,
            library::include_folder,
            library::remove_indexed,
            library::retry_indexed,
            library::clear_index,
            library::begin_index,
            library::next_index_job,
            library::read_index_job,
            library::save_index,
            library::fail_index,
            library::search_index,
            library::open_indexed,
            library::take_jump,
            library::open_library,
            images::image_place,
            images::go_to_image,
            images::fill_screen,
            images::open_bench,
            images::close_bench,
            images::remove_image,
            images::pick_images,
            images::read_image,
            images::choose_output,
            images::save_image,
            images::show_saved,
            images::start_batch,
            images::end_batch,
            images::file_dates,
            images::rename_files,
            images::undo_rename,
            images::retry_follow,
            panels::open_panel,
            update::latest_version,
            update::open_outside,
            print::print_page,
            show::screens,
            show::place_show,
            show::end_show,
            show::close_window
        ])
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } if show::hold_close(window.app_handle(), window.label()) => {
                api.prevent_close();
            }
            WindowEvent::CloseRequested { api, .. } if window.state::<Benches>().is_unsaved(window.label()) => {
                api.prevent_close();
                let _ = window.app_handle().emit_to(window.label(), "close-asked", ());
            }
            WindowEvent::CloseRequested { .. } if is_document(window.label()) => {
                if let Err(error) = window.state::<LastBounds>().save(window) {
                    eprintln!("창 자리를 저장하지 못함: {error}");
                }
            }
            WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) if is_document(window.label()) => {
                let app = window.app_handle().clone();
                let label = window.label().to_owned();
                if app.state::<Benches>().is_open(&label) {
                    let paths = paths.clone();
                    std::thread::spawn(move || images::add_to_bench(&app, &label, &paths));
                    return;
                }
                let files = paths.iter().filter(|p| p.is_file()).cloned().collect();
                std::thread::spawn(move || open_paths(&app, files, Some(&label)));
            }
            WindowEvent::Destroyed => {
                window.state::<Documents>().forget(window.label());
                window.state::<Benches>().forget(window.label());
                window.state::<Writers>().release(window.label(), None);
                window.state::<Index>().forget_window(window.label());
                show::forget(window.app_handle(), window.label());
                if is_document(window.label()) {
                    panels::close_alone(window.app_handle(), window.label());
                }
            }
            _ => {}
        })
        .setup(|app| {
            let folder = app.path().app_local_data_dir()?;
            app.manage(LastBounds::load(folder.join("window.json")));
            app.manage(Recent::load(folder.join("recent.json")));
            app.manage(Bundles::load(folder.join("bundles.json")));
            app.manage(Index::open(folder.join("index.db"), library::turned_off_by_policy())?);
            app.manage(library::Jumps::default());
            app.manage(Notes::new(folder.join("notes")));
            let cwd = std::env::current_dir().unwrap_or_default();
            let paths = files_in(std::env::args(), &cwd);
            if paths.is_empty() {
                new_window(app.handle(), None)?;
            } else {
                open_paths(app.handle(), paths, None);
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("N-Vkit 를 시작하지 못함");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_files_skip_program_and_missing_paths() {
        let dir = std::env::temp_dir();
        let file = dir.join("n-office-start-test.hwp");
        std::fs::write(&file, b"x").unwrap();
        let args = ["n-vkit.exe", "n-office-start-test.hwp", "없는 파일.hwp"].map(String::from);
        assert_eq!(files_in(args, &dir), vec![file.clone()]);
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn each_window_sees_only_its_own_document() {
        let documents = Documents::default();
        documents.assign("doc-0", "a.hwp".into());
        documents.assign("doc-1", "b.pdf".into());
        assert_eq!(documents.of("doc-0"), Some("a.hwp".into()));
        assert_eq!(documents.of("doc-2"), None);
        assert_eq!(documents.window_showing(Path::new("b.pdf")).as_deref(), Some("doc-1"));
        documents.forget("doc-1");
        assert_eq!(documents.window_showing(Path::new("b.pdf")), None);
    }
}
