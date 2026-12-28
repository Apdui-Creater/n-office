//! 사진 넘겨 보기, 사진 도구와 PDF 도구, 이름 바꾸기. 이름 바꾸기 말고는 원본을 건드리지 않고 늘 새 파일을 만든다.
//! 화면 쪽은 경로를 모르고 번호로만 읽고 쓴다.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::fs::OpenOptions;
use std::hash::{DefaultHasher, Hasher};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering as Atomic};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State, Webview};
use tauri_plugin_dialog::DialogExt;

use crate::index::Index;
use crate::bundles::Bundles;
use crate::notes::{Notes, Writers};
use crate::recent::Recent;
use crate::rename::{self, Done, Steps};
use crate::{library, tabs, Documents, EXTENSIONS as DOCUMENTS, NO_DOCUMENT};

pub const EXTENSIONS: &[&str] = &["jpg", "jpeg", "jfif", "png", "gif", "webp", "bmp", "svg", "avif", "tif", "tiff"];

/// 한글 도구에 담는 파일. 엑셀은 양식을 채울 명단이다.
const HWP: &[&str] = &["hwp", "hwpx", "xlsx", "xlsm"];

/// 발표 도구에 담는 파일
const DECK: &[&str] = &["show", "pptx"];

pub fn is_image(path: &Path) -> bool {
    has_extension(path, EXTENSIONS)
}

fn has_extension(path: &Path, extensions: &[&str]) -> bool {
    path.extension().is_some_and(|extension| extensions.iter().any(|known| extension.eq_ignore_ascii_case(known)))
}

fn is_document(path: &Path) -> bool {
    has_extension(path, DOCUMENTS)
}

/// 탐색기처럼 이름 속 숫자는 크기로 견준다: 사진2 가 사진10 보다 앞이다.
fn natural(a: &str, b: &str) -> Ordering {
    fn number(text: &str) -> (&str, &str) {
        let end = text.find(|c: char| !c.is_ascii_digit()).unwrap_or(text.len());
        (text[..end].trim_start_matches('0'), &text[end..])
    }
    let (mut a, mut b) = (a, b);
    loop {
        let (Some(x), Some(y)) = (a.chars().next(), b.chars().next()) else { return a.len().cmp(&b.len()) };
        if x.is_ascii_digit() && y.is_ascii_digit() {
            let ((m, rest_a), (n, rest_b)) = (number(a), number(b));
            let order = m.len().cmp(&n.len()).then_with(|| m.cmp(n));
            if order.is_ne() {
                return order;
            }
            (a, b) = (rest_a, rest_b);
        } else {
            let order = x.to_lowercase().cmp(y.to_lowercase());
            if order.is_ne() {
                return order;
            }
            (a, b) = (&a[x.len_utf8()..], &b[y.len_utf8()..]);
        }
    }
}

fn name(path: &Path) -> String {
    path.file_name().unwrap_or_default().to_string_lossy().into_owned()
}

/// desktop.ini 나 열려 있는 Office 문서의 잠금 파일처럼 사용자에게 보이지 않는 파일
#[cfg(windows)]
fn hidden(entry: &std::fs::DirEntry) -> bool {
    use std::os::windows::fs::MetadataExt;
    const HIDDEN_OR_SYSTEM: u32 = 0x2 | 0x4;
    entry.metadata().is_ok_and(|data| data.file_attributes() & HIDDEN_OR_SYSTEM != 0)
}

#[cfg(not(windows))]
fn hidden(entry: &std::fs::DirEntry) -> bool {
    entry.file_name().to_string_lossy().starts_with('.')
}

/// 폴더 바로 아래의 파일을 이름 순서로
fn files_in(folder: &Path, kind: Kind) -> io::Result<Vec<PathBuf>> {
    let mut found: Vec<PathBuf> = std::fs::read_dir(folder)?
        .filter_map(|entry| entry.ok())
        // 폴더를 읽을 때 함께 온 정보만 본다. 파일마다 물으면 네트워크 폴더에서 느리다.
        .filter(|entry| entry.file_type().is_ok_and(|kind| !kind.is_dir()))
        .filter(|entry| kind == Kind::Photo || !hidden(entry))
        .map(|entry| entry.path())
        .filter(|path| kind.takes(path))
        .collect();
    found.sort_by(|a, b| natural(&name(a), &name(b)).then_with(|| a.cmp(b)));
    Ok(found)
}

/// 한꺼번에 고른 사진은 폴더마다 하나만 연다. 나머지는 넘겨 보면 되고, 창이 수십 개 뜨지 않는다.
pub fn one_per_folder(paths: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut folders = Vec::new();
    paths
        .into_iter()
        .filter(|path| {
            if !is_image(path) {
                return true;
            }
            let folder = path.parent().map(Path::to_owned);
            let first = !folders.contains(&folder);
            if first {
                folders.push(folder);
            }
            first
        })
        .collect()
}

#[derive(Serialize)]
pub struct Place {
    /// 0부터
    index: usize,
    total: usize,
}

/// 확장자가 달라 목록에 없더라도 지금 보는 파일은 자리를 갖는다.
fn album(path: &Path) -> (Vec<PathBuf>, usize) {
    let mut album = path.parent().and_then(|folder| files_in(folder, Kind::Photo).ok()).unwrap_or_default();
    let index = album.iter().position(|other| other == path).unwrap_or_else(|| {
        album.insert(0, path.to_owned());
        0
    });
    (album, index)
}

/// 이 창의 사진이 폴더에서 몇 번째인가
#[tauri::command(async)]
pub fn image_place(window: Webview, documents: State<Documents>) -> Option<Place> {
    let (album, index) = album(&documents.of(window.label())?);
    Some(Place { index, total: album.len() })
}

/// 같은 폴더의 `index` 번째 사진을 이 창의 문서로 삼고 그 자리를 돌려준다. 목록 밖이면 None.
#[tauri::command(async)]
pub fn go_to_image(window: Webview, documents: State<Documents>, index: usize) -> Option<Place> {
    let (album, now) = album(&documents.of(window.label())?);
    if index == now || index >= album.len() {
        return None;
    }
    documents.assign(window.label(), album[index].clone());
    Some(Place { index, total: album.len() })
}

#[tauri::command(async)]
pub fn fill_screen(window: Webview, on: bool) -> tauri::Result<()> {
    tabs::set_full(&window, on);
    window.window().set_fullscreen(on)
}

/// 도구가 다루는 파일
#[derive(Clone, Copy, Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    #[default]
    Photo,
    /// PDF 와, PDF 로 바꿀 문서와 사진
    Pdf,
    /// 한글 문서와, 양식을 채울 엑셀 명단
    Hwp,
    /// 슬라이드를 옮길 발표 파일
    Deck,
    /// 이름을 바꿀 아무 파일
    Any,
}

impl Kind {
    fn takes(self, path: &Path) -> bool {
        match self {
            Kind::Photo => is_image(path),
            Kind::Pdf => is_image(path) || is_document(path),
            Kind::Hwp => has_extension(path, HWP),
            Kind::Deck => has_extension(path, DECK),
            Kind::Any => true,
        }
    }
}

/// 도구를 연 창마다 고른 파일과 저장할 폴더
#[derive(Default)]
pub struct Benches(Mutex<HashMap<String, Bench>>);

/// 하나도 담지 못한 폴더는 남기지 않는다. 무엇이든 들어 있으면 지워지지 않는다. 저장하다 도구를 닫아도 마찬가지다.
struct Batch(PathBuf);

impl Drop for Batch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir(&self.0);
    }
}

#[derive(Default)]
struct Bench {
    kind: Kind,
    files: Vec<(usize, PathBuf)>,
    /// 없으면 원본과 같은 폴더
    output: Option<PathBuf>,
    saved: Option<PathBuf>,
    /// 여러 파일로 저장하는 동안 담는 새 폴더
    batch: Option<Batch>,
    /// 마지막으로 바꾼 이름
    renamed: Done,
    /// 고친 묶음을 아직 저장하지 않았다.
    unsaved: bool,
    /// 화면이 마지막으로 읽어 간 내용
    seen: HashMap<usize, u64>,
}

#[derive(Clone, Serialize)]
pub struct Item {
    id: usize,
    name: String,
    folder: String,
    size: u64,
}

impl Benches {
    pub fn is_open(&self, label: &str) -> bool {
        self.0.lock().unwrap().contains_key(label)
    }

    /// 앞서 담은 것을 비우고 새로 시작한다.
    pub fn start(&self, label: &str, kind: Kind) {
        self.0.lock().unwrap().insert(label.to_owned(), Bench { kind, ..Bench::default() });
    }

    pub fn set_unsaved(&self, label: &str, unsaved: bool) {
        if let Some(bench) = self.0.lock().unwrap().get_mut(label) {
            bench.unsaved = unsaved;
        }
    }

    pub fn is_unsaved(&self, label: &str) -> bool {
        self.0.lock().unwrap().get(label).is_some_and(|bench| bench.unsaved)
    }

    /// 다른 창의 도구나 묶음에 담겨 있는가
    fn held_elsewhere(&self, label: &str, path: &Path) -> bool {
        self.0.lock().unwrap().iter().any(|(other, bench)| other != label && bench.files.iter().any(|(_, file)| file == path))
    }

    fn kind(&self, label: &str) -> Option<Kind> {
        self.0.lock().unwrap().get(label).map(|bench| bench.kind)
    }

    pub fn forget(&self, label: &str) {
        self.0.lock().unwrap().remove(label);
    }

    /// 이미 있는 사진은 빼고 더한 것만 돌려준다.
    /// 번호는 프로그램이 끝날 때까지 다시 쓰지 않는다: 도구를 닫았다 열어도 앞 번호가 다른 사진을 가리키지 않는다.
    pub fn add(&self, label: &str, paths: Vec<PathBuf>) -> Vec<Item> {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let mut benches = self.0.lock().unwrap();
        let Some(bench) = benches.get_mut(label) else { return Vec::new() };
        let mut added = Vec::new();
        for path in paths {
            if bench.files.iter().any(|(_, file)| *file == path) {
                continue;
            }
            let id = NEXT.fetch_add(1, Atomic::Relaxed);
            added.push(Item {
                id,
                name: name(&path),
                folder: path.parent().unwrap_or(Path::new("")).to_string_lossy().into_owned(),
                size: path.metadata().map_or(0, |data| data.len()),
            });
            bench.files.push((id, path));
        }
        added
    }

    /// 목록에서 뺀 사진은 나중에 다시 더할 수 있다.
    fn remove(&self, label: &str, id: usize) {
        if let Some(bench) = self.0.lock().unwrap().get_mut(label) {
            bench.files.retain(|(own, _)| *own != id);
        }
    }

    /// 이름을 바꾼 파일을 같은 번호로 계속 가리킨다.
    fn follow(&self, label: &str, moves: &Steps) -> Vec<(usize, String)> {
        let mut benches = self.0.lock().unwrap();
        let Some(bench) = benches.get_mut(label) else { return Vec::new() };
        let mut changed = Vec::new();
        for (id, path) in &mut bench.files {
            if let Some((_, to)) = moves.iter().find(|(from, _)| from == path) {
                *path = to.clone();
                changed.push((*id, name(path)));
            }
        }
        changed
    }

    /// 되돌릴 때 쓸 이름. 되돌린 뒤에는 비운다.
    fn set_renamed(&self, label: &str, done: Done) {
        if let Some(bench) = self.0.lock().unwrap().get_mut(label) {
            bench.renamed = done;
        }
    }

    /// 읽은 내용을 기억한다. `same` 이면 앞서 읽은 것과 같을 때만 true 이다. 처음 읽는 파일은 견줄 것이 없다.
    fn see(&self, label: &str, id: usize, data: &[u8], same: bool) -> bool {
        let mut hasher = DefaultHasher::new();
        hasher.write(data);
        let now = hasher.finish();
        let mut benches = self.0.lock().unwrap();
        let Some(bench) = benches.get_mut(label) else { return true };
        let before = *bench.seen.entry(id).or_insert(now);
        if same {
            return before == now;
        }
        bench.seen.insert(id, now);
        true
    }

    pub fn file(&self, label: &str, id: usize) -> Option<PathBuf> {
        self.0.lock().unwrap().get(label)?.files.iter().find(|(own, _)| *own == id).map(|(_, path)| path.clone())
    }
}

/// 끌어다 놓은 것에서 도구가 다루는 파일만 고른다. 폴더는 그 안의 것을 모두 담는다.
fn files_from(paths: &[PathBuf], kind: Kind) -> Vec<PathBuf> {
    paths
        .iter()
        .flat_map(|path| if path.is_dir() { files_in(path, kind).unwrap_or_default() } else { vec![path.clone()] })
        .filter(|path| kind.takes(path))
        .collect()
}

/// 도구를 연다. `own` 이면 이 창에 떠 있는 파일부터 담는다.
#[tauri::command(async)]
pub fn open_bench(window: Webview, documents: State<Documents>, benches: State<Benches>, kind: Kind, own: bool) -> Vec<Item> {
    let label = window.label();
    benches.start(label, kind);
    benches.add(label, documents.of(label).filter(|_| own).into_iter().collect())
}

#[tauri::command]
pub fn close_bench(window: Webview, documents: State<Documents>, benches: State<Benches>, writers: State<Writers>) {
    benches.forget(window.label());
    writers.release(window.label(), documents.of(window.label()).as_deref());
}

/// 담아 둔 파일을 다른 도구에 빌려주는 동안에는 그 도구가 받는 형식을 받는다.
#[tauri::command]
pub fn set_bench_kind(window: Webview, benches: State<Benches>, kind: Kind) {
    if let Some(bench) = benches.0.lock().unwrap().get_mut(window.label()) {
        bench.kind = kind;
    }
}

#[tauri::command]
pub fn remove_image(window: Webview, benches: State<Benches>, id: usize) {
    benches.remove(window.label(), id);
}

/// 고른 사진은 `images-added` 로 알려 준다. 끌어다 놓았을 때와 같다.
#[tauri::command(async)]
pub fn pick_images(app: AppHandle, window: Webview, folder: bool) {
    let Some(kind) = app.state::<Benches>().kind(window.label()) else { return };
    let dialog = app.dialog().file().set_parent(&window.window());
    let picked: Vec<PathBuf> = if folder {
        dialog.set_title("담을 폴더").blocking_pick_folder().into_iter().collect()
    } else {
        match kind {
            Kind::Photo => dialog.add_filter("사진", EXTENSIONS),
            Kind::Pdf => dialog.add_filter("문서와 사진", &[DOCUMENTS, EXTENSIONS].concat()),
            Kind::Hwp => dialog.add_filter("한글 문서와 엑셀 명단", HWP),
            Kind::Deck => dialog.add_filter("한쇼와 PowerPoint", DECK),
            Kind::Any => dialog,
        }
        .blocking_pick_files()
        .unwrap_or_default()
    }
    .into_iter()
    .filter_map(|file| file.into_path().ok())
    .collect();
    add_to_bench(&app, window.label(), &picked);
}

pub fn add_to_bench(app: &AppHandle, label: &str, paths: &[PathBuf]) {
    let benches = app.state::<Benches>();
    let Some(kind) = benches.kind(label) else { return };
    let added = benches.add(label, files_from(paths, kind));
    let _ = app.emit_to(label, "images-added", added);
}

/// 읽지 못한 까닭. 화면 쪽이 이 말로 가려 알려 준다.
fn unread(error: io::Error) -> String {
    const SHARING_VIOLATION: i32 = 32;
    const LOCK_VIOLATION: i32 = 33;
    match (error.kind(), error.raw_os_error()) {
        (io::ErrorKind::NotFound, _) => "missing".into(),
        (_, Some(SHARING_VIOLATION | LOCK_VIOLATION)) if cfg!(windows) => "busy".into(),
        (io::ErrorKind::PermissionDenied, _) => "denied".into(),
        _ => error.to_string(),
    }
}

/// `same` 이면 화면에 보여 준 뒤로 내용이 바뀐 파일은 넘기지 않고 "changed" 라고 알린다.
#[tauri::command(async)]
pub fn read_image(window: Webview, benches: State<Benches>, id: usize, same: bool) -> Result<Response, String> {
    let path = benches.file(window.label(), id).ok_or(NO_DOCUMENT)?;
    let data = std::fs::read(path).map_err(unread)?;
    if !benches.see(window.label(), id, &data, same) {
        return Err("changed".into());
    }
    Ok(Response::new(data))
}

/// 저장할 폴더를 고르게 한다. 취소하면 바꾸지 않는다.
#[tauri::command(async)]
pub fn choose_output(app: AppHandle, window: Webview, benches: State<Benches>) -> Option<PathBuf> {
    let picked = app.dialog().file().set_parent(&window.window()).set_title("저장할 폴더").blocking_pick_folder();
    let mut benches = benches.0.lock().unwrap();
    let bench = benches.get_mut(window.label())?;
    if let Some(folder) = picked.and_then(|folder| folder.into_path().ok()) {
        bench.output = Some(folder);
    }
    bench.output.clone()
}

/// 새 파일의 이름. 형식만 바꾼 파일은 원본과 확장자가 다르므로 이름을 그대로 쓴다.
fn stem(source: &Path, suffix: &str) -> String {
    let own = source.file_stem().unwrap_or_default().to_string_lossy();
    if suffix.is_empty() { own.into_owned() } else { format!("{own}_{suffix}") }
}

/// 새 파일 이름 뒤에 붙일 말. 화면 쪽이 넘긴 글자를 이름에 그대로 쓰지 않는다.
fn suffix(tool: &str) -> Option<&'static str> {
    Some(match tool {
        "resize" => "크기조절",
        "compress" => "압축",
        "convert" => "변환",
        "crop" => "자르기",
        "turn" => "돌리기",
        "mark" => "워터마크",
        "tone" => "보정",
        "hide" => "가림",
        "merge" => "합치기",
        "arrange" => "정리",
        "pick" => "고른페이지",
        "pick-slides" => "고른슬라이드",
        "album" => "사진모음",
        "split" => "나눔",
        "image" => "그림",
        "pad" => "여백",
        "join" => "이어붙임",
        "number" => "페이지번호",
        "trim" => "여백자르기",
        "cut" => "배경제거",
        "grow" => "확대",
        "steps" => "처리",
        "document" | "word" => "",
        "lock" => "암호",
        "unlock" => "암호해제",
        "scan" => "글자인식",
        "write" => "표시",
        "form" => "작성",
        "replace" => "바꾸기",
        "fill" => "채움",
        "clean" => "정보삭제",
        "markup" => "마크업",
        _ => return None,
    })
}

/// 원본이 있던 폴더가 그사이 없어졌을 수 있다.
fn check_folder(folder: &Path) -> Result<(), String> {
    if folder.is_dir() { Ok(()) } else { Err("저장할 폴더가 없어졌습니다. 다른 폴더를 골라 주세요".into()) }
}

/// 파일이 많이 생길 때 담을 새 폴더를 만들고 그 이름을 돌려준다.
#[tauri::command(async)]
pub fn start_batch(window: Webview, benches: State<Benches>, id: usize, tool: String) -> Result<String, String> {
    let source = benches.file(window.label(), id).ok_or(NO_DOCUMENT)?;
    let suffix = suffix(&tool).ok_or("모르는 도구")?;
    let mut benches = benches.0.lock().unwrap();
    let bench = benches.get_mut(window.label()).ok_or(NO_DOCUMENT)?;
    let parent = bench.output.as_deref().or(source.parent()).ok_or("저장할 폴더가 없음")?;
    check_folder(parent)?;
    let folder = new_folder(parent, &stem(&source, suffix)).map_err(|e| e.to_string())?;
    let made = name(&folder);
    bench.batch = Some(Batch(folder));
    Ok(made)
}

#[tauri::command(async)]
pub fn end_batch(window: Webview, benches: State<Benches>) {
    if let Some(bench) = benches.0.lock().unwrap().get_mut(window.label()) {
        bench.batch = None;
    }
}

fn new_folder(parent: &Path, stem: &str) -> io::Result<PathBuf> {
    for number in 1.. {
        let path = parent.join(if number == 1 { stem.to_owned() } else { format!("{stem} ({number})") });
        match std::fs::create_dir(&path) {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            made => return made.map(|()| path),
        }
    }
    unreachable!()
}

/// 있는 파일은 덮지 않고 뒤에 번호를 붙인다. 쓰다 실패하면 반쪽 파일을 남기지 않는다.
fn write_new(folder: &Path, stem: &str, extension: &str, data: &[u8]) -> io::Result<PathBuf> {
    for number in 1.. {
        let name = if number == 1 { format!("{stem}.{extension}") } else { format!("{stem} ({number}).{extension}") };
        let path = folder.join(name);
        let mut file = match OpenOptions::new().write(true).create_new(true).open(&path) {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            opened => opened?,
        };
        if let Err(error) = file.write_all(data) {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(error);
        }
        return Ok(path);
    }
    unreachable!()
}

/// 나눈 PDF 의 이름에 붙일 페이지 번호
fn pages(from: usize, to: usize) -> String {
    if from == to { format!("{from}페이지") } else { format!("{from}-{to}페이지") }
}

/// 명단의 글을 파일 이름에 쓸 수 있게 다듬는다. 폴더를 벗어나거나 이름에 쓸 수 없는 글자는 뺀다. 남는 것이 없으면 None
fn label(encoded: &str) -> Option<String> {
    let text = percent_decode(encoded)?;
    let clean: String = text.chars().map(|c| if c.is_control() || r#"<>:"/\|?*"#.contains(c) { ' ' } else { c }).take(60).collect();
    let clean = clean.trim_matches([' ', '.']).to_owned();
    (!clean.is_empty()).then_some(clean)
}

/// 화면 쪽의 encodeURIComponent 를 되돌린다.
fn percent_decode(text: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.as_bytes();
    while let Some((&first, after)) = rest.split_first() {
        if first == b'%' {
            let code = std::str::from_utf8(after.get(..2)?).ok()?;
            bytes.push(u8::from_str_radix(code, 16).ok()?);
            rest = &after[2..];
        } else {
            bytes.push(first);
            rest = after;
        }
    }
    String::from_utf8(bytes).ok()
}

/// 본문은 새 파일의 내용, 머리글은 `id`, `tool`, `kind` 이다. 나눈 PDF 에는 `from` 과 `to`, 여러 페이지인 사진에는 `page`, 꺼낸 그림에는 `count`, 명단으로 만든 문서에는 `label` 도 있다. 저장한 파일의 이름을 돌려준다.
#[tauri::command(async)]
pub fn save_image(window: Webview, benches: State<Benches>, request: Request) -> Result<String, String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("내용이 없음".into()) };
    let header = |key: &str| request.headers().get(key).and_then(|value| value.to_str().ok()).unwrap_or_default();
    let id = header("id").parse::<usize>().map_err(|e| e.to_string())?;
    let tool = suffix(header("tool")).ok_or("모르는 도구")?;
    let suffix = match (header("from").parse(), header("to").parse(), header("page").parse(), header("count").parse::<usize>(), label(header("label"))) {
        (Ok(from), Ok(to), ..) => pages(from, to),
        (_, _, Ok(page), ..) => format!("{tool}_{}", pages(page, page)),
        (_, _, _, Ok(count), _) => format!("{tool}_{count}"),
        (.., Some(label)) => label,
        _ => tool.to_owned(),
    };
    let kind = ["jpg", "png", "webp", "pdf", "docx", "pptx", "show", "md", "hwp", "hwpx", "gif", "bmp", "tif", "wmf", "emf", "svg"].into_iter().find(|kind| *kind == header("kind")).ok_or("모르는 형식")?;
    let source = benches.file(window.label(), id).ok_or(NO_DOCUMENT)?;
    let output = benches.0.lock().unwrap().get(window.label()).and_then(|bench| bench.batch.as_ref().map(|Batch(folder)| folder.clone()).or(bench.output.clone()));
    let folder = output.as_deref().or(source.parent()).ok_or("저장할 폴더가 없음")?;
    check_folder(folder)?;
    let saved = write_new(folder, &stem(&source, &suffix), kind, data).map_err(|e| e.to_string())?;
    let made = name(&saved);
    if let Some(bench) = benches.0.lock().unwrap().get_mut(window.label()) {
        bench.saved = Some(saved);
    }
    Ok(made)
}

/// 마지막으로 저장한 파일을 탐색기에서 보여 준다.
#[tauri::command(async)]
pub fn show_saved(window: Webview, benches: State<Benches>) -> Result<(), String> {
    let saved = benches.0.lock().unwrap().get(window.label()).and_then(|bench| bench.saved.clone());
    let saved = saved.ok_or("저장한 파일이 없음")?;
    reveal(&saved).map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct Dates {
    id: usize,
    modified: Option<u64>,
    taken: Option<String>,
    can_undo: bool,
}

#[tauri::command(async)]
pub fn file_dates(window: Webview, benches: State<Benches>, ids: Vec<usize>) -> Vec<Dates> {
    let files = ids.into_iter().filter_map(|id| benches.file(window.label(), id).map(|path| (id, path)));
    files
        .map(|(id, path)| {
            let (modified, taken) = rename::dates(&path);
            Dates { id, modified, taken, can_undo: rename::can_undo(&path) }
        })
        .collect()
}

/// 열어 둔 창은 옛 이름으로 노트와 묶음을 저장하므로, 닫은 뒤에 바꾸게 한다.
fn refuse_open(documents: &Documents, writers: &Writers, benches: &Benches, label: &str, path: &Path) -> Result<(), String> {
    if documents.window_showing(path).is_some() || writers.taken(path) || benches.held_elsewhere(label, path) {
        return Err(format!("{}은(는) N-Vkit에서 열려 있습니다. 그 탭을 먼저 닫아 주세요", name(path)));
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Renamed {
    names: Vec<(usize, String)>,
    /// 바꾼 파일 수. 목록에서 뺀 파일도 센다.
    count: usize,
    /// 그 드라이브에서 파일을 가릴 수 없어, 나중에 되돌릴 수 없는 수
    stuck: usize,
    /// 새 이름을 따라가지 못한 기록
    behind: Vec<&'static str>,
}

/// 확장자는 두고 이름만 바꾼다. 바뀐 번호와 이름을 돌려준다.
#[tauri::command(async)]
pub fn rename_files(app: AppHandle, window: Webview, documents: State<Documents>, benches: State<Benches>, writers: State<Writers>, changes: Vec<(usize, String)>) -> Result<Renamed, String> {
    let mut plan = Vec::new();
    for (id, stem) in &changes {
        let from = benches.file(window.label(), *id).ok_or(NO_DOCUMENT)?;
        refuse_open(&documents, &writers, &benches, window.label(), &from)?;
        plan.push((from.clone(), rename::target(&from, stem)?));
    }
    let done = rename::run(plan)?;
    let renamed = follow(&app, window.label(), &done);
    benches.set_renamed(window.label(), done);
    Ok(renamed)
}

/// 마지막으로 바꾼 이름을 되돌린다.
#[tauri::command(async)]
pub fn undo_rename(app: AppHandle, window: Webview, documents: State<Documents>, benches: State<Benches>, writers: State<Writers>) -> Result<Renamed, String> {
    let done = benches.0.lock().unwrap().get(window.label()).map(|bench| bench.renamed.clone()).unwrap_or_default();
    for (_, now) in &done.moves {
        refuse_open(&documents, &writers, &benches, window.label(), now)?;
    }
    let back = rename::undo(&done)?;
    let renamed = follow(&app, window.label(), &back);
    benches.set_renamed(window.label(), Done::default());
    Ok(renamed)
}

/// 따라가지 못한 기록을 다시 옮기고, 아직도 못 옮긴 것을 돌려준다.
#[tauri::command(async)]
pub fn retry_follow(app: AppHandle) -> Vec<&'static str> {
    behind(&app, app.state::<Notes>().settle(), app.state::<Recent>().settle(), app.state::<Bundles>().settle(), app.state::<Index>().settle())
}

/// 노트와 최근 문서와 색인이 새 이름을 따라가게 한다. 경로로 찾으므로, 그대로 두면 이름을 넘겨받은 다른 문서에 붙는다.
/// 이름은 이미 바뀌었으므로, 기록을 옮기지 못한 것은 실패로 하지 않고 따로 알린다.
fn follow(app: &AppHandle, label: &str, done: &Done) -> Renamed {
    let moves = &done.moves;
    let behind = behind(app, app.state::<Notes>().follow(moves), app.state::<Recent>().follow(moves), app.state::<Bundles>().follow(moves), app.state::<Index>().follow(moves));
    Renamed { names: app.state::<Benches>().follow(label, moves), count: moves.len(), stuck: done.stuck(), behind }
}

fn behind(app: &AppHandle, notes: io::Result<()>, recent: io::Result<()>, bundles: io::Result<()>, index: rusqlite::Result<()>) -> Vec<&'static str> {
    let results = [("발표노트", notes.map_err(|e| e.to_string())), ("최근 문서", recent.map_err(|e| e.to_string())), ("문서 묶음", bundles.map_err(|e| e.to_string())), ("전체 검색", library::changed(app, index))];
    let mut behind = Vec::new();
    for (what, result) in results {
        if let Err(error) = result {
            eprintln!("{what}을(를) 새 이름으로 옮기지 못함: {error}");
            behind.push(what);
        }
    }
    behind
}

/// 탐색기는 따옴표를 스스로 읽으므로, 경로를 규칙대로 감싸 넘긴다. 파일 이름에는 따옴표가 들 수 없다.
#[cfg(windows)]
pub fn reveal(path: &Path) -> io::Result<()> {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", path.display())).spawn().map(drop)
}

#[cfg(not(windows))]
pub fn reveal(_: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str, files: &[&str]) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("n-office-images-{name}"));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        for file in files {
            std::fs::write(folder.join(file), b"x").unwrap();
        }
        folder
    }

    #[test]
    fn other_windows_keep_the_names_they_hold() {
        let benches = Benches::default();
        benches.start("doc-0", Kind::Pdf);
        benches.start("doc-1", Kind::Any);
        benches.add("doc-0", vec!["a.pdf".into()]);
        benches.add("doc-1", vec!["a.pdf".into(), "b.pdf".into()]);
        assert!(benches.held_elsewhere("doc-1", Path::new("a.pdf")));
        assert!(!benches.held_elsewhere("doc-1", Path::new("b.pdf")));
    }

    #[test]
    fn album_is_in_the_order_people_expect() {
        let folder = folder("album", &["사진10.jpg", "사진2.JPG", "메모.txt", "사진1.png", "가.webp", "사진02b.png"]);
        let (album, index) = album(&folder.join("사진2.JPG"));
        assert_eq!(album.iter().map(|p| name(p)).collect::<Vec<_>>(), ["가.webp", "사진1.png", "사진2.JPG", "사진02b.png", "사진10.jpg"]);
        assert_eq!(index, 2);
        assert_eq!(super::album(&folder.join("메모.txt")).1, 0);
    }

    #[test]
    fn many_photos_open_one_window_per_folder() {
        let paths: Vec<PathBuf> = ["a/1.jpg", "a/2.jpg", "a/x.pdf", "a/y.pdf", "b/3.png"].map(PathBuf::from).into();
        assert_eq!(one_per_folder(paths), ["a/1.jpg", "a/x.pdf", "a/y.pdf", "b/3.png"].map(PathBuf::from));
    }

    #[test]
    fn saving_never_overwrites() {
        let folder = folder("save", &["a.jpg"]);
        let names = [b"1", b"2", b"3"].map(|data| name(&write_new(&folder, "a", "jpg", data).unwrap()));
        assert_eq!(names, ["a (2).jpg", "a (3).jpg", "a (4).jpg"]);
        assert_eq!(std::fs::read(folder.join("a.jpg")).unwrap(), b"x");
        assert!(write_new(&folder.join("없는 폴더"), "a", "jpg", b"1").is_err());
    }

    #[test]
    fn pdf_tools_take_documents_and_photos() {
        let folder = folder("pdf", &["10.pdf", "2.PDF", "1.jpg", "글.hwp", "표.csv"]);
        let found = files_from(&[folder.clone(), folder.join("1.jpg")], Kind::Pdf);
        assert_eq!(found.iter().map(|path| name(path)).collect::<Vec<_>>(), ["1.jpg", "2.PDF", "10.pdf", "글.hwp", "1.jpg"]);
        assert_eq!((stem(Path::new("a/글.hwp"), ""), stem(Path::new("a/글.hwp"), "정리")), ("글".to_owned(), "글_정리".to_owned()));
        assert_eq!((pages(3, 3), pages(1, 12)), ("3페이지".to_owned(), "1-12페이지".to_owned()));
    }

    #[test]
    fn many_files_go_into_a_new_folder() {
        let folder = folder("batch", &[]);
        let first = new_folder(&folder, "계약_나눔").unwrap();
        assert_eq!((name(&first), name(&new_folder(&folder, "계약_나눔").unwrap())), ("계약_나눔".to_owned(), "계약_나눔 (2)".to_owned()));
    }

    #[test]
    fn closing_the_tool_removes_only_an_empty_folder() {
        let folder = folder("close", &[]);
        let benches = Benches::default();
        for name in ["빈", "찬"] {
            let batch = new_folder(&folder, name).unwrap();
            benches.0.lock().unwrap().insert(name.into(), Bench { batch: Some(Batch(batch)), ..Bench::default() });
        }
        std::fs::write(folder.join("찬").join("1.jpg"), "").unwrap();
        benches.forget("빈");
        benches.forget("찬");
        assert!(!folder.join("빈").exists() && folder.join("찬").join("1.jpg").exists());
    }

    #[test]
    fn renamed_files_keep_their_numbers() {
        let folder = folder("follow", &[]);
        let benches = Benches::default();
        benches.0.lock().unwrap().insert("w".into(), Bench::default());
        let ids: Vec<_> = benches.add("w", vec![folder.join("1"), folder.join("2")]).iter().map(|item| item.id).collect();
        let swap = vec![(folder.join("1"), folder.join("2")), (folder.join("2"), folder.join("1"))];
        assert_eq!(benches.follow("w", &swap), [(ids[0], "2".to_owned()), (ids[1], "1".to_owned())]);
        assert_eq!(benches.file("w", ids[0]).unwrap(), folder.join("2"));
    }

    #[test]
    fn a_file_changed_after_the_preview_is_noticed() {
        let benches = Benches::default();
        benches.0.lock().unwrap().insert("w".into(), Bench::default());
        assert!(benches.see("w", 1, b"a", true)); // 보여 준 적이 없다
        assert!(benches.see("w", 1, b"a", true));
        assert!(!benches.see("w", 1, b"b", true));
        assert!(!benches.see("w", 1, b"b", true)); // 다시 보여 주기 전에는 계속 알린다
        assert!(benches.see("w", 1, b"b", false));
        assert!(benches.see("w", 1, b"b", true));
    }

    #[test]
    fn labels_become_safe_file_names() {
        assert_eq!(label("%ED%99%8D%EA%B8%B8%EB%8F%99").as_deref(), Some("홍길동"));
        assert_eq!(label("..%2F..%5Ca%3Ab").as_deref(), Some("a b"));
        assert_eq!(label("%0A..%20").as_deref(), None);
        assert_eq!(label(""), None);
        assert_eq!(label("%ZZ"), None);
        assert_eq!(label("%E"), None);
        assert_eq!(label(&"a".repeat(90)).unwrap().len(), 60);
    }

    #[test]
    fn bench_takes_each_photo_once_and_only_while_open() {
        let folder = folder("bench", &["1.jpg", "2.png", "글.hwp"]);
        let benches = Benches::default();
        assert!(benches.add("doc-0", vec![folder.join("1.jpg")]).is_empty());
        benches.0.lock().unwrap().insert("doc-0".into(), Bench::default());
        let first = benches.add("doc-0", files_from(&[folder.join("1.jpg")], Kind::Photo))[0].id;
        let added = benches.add("doc-0", files_from(&[folder.clone(), folder.join("글.hwp")], Kind::Photo));
        assert_eq!(added.iter().map(|item| item.name.as_str()).collect::<Vec<_>>(), ["2.png"]);
        assert_eq!(benches.file("doc-0", added[0].id), Some(folder.join("2.png")));
        assert_eq!(benches.file("doc-1", first), None);
        benches.remove("doc-0", first);
        assert_eq!(benches.file("doc-0", first), None);
        assert_eq!(benches.add("doc-0", vec![folder.join("1.jpg"), folder.join("2.png")]).len(), 1);
        // 닫았다 다시 열면 앞 번호로는 아무것도 읽거나 쓸 수 없다.
        benches.0.lock().unwrap().insert("doc-0".into(), Bench::default());
        let again = benches.add("doc-0", vec![folder.join("2.png")])[0].id;
        assert_eq!(benches.file("doc-0", first), None);
        assert_eq!(benches.file("doc-0", again), Some(folder.join("2.png")));
    }
}
