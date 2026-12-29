//! 열었던 문서의 글을 모아 둔 색인. 사용자가 켜기로 한 경우에만 쌓는다.
//! 글을 뽑는 일은 화면 쪽 엔진이 하고, 여기서는 저장과 검색, 문서 상태를 맡는다.

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension, Result, Row};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// 저장하는 모양이나 글을 뽑는 방식이 바뀌면 올린다. 이전 색인은 비우고 다시 만든다.
const VERSION: i32 = 4;
/// 색인을 이만큼 맡겼는데 끝을 보지 못한 문서는, 화면을 멈추게 하는 것일 수 있어 더 맡기지 않는다.
const TRIES: i64 = 2;
/// 화면이 이만큼 소식이 없으면 멈춘 것으로 본다. src/indexer.ts 가 1초마다 알린다.
const ALIVE: Duration = Duration::from_secs(4);
const MAX_DOCUMENTS: usize = 50;
const MAX_PAGES: usize = 30;

/// 파일이 그대로인지 가리는 값. 하나라도 다르면 내용을 읽어 확인한다.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Stamp {
    size: i64,
    modified: i64,
    /// 파일 시스템이 스스로 적는 변경 시각. 수정 시각을 그대로 둔 채 내용을 바꿔도 달라진다.
    /// 알려 주지 않는 드라이브와, 이것을 적기 전에 색인한 문서는 0 이다.
    changed: i64,
}

impl Stamp {
    pub fn of(path: &Path) -> Option<Self> {
        let data = fs::metadata(path).ok()?;
        let modified = data.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis();
        Some(Self { size: data.len() as i64, modified: modified as i64, changed: known_change_time(path).unwrap_or(0) })
    }

    /// 크기와 수정 시각만 본 답
    pub fn looks_like(&self, other: &Self) -> bool {
        (self.size, self.modified) == (other.size, other.modified)
    }
}

#[cfg(not(test))]
use change_time as known_change_time;
#[cfg(test)]
use tests::known_change_time;

#[cfg(windows)]
fn change_time(path: &Path) -> Option<i64> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{FileBasicInfo, GetFileInformationByHandleEx, FILE_BASIC_INFO, FILE_READ_ATTRIBUTES};

    // 내용은 읽지 않으므로 다른 프로그램이 잡고 있어도 열린다.
    let file = fs::OpenOptions::new().access_mode(FILE_READ_ATTRIBUTES.0).open(path).ok()?;
    let mut info = FILE_BASIC_INFO::default();
    let size = std::mem::size_of::<FILE_BASIC_INFO>() as u32;
    unsafe { GetFileInformationByHandleEx(HANDLE(file.as_raw_handle()), FileBasicInfo, (&raw mut info).cast(), size) }.ok()?;
    Some(info.ChangeTime)
}

#[cfg(unix)]
fn change_time(path: &Path) -> Option<i64> {
    use std::os::unix::fs::MetadataExt;
    let data = fs::metadata(path).ok()?;
    Some(data.ctime() * 1_000_000_000 + data.ctime_nsec())
}

/// 내용이 이 PC에 없고 클라우드에만 있는 파일. 읽으면 내려받게 되므로 확인하느라 읽지 않는다.
#[cfg(windows)]
fn is_online_only(path: &Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, FILE_ATTRIBUTE_RECALL_ON_OPEN};
    let away = FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_RECALL_ON_OPEN;
    fs::metadata(path).is_ok_and(|data| data.file_attributes() & away.0 != 0)
}

#[cfg(unix)]
fn is_online_only(_: &Path) -> bool {
    false
}

/// `fingerprint.ts` 와 같은 고유값
fn hash_of(path: &Path) -> std::io::Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut part = vec![0; 1 << 20];
    loop {
        match file.read(&mut part)? {
            0 => break,
            read => hasher.update(&part[..read]),
        }
    }
    Ok(hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Waiting,
    Running,
    Done,
    Failed,
}

/// 색인할 때의 파일과 지금 파일의 차이
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Same,
    Changed,
    Missing,
    /// 파일은 있는데 읽지 못해 바뀌었는지 모른다.
    Unsure,
}

/// 내용까지 읽어 보려 한 결과
#[derive(Clone)]
enum Seen {
    Hash(String),
    /// 클라우드에만 있어 일부러 읽지 않음
    Away,
    /// 권한이 없거나, 다른 프로그램이 잡고 있거나, 네트워크가 끊겨 읽지 못함
    Failed { at: Instant, tries: u32 },
}

/// 읽지 못한 문서를 다시 읽어 볼 때까지
const RETRY: Duration = Duration::from_secs(120);
/// 스스로 다시 읽어 보는 횟수. 그 뒤에는 사용자가 색인이나 검색을 볼 때만 다시 읽는다.
const MOST_TRIES: u32 = 5;

#[derive(Debug, Serialize)]
pub struct Entry {
    id: i64,
    name: String,
    folder: String,
    state: State,
    error: Option<String>,
    source: Source,
    /// 글자가 하나도 없는 문서. 그림으로만 된 문서다.
    empty: bool,
    /// 글을 읽지 못해 색인에서 빠진 페이지(0부터)
    unread: Vec<u32>,
}

#[derive(Debug, Serialize)]
pub struct Status {
    /// 아직 고르지 않았으면 없다.
    enabled: Option<bool>,
    /// 회사 설정으로 꺼 두어 바꿀 수 없다.
    managed: bool,
    paused: bool,
    file: PathBuf,
    size: u64,
    excluded: Vec<PathBuf>,
    documents: Vec<Entry>,
}

#[derive(Debug, Serialize)]
pub struct Job {
    id: i64,
    name: String,
}

#[derive(Debug, Deserialize)]
pub struct PageText {
    /// 보여 줄 원래 글
    source: String,
    /// 띄어쓰기와 대소문자를 없앤, 찾을 때 쓰는 글
    folded: String,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct FoundPage {
    page: u32,
    source: String,
}

#[derive(Debug, Serialize)]
pub struct Found {
    id: i64,
    name: String,
    folder: String,
    source: Source,
    /// 찾은 페이지의 전체 수. `pages` 에는 앞의 일부만 담는다.
    total: u32,
    pages: Vec<FoundPage>,
}

/// 창에 연 문서를 색인할지
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Begin {
    /// 이 창이 맡아 색인한다.
    Job(i64),
    /// 이미 색인했다.
    Done,
    /// 꺼 두었거나 멈췄거나 다른 창이 하고 있다.
    Later,
}

struct Running {
    /// 색인하고 있는 창
    window: String,
    /// 그 창이 읽은 파일의 상태
    stamp: Option<Stamp>,
    /// 그 창이 살아 있다고 마지막으로 알린 때
    beat: Instant,
    /// 맡긴 횟수를 적은 것
    counted: bool,
}

struct Document {
    id: i64,
    path: PathBuf,
    hash: String,
    stamp: Stamp,
    state: String,
    error: Option<String>,
    empty: bool,
    unread: Vec<u32>,
}

impl Document {
    fn from_row(row: &Row) -> Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            path: PathBuf::from(row.get::<_, String>("path")?),
            hash: row.get("hash")?,
            stamp: Stamp { size: row.get("size")?, modified: row.get("modified")?, changed: row.get("changed")? },
            state: row.get("state")?,
            error: row.get("error")?,
            empty: row.get("empty")?,
            unread: serde_json::from_str(&row.get::<_, String>("unread")?).unwrap_or_default(),
        })
    }
}

fn text(part: Option<&std::ffi::OsStr>) -> String {
    part.unwrap_or_default().to_string_lossy().into_owned()
}

fn name(path: &Path) -> String {
    text(path.file_name())
}

fn folder(path: &Path) -> String {
    text(path.parent().map(Path::as_os_str))
}

pub struct Index {
    file: PathBuf,
    managed: bool,
    paused: AtomicBool,
    running: Mutex<HashMap<i64, Running>>,
    /// 맡긴 횟수에서 아직 빼지 못한 문서
    owed: Mutex<Vec<i64>>,
    database: Mutex<Connection>,
    /// 내용까지 읽어 보려 한 문서: 그때의 파일 상태와 결과
    checked: Mutex<HashMap<i64, (Option<Stamp>, Seen)>>,
    /// 내용을 읽어 확인할 문서
    doubtful: Mutex<Vec<i64>>,
    checking: AtomicBool,
    /// 읽지 못한 문서를 다시 읽을 때를 기다리는 중
    waiting: AtomicBool,
    retry: Duration,
    /// 색인에 아직 적지 못한 이름 바꾸기
    behind: Mutex<Vec<Vec<(PathBuf, PathBuf)>>>,
}

/// 읽어 본 것이 있으면 내용으로, 없으면 크기와 수정 시각으로 답한다. 그 뒤에 다시 색인했을 수 있으므로 지금의 색인과 견준다.
fn judge(document: &Document, now: Stamp, seen: Option<&Seen>) -> Source {
    let alike = now.looks_like(&document.stamp);
    match seen {
        Some(Seen::Hash(hash)) if *hash == document.hash => Source::Same,
        Some(Seen::Hash(_)) => Source::Changed,
        // 겉이 그대로라고 내용까지 그대로인 것은 아니다.
        Some(Seen::Failed { .. }) if alike => Source::Unsure,
        _ if alike => Source::Same,
        _ => Source::Changed,
    }
}

/// 겉만 보고 확실히 말할 수 있는 답
fn plainly(document: &Document, now: Stamp) -> Option<Source> {
    if now == document.stamp && now.changed != 0 {
        return Some(Source::Same);
    }
    (document.hash.is_empty() || now.size != document.stamp.size).then(|| judge(document, now, None))
}

/// 파일이 정말 지워지거나 옮겨졌는가. 서버가 꺼졌거나 드라이브를 뺀 것도 Windows 는 "없음"으로 답하므로, 드라이브나 공유 폴더의 맨 위가 열릴 때만 그렇다고 본다.
fn is_gone(path: &Path) -> bool {
    // 2: 파일이 없음, 3: 폴더가 없음
    fs::metadata(path).is_err_and(|error| matches!(error.raw_os_error(), Some(2 | 3))) && path.ancestors().last().is_some_and(|root| fs::metadata(root).is_ok())
}

impl Index {
    /// 파일이 깨졌으면 옆으로 치우고 새로 만든다. 색인 때문에 프로그램이 안 켜지면 안 된다.
    pub fn open(file: PathBuf, managed: bool) -> Result<Self> {
        if let Some(folder) = file.parent() {
            let _ = fs::create_dir_all(folder);
        }
        let database = connect(&file).or_else(|_| {
            let _ = fs::rename(&file, file.with_extension("broken"));
            connect(&file)
        })?;
        Ok(Self {
            file,
            managed,
            paused: AtomicBool::new(false),
            running: Mutex::default(),
            owed: Mutex::default(),
            checked: Mutex::default(),
            doubtful: Mutex::default(),
            checking: AtomicBool::new(false),
            waiting: AtomicBool::new(false),
            retry: RETRY,
            behind: Mutex::default(),
            database: Mutex::new(database),
        })
    }

    pub fn status(&self) -> Result<Status> {
        let documents = self.documents("ORDER BY id DESC")?;
        let running = self.running.lock().unwrap();
        let documents = documents
            .into_iter()
            .map(|document| Entry {
                id: document.id,
                name: name(&document.path),
                folder: folder(&document.path),
                state: match document.state.as_str() {
                    _ if running.contains_key(&document.id) => State::Running,
                    "done" => State::Done,
                    "failed" => State::Failed,
                    _ => State::Waiting,
                },
                source: self.source(&document),
                error: document.error,
                empty: document.empty,
                unread: document.unread,
            })
            .collect();
        Ok(Status {
            enabled: self.enabled()?,
            managed: self.managed,
            paused: self.paused(),
            size: fs::metadata(&self.file).map_or(0, |data| data.len()),
            file: self.file.clone(),
            excluded: self.excluded()?,
            documents,
        })
    }

    /// 색인한 뒤에 파일이 바뀌었는지. 겉만 보고 가릴 수 없으면 우선 크기와 수정 시각으로 답하고, 내용을 읽을 줄에 세운다.
    fn source(&self, document: &Document) -> Source {
        let now = Stamp::of(&document.path);
        match now {
            Some(now) => {
                if let Some(plain) = plainly(document, now) {
                    return plain;
                }
            }
            None if is_gone(&document.path) => return Source::Missing,
            None => (),
        }
        let seen = self.seen(document.id, now);
        let read_again = match &seen {
            None => true,
            Some(Seen::Failed { at, .. }) => at.elapsed() >= self.retry,
            Some(_) => false,
        };
        if read_again {
            self.doubt(document.id);
        }
        // 권한이 없거나 네트워크가 끊긴 것을 지워진 것으로 보지 않는다.
        now.map_or(Source::Unsure, |now| judge(document, now, seen.as_ref()))
    }

    /// 파일이 그 뒤로 그대로일 때만 읽어 둔 것을 쓴다.
    fn seen(&self, id: i64, now: Option<Stamp>) -> Option<Seen> {
        self.checked.lock().unwrap().get(&id).filter(|(stamp, _)| *stamp == now).map(|(_, seen)| seen.clone())
    }

    fn doubt(&self, id: i64) {
        let mut doubtful = self.doubtful.lock().unwrap();
        if !doubtful.contains(&id) {
            doubtful.push(id);
        }
    }

    /// 읽지 못한 문서가 있고 아무도 기다리고 있지 않으면 맡아, 얼마나 기다릴지 답한다. 기다린 뒤 `doubt_failed` 를 불러야 한다.
    pub fn start_waiting(&self) -> Option<Duration> {
        let waits = |(_, seen): &(Option<Stamp>, Seen)| match seen {
            Seen::Failed { at, tries } if *tries < MOST_TRIES => Some(self.retry.saturating_sub(at.elapsed())),
            _ => None,
        };
        let wait = self.checked.lock().unwrap().values().filter_map(waits).min()?;
        (!self.waiting.swap(true, Ordering::Relaxed)).then_some(wait)
    }

    /// 다시 읽을 때가 된 문서를 줄에 세운다.
    pub fn doubt_failed(&self) {
        let due = |seen: &Seen| matches!(seen, Seen::Failed { at, tries } if *tries < MOST_TRIES && at.elapsed() >= self.retry);
        let ids: Vec<i64> = self.checked.lock().unwrap().iter().filter(|(_, (_, seen))| due(seen)).map(|(id, _)| *id).collect();
        ids.into_iter().for_each(|id| self.doubt(id));
        self.waiting.store(false, Ordering::Relaxed);
    }

    /// 확인할 문서가 있고 아무도 하고 있지 않으면 맡는다. 맡았으면 `check` 를 불러야 한다.
    pub fn start_check(&self) -> bool {
        !self.doubtful.lock().unwrap().is_empty()
            && self.active().unwrap_or(false)
            && !self.checking.swap(true, Ordering::Relaxed)
    }

    /// 줄에 선 문서의 내용을 읽어 색인한 것과 견준다. 화면에 보인 답이 달라지면 true.
    /// 오래 걸릴 수 있어 화면을 기다리게 하는 곳에서 부르지 않는다.
    pub fn check(&self) -> bool {
        let mut differs = false;
        loop {
            let Some(id) = self.doubtful.lock().unwrap().pop() else { break };
            // 멈추거나 끄면 남은 것은 다음에 상태를 볼 때 다시 줄에 선다.
            if !self.active().unwrap_or(false) {
                self.doubtful.lock().unwrap().clear();
                break;
            }
            differs |= self.check_one(id).unwrap_or_else(|error| {
                eprintln!("문서가 바뀌었는지 확인하지 못함: {error}");
                false
            });
        }
        self.checking.store(false, Ordering::Relaxed);
        differs
    }

    fn check_one(&self, id: i64) -> Result<bool> {
        // 어디서 돌아가든 적어 둔 것을 지우거나 고친다. 다시 읽을 때가 지난 채로 남으면 쉬지 않고 되풀이한다.
        let before = self.checked.lock().unwrap().get(&id).cloned();
        let forget = || drop(self.checked.lock().unwrap().remove(&id));
        let Some(document) = self.documents(&format!("WHERE id = {id}"))?.pop() else {
            forget();
            return Ok(false);
        };
        let now = Stamp::of(&document.path);
        let (then, before) = before.map_or((now, None), |(then, seen)| (then, Some(seen)));
        let failed = || Seen::Failed { at: Instant::now(), tries: if let Some(Seen::Failed { tries, .. }) = before { tries + 1 } else { 1 } };
        let keep = |stamp: Option<Stamp>, seen: Seen| drop(self.checked.lock().unwrap().insert(id, (stamp, seen)));
        let Some(now) = now else {
            let gone = is_gone(&document.path);
            if gone { forget() } else { keep(None, failed()) }
            return Ok(gone);
        };
        // 화면에 보였을 답
        let shown = match then {
            None => Source::Unsure,
            Some(then) => judge(&document, now, before.as_ref().filter(|_| then == now)),
        };
        if let Some(plain) = plainly(&document, now) {
            forget();
            return Ok(plain != shown);
        }
        let seen = if is_online_only(&document.path) { Seen::Away } else { hash_of(&document.path).map_or_else(|_| failed(), Seen::Hash) };
        // 읽는 사이에 바뀌었으면 조금 뒤 다시 본다.
        if Stamp::of(&document.path) != Some(now) {
            keep(None, failed());
            return Ok(false);
        }
        let differs = judge(&document, now, Some(&seen)) != shown;
        let same = matches!(&seen, Seen::Hash(hash) if *hash == document.hash);
        keep(Some(now), seen);
        if same {
            // 다음부터는 겉만 보고 알 수 있다. 그사이 새로 색인했으면 그쪽이 맞다.
            self.database.lock().unwrap().execute(
                "UPDATE documents SET size = ?3, modified = ?4, changed = ?5 WHERE id = ?1 AND hash = ?2",
                params![id, document.hash, now.size, now.modified, now.changed],
            )?;
        }
        Ok(differs)
    }

    pub fn enabled(&self) -> Result<Option<bool>> {
        if self.managed {
            return Ok(Some(false));
        }
        Ok(self.setting("enabled")?.map(|value| value == "1"))
    }

    /// 끄면 하던 문서도 놓는다. 저장하기 직전이던 결과는 `save` 가 버린다.
    pub fn enable(&self, on: bool) -> Result<()> {
        self.set("enabled", if on { "1" } else { "0" })?;
        if !on {
            self.let_go(|_| true);
        }
        Ok(())
    }

    /// 지금 색인을 해도 되는가
    pub fn active(&self) -> Result<bool> {
        Ok(!self.paused() && self.enabled()? == Some(true))
    }

    /// 멈추면 하던 문서도 놓는다. 다시 시작하면 그 문서부터 새로 읽는다.
    pub fn pause(&self, on: bool) {
        self.paused.store(on, Ordering::Relaxed);
        if on {
            self.let_go(|_| true);
        }
    }

    pub fn beat(&self, window: &str) {
        for job in self.running.lock().unwrap().values_mut().filter(|job| job.window == window) {
            job.beat = Instant::now();
        }
    }

    /// 하던 색인을 놓는다. 화면이 멈추지 않았는데 사용자가 멈추거나 닫은 것이면 맡긴 횟수에서 뺀다.
    fn let_go(&self, which: impl Fn(&Running) -> bool) {
        let mut running = self.running.lock().unwrap();
        let ids: Vec<i64> = running.iter().filter(|(_, job)| which(job)).map(|(id, _)| *id).collect();
        for id in ids {
            let Some(job) = running.remove(&id) else { continue };
            if job.counted && job.beat.elapsed() < ALIVE {
                self.owed.lock().unwrap().push(id);
            }
        }
        if let Err(error) = self.give_back() {
            eprintln!("맡긴 횟수를 빼지 못함, 다음 문서를 맡기기 전에 다시 함: {error}");
        }
    }

    /// 맡긴 횟수를 뺀다. 적지 못한 것은 남겨 두었다가 다시 뺀다.
    fn give_back(&self) -> Result<()> {
        let mut owed = self.owed.lock().unwrap();
        while let Some(id) = owed.last() {
            self.database.lock().unwrap().execute("UPDATE documents SET tries = MAX(tries - 1, 0) WHERE id = ?1", [id])?;
            owed.pop();
        }
        Ok(())
    }

    pub fn exclude(&self, folder: PathBuf) -> Result<()> {
        for document in self.documents("")? {
            if document.path.starts_with(&folder) {
                self.remove(document.id)?;
            }
        }
        let mut folders = self.excluded()?;
        if !folders.contains(&folder) {
            folders.push(folder);
        }
        self.set("excluded", &serde_json::to_string(&folders).unwrap_or_default())
    }

    pub fn include(&self, folder: &Path) -> Result<()> {
        let mut folders = self.excluded()?;
        folders.retain(|other| other != folder);
        self.set("excluded", &serde_json::to_string(&folders).unwrap_or_default())
    }

    /// 색인할 문서로 올려 둔다. 이미 있으면 그대로 둔다.
    pub fn add(&self, path: &Path) -> Result<()> {
        if self.allows(path)? {
            self.database.lock().unwrap().execute(
                "INSERT OR IGNORE INTO documents (path, hash, size, modified, state) VALUES (?1, '', 0, 0, 'waiting')",
                [path.to_string_lossy()],
            )?;
        }
        Ok(())
    }

    /// 창에 연 문서를 색인에 맞춘다. 새로 색인해야 하면 그 번호를 돌려주고 이 창이 맡은 것으로 적는다.
    pub fn begin(&self, path: &Path, hash: &str, stamp: Option<Stamp>, window: &str) -> Result<Begin> {
        if !self.allows(path)? {
            return Ok(Begin::Later);
        }
        self.follow_move(path, hash)?;
        self.add(path)?;
        let Some(document) = self.find(path)? else { return Ok(Begin::Later) };
        if document.state == "done" && document.hash == hash {
            if let Some(stamp) = stamp {
                self.database.lock().unwrap().execute(
                    "UPDATE documents SET size = ?2, modified = ?3, changed = ?4 WHERE id = ?1",
                    params![document.id, stamp.size, stamp.modified, stamp.changed],
                )?;
            }
            return Ok(Begin::Done);
        }
        let mut running = self.running.lock().unwrap();
        // 자물쇠를 쥐고 보아야, 끄거나 멈추면서 비운 뒤에 다시 올리지 않는다.
        if !self.active()? || running.contains_key(&document.id) {
            return Ok(Begin::Later);
        }
        running.insert(document.id, Running { window: window.to_owned(), stamp, beat: Instant::now(), counted: false });
        Ok(Begin::Job(document.id))
    }

    pub fn paused(&self) -> bool {
        self.paused.load(Ordering::Relaxed)
    }

    /// 창 없이 색인할 다음 문서. 한 번에 하나만 맡긴다.
    pub fn next(&self, window: &str) -> Result<Option<Job>> {
        let waiting = self.documents("WHERE state = 'waiting' ORDER BY id")?;
        let mut running = self.running.lock().unwrap();
        if !self.active()? || !running.is_empty() {
            return Ok(None);
        }
        // 빼지 못한 채 맡기면 멀쩡한 문서를 멈춘 것으로 볼 수 있다.
        self.give_back()?;
        for document in waiting.into_iter().filter(|document| document.path.is_file()) {
            if !self.try_again(document.id)? {
                continue;
            }
            running.insert(document.id, Running { window: window.to_owned(), stamp: None, beat: Instant::now(), counted: true });
            return Ok(Some(Job { id: document.id, name: name(&document.path) }));
        }
        Ok(None)
    }

    /// 맡긴 횟수를 미리 적는다. 색인하다 화면이 멈추거나 꺼지면 끝을 적을 수 없기 때문이다. 이미 다 썼으면 실패로 남긴다.
    fn try_again(&self, id: i64) -> Result<bool> {
        let database = self.database.lock().unwrap();
        let counted = database.execute("UPDATE documents SET tries = tries + 1 WHERE id = ?1 AND tries < ?2", params![id, TRIES])?;
        if counted == 0 {
            database.execute("UPDATE documents SET state = 'failed', error = '읽다가 멈춰 그만두었습니다' WHERE id = ?1", [id])?;
        }
        Ok(counted > 0)
    }

    /// 맡은 문서의 내용. 맡지 않은 창에는 주지 않는다.
    pub fn read(&self, id: i64, window: &str) -> std::result::Result<Vec<u8>, String> {
        let path = self.path(id).map_err(|e| e.to_string())?.ok_or("색인에 없는 문서")?;
        let mut running = self.running.lock().unwrap();
        let job = running.get_mut(&id).filter(|job| job.window == window).ok_or("이 창이 맡지 않은 문서")?;
        job.stamp = Stamp::of(&path);
        drop(running);
        fs::read(path).map_err(|e| e.to_string())
    }

    /// 저장하지 못하면 맡은 채로 두어, 창이 `fail` 로 까닭을 남기게 한다.
    pub fn save(&self, id: i64, window: &str, hash: &str, pages: &[PageText], unread: &[u32]) -> Result<()> {
        let Some(stamp) = self.stamp_of(id, window) else { return Ok(()) };
        self.write(id, hash, stamp, pages, unread)?;
        self.release(id, window);
        Ok(())
    }

    fn write(&self, id: i64, hash: &str, stamp: Stamp, pages: &[PageText], unread: &[u32]) -> Result<()> {
        let mut database = self.database.lock().unwrap();
        // 색인하는 동안 색인을 껐거나 이 문서를 지웠으면 버린다. 끄고 지우는 일도 같은 자물쇠를 쓴다.
        let wanted: bool = database.query_row(
            "SELECT EXISTS (SELECT 1 FROM documents WHERE id = ?1)
                AND EXISTS (SELECT 1 FROM settings WHERE key = 'enabled' AND value = '1')",
            [id],
            |row| row.get(0),
        )?;
        if !wanted {
            return Ok(());
        }
        let change = database.transaction()?;
        change.execute("DELETE FROM pages WHERE document = ?1", [id])?;
        {
            let mut insert =
                change.prepare("INSERT INTO pages (document, page, source, folded) VALUES (?1, ?2, ?3, ?4)")?;
            for (number, page) in pages.iter().enumerate().filter(|(_, page)| !page.folded.is_empty()) {
                insert.execute(params![id, number as i64, page.source, page.folded])?;
            }
        }
        change.execute(
            "UPDATE documents SET hash = ?2, size = ?3, modified = ?4, state = 'done', error = NULL, tries = 0, empty = ?5, unread = ?6,
                changed = ?7
             WHERE id = ?1",
            params![
                id,
                hash,
                stamp.size,
                stamp.modified,
                unread.is_empty() && pages.iter().all(|page| page.folded.is_empty()),
                serde_json::to_string(unread).unwrap_or_default(),
                stamp.changed,
            ],
        )?;
        change.commit()
    }

    pub fn fail(&self, id: i64, window: &str, reason: &str) -> Result<()> {
        let Some(stamp) = self.stamp_of(id, window) else { return Ok(()) };
        // 까닭을 적지 못하더라도 놓아야 다른 문서가 기다리지 않는다.
        self.release(id, window);
        self.database.lock().unwrap().execute(
            "UPDATE documents SET state = 'failed', error = ?2, tries = 0, size = ?3, modified = ?4, changed = ?5 WHERE id = ?1",
            params![id, reason, stamp.size, stamp.modified, stamp.changed],
        )?;
        Ok(())
    }

    /// 실패했거나 일부 페이지를 읽지 못한 문서를 다시 줄에 세운다.
    pub fn retry(&self, id: i64) -> Result<()> {
        self.database.lock().unwrap().execute("UPDATE documents SET state = 'waiting', error = NULL, tries = 0 WHERE id = ?1", [id])?;
        Ok(())
    }

    /// 하던 색인을 그만둔다. 문서는 기다리는 상태로 남아 다음에 이어진다.
    fn release(&self, id: i64, window: &str) {
        self.running.lock().unwrap().retain(|other, job| *other != id || job.window != window);
    }

    /// 이 창이 맡은 문서를 읽었을 때의 상태. 맡지 않았으면 없다.
    fn stamp_of(&self, id: i64, window: &str) -> Option<Stamp> {
        let running = self.running.lock().unwrap();
        let job = running.get(&id).filter(|job| job.window == window)?;
        Some(job.stamp.unwrap_or_default())
    }

    /// 창이 닫히면 그 창이 맡은 색인을 놓는다.
    pub fn forget_window(&self, window: &str) {
        self.let_go(|job| job.window == window);
    }

    pub fn remove(&self, id: i64) -> Result<()> {
        self.running.lock().unwrap().remove(&id);
        self.database.lock().unwrap().execute("DELETE FROM documents WHERE id = ?1", [id])?;
        Ok(())
    }

    /// 이름을 바꾼 문서들을 한꺼번에 따라간다. 이름을 서로 넘겨받아도 겹치지 않게 잠시 다른 자리에 둔다.
    pub fn follow(&self, moves: &[(PathBuf, PathBuf)]) -> Result<()> {
        self.behind.lock().unwrap().push(moves.to_vec());
        self.settle()
    }

    /// 적지 못한 이름 바꾸기를 바꾼 차례대로 다시 적는다.
    pub fn settle(&self) -> Result<()> {
        let mut behind = self.behind.lock().unwrap();
        while let Some(moves) = behind.first() {
            self.write_moves(moves)?;
            behind.remove(0);
        }
        Ok(())
    }

    fn write_moves(&self, moves: &[(PathBuf, PathBuf)]) -> Result<()> {
        let mut database = self.database.lock().unwrap();
        let change = database.transaction()?;
        for (n, (from, _)) in moves.iter().enumerate() {
            change.execute("UPDATE documents SET path = ?2 WHERE path = ?1", params![from.to_string_lossy(), format!("|{n}")])?;
        }
        for (n, (_, to)) in moves.iter().enumerate() {
            // 그 이름을 쓰던 문서는 이제 없다.
            change.execute("DELETE FROM documents WHERE path = ?1", [to.to_string_lossy()])?;
            change.execute("UPDATE documents SET path = ?2 WHERE path = ?1", params![format!("|{n}"), to.to_string_lossy()])?;
        }
        change.commit()
    }

    /// 저장한 글을 모두 지우고 파일 크기도 줄인다. 켜고 끈 설정과 제외 폴더는 남긴다.
    pub fn clear(&self) -> Result<()> {
        self.running.lock().unwrap().clear();
        let database = self.database.lock().unwrap();
        database.execute_batch("DELETE FROM documents;")?;
        // 지운 글은 이미 덮어썼다(secure_delete). 파일을 줄이지 못한 것은 실패가 아니다.
        if let Err(error) = database.execute_batch("VACUUM;") {
            eprintln!("색인 파일을 줄이지 못함: {error}");
        }
        Ok(())
    }

    pub fn path(&self, id: i64) -> Result<Option<PathBuf>> {
        let database = self.database.lock().unwrap();
        database
            .query_row("SELECT path FROM documents WHERE id = ?1", [id], |row| row.get::<_, String>(0))
            .optional()
            .map(|path| path.map(PathBuf::from))
    }

    /// `wanted` 가 든 페이지를 문서별로 묶는다. `first` 가 든 페이지를 앞에 둔다(조문 제목).
    pub fn search(&self, wanted: &str, first: &str) -> Result<Vec<Found>> {
        if wanted.is_empty() {
            return Ok(Vec::new());
        }
        let documents = self.documents("WHERE state = 'done' OR hash <> '' ORDER BY id DESC")?;
        let database = self.database.lock().unwrap();
        let mut count = database.prepare("SELECT count(*) FROM pages WHERE document = ?1 AND instr(folded, ?2) > 0")?;
        let mut pages = database.prepare(
            "SELECT page, source FROM pages WHERE document = ?1 AND instr(folded, ?2) > 0
             ORDER BY instr(folded, ?3) = 0, page LIMIT ?4",
        )?;
        let mut found = Vec::new();
        for document in documents {
            let total: u32 = count.query_row(params![document.id, wanted], |row| row.get(0))?;
            if total == 0 {
                continue;
            }
            let pages = pages
                .query_map(params![document.id, wanted, first, MAX_PAGES as i64], |row| {
                    Ok(FoundPage { page: row.get(0)?, source: row.get(1)? })
                })?
                .collect::<Result<_>>()?;
            found.push(Found {
                id: document.id,
                name: name(&document.path),
                folder: folder(&document.path),
                source: self.source(&document),
                total,
                pages,
            });
            if found.len() == MAX_DOCUMENTS {
                break;
            }
        }
        Ok(found)
    }

    fn allows(&self, path: &Path) -> Result<bool> {
        Ok(self.enabled()? == Some(true) && !self.excluded()?.iter().any(|folder| path.starts_with(folder)))
    }

    /// 내용이 같은데 원래 자리에 없는 문서가 있으면 옮긴 것으로 본다.
    fn follow_move(&self, path: &Path, hash: &str) -> Result<()> {
        if self.find(path)?.is_some() {
            return Ok(());
        }
        let moved = self
            .documents(&format!("WHERE hash = '{}'", hash.replace('\'', "")))?
            .into_iter()
            .find(|document| !document.path.exists());
        if let Some(document) = moved {
            self.database
                .lock()
                .unwrap()
                .execute("UPDATE documents SET path = ?2 WHERE id = ?1", params![document.id, path.to_string_lossy()])?;
        }
        Ok(())
    }

    fn find(&self, path: &Path) -> Result<Option<Document>> {
        Ok(self.documents("")?.into_iter().find(|document| document.path == path))
    }

    fn documents(&self, rest: &str) -> Result<Vec<Document>> {
        let database = self.database.lock().unwrap();
        let mut query = database.prepare(&format!("SELECT * FROM documents {rest}"))?;
        let documents = query.query_map([], Document::from_row)?.collect();
        documents
    }

    fn excluded(&self) -> Result<Vec<PathBuf>> {
        let stored = self.setting("excluded")?.unwrap_or_default();
        Ok(serde_json::from_str(&stored).unwrap_or_default())
    }

    fn setting(&self, key: &str) -> Result<Option<String>> {
        let database = self.database.lock().unwrap();
        database.query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| row.get(0)).optional()
    }

    fn set(&self, key: &str, value: &str) -> Result<()> {
        self.database.lock().unwrap().execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)", [key, value])?;
        Ok(())
    }
}

fn connect(file: &Path) -> Result<Connection> {
    let database = Connection::open(file)?;
    let version: i32 = database.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version == 1 {
        database.execute_batch("ALTER TABLE documents ADD COLUMN unread TEXT NOT NULL DEFAULT '[]';")?;
    }
    if version == 1 || version == 2 {
        database.execute_batch("ALTER TABLE documents ADD COLUMN changed INTEGER NOT NULL DEFAULT 0;")?;
    }
    if (1..=3).contains(&version) {
        database.execute_batch("ALTER TABLE documents ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;")?;
    } else if version != VERSION {
        database.execute_batch("DROP TABLE IF EXISTS pages; DROP TABLE IF EXISTS documents;")?;
    }
    database.execute_batch(&format!(
        "PRAGMA journal_mode = TRUNCATE;
         PRAGMA secure_delete = ON;
         PRAGMA foreign_keys = ON;
         PRAGMA user_version = {VERSION};
         CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS documents (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             path TEXT NOT NULL UNIQUE,
             hash TEXT NOT NULL,
             size INTEGER NOT NULL,
             modified INTEGER NOT NULL,
             state TEXT NOT NULL,
             error TEXT,
             empty INTEGER NOT NULL DEFAULT 0,
             unread TEXT NOT NULL DEFAULT '[]',
             changed INTEGER NOT NULL DEFAULT 0,
             tries INTEGER NOT NULL DEFAULT 0
         );
         CREATE TABLE IF NOT EXISTS pages (
             document INTEGER NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
             page INTEGER NOT NULL,
             source TEXT NOT NULL,
             folded TEXT NOT NULL,
             PRIMARY KEY (document, page)
         );"
    ))?;
    Ok(database)
}

#[cfg(test)]
mod tests {
    use super::*;

    const WINDOW: &str = "doc-0";

    thread_local! {
        /// 변경 시각을 알려 주지 않는 드라이브처럼 답하게 한다.
        static NO_CHANGE_TIME: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    pub fn known_change_time(path: &Path) -> Option<i64> {
        if NO_CHANGE_TIME.get() { None } else { change_time(path) }
    }

    fn index(name: &str) -> (Index, PathBuf) {
        let folder = std::env::temp_dir().join(format!("n-office-index-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        let index = Index::open(folder.join("index.db"), false).unwrap();
        index.enable(true).unwrap();
        (index, folder)
    }

    fn page(text: &str) -> PageText {
        PageText { source: text.into(), folded: text.replace(' ', "") }
    }

    fn put(index: &Index, path: &Path, hash: &str, pages: &[PageText]) {
        let id = begin(index, path, hash);
        index.save(id, WINDOW, hash, pages, &[]).unwrap();
    }

    fn begin(index: &Index, path: &Path, hash: &str) -> i64 {
        match index.begin(path, hash, Stamp::of(path), WINDOW).unwrap() {
            Begin::Job(id) => id,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn nothing_is_kept_until_the_user_agrees() {
        let (index, folder) = index("consent");
        index.set("enabled", "0").unwrap();
        assert_eq!(index.begin(&folder.join("a.hwp"), "1", None, WINDOW).unwrap(), Begin::Later);
        assert!(index.status().unwrap().documents.is_empty());
        let managed = Index::open(folder.join("managed.db"), true).unwrap();
        managed.enable(true).unwrap();
        assert_eq!(managed.enabled().unwrap(), Some(false));
    }

    #[test]
    fn finds_pages_and_reports_changed_and_missing_files() {
        let (index, folder) = index("search");
        let path = folder.join("규정.hwp");
        fs::write(&path, b"1").unwrap();
        put(&index, &path, "1", &[page("표지"), page("제14조에 따라 제15조를 본다"), page("제15조(신규 상장)")]);
        let found = index.search("15조", "제15조(").unwrap();
        assert_eq!((found[0].total, found[0].pages[0].page), (2, 2));
        assert_eq!(found[0].source, Source::Same);
        assert!(index.search("없는말", "").unwrap().is_empty());
        assert_eq!(index.begin(&path, "1", Stamp::of(&path), WINDOW).unwrap(), Begin::Done);
        fs::write(&path, b"22").unwrap();
        assert_eq!(index.search("표지", "").unwrap()[0].source, Source::Changed);
        fs::remove_file(&path).unwrap();
        assert_eq!(index.search("표지", "").unwrap()[0].source, Source::Missing);
    }

    #[test]
    fn moved_file_keeps_its_record_and_changed_file_replaces_its_pages() {
        let (index, folder) = index("moved");
        let (old, new) = (folder.join("a.hwp"), folder.join("b.hwp"));
        fs::write(&old, b"1").unwrap();
        put(&index, &old, "1", &[page("처음 글")]);
        fs::rename(&old, &new).unwrap();
        assert_eq!(index.begin(&new, "1", Stamp::of(&new), WINDOW).unwrap(), Begin::Done);
        assert_eq!(index.status().unwrap().documents.len(), 1);
        put(&index, &new, "2", &[page("고친 글")]);
        assert!(index.search("처음글", "").unwrap().is_empty());
        assert_eq!(index.search("고친글", "").unwrap().len(), 1);
    }

    #[test]
    fn interrupted_work_waits_and_resumes_after_restart() {
        let (index, folder) = index("resume");
        let path = folder.join("a.hwp");
        fs::write(&path, b"1").unwrap();
        begin(&index, &path, "1");
        assert!(index.next("doc-1").unwrap().is_none());
        assert_eq!(index.status().unwrap().documents[0].state, State::Running);
        let file = index.file.clone();
        drop(index);
        let index = Index::open(file, false).unwrap();
        assert_eq!(index.status().unwrap().documents[0].state, State::Waiting);
        index.pause(true);
        assert!(index.next(WINDOW).unwrap().is_none());
        index.pause(false);
        let job = index.next(WINDOW).unwrap().unwrap();
        assert!(index.read(job.id, "doc-9").is_err());
        assert_eq!(index.read(job.id, WINDOW).unwrap(), b"1");
        index.forget_window(WINDOW);
        // 창이 닫힌 뒤 늦게 온 결과는 버린다.
        index.save(job.id, WINDOW, "1", &[page("글")], &[]).unwrap();
        assert_eq!(index.status().unwrap().documents[0].state, State::Waiting);
        let job = index.next(WINDOW).unwrap().unwrap();
        index.fail(job.id, WINDOW, "암호").unwrap();
        assert_eq!(index.status().unwrap().documents[0].state, State::Failed);
        assert!(index.next(WINDOW).unwrap().is_none());
    }

    #[test]
    fn excluded_and_cleared_text_is_gone() {
        let (index, folder) = index("exclude");
        let path = folder.join("딜").join("a.hwp");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"1").unwrap();
        put(&index, &path, "1", &[page("비밀 글")]);
        index.exclude(folder.join("딜")).unwrap();
        assert!(index.search("비밀글", "").unwrap().is_empty());
        assert_eq!(index.begin(&path, "1", None, WINDOW).unwrap(), Begin::Later);
        index.include(&folder.join("딜")).unwrap();
        put(&index, &path, "1", &[page("비밀 글")]);
        index.clear().unwrap();
        let file = fs::read(&index.file).unwrap();
        assert!(!file.windows("비밀".len()).any(|part| part == "비밀".as_bytes()));
        assert_eq!(index.enabled().unwrap(), Some(true));
    }

    #[test]
    fn broken_file_is_replaced() {
        let (index, folder) = index("broken");
        drop(index);
        fs::write(folder.join("index.db"), "깨진 파일".repeat(200)).unwrap();
        let index = Index::open(folder.join("index.db"), false).unwrap();
        assert_eq!(index.enabled().unwrap(), None);
    }

    #[test]
    fn turning_off_drops_work_in_progress() {
        let (index, folder) = index("off");
        let path = folder.join("a.hwp");
        fs::write(&path, b"1").unwrap();
        let id = begin(&index, &path, "1");
        index.enable(false).unwrap();
        index.save(id, WINDOW, "1", &[page("늦은 글")], &[]).unwrap();
        assert!(index.search("늦은글", "").unwrap().is_empty());
        assert_eq!(index.status().unwrap().documents[0].state, State::Waiting);
        // 맡은 것을 확인한 직후에 꺼도 쓰지 않는다.
        index.write(id, "1", Stamp::default(), &[page("늦은 글")], &[]).unwrap();
        assert!(index.search("늦은글", "").unwrap().is_empty());
        index.enable(true).unwrap();
        assert!(index.next(WINDOW).unwrap().is_some());
        // 저장하는 사이에 모두 지워도 되살아나지 않는다.
        index.clear().unwrap();
        index.write(id, "1", Stamp::default(), &[page("늦은 글")], &[]).unwrap();
        assert!(index.status().unwrap().documents.is_empty());
    }

    #[test]
    fn failed_save_can_be_reported_and_does_not_block_others() {
        let (index, folder) = index("unsaved");
        for name in ["a.hwp", "b.hwp"] {
            fs::write(folder.join(name), b"1").unwrap();
            index.add(&folder.join(name)).unwrap();
        }
        let break_pages = "CREATE TRIGGER broken BEFORE INSERT ON pages BEGIN SELECT RAISE(ABORT, 'x'); END;";
        index.database.lock().unwrap().execute_batch(break_pages).unwrap();
        let first = index.next(WINDOW).unwrap().unwrap().id;
        assert!(index.save(first, WINDOW, "1", &[page("글")], &[]).is_err());
        index.fail(first, WINDOW, "저장하지 못했습니다").unwrap();
        let second = index.next(WINDOW).unwrap().unwrap().id;
        assert_ne!(first, second);
        // 까닭조차 적지 못해도 맡은 것은 놓는다.
        index.database.lock().unwrap().execute_batch("ALTER TABLE documents RENAME TO away;").unwrap();
        assert!(index.fail(second, WINDOW, "저장하지 못했습니다").is_err());
        assert!(index.running.lock().unwrap().is_empty());
        index.database.lock().unwrap().execute_batch("ALTER TABLE away RENAME TO documents; DROP TRIGGER broken;").unwrap();
        index.retry(first).unwrap();
        let again = index.next(WINDOW).unwrap().unwrap().id;
        index.save(again, WINDOW, "1", &[page("글")], &[]).unwrap();
        assert_eq!(index.search("글", "").unwrap().len(), 1);
    }

    #[test]
    fn unread_pages_are_not_taken_for_empty_ones() {
        let (index, folder) = index("unread");
        let path = folder.join("a.hwp");
        fs::write(&path, b"1").unwrap();
        let id = begin(&index, &path, "1");
        index.save(id, WINDOW, "1", &[page(""), page("")], &[1]).unwrap();
        let document = index.status().unwrap().documents.remove(0);
        assert_eq!((document.empty, document.unread), (false, vec![1]));
        index.retry(id).unwrap();
        assert_eq!(index.next(WINDOW).unwrap().unwrap().id, id);
    }

    #[test]
    fn a_document_that_never_finishes_is_given_up() {
        let (index, folder) = index("stuck");
        for name in ["a.docx", "b.docx"] {
            fs::write(folder.join(name), b"1").unwrap();
            index.add(&folder.join(name)).unwrap();
        }
        let first = index.next(WINDOW).unwrap().unwrap().id;
        let file = index.file.clone();
        drop(index);
        // 멈춘 채 꺼졌다가 다시 켬
        let index = Index::open(file, false).unwrap();
        assert_eq!(index.next(WINDOW).unwrap().unwrap().id, first);
        // 멈춘 화면을 닫음
        let Some(silent) = Instant::now().checked_sub(ALIVE) else { return };
        index.running.lock().unwrap().get_mut(&first).unwrap().beat = silent;
        index.forget_window(WINDOW);
        let second = index.next(WINDOW).unwrap().unwrap().id;
        assert_ne!(second, first);
        // 멀쩡한 화면을 닫거나 잠시 멈춘 것은 세지 않는다.
        for _ in 0..3 {
            index.running.lock().unwrap().get_mut(&second).unwrap().beat = silent;
            index.beat(WINDOW);
            index.forget_window(WINDOW);
            assert_eq!(index.next(WINDOW).unwrap().unwrap().id, second);
            index.pause(true);
            index.pause(false);
            assert_eq!(index.next(WINDOW).unwrap().unwrap().id, second);
        }
        // 횟수를 빼지 못하는 동안에는 맡기지 않고, 적을 수 있게 되면 뺀 다음 맡긴다.
        let read_only = |on: bool| index.database.lock().unwrap().pragma_update(None, "query_only", on).unwrap();
        for _ in 0..3 {
            read_only(true);
            index.forget_window(WINDOW);
            assert!(index.next(WINDOW).is_err());
            read_only(false);
            assert_eq!(index.next(WINDOW).unwrap().unwrap().id, second);
        }
        index.forget_window(WINDOW);
        index.retry(first).unwrap();
        assert_eq!(index.next(WINDOW).unwrap().unwrap().id, first);
    }

    #[test]
    fn index_of_the_previous_version_is_kept() {
        let (index, folder) = index("upgrade");
        let path = folder.join("a.hwp");
        fs::write(&path, b"1").unwrap();
        put(&index, &path, "1", &[page("예전 글")]);
        index.database.lock().unwrap().execute_batch("ALTER TABLE documents DROP COLUMN unread; ALTER TABLE documents DROP COLUMN changed; ALTER TABLE documents DROP COLUMN tries; PRAGMA user_version = 1;").unwrap();
        let file = index.file.clone();
        drop(index);
        let index = Index::open(file, false).unwrap();
        assert_eq!(index.search("예전글", "").unwrap().len(), 1);
        assert!(index.status().unwrap().documents[0].unread.is_empty());
    }

    fn source_of(index: &Index, path: &Path) -> Source {
        index.status().unwrap().documents.into_iter().find(|it| Path::new(&it.folder).join(&it.name) == path).unwrap().source
    }

    /// 화면이 상태를 물은 뒤 뒤에서 확인하는 데까지
    fn check(index: &Index) -> bool {
        index.start_check() && index.check()
    }

    fn put_file(index: &Index, path: &Path, text: &str) -> std::time::SystemTime {
        fs::write(path, text).unwrap();
        put(index, path, &hash_of(path).unwrap(), &[page(text)]);
        fs::metadata(path).unwrap().modified().unwrap()
    }

    fn set_time(path: &Path, time: std::time::SystemTime) {
        fs::File::options().write(true).open(path).unwrap().set_modified(time).unwrap();
    }

    /// 크기와 수정 시각이 같게 내용만 바꾼 파일을 알아보는가
    fn replaced_file_is_noticed(index: &Index, folder: &Path) {
        let (over, swapped) = (folder.join("덮어쓴 것.hwp"), folder.join("바꿔 넣은 것.hwp"));
        for path in [&over, &swapped] {
            let time = put_file(index, path, "처음 글");
            assert_eq!(source_of(index, path), Source::Same);
            assert!(!index.start_check());
            std::thread::sleep(Duration::from_millis(50));
            if path == &over {
                fs::write(path, "바뀐 글").unwrap();
            } else {
                let other = folder.join("새 파일");
                fs::write(&other, "바뀐 글").unwrap();
                fs::rename(other, path).unwrap();
            }
            set_time(path, time);
            assert!(Stamp::of(path).unwrap().looks_like(&index.find(path).unwrap().unwrap().stamp));
            source_of(index, path);
            assert!(check(index));
            assert_eq!(source_of(index, path), Source::Changed);
            assert_eq!(index.search("처음글", "").unwrap().iter().find(|it| it.name == name(path)).unwrap().source, Source::Changed);
            // 한 번 읽은 것은 다시 읽지 않는다.
            assert!(!index.start_check());
            // 열어서 다시 색인하면 제대로 돌아온다.
            put(index, path, &hash_of(path).unwrap(), &[page("바뀐 글")]);
            assert_eq!(source_of(index, path), Source::Same);
        }
    }

    #[test]
    fn file_replaced_with_the_same_size_and_time_is_noticed() {
        let (index, folder) = index("replaced");
        replaced_file_is_noticed(&index, &folder);
    }

    /// 이 PC의 관리용 공유를 거쳐 네트워크 드라이브와 같은 길(SMB)로 본다.
    #[cfg(windows)]
    #[test]
    fn file_replaced_on_a_network_drive_is_noticed() {
        let (index, folder) = index("network");
        let local = folder.to_str().unwrap();
        let shared = PathBuf::from(format!(r"\\localhost\{}${}", &local[..1], &local[2..]));
        if !shared.is_dir() && std::env::var_os("CI").is_none() {
            return;
        }
        replaced_file_is_noticed(&index, &shared);
        // 다른 PC가 바꾼 것처럼 공유를 거치지 않고 바꾼다.
        let time = put_file(&index, &shared.join("남이 바꾼 것.hwp"), "처음 글");
        std::thread::sleep(Duration::from_millis(50));
        fs::write(folder.join("남이 바꾼 것.hwp"), "바뀐 글").unwrap();
        set_time(&folder.join("남이 바꾼 것.hwp"), time);
        source_of(&index, &shared.join("남이 바꾼 것.hwp"));
        check(&index);
        assert_eq!(source_of(&index, &shared.join("남이 바꾼 것.hwp")), Source::Changed);
    }

    #[test]
    fn untouched_content_is_not_called_changed() {
        let (index, folder) = index("touched");
        let path = folder.join("a.hwp");
        let time = put_file(&index, &path, "그대로");
        set_time(&path, time + Duration::from_secs(60));
        assert_eq!(source_of(&index, &path), Source::Changed);
        assert!(check(&index));
        assert_eq!(source_of(&index, &path), Source::Same);
        // 확인한 상태를 적어 두어 다시 켜도 읽지 않는다.
        let file = index.file.clone();
        drop(index);
        let index = Index::open(file, false).unwrap();
        assert_eq!(source_of(&index, &path), Source::Same);
        assert!(!index.start_check());
        // 멈춘 동안에는 읽지 않는다.
        set_time(&path, time);
        source_of(&index, &path);
        index.pause(true);
        assert!(!index.start_check());
    }

    #[test]
    fn documents_without_a_change_time_are_read_once() {
        let (index, folder) = index("unknown");
        let path = folder.join("a.hwp");
        put_file(&index, &path, "그대로");
        index.database.lock().unwrap().execute("UPDATE documents SET changed = 0", []).unwrap();
        assert_eq!(source_of(&index, &path), Source::Same);
        assert!(index.start_check());
        assert!(!index.check());
        assert_eq!(source_of(&index, &path), Source::Same);
        assert!(!index.start_check());
    }

    #[test]
    fn drive_without_change_times_follows_a_new_index() {
        NO_CHANGE_TIME.set(true);
        let (index, folder) = index("usb");
        let path = folder.join("a.hwp");
        let time = put_file(&index, &path, "처음 글");
        fs::write(&path, "바뀐 글").unwrap();
        set_time(&path, time + Duration::from_secs(60));
        assert_eq!(source_of(&index, &path), Source::Changed);
        assert!(!check(&index));
        assert_eq!(source_of(&index, &path), Source::Changed);
        put(&index, &path, &hash_of(&path).unwrap(), &[page("바뀐 글")]);
        assert_eq!(source_of(&index, &path), Source::Same);
        assert!(!index.start_check());
    }

    /// 다른 프로그램이 잡고 있거나 권한이 없어 내용을 읽지 못하게 해 두고 한다.
    fn while_unreadable(path: &Path, act: impl FnOnce()) {
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let _held = fs::OpenOptions::new().read(true).share_mode(0).open(path).unwrap();
            act();
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let allow = |mode| fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
            allow(0);
            // 관리자는 권한과 상관없이 읽는다.
            if hash_of(path).is_err() {
                act();
            }
            allow(0o644);
        }
    }

    #[test]
    fn unreadable_document_is_not_called_unchanged_and_is_read_again() {
        let (mut index, folder) = index("held");
        let path = folder.join("a.hwp");
        let time = put_file(&index, &path, "처음 글");
        fs::write(&path, "바뀐 글").unwrap();
        set_time(&path, time);
        while_unreadable(&path, || {
            source_of(&index, &path);
            assert!(check(&index));
            assert_eq!(source_of(&index, &path), Source::Unsure);
            // 다시 읽을 때가 되기 전에는 읽지 않고, 기다리는 일은 하나만 맡는다.
            assert!(!index.start_check());
            assert!(index.start_waiting().is_some_and(|wait| wait > Duration::ZERO));
            assert!(index.start_waiting().is_none());
            index.doubt_failed();
            assert!(!index.start_check());
            // 때가 되면 스스로 다시 읽되, 계속 안 되면 그만둔다.
            index.retry = Duration::ZERO;
            for _ in 1..MOST_TRIES {
                assert!(index.start_waiting().is_some());
                index.doubt_failed();
                assert!(!check(&index));
            }
            assert!(index.start_waiting().is_none());
        });
        // 읽을 수 있게 되면 화면을 볼 때 바로잡는다.
        source_of(&index, &path);
        check(&index);
        assert_eq!(source_of(&index, &path), Source::Changed);
        assert!(index.start_waiting().is_none());
    }

    #[test]
    fn waiting_ends_when_the_unread_document_is_gone() {
        let (mut index, folder) = index("held-gone");
        index.retry = Duration::ZERO;
        let paths = [folder.join("지움.hwp"), folder.join("뺌.hwp")];
        for (path, [old, new]) in paths.iter().zip([["하나 글", "하나 말"], ["둘째 글", "둘째 말"]]) {
            let time = put_file(&index, path, old);
            fs::write(path, new).unwrap();
            set_time(path, time);
            while_unreadable(path, || {
                source_of(&index, path);
                assert!(check(&index));
            });
            if index.start_waiting().is_none() {
                return; // 관리자로 돌리면 막히지 않는다
            }
            if *path == paths[0] {
                fs::remove_file(path).unwrap();
            } else {
                let id = index.find(path).unwrap().unwrap().id;
                index.database.lock().unwrap().execute("DELETE FROM documents WHERE id = ?1", [id]).unwrap();
            }
            index.doubt_failed();
            check(&index);
            assert!(index.start_waiting().is_none());
        }
        assert_eq!(source_of(&index, &paths[0]), Source::Missing);
    }

    #[test]
    fn unreachable_place_is_not_called_missing() {
        let folder = std::env::temp_dir();
        assert!(is_gone(&folder.join("n-vkit-없는 폴더").join("a.hwp")));
        assert!(!is_gone(&folder));
        #[cfg(windows)]
        for place in [r"\\localhost\n-vkit-none\a.hwp", r"\\n-vkit-none.invalid\share\a.hwp", r"B:\폴더\a.hwp"] {
            assert!(!is_gone(Path::new(place)), "{place}");
        }
    }

    #[test]
    #[cfg(unix)]
    fn unreachable_document_is_tried_again() {
        use std::os::unix::fs::PermissionsExt;
        let (mut index, folder) = index("unreachable");
        index.retry = Duration::ZERO;
        let place = folder.join("끊김");
        fs::create_dir_all(&place).unwrap();
        let path = place.join("a.hwp");
        put_file(&index, &path, "글");
        fs::set_permissions(&place, fs::Permissions::from_mode(0)).unwrap();
        if fs::metadata(&path).is_err() {
            assert_eq!(source_of(&index, &path), Source::Unsure);
            assert!(!check(&index));
            for _ in 1..MOST_TRIES {
                assert!(index.start_waiting().is_some());
                index.doubt_failed();
                assert!(!check(&index));
            }
            assert!(index.start_waiting().is_none());
        }
        fs::set_permissions(&place, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(source_of(&index, &path), Source::Same);
    }

    #[test]
    fn renamed_documents_keep_their_text() {
        let (index, folder) = index("follow");
        let at = |name: &str| folder.join(name);
        for name in ["1", "2", "3"] {
            fs::write(at(name), name).unwrap();
            put(&index, &at(name), &format!("hash{name}"), &[page(&format!("글{name}"))]);
        }
        index.follow(&[(at("1"), at("2")), (at("2"), at("1")), (at("없음"), at("3"))]).unwrap();
        let name_of = |wanted: &str| index.search(wanted, wanted).unwrap().into_iter().map(|found| found.name).collect::<Vec<_>>();
        assert_eq!((name_of("글1"), name_of("글2"), name_of("글3")), (vec!["2".to_owned()], vec!["1".to_owned()], vec![]));
    }

    #[test]
    fn renaming_that_could_not_be_written_is_written_later() {
        let (index, folder) = index("behind");
        fs::write(folder.join("1"), "1").unwrap();
        put(&index, &folder.join("1"), "hash1", &[page("글1")]);
        let set = |on: &str| index.database.lock().unwrap().execute_batch(&format!("PRAGMA query_only = {on};")).unwrap();
        set("ON");
        assert!(index.follow(&[(folder.join("1"), folder.join("2"))]).is_err());
        assert!(index.follow(&[(folder.join("2"), folder.join("3"))]).is_err());
        set("OFF");
        index.settle().unwrap();
        assert_eq!(index.search("글1", "글1").unwrap()[0].name, "3");
    }
}
