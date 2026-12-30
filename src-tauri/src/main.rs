#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod assoc;
mod bounds;
mod bundles;
mod drops;
mod edit;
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
mod tabs;
mod update;
mod windows;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;
use tauri::ipc::Response;
use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, DragDropEvent, Emitter, Manager, State, Webview, WebviewEvent, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;

use bounds::LastBounds;
use bundles::Bundles;
use edit::{Edits, Known};
use images::Benches;
use index::{Index, Stamp};
use notes::{Loaded, Notes, Writers};
use recent::{Listing, Recent, View};
use show::Shows;
use windows::{open_paths, Tasks};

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
    /// 화면이 읽어 간 때의 파일
    known: Known,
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
        self.0.lock().unwrap().insert(label.to_owned(), Opened { path, known: Known::default() });
    }

    fn mark_read(&self, label: &str, known: Known) {
        if let Some(opened) = self.0.lock().unwrap().get_mut(label) {
            opened.known = known;
        }
    }

    fn stamp(&self, label: &str) -> Option<Stamp> {
        self.0.lock().unwrap().get(label)?.known.stamp
    }

    fn known(&self, label: &str) -> Known {
        self.0.lock().unwrap().get(label).map(|opened| opened.known.clone()).unwrap_or_default()
    }

    fn forget(&self, label: &str) {
        self.0.lock().unwrap().remove(label);
    }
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
fn document_name(window: Webview, documents: State<Documents>) -> Option<String> {
    let path = documents.of(window.label())?;
    let name = path.file_name()?.to_string_lossy().into_owned();
    tabs::name_tab(&window, Some(&name));
    Some(name)
}

#[tauri::command(async)]
fn read_document(window: Webview, documents: State<Documents>) -> Result<Response, String> {
    let path = documents.of(window.label()).ok_or(NO_DOCUMENT)?;
    let stamp = Stamp::of(&path);
    documents.mark_read(window.label(), Known { stamp, hash: None });
    let data = std::fs::read(&path).map_err(|e| e.to_string())?;
    if edit::is_editable(&path) {
        documents.mark_read(window.label(), Known::new(stamp, &data));
    }
    Ok(Response::new(data))
}

/// 창은 그대로 두고 문서만 뗀다. 다음 문서가 이 창에 열린다.
#[tauri::command]
fn release_document(window: Webview, documents: State<Documents>, writers: State<Writers>) {
    let name = documents.of(window.label()).and_then(|path| Some(format!("열지 못함: {}", path.file_name()?.to_string_lossy())));
    documents.forget(window.label());
    writers.release(window.label(), None);
    // 이름을 지우면 탭에 "여는 중…"이 그대로 남고, 어느 파일을 열지 못했는지도 알 수 없다.
    tabs::name_tab(&window, name.as_deref());
}

/// 기록을 끄면(`keep` 이 false) 목록에 올리지 않는다. 목록에 없는 문서는 보던 페이지도 저장하지 않는다.
#[tauri::command(async)]
fn remember_document(
    window: Webview,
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
    window: Webview,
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
fn open_recent(app: AppHandle, window: Webview, recent: State<Recent>, path: PathBuf) -> bool {
    let found = recent.contains(&path) && path.is_file();
    if found {
        open_paths(&app, vec![path], Some(window.label()), false);
    }
    found
}

/// 목록에 있는 문서만 탐색기에서 보여 준다. 파일이 없으면 false.
#[tauri::command(async)]
fn reveal_recent(recent: State<Recent>, path: PathBuf) -> Result<bool, String> {
    if !recent.contains(&path) || !path.is_file() {
        return Ok(false);
    }
    images::reveal(&path).map(|()| true).map_err(|e| e.to_string())
}

#[tauri::command]
fn relocate_recent(app: AppHandle, window: Webview, path: PathBuf) {
    let label = window.label().to_owned();
    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    app.dialog()
        .file()
        .set_parent(&window.window())
        .set_title(format!("{name} 위치 다시 지정"))
        .add_filter("문서와 사진", &openable())
        .add_filter("모든 파일", &["*"])
        .pick_file(move |picked| {
            let Some(found) = picked.and_then(|file| file.into_path().ok()) else { return };
            std::thread::spawn(move || {
                if let Err(error) = app.state::<Recent>().relocate(&path, &found) {
                    eprintln!("최근 문서를 고치지 못함: {error}");
                }
                open_paths(&app, vec![found], Some(&label), false);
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
fn noted(window: &Webview, file: Option<usize>) -> Result<PathBuf, String> {
    let label = window.label();
    let path = match file {
        Some(id) => window.state::<Benches>().file(label, id),
        None => window.state::<Documents>().of(label),
    };
    Ok(path.ok_or(NO_DOCUMENT)?)
}

fn writable(window: &Webview, file: Option<usize>) -> Result<PathBuf, String> {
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
fn load_notes(window: Webview, notes: State<Notes>, writers: State<Writers>, file: Option<usize>, hash: String) -> Result<Book, String> {
    let path = noted(&window, file)?;
    let loaded = notes.load(&path, &hash).map_err(|e| e.to_string())?;
    Ok(Book { loaded, locked: !writers.claim(&path, window.label()) })
}

#[tauri::command(async)]
fn save_notes(window: Webview, store: State<Notes>, file: Option<usize>, hash: String, notes: Value, cleared: u64) -> Result<bool, String> {
    let path = writable(&window, file)?;
    store.save(&path, &hash, notes, cleared).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn remove_notes(window: Webview, notes: State<Notes>, file: Option<usize>) -> Result<(), String> {
    let path = writable(&window, file)?;
    notes.remove(&path).map_err(|e| e.to_string())
}

/// 사용자가 고른 자리에 노트를 쓴다. 취소하면 false.
#[tauri::command(async)]
fn export_notes(app: AppHandle, window: Webview, name: String, text: String) -> Result<bool, String> {
    let kind = if name.ends_with(".txt") { ("텍스트", "txt") } else { ("N-Vkit 노트", "json") };
    let picked = app
        .dialog()
        .file()
        .set_parent(&window.window())
        .set_file_name(name)
        .add_filter(kind.0, &[kind.1])
        .blocking_save_file();
    let Some(path) = picked.and_then(|file| file.into_path().ok()) else { return Ok(false) };
    std::fs::write(path, text).map_err(|e| e.to_string())?;
    Ok(true)
}

/// 사용자가 고른 노트 파일의 내용. 취소하면 없다.
#[tauri::command(async)]
fn import_notes(app: AppHandle, window: Webview) -> Result<Option<String>, String> {
    let picked = app
        .dialog()
        .file()
        .set_parent(&window.window())
        .add_filter("N-Vkit 노트", &["json"])
        .blocking_pick_file();
    let Some(path) = picked.and_then(|file| file.into_path().ok()) else { return Ok(None) };
    std::fs::read_to_string(path).map(Some).map_err(|e| e.to_string())
}

/// 최근 문서, 노트, 묶음, 색인, 고치기 전 백업을 모두 지운다. 환경 설정과 원본 문서는 남긴다.
/// 하나를 지우지 못해도 나머지는 지우고, 지우지 못한 것을 돌려준다.
#[tauri::command(async)]
fn clear_records(app: AppHandle, recent: State<Recent>, notes: State<Notes>, bundles: State<Bundles>, edits: State<Edits>) -> Vec<&'static str> {
    let results = [
        ("recent", recent.clear().map_err(|e| e.to_string())),
        ("notes", notes.clear().map_err(|e| e.to_string())),
        ("bundles", bundles.clear().map_err(|e| e.to_string())),
        ("index", library::clear(&app)),
        ("backups", edits.clear().map_err(|e| e.to_string())),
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

/// `present` 이면 고른 문서를 열고 발표를 시작한다.
#[tauri::command]
async fn pick_files(app: AppHandle, window: Webview, present: bool) {
    let label = window.label().to_owned();
    let paths: Vec<_> = app
        .dialog()
        .file()
        .set_parent(&window.window())
        .add_filter("문서와 사진", &openable())
        .add_filter("모든 파일", &["*"])
        .blocking_pick_files()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|file| file.into_path().ok())
        .collect();
    // 창 만들기는 다른 스레드에서 해야 Windows 에서 멈추지 않는다.
    std::thread::spawn(move || open_paths(&app, paths, Some(&label), present));
}

/// 받은 파일을 연다. 없으면 홈을 보여 준다.
fn open_or_home(app: &AppHandle, paths: Vec<PathBuf>) {
    if !paths.is_empty() {
        return open_paths(app, paths, None, false);
    }
    if let Err(error) = tabs::home(app, None) {
        eprintln!("홈을 열지 못함: {error}");
    }
}

fn main() {
    if let Some(code) = assoc::asked_by_installer() {
        std::process::exit(code);
    }
    tauri::Builder::default()
        // 두 번째로 실행하면 파일만 먼저 켜진 프로그램에 넘기고 끝난다.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let app = app.clone();
            let paths = files_in(args, Path::new(&cwd));
            std::thread::spawn(move || open_or_home(&app, paths));
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(Documents::default())
        .manage(Tasks::default())
        .manage(tabs::Tabs::default())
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
            reveal_recent,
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
            library::beat_index,
            library::save_index,
            library::fail_index,
            library::search_index,
            library::open_indexed,
            library::take_jump,
            images::image_place,
            images::go_to_image,
            images::fill_screen,
            images::open_bench,
            images::close_bench,
            images::remove_image,
            images::set_bench_kind,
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
            assoc::default_types,
            update::latest_version,
            update::open_outside,
            print::print_page,
            edit::begin_edit,
            edit::mark_edited,
            edit::save_document,
            edit::save_document_as,
            edit::keep_draft,
            edit::read_draft,
            edit::drop_draft,
            edit::backups,
            edit::restore_backup,
            edit::new_document,
            edit::take_fresh,
            windows::show_home,
            windows::view_bundle,
            windows::take_task,
            show::screens,
            show::place_show,
            show::end_show,
            tabs::tabs_now,
            tabs::select_tab,
            tabs::close_tab,
            tabs::move_tab,
            tabs::drop_tab,
            tabs::tab_menu,
            tabs::step_tab,
            tabs::close_this,
            tabs::close_window
        ])
        .on_menu_event(|app, event| tabs::from_menu(app, event.id().as_ref()))
        .on_window_event(|window, event| {
            let (app, label) = (window.app_handle(), window.label());
            match event {
                WindowEvent::CloseRequested { api, .. } if tabs::is_frame(label) => {
                    if tabs::hold_frame(app, label) {
                        return api.prevent_close();
                    }
                    if let Err(error) = window.state::<LastBounds>().save(window) {
                        eprintln!("창 자리를 저장하지 못함: {error}");
                    }
                }
                WindowEvent::CloseRequested { api, .. } if show::hold_close(app, label) => api.prevent_close(),
                WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } if tabs::is_frame(label) => tabs::arrange(app, label),
                WindowEvent::Moved(_) if tabs::is_frame(label) => tabs::moved(app, label),
                WindowEvent::Focused(true) if tabs::is_frame(label) => tabs::focused(app, label),
                WindowEvent::Destroyed if tabs::is_frame(label) => tabs::frame_gone(app, label),
                _ => {}
            }
        })
        .on_webview_event(|webview, event| {
            if let WebviewEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                dropped(webview, paths.clone());
            }
        })
        .plugin(tauri::plugin::Builder::<_, ()>::new("stay").on_navigation(|_, url| is_ours(url)).build())
        .on_page_load(|webview, load| {
            if load.event() == PageLoadEvent::Finished && tabs::takes_files(webview.label()) {
                drops::listen(webview, dropped);
            }
        })
        .setup(|app| {
            let folder = app.path().app_local_data_dir()?;
            app.manage(LastBounds::load(folder.join("window.json")));
            app.manage(Recent::load(folder.join("recent.json")));
            app.manage(Bundles::load(folder.join("bundles.json")));
            app.manage(Index::open(folder.join("index.db"), library::turned_off_by_policy())?);
            app.manage(library::Jumps::default());
            app.manage(Edits::new(&folder));
            app.manage(Notes::new(folder.join("notes")));
            assoc::refresh();
            let cwd = std::env::current_dir().unwrap_or_default();
            let paths = files_in(std::env::args(), &cwd);
            // 여기서 바로 열면, 그 사이 두 번째로 실행한 것이 여는 탭과 서로 기다리다 멈출 수 있다.
            let app = app.handle().clone();
            std::thread::spawn(move || {
                open_or_home(&app, paths);
                if !app.windows().keys().any(|label| tabs::is_frame(label)) {
                    app.exit(1);
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("N-Vkit 를 시작하지 못함");
}

/// 문서에 든 링크를 눌러도 창이 다른 사이트로 바뀌지 않게, 프로그램의 화면으로만 옮긴다. 주소 표시줄이 없어 가짜 화면을 알아볼 수 없다.
fn is_ours(url: &tauri::Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    match url.scheme() {
        "tauri" => true,
        "http" | "https" => host == "tauri.localhost" || (cfg!(dev) && host == "localhost"),
        _ => url.as_str() == "about:blank",
    }
}

/// 끌어다 놓은 파일을 도구에 더하거나 연다.
pub fn dropped(webview: &Webview, paths: Vec<PathBuf>) {
    let (app, label) = (webview.app_handle().clone(), webview.label().to_owned());
    if app.state::<Benches>().is_open(&label) {
        std::thread::spawn(move || images::add_to_bench(&app, &label, &paths));
    } else if tabs::takes_files(&label) {
        let files = paths.into_iter().filter(|path| path.is_file()).collect();
        std::thread::spawn(move || open_paths(&app, files, Some(&label), false));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_stay_in_the_program() {
        let ours = |url: &str| is_ours(&url.parse().unwrap());
        assert!(ours("http://tauri.localhost/") && ours("http://tauri.localhost/index.html?x#y") && ours("tauri://localhost/"));
        for url in ["https://example.com/", "http://tauri.localhost.example.com/", "http://example.com/tauri.localhost", "file:///C:/a.html", "javascript:alert(1)", "data:text/html,x", "mailto:a@example.com"] {
            assert!(!ours(url), "{url}");
        }
    }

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
