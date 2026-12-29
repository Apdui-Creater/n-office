//! 문서 고치기. 원본에 저장하되, 저장하기 전의 파일을 백업으로 남긴다. 백업과 초안은 이 PC 에만 둔다.

use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, State, Webview};
use tauri_plugin_dialog::DialogExt;

use crate::index::Stamp;
use crate::notes::Notes;
use crate::windows::open_paths;
use crate::{store, tabs, Documents, NO_DOCUMENT};

/// 문서 하나에 남기는 백업의 수. 넘으면 오래된 것부터 지운다. 처음 고치기 전의 것은 언제나 남긴다.
const BACKUPS: usize = 10;
/// 모든 문서의 백업을 합친 크기. 넘으면 다른 문서의 오래된 백업부터 지우고, 그래도 넘으면 지금 문서의 가운데 것을 지운다.
const BACKUPS_SIZE: u64 = 1 << 30;

/// 화면이 알아보는 까닭. src/edit/desk.ts 와 같아야 한다.
const CHANGED: &str = "changed";
const READ_ONLY: &str = "read-only";
const BUSY: &str = "busy";
const OPEN: &str = "open";

/// 저장하는 동안 다른 프로그램이 거듭 바꾸면 이만큼만 다시 해 본다.
const TRIES: usize = 3;

/// 새로 만들 수 있는 문서. 형식, 부르는 이름, 빈 문서
const BLANKS: &[(&str, &str, &[u8])] = &[("docx", "Word", include_bytes!("../blank/blank.docx")), ("xlsx", "엑셀", include_bytes!("../blank/blank.xlsx")), ("pptx", "PPT", include_bytes!("../blank/blank.pptx"))];

pub struct Edits {
    backups: PathBuf,
    drafts: PathBuf,
    /// 고치고 아직 저장하지 않은 탭
    unsaved: Mutex<HashSet<String>>,
    /// 이번에 고치기 시작한 뒤로 백업을 남긴 탭과 그 문서. 저장할 때마다 남기면 쓸모 있는 백업이 밀려난다.
    kept: Mutex<HashMap<String, PathBuf>>,
    /// 새로 만들고 아직 열지 않은 문서
    fresh: Mutex<HashSet<PathBuf>>,
    /// 파일이 바뀐 뒤에 옛 초안을 이어 고치는 탭과, 그 초안이 알던 원본. 저장하기 전에 물어야 한다.
    stale: Mutex<HashMap<String, Known>>,
}

/// 마지막으로 읽거나 쓴 파일. 동기화 프로그램은 내용은 두고 속성만 바꾸기도 하므로, 겉이 달라졌으면 내용을 견준다.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Known {
    pub stamp: Option<Stamp>,
    #[serde(default)]
    pub hash: Option<[u8; 32]>,
}

impl Known {
    /// `stamp` 은 `data` 를 읽기 전에 본 것이어야 한다. 그래야 읽는 사이에 바뀐 것을 놓치지 않는다.
    pub fn new(stamp: Option<Stamp>, data: &[u8]) -> Self {
        Self { stamp, hash: Some(Sha256::digest(data).into()) }
    }

    /// 지금 파일을 읽어 둔다. 없거나 읽지 못하면 겉만 안다.
    fn read(path: &Path) -> Self {
        let stamp = Stamp::of(path);
        match fs::read(path) {
            Ok(data) => Self::new(stamp, &data),
            Err(_) => Self { stamp, hash: None },
        }
    }

    fn matches(&self, other: &Self) -> bool {
        self.stamp == other.stamp || (self.hash.is_some() && self.hash == other.hash)
    }

    /// 파일의 내용이 그대로면 지금의 겉으로 고쳐 돌려준다. 겉까지 그대로면 읽지 않는다.
    fn still(&self, path: &Path) -> Option<Self> {
        let now = Stamp::of(path);
        if now == self.stamp {
            return Some(self.clone());
        }
        if now.is_none() || self.hash.is_none() {
            return None;
        }
        let read = Self::read(path);
        // 읽는 사이에 바뀌었으면 읽은 것이 지금 파일이라고 할 수 없다.
        (read.hash == self.hash && Stamp::of(path) == read.stamp).then_some(read)
    }
}

/// 고칠 수 있는 형식인가. 아니면 내용의 값을 셈하지 않아도 된다.
pub fn is_editable(path: &Path) -> bool {
    BLANKS.iter().any(|(kind, ..)| extension(path) == *kind)
}

/// 저장하지 못한 채 꺼졌을 때 되살릴 내용
#[derive(Serialize, Deserialize)]
struct Draft {
    path: PathBuf,
    at: u64,
    /// 고치던 원본. 그 뒤에 다른 프로그램이 바꿨는지 안다.
    #[serde(flatten)]
    known: Known,
}

/// 경로마다 폴더 하나. 이름에 경로를 그대로 쓰면 너무 길거나 쓸 수 없는 글자가 든다.
fn key(path: &Path) -> String {
    let name = path.to_string_lossy();
    // Windows 는 대소문자를 가리지 않는다.
    let name = if cfg!(windows) { name.to_lowercase() } else { name.into_owned() };
    Sha256::digest(name.as_bytes()).iter().take(12).map(|byte| format!("{byte:02x}")).collect()
}

fn extension(path: &Path) -> String {
    path.extension().unwrap_or_default().to_string_lossy().to_lowercase()
}

fn missing_is_fine(result: io::Result<()>) -> io::Result<()> {
    result.or_else(|error| if error.kind() == io::ErrorKind::NotFound { Ok(()) } else { Err(error) })
}

impl Edits {
    pub fn new(folder: &Path) -> Self {
        Self { backups: folder.join("backups"), drafts: folder.join("drafts"), unsaved: Mutex::default(), kept: Mutex::default(), fresh: Mutex::default(), stale: Mutex::default() }
    }

    pub fn is_unsaved(&self, label: &str) -> bool {
        self.unsaved.lock().unwrap().contains(label)
    }

    pub fn forget(&self, label: &str) {
        self.unsaved.lock().unwrap().remove(label);
        self.kept.lock().unwrap().remove(label);
        self.stale.lock().unwrap().remove(label);
    }

    /// 백업을 남긴 때(1970년부터 센 밀리초). 새것이 앞에 온다.
    fn list(&self, path: &Path) -> Vec<u64> {
        let entries = fs::read_dir(self.backups.join(key(path))).into_iter().flatten().flatten();
        let mut times: Vec<u64> = entries.filter_map(|entry| entry.path().file_stem()?.to_str()?.parse().ok()).collect();
        times.sort_unstable_by(|a, b| b.cmp(a));
        times
    }

    fn backup(&self, path: &Path, at: u64) -> PathBuf {
        self.backups.join(key(path)).join(format!("{at}.{}", extension(path)))
    }

    /// 지금 파일을 백업으로 베낀다.
    fn keep(&self, path: &Path) -> io::Result<()> {
        self.keep_from(path, path)
    }

    /// `from` 의 내용을 `path` 의 백업으로 남긴다.
    fn keep_from(&self, path: &Path, from: &Path) -> io::Result<()> {
        let times = self.list(path);
        // 1밀리초 안에 두 번 남겨도 앞의 것을 덮지 않는다.
        let at = store::now().max(times.first().map_or(0, |last| last + 1));
        let to = self.backup(path, at);
        fs::create_dir_all(to.parent().unwrap())?;
        let draft = to.with_extension("part");
        fs::write(&draft, fs::read(from)?)?;
        fs::rename(draft, to)?;
        // 가장 처음 것은 남기고 그다음 오래된 것부터 지운다.
        let old = times.len().saturating_sub(1);
        for at in times.iter().take(old).skip(BACKUPS - 2) {
            let _ = fs::remove_file(self.backup(path, *at));
        }
        self.shrink(path, BACKUPS_SIZE);
        Ok(())
    }

    /// 백업을 모두 합쳐 `most` 가 넘으면 `path` 가 아닌 문서의 오래된 것부터 지운다.
    /// 그래도 넘으면 `path` 의 오래된 것도 지우되, 처음 것과 방금 것은 크기와 상관없이 남긴다.
    fn shrink(&self, path: &Path, most: u64) {
        let own = self.backups.join(key(path));
        let folders = fs::read_dir(&self.backups).into_iter().flatten().flatten().map(|entry| entry.path());
        let files = folders.flat_map(|folder| fs::read_dir(folder).into_iter().flatten().flatten());
        let mut all: Vec<(u64, u64, PathBuf)> = files
            .filter_map(|file| Some((file.path().file_stem()?.to_str()?.parse().ok()?, file.metadata().ok()?.len(), file.path())))
            .collect();
        let mut total: u64 = all.iter().map(|(_, size, _)| size).sum();
        all.sort();
        let (mine, others): (Vec<_>, Vec<_>) = all.into_iter().partition(|(_, _, file)| file.starts_with(&own));
        let middle = mine.len().saturating_sub(2);
        for (_, size, file) in others.into_iter().chain(mine.into_iter().skip(1).take(middle)) {
            if total <= most {
                break;
            }
            if fs::remove_file(file).is_ok() {
                total -= size;
            }
        }
    }

    /// 고치기 시작한 뒤 처음 저장할 때만 백업을 남긴다. 그사이 다른 프로그램이 바꾼 것(`changed`)은 그때마다 남긴다.
    fn keep_once(&self, label: &str, path: &Path, changed: bool) -> io::Result<()> {
        if !changed && self.kept.lock().unwrap().get(label).is_some_and(|kept| kept == path) {
            return Ok(());
        }
        self.keep(path)?;
        self.kept.lock().unwrap().insert(label.to_owned(), path.to_owned());
        Ok(())
    }

    /// 옆에 다 쓴 뒤 바꿔치기한다. 쓰다가 꺼지거나 디스크가 차도 원본이 남는다. 쓴 것을 돌려준다.
    /// `seen` 은 백업하기 전에 본 원본이다. 백업하고 쓰는 사이에 원본이 바뀌었으면 건드리지 않고 `CHANGED` 로 끝낸다.
    fn replace(&self, path: &Path, data: &[u8], seen: &Known) -> Result<Known, String> {
        if fs::metadata(path).is_ok_and(|about| about.permissions().readonly()) {
            return Err(READ_ONLY.into());
        }
        let now = store::now();
        let beside = path.with_file_name(format!("~nvkit-{now}.tmp"));
        let spare = path.with_file_name(format!("~nvkit-{now}.old"));
        let written = (|| {
            let mut file = OpenOptions::new().write(true).create_new(true).open(&beside)?;
            file.write_all(data)?;
            file.sync_all()?;
            drop(file);
            let made = Stamp::of(&beside);
            if seen.still(path).is_none() {
                return Ok(None);
            }
            swap(path, &beside, &spare)?;
            Ok(Some(made))
        })();
        let made = match written {
            Ok(Some(made)) => made,
            Ok(None) => {
                let _ = fs::remove_file(&beside);
                return Err(CHANGED.into());
            }
            Err(error) => {
                eprintln!("저장하지 못함: {error}");
                mend(path, &beside, &spare);
                return Err(reason(&error));
            }
        };
        self.settle(path, &spare, seen);
        // 바꾸자마자 다른 프로그램이 또 썼으면, 그것을 우리가 쓴 것으로 알지 않게 한다.
        let after = Stamp::of(path);
        Ok(Known::new(if same(after, made) { after } else { made }, data))
    }

    /// 비켜 둔 원본을 치운다. 확인하고 바꾸는 눈 깜짝할 사이에 바뀐 것이었으면 백업에 없으므로 남긴다.
    fn settle(&self, path: &Path, spare: &Path, seen: &Known) {
        if !spare.exists() {
            return;
        }
        if !same(Stamp::of(spare), seen.stamp) && seen.still(spare).is_none() {
            if let Err(error) = self.keep_from(path, spare) {
                // 지우면 되찾을 수 없으니 옆에 그대로 둔다.
                eprintln!("비켜 둔 원본을 백업하지 못함: {error}");
                return;
            }
        }
        let _ = fs::remove_file(spare);
    }

    /// 있던 파일을 백업으로 남기고 바꾼다. 덮어쓰기로 이미 정했을 때 쓴다. 그사이 또 바뀌면 바뀐 것을 남기고 다시 한다.
    fn overwrite(&self, path: &Path, data: &[u8]) -> Result<Known, String> {
        let mut tries = 0;
        loop {
            tries += 1;
            let seen = Known::read(path);
            if seen.stamp.is_some() {
                self.keep(path).map_err(|error| format!("백업을 남기지 못함: {error}"))?;
            }
            match self.replace(path, data, &seen) {
                Err(error) if error == CHANGED && tries < TRIES => {}
                done => return done,
            }
        }
    }

    fn draft(&self, path: &Path) -> (PathBuf, PathBuf) {
        let name = key(path);
        (self.drafts.join(format!("{name}.data")), self.drafts.join(format!("{name}.json")))
    }

    fn save_draft(&self, path: &Path, data: &[u8], known: Known) -> io::Result<()> {
        let (body, about) = self.draft(path);
        store::write(&body, data)?;
        store::write(&about, &serde_json::to_vec(&Draft { path: path.to_owned(), at: store::now(), known })?)
    }

    fn drop_draft(&self, path: &Path) -> io::Result<()> {
        let (body, about) = self.draft(path);
        missing_is_fine(fs::remove_file(about))?;
        missing_is_fine(fs::remove_file(body))
    }

    fn find_draft(&self, path: &Path) -> Option<Draft> {
        let (body, about) = self.draft(path);
        let draft: Draft = serde_json::from_slice(&fs::read(about).ok()?).ok()?;
        (body.is_file() && draft.path == path).then_some(draft)
    }

    pub fn clear(&self) -> io::Result<()> {
        self.kept.lock().unwrap().clear();
        missing_is_fine(fs::remove_dir_all(&self.backups))?;
        missing_is_fine(fs::remove_dir_all(&self.drafts))
    }
}

/// 옮기면 파일 시스템의 변경 시각은 달라지므로 크기와 수정 시각만 견준다.
fn same(one: Option<Stamp>, other: Option<Stamp>) -> bool {
    match (one, other) {
        (Some(one), Some(other)) => one.looks_like(&other),
        _ => one == other,
    }
}

/// 바꿔치기가 가운데서 끊겼으면 원본을 제자리에 돌려놓는다. 그럴 수 없으면 새 내용이라도 남긴다.
fn mend(path: &Path, beside: &Path, spare: &Path) {
    if !path.exists() && fs::rename(spare, path).is_err() {
        let _ = fs::rename(beside, path);
    }
    if path.exists() {
        let _ = fs::remove_file(beside);
    }
}

fn reason(error: &io::Error) -> String {
    // ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION, ERROR_UNABLE_TO_REMOVE_REPLACED
    match error.raw_os_error() {
        Some(32 | 33 | 1175) if cfg!(windows) => BUSY.into(),
        _ if error.kind() == io::ErrorKind::PermissionDenied => READ_ONLY.into(),
        _ => error.to_string(),
    }
}

/// 원본의 권한과 만든 날을 그대로 둔 채 내용만 바꾼다. 원본은 `spare` 로 비켜 두고, 치우는 것은 부른 쪽이 한다.
/// 비켜 둘 이름을 주지 않으면, 가운데서 실패했을 때(1176) Windows 가 원본을 지운 뒤일 수 있다.
#[cfg(windows)]
fn swap(path: &Path, beside: &Path, spare: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{ReplaceFileW, REPLACEFILE_IGNORE_MERGE_ERRORS};

    if !path.exists() {
        return fs::rename(beside, path);
    }
    let wide = |path: &Path| path.as_os_str().encode_wide().chain([0]).collect::<Vec<u16>>();
    let (old, new, aside) = (wide(path), wide(beside), wide(spare));
    unsafe { ReplaceFileW(PCWSTR(old.as_ptr()), PCWSTR(new.as_ptr()), PCWSTR(aside.as_ptr()), REPLACEFILE_IGNORE_MERGE_ERRORS, None, None) }
        // HRESULT 의 아래쪽 16비트가 Windows 오류 번호이다.
        .map_err(|error| io::Error::from_raw_os_error(error.code().0 & 0xffff))
}

#[cfg(not(windows))]
fn swap(path: &Path, beside: &Path, spare: &Path) -> io::Result<()> {
    if path.exists() {
        fs::hard_link(path, spare)?;
    }
    fs::rename(beside, path)
}

fn raw<'a>(request: &'a Request) -> Result<&'a [u8], String> {
    match request.body() {
        InvokeBody::Raw(data) if !data.is_empty() => Ok(data),
        _ => Err("내용이 없음".into()),
    }
}

fn text(error: impl ToString) -> String {
    error.to_string()
}

#[derive(Serialize)]
pub struct Unsaved {
    at: u64,
    /// 그 뒤에 파일이 바뀌었다.
    changed: bool,
}

#[derive(Serialize)]
pub struct Start {
    /// 저장하지 못한 채 꺼진 내용
    draft: Option<Unsaved>,
    /// 고쳐도 이 파일에는 저장할 수 없다.
    read_only: bool,
}

/// 이 창의 문서를 고치기 시작한다.
#[tauri::command(async)]
pub fn begin_edit(window: Webview, documents: State<Documents>, edits: State<Edits>) -> Result<Start, String> {
    let path = documents.of(window.label()).ok_or(NO_DOCUMENT)?;
    edits.forget(window.label());
    // 쓰기로 열어 보면 권한이 없는지, 다른 프로그램이 잡고 있는지 미리 안다. 내용은 건드리지 않는다.
    let read_only = OpenOptions::new().write(true).open(&path).is_err_and(|error| reason(&error) == READ_ONLY);
    let draft = edits.find_draft(&path).map(|draft| Unsaved { at: draft.at, changed: !draft.known.matches(&documents.known(window.label())) });
    Ok(Start { draft, read_only })
}

/// 저장하지 않은 것이 있으면 탭을 닫기 전에 묻게 한다.
#[tauri::command]
pub fn mark_edited(window: Webview, edits: State<Edits>, unsaved: bool) {
    let mut all = edits.unsaved.lock().unwrap();
    if unsaved {
        all.insert(window.label().to_owned());
    } else {
        all.remove(window.label());
    }
}

/// 본문이 새 내용이다. 연 뒤에 다른 프로그램이 파일을 바꿨으면 `force` 머리글이 있을 때만 덮는다.
#[tauri::command(async)]
pub fn save_document(window: Webview, documents: State<Documents>, edits: State<Edits>, request: Request) -> Result<(), String> {
    let data = raw(&request)?;
    let label = window.label();
    let path = documents.of(label).ok_or(NO_DOCUMENT)?;
    let still = documents.known(label).still(&path);
    let changed = still.is_none() || edits.stale.lock().unwrap().contains_key(label);
    if changed && !request.headers().contains_key("force") {
        return Err(CHANGED.into());
    }
    let now = still.unwrap_or_else(|| Known::read(&path));
    // 백업을 남기지 못하면 원본도 건드리지 않는다.
    if now.stamp.is_some() {
        edits.keep_once(label, &path, changed).map_err(|error| format!("백업을 남기지 못함: {error}"))?;
    }
    let written = edits.replace(&path, data, &now)?;
    edits.stale.lock().unwrap().remove(label);
    documents.mark_read(label, written);
    if let Err(error) = edits.drop_draft(&path) {
        eprintln!("초안을 지우지 못함: {error}");
    }
    Ok(())
}

/// 저장할 곳을 물어 그 파일에 쓰고, 이 창의 문서로 삼는다. 새 이름을 돌려주고, 취소하면 없다.
#[tauri::command(async)]
pub fn save_document_as(app: AppHandle, window: Webview, documents: State<Documents>, edits: State<Edits>, notes: State<Notes>, request: Request) -> Result<Option<String>, String> {
    let data = raw(&request)?;
    let label = window.label();
    let old = documents.of(label).ok_or(NO_DOCUMENT)?;
    let kind = extension(&old);
    let picked = app
        .dialog()
        .file()
        .set_parent(&window.window())
        .set_directory(old.parent().unwrap_or(Path::new("")))
        .set_file_name(old.file_name().unwrap_or_default().to_string_lossy())
        .add_filter(kind.to_uppercase(), &[&kind])
        .blocking_save_file();
    let Some(path) = picked.and_then(|file| file.into_path().ok()) else { return Ok(None) };
    let path = with_kind(path, &kind);
    if path != old && documents.window_showing(&path).is_some() {
        return Err(OPEN.into());
    }
    // 덮어쓸지는 저장 창이 물었다. 그래도 있던 파일은 백업으로 남긴다.
    let written = edits.overwrite(&path, data)?;
    let _ = edits.drop_draft(&old);
    edits.stale.lock().unwrap().remove(label);
    if path != old {
        if let Err(error) = notes.copy(&old, &path) {
            eprintln!("노트를 새 문서에 잇지 못함: {error}");
        }
    }
    edits.kept.lock().unwrap().insert(label.to_owned(), path.clone());
    documents.assign(label, path.clone());
    documents.mark_read(label, written);
    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    tabs::name_tab(&window, Some(&name));
    Ok(Some(name))
}

/// 확장자를 지우고 저장해도 같은 형식의 이름이 되게 한다.
fn with_kind(path: PathBuf, kind: &str) -> PathBuf {
    if extension(&path) == kind { path } else { PathBuf::from(format!("{}.{kind}", path.display())) }
}

/// 갑자기 꺼졌을 때 되살릴 내용을 적어 둔다.
#[tauri::command(async)]
pub fn keep_draft(window: Webview, documents: State<Documents>, edits: State<Edits>, request: Request) -> Result<(), String> {
    let path = documents.of(window.label()).ok_or(NO_DOCUMENT)?;
    // 적는 사이에 저장했거나 그만두었으면 남기지 않는다.
    if !edits.is_unsaved(window.label()) {
        return Ok(());
    }
    let known = edits.stale.lock().unwrap().get(window.label()).cloned();
    edits.save_draft(&path, raw(&request)?, known.unwrap_or_else(|| documents.known(window.label()))).map_err(text)
}

#[tauri::command(async)]
pub fn read_draft(window: Webview, documents: State<Documents>, edits: State<Edits>) -> Result<Response, String> {
    let path = documents.of(window.label()).ok_or(NO_DOCUMENT)?;
    let known = edits.find_draft(&path).ok_or("초안이 없음")?.known;
    if !known.matches(&documents.known(window.label())) {
        edits.stale.lock().unwrap().insert(window.label().to_owned(), known);
    }
    fs::read(edits.draft(&path).0).map(Response::new).map_err(text)
}

#[tauri::command(async)]
pub fn drop_draft(window: Webview, documents: State<Documents>, edits: State<Edits>) -> Result<(), String> {
    let path = documents.of(window.label()).ok_or(NO_DOCUMENT)?;
    edits.drop_draft(&path).map_err(text)
}

#[tauri::command(async)]
pub fn backups(window: Webview, documents: State<Documents>, edits: State<Edits>) -> Vec<u64> {
    documents.of(window.label()).map(|path| edits.list(&path)).unwrap_or_default()
}

/// 백업으로 되돌린다. 지금 파일도 백업으로 남겨, 되돌린 것을 다시 되돌릴 수 있다.
#[tauri::command(async)]
pub fn restore_backup(window: Webview, documents: State<Documents>, edits: State<Edits>, at: u64) -> Result<(), String> {
    let label = window.label();
    let path = documents.of(label).ok_or(NO_DOCUMENT)?;
    // 지금 파일을 남기느라 오래된 백업을 지우기 전에 읽어 둔다.
    let data = fs::read(edits.backup(&path, at)).map_err(text)?;
    let written = edits.overwrite(&path, &data)?;
    documents.mark_read(label, written);
    let _ = edits.drop_draft(&path);
    Ok(())
}

/// 새 문서를 만들 곳을 묻고, 빈 문서를 만들어 새 탭에서 고치기 시작한다. 취소하면 false.
#[tauri::command(async)]
pub fn new_document(app: AppHandle, window: Webview, documents: State<Documents>, edits: State<Edits>, kind: String) -> Result<bool, String> {
    let &(kind, name, blank) = BLANKS.iter().find(|(each, ..)| *each == kind).ok_or("모르는 형식")?;
    let picked = app
        .dialog()
        .file()
        .set_parent(&window.window())
        .set_title(format!("새 {name} 문서를 저장할 곳"))
        .set_file_name(format!("새 문서.{kind}"))
        .add_filter(format!("{name} 문서"), &[kind])
        .blocking_save_file();
    let Some(path) = picked.and_then(|file| file.into_path().ok()) else { return Ok(false) };
    let path = with_kind(path, kind);
    if documents.window_showing(&path).is_some() {
        return Err(OPEN.into());
    }
    edits.overwrite(&path, blank)?;
    let _ = edits.drop_draft(&path);
    // 여는 쪽과 같은 모양의 경로로 적어 둔다.
    let path = std::path::absolute(&path).unwrap_or(path);
    edits.fresh.lock().unwrap().insert(path.clone());
    let label = window.label().to_owned();
    std::thread::spawn(move || open_paths(&app, vec![path], Some(&label), false));
    Ok(true)
}

/// 방금 새로 만들어 바로 고치기 시작할 문서인가. 한 번만 true 이다.
#[tauri::command]
pub fn take_fresh(window: Webview, documents: State<Documents>, edits: State<Edits>) -> bool {
    documents.of(window.label()).is_some_and(|path| edits.fresh.lock().unwrap().remove(&path))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(name: &str) -> (Edits, PathBuf) {
        let folder = std::env::temp_dir().join(format!("n-vkit-edit-{name}"));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        let file = folder.join("계약서.docx");
        fs::write(&file, "처음").unwrap();
        (Edits::new(&folder), file)
    }

    #[test]
    fn the_first_save_keeps_the_file_as_it_was() {
        let (edits, file) = place("first");
        edits.keep_once("doc-1", &file, false).unwrap();
        edits.replace(&file, "둘째".as_bytes(), &Known::read(&file)).unwrap();
        edits.keep_once("doc-1", &file, false).unwrap();
        edits.replace(&file, "셋째".as_bytes(), &Known::read(&file)).unwrap();
        let times = edits.list(&file);
        assert_eq!(times.len(), 1);
        assert_eq!(fs::read_to_string(edits.backup(&file, times[0])).unwrap(), "처음");
        assert_eq!(fs::read_to_string(&file).unwrap(), "셋째");
        // 옆에 쓰던 파일이 남지 않는다.
        assert!(fs::read_dir(file.parent().unwrap()).unwrap().flatten().all(|entry| !entry.file_name().to_string_lossy().contains("nvkit")));
    }

    #[test]
    fn what_another_program_wrote_is_kept_too() {
        let (edits, file) = place("others");
        edits.keep_once("doc-1", &file, false).unwrap();
        edits.replace(&file, "둘째".as_bytes(), &Known::read(&file)).unwrap();
        fs::write(&file, "남이 고친 것").unwrap();
        edits.keep_once("doc-1", &file, true).unwrap();
        edits.replace(&file, "셋째".as_bytes(), &Known::read(&file)).unwrap();
        let kept: Vec<_> = edits.list(&file).into_iter().map(|at| fs::read_to_string(edits.backup(&file, at)).unwrap()).collect();
        assert_eq!(kept, ["남이 고친 것", "처음"]);
    }

    fn contents(edits: &Edits, file: &Path) -> Vec<String> {
        edits.list(file).into_iter().map(|at| fs::read_to_string(edits.backup(file, at)).unwrap()).collect()
    }

    /// 옆에 쓰던 파일이 남지 않았다.
    fn is_tidy(file: &Path) -> bool {
        fs::read_dir(file.parent().unwrap()).unwrap().flatten().all(|entry| !entry.file_name().to_string_lossy().contains("nvkit"))
    }

    #[test]
    fn a_file_changed_while_saving_is_left_alone() {
        let (edits, file) = place("race");
        let seen = Known::read(&file);
        edits.keep_once("doc-1", &file, false).unwrap();
        // 백업한 뒤, 바꾸기 전에 다른 프로그램이 저장함
        fs::write(&file, "남이 그사이 고친 것").unwrap();
        assert_eq!(edits.replace(&file, b"x", &seen).unwrap_err(), CHANGED);
        assert_eq!(fs::read_to_string(&file).unwrap(), "남이 그사이 고친 것");
        // 그사이 지우거나 옮김
        let seen = Known::read(&file);
        fs::remove_file(&file).unwrap();
        assert_eq!(edits.replace(&file, b"x", &seen).unwrap_err(), CHANGED);
        assert!(!file.exists());
        // 없던 자리에 그사이 새 파일이 생김
        fs::write(&file, "새로 생긴 것").unwrap();
        assert_eq!(edits.replace(&file, b"x", &Known::default()).unwrap_err(), CHANGED);
        assert_eq!(fs::read_to_string(&file).unwrap(), "새로 생긴 것");
        assert!(is_tidy(&file));
    }

    /// 내용은 두고 겉만 바꾼다. 동기화 프로그램이 하는 일이다.
    fn touch(file: &Path) {
        let before = Stamp::of(file);
        std::thread::sleep(std::time::Duration::from_millis(20));
        OpenOptions::new().write(true).open(file).unwrap().set_modified(std::time::SystemTime::now()).unwrap();
        assert_ne!(Stamp::of(file), before);
    }

    #[test]
    fn a_file_with_the_same_contents_has_not_changed() {
        let (edits, file) = place("touched");
        let mut known = Known::read(&file);
        for text in ["둘째", "셋째"] {
            touch(&file);
            let now = known.still(&file).unwrap();
            // 백업하는 사이에 또 겉만 바뀜
            touch(&file);
            known = edits.replace(&file, text.as_bytes(), &now).unwrap();
            assert_eq!(fs::read_to_string(&file).unwrap(), text);
        }
        assert!(edits.list(&file).is_empty() && is_tidy(&file));
        // 초안도 내용으로 견준다.
        touch(&file);
        assert!(known.matches(&Known::read(&file)));
        fs::write(&file, "넷째").unwrap();
        assert!(known.still(&file).is_none() && !known.matches(&Known::read(&file)));
        fs::remove_file(&file).unwrap();
        assert!(known.still(&file).is_none());
    }

    /// 인터넷에서 받은 파일에는 어디서 왔는지가 딸려 있고, 바꿔치기할 때 새 파일로 옮겨진다.
    #[cfg(windows)]
    #[test]
    fn a_downloaded_file_is_saved_twice() {
        let (edits, file) = place("downloaded");
        let zone = PathBuf::from(format!("{}:Zone.Identifier", file.display()));
        fs::write(&zone, "[ZoneTransfer]\r\nZoneId=3\r\n").unwrap();
        let mut known = Known::read(&file);
        for text in ["둘째", "셋째"] {
            known = edits.replace(&file, text.as_bytes(), &known.still(&file).unwrap()).unwrap();
        }
        assert!(known.still(&file).is_some());
        assert_eq!(fs::read_to_string(&file).unwrap(), "셋째");
        assert!(edits.list(&file).is_empty() && is_tidy(&file));
    }

    #[test]
    fn what_changed_at_the_last_moment_is_kept() {
        let (edits, file) = place("moment");
        let seen = Known::read(&file);
        edits.keep(&file).unwrap();
        // 확인한 뒤에 바뀐 것을 비켜 둔 셈
        let spare = file.with_file_name("~nvkit-1.old");
        fs::write(&spare, "마지막 순간에 고친 것").unwrap();
        edits.settle(&file, &spare, &seen);
        assert_eq!(contents(&edits, &file), ["마지막 순간에 고친 것", "처음"]);
        // 본 그대로면 백업을 더하지 않는다.
        fs::rename(&file, &spare).unwrap();
        edits.settle(&file, &spare, &seen);
        assert_eq!(edits.list(&file).len(), 2);
        assert!(is_tidy(&file));
    }

    #[test]
    fn overwriting_keeps_what_was_there() {
        let (edits, file) = place("overwrite");
        let written = edits.overwrite(&file, "둘째".as_bytes()).unwrap();
        assert_eq!(written.stamp, Stamp::of(&file));
        assert_eq!(contents(&edits, &file), ["처음"]);
        let new = file.with_file_name("새것.docx");
        edits.overwrite(&new, b"x").unwrap();
        assert!(edits.list(&new).is_empty() && is_tidy(&file));
    }

    #[test]
    fn large_backups_of_one_document_go_too() {
        let (edits, file) = place("large");
        for number in 0..5 {
            fs::write(&file, format!("{number}123456789")).unwrap();
            edits.keep(&file).unwrap();
        }
        edits.shrink(&file, 35);
        assert_eq!(contents(&edits, &file), ["4123456789", "3123456789", "0123456789"]);
        // 처음 것과 방금 것은 아무리 커도 남긴다.
        edits.shrink(&file, 0);
        assert_eq!(contents(&edits, &file), ["4123456789", "0123456789"]);
    }

    #[test]
    fn old_backups_go_but_the_very_first_stays() {
        let (edits, file) = place("many");
        for number in 0..BACKUPS + 5 {
            fs::write(&file, number.to_string()).unwrap();
            edits.keep(&file).unwrap();
        }
        let kept: Vec<_> = edits.list(&file).into_iter().map(|at| fs::read_to_string(edits.backup(&file, at)).unwrap()).collect();
        assert_eq!(kept.len(), BACKUPS);
        assert_eq!(kept.first().unwrap(), &(BACKUPS + 4).to_string());
        assert_eq!(kept.last().unwrap(), "0");
    }

    #[test]
    fn old_backups_of_other_documents_go_when_there_are_too_many() {
        let (edits, file) = place("size");
        let other = file.with_file_name("다른.docx");
        fs::write(&other, "0123456789").unwrap();
        edits.keep(&other).unwrap();
        edits.keep(&other).unwrap();
        edits.keep(&file).unwrap();
        edits.shrink(&file, 16);
        assert_eq!((edits.list(&other).len(), edits.list(&file).len()), (1, 1));
        edits.shrink(&file, 0);
        assert_eq!((edits.list(&other).len(), edits.list(&file).len()), (0, 1));
    }

    #[test]
    fn a_broken_swap_puts_the_original_back() {
        let (_, file) = place("mend");
        let (beside, spare) = (file.with_file_name("new"), file.with_file_name("old"));
        let names = || fs::read_dir(file.parent().unwrap()).unwrap().count();
        // 원본을 비켜 두고 멈춤
        fs::rename(&file, &spare).unwrap();
        fs::write(&beside, "새것").unwrap();
        mend(&file, &beside, &spare);
        assert_eq!((fs::read_to_string(&file).unwrap().as_str(), names()), ("처음", 1));
        // 원본이 이미 없음
        fs::remove_file(&file).unwrap();
        fs::write(&beside, "새것").unwrap();
        mend(&file, &beside, &spare);
        assert_eq!((fs::read_to_string(&file).unwrap().as_str(), names()), ("새것", 1));
    }

    #[test]
    fn a_draft_belongs_to_one_document() {
        let (edits, file) = place("draft");
        assert!(edits.find_draft(&file).is_none());
        edits.save_draft(&file, b"draft", Known::read(&file)).unwrap();
        assert!(edits.find_draft(&file).unwrap().known.matches(&Known::read(&file)));
        assert!(edits.find_draft(&file.with_file_name("다른.docx")).is_none());
        edits.drop_draft(&file).unwrap();
        assert!(edits.find_draft(&file).is_none());
        edits.drop_draft(&file).unwrap();
    }

    #[test]
    fn a_read_only_file_is_left_alone() {
        let (edits, file) = place("read-only");
        let mut permissions = fs::metadata(&file).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&file, permissions.clone()).unwrap();
        assert_eq!(edits.replace(&file, b"x", &Known::read(&file)).unwrap_err(), READ_ONLY);
        assert_eq!(fs::read_to_string(&file).unwrap(), "처음");
        #[allow(clippy::permissions_set_readonly_false)]
        permissions.set_readonly(false);
        fs::set_permissions(&file, permissions).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_file_held_by_another_program_is_busy() {
        use std::os::windows::fs::OpenOptionsExt;
        let (edits, file) = place("busy");
        let held = OpenOptions::new().read(true).share_mode(1).open(&file).unwrap();
        assert_eq!(edits.replace(&file, b"x", &Known::read(&file)).unwrap_err(), BUSY);
        drop(held);
        edits.replace(&file, b"x", &Known::read(&file)).unwrap();
    }

    #[test]
    fn clearing_removes_backups_and_drafts() {
        let (edits, file) = place("clear");
        edits.keep(&file).unwrap();
        edits.save_draft(&file, b"draft", Known::read(&file)).unwrap();
        edits.clear().unwrap();
        assert!(edits.list(&file).is_empty());
        assert!(edits.find_draft(&file).is_none());
        assert!(file.is_file());
    }

    #[test]
    fn names_keep_their_kind() {
        assert_eq!(with_kind("a/보고서".into(), "docx"), PathBuf::from("a/보고서.docx"));
        assert_eq!(with_kind("a/보고서 1.2".into(), "docx"), PathBuf::from("a/보고서 1.2.docx"));
        assert_eq!(with_kind("a/보고서.DOCX".into(), "docx"), PathBuf::from("a/보고서.DOCX"));
    }
}
