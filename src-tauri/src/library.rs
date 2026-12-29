//! 열었던 문서 전체에서 찾기. 색인을 쌓고 검색 결과에서 문서를 연다.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State, Webview};
use tauri_plugin_dialog::DialogExt;

use crate::index::{Begin, Found, Index, Job, PageText, Status};
use crate::recent::Recent;
use crate::windows::open_paths;
use crate::{Documents, NO_DOCUMENT};

/// 검색 결과에서 열 때, 그 문서의 창이 뜨면 갈 자리
#[derive(Default)]
pub struct Jumps(Mutex<HashMap<PathBuf, Jump>>);

#[derive(Clone, Serialize, Deserialize)]
pub struct Jump {
    page: u32,
    query: String,
}

/// 회사 관리자가 색인을 늘 끄게 하는 파일: `%ProgramData%\N-Vkit\policy.json` 의 `{"index": false}`
pub fn turned_off_by_policy() -> bool {
    let Some(folder) = std::env::var_os("ProgramData") else { return false };
    let Ok(data) = std::fs::read(PathBuf::from(folder).join("N-Vkit").join("policy.json")) else { return false };
    serde_json::from_slice::<serde_json::Value>(&data).is_ok_and(|policy| policy["index"] == false)
}

type Answer<T> = Result<T, String>;

/// 색인이나 설정이 바뀌면 모든 창에 알린다. 시작 창은 목록을 고치고, 쉬던 창은 남은 문서를 맡는다.
/// 꺼졌거나 멈췄으면 하던 창도 그만둔다. 저장하지 못했을 때 알리면 같은 일을 끝없이 되풀이할 수 있다.
pub fn changed<T>(app: &AppHandle, result: rusqlite::Result<T>) -> Answer<T> {
    if result.is_ok() {
        let _ = app.emit("index", app.state::<Index>().active().unwrap_or(false));
    }
    plain(result)
}

/// 모두 지운 뒤에는 열려 있는 문서도 다시 열 때까지 색인하지 않는다.
pub fn clear(app: &AppHandle) -> Answer<()> {
    let result = app.state::<Index>().clear();
    let _ = app.emit("index-cleared", ());
    changed(app, result)
}

fn plain<T>(result: rusqlite::Result<T>) -> Answer<T> {
    result.map_err(|error| error.to_string())
}

/// 겉만 보고는 바뀌었는지 알 수 없던 문서를 뒤에서 읽어 확인하고, 보인 것과 다르면 화면을 고치게 한다.
fn check_doubtful(app: &AppHandle) {
    if !app.state::<Index>().start_check() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if app.state::<Index>().check() {
            let _ = changed(&app, Ok(()));
        }
        // 다른 프로그램이 잡고 있거나 네트워크가 끊겨 읽지 못한 문서는 조금 뒤 다시 읽는다.
        if let Some(wait) = app.state::<Index>().start_waiting() {
            std::thread::sleep(wait);
            app.state::<Index>().doubt_failed();
            check_doubtful(&app);
        }
    });
}

#[tauri::command(async)]
pub fn index_status(app: AppHandle, index: State<Index>) -> Answer<Status> {
    let status = plain(index.status());
    check_doubtful(&app);
    status
}

/// 켜면 최근 문서부터 색인할 줄에 세운다. 꺼도 쌓은 색인은 지우지 않는다.
#[tauri::command(async)]
pub fn enable_index(app: AppHandle, index: State<Index>, recent: State<Recent>, on: bool) -> Answer<()> {
    plain(index.enable(on))?;
    if on {
        for path in recent.paths().into_iter().filter(|path| !crate::images::is_image(path)) {
            plain(index.add(&path))?;
        }
    }
    changed(&app, Ok(()))
}

#[tauri::command]
pub fn pause_index(app: AppHandle, index: State<Index>, on: bool) {
    index.pause(on);
    let _ = changed(&app, Ok(()));
}

/// 색인하지 않을 폴더를 고르게 한다. 그 안의 문서는 색인에서 바로 지운다.
#[tauri::command(async)]
pub fn exclude_folder(app: AppHandle, window: Webview, index: State<Index>) -> Answer<()> {
    let picked = app.dialog().file().set_parent(&window.window()).set_title("색인하지 않을 폴더").blocking_pick_folder();
    match picked.and_then(|folder| folder.into_path().ok()) {
        Some(folder) => changed(&app, index.exclude(folder)),
        None => Ok(()),
    }
}

#[tauri::command(async)]
pub fn include_folder(app: AppHandle, index: State<Index>, folder: PathBuf) -> Answer<()> {
    changed(&app, index.include(&folder))
}

#[tauri::command(async)]
pub fn remove_indexed(app: AppHandle, index: State<Index>, id: i64) -> Answer<()> {
    changed(&app, index.remove(id))
}

#[tauri::command(async)]
pub fn retry_indexed(app: AppHandle, index: State<Index>, id: i64) -> Answer<()> {
    changed(&app, index.retry(id))
}

#[tauri::command(async)]
pub fn clear_index(app: AppHandle) -> Answer<()> {
    clear(&app)
}

/// 이 창의 문서를 색인해야 하면 번호를 준다.
#[tauri::command(async)]
pub fn begin_index(
    window: Webview,
    documents: State<Documents>,
    index: State<Index>,
    hash: String,
) -> Answer<Begin> {
    let path = documents.of(window.label()).ok_or(NO_DOCUMENT)?;
    plain(index.begin(&path, &hash, documents.stamp(window.label()), window.label()))
}

#[tauri::command(async)]
pub fn next_index_job(window: Webview, index: State<Index>) -> Answer<Option<Job>> {
    plain(index.next(window.label()))
}

#[tauri::command]
pub fn beat_index(window: Webview, index: State<Index>) {
    index.beat(window.label());
}

#[tauri::command(async)]
pub fn read_index_job(window: Webview, index: State<Index>, id: i64) -> Answer<Response> {
    index.read(id, window.label()).map(Response::new)
}

#[tauri::command(async)]
pub fn save_index(
    app: AppHandle,
    window: Webview,
    index: State<Index>,
    id: i64,
    hash: String,
    pages: Vec<PageText>,
    unread: Vec<u32>,
) -> Answer<()> {
    changed(&app, index.save(id, window.label(), &hash, &pages, &unread))
}

#[tauri::command(async)]
pub fn fail_index(app: AppHandle, window: Webview, index: State<Index>, id: i64, reason: String) -> Answer<()> {
    changed(&app, index.fail(id, window.label(), &reason))
}

#[tauri::command(async)]
pub fn search_index(app: AppHandle, index: State<Index>, wanted: String, first: String) -> Answer<Vec<Found>> {
    let found = plain(index.search(&wanted, &first));
    check_doubtful(&app);
    found
}

/// 찾은 문서를 그 페이지에서 연다. 파일이 없으면 false.
#[tauri::command(async)]
pub fn open_indexed(app: AppHandle, index: State<Index>, jumps: State<Jumps>, id: i64, jump: Jump) -> Answer<bool> {
    let Some(path) = plain(index.path(id))?.filter(|path| path.is_file()) else { return Ok(false) };
    jumps.0.lock().unwrap().insert(path.clone(), jump);
    let shown = app.state::<Documents>().window_showing(&path);
    open_paths(&app, vec![path], None, false);
    // 이미 열려 있던 창에는 자리가 정해졌다고 알린다.
    if let Some(label) = shown {
        let _ = app.emit_to(label, "jump", ());
    }
    Ok(true)
}

#[tauri::command]
pub fn take_jump(window: Webview, documents: State<Documents>, jumps: State<Jumps>) -> Option<Jump> {
    let path = documents.of(window.label())?;
    jumps.0.lock().unwrap().remove(&path)
}

