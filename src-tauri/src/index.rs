//! 열었던 문서의 글을 모아 둔 색인. 사용자가 켜기로 한 경우에만 쌓는다.
//! 글을 뽑는 일은 화면 쪽 엔진이 하고, 여기서는 저장과 검색, 문서 상태를 맡는다.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use rusqlite::{params, Connection, OptionalExtension, Result, Row};
use serde::{Deserialize, Serialize};

/// 저장하는 모양이나 글을 뽑는 방식이 바뀌면 올린다. 이전 색인은 비우고 다시 만든다.
const VERSION: i32 = 1;
const MAX_DOCUMENTS: usize = 50;
const MAX_PAGES: usize = 30;

/// 파일이 그대로인지 가리는 값
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stamp {
    size: i64,
    modified: i64,
}

impl Stamp {
    pub fn of(path: &Path) -> Option<Self> {
        let data = fs::metadata(path).ok()?;
        let modified = data.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis();
        Some(Self { size: data.len() as i64, modified: modified as i64 })
    }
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
}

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
    /// 찾은 쪽의 전체 수. `pages` 에는 앞의 일부만 담는다.
    total: u32,
    pages: Vec<FoundPage>,
}

struct Running {
    /// 색인하고 있는 창
    window: String,
    /// 그 창이 읽은 파일의 상태
    stamp: Option<Stamp>,
}

struct Document {
    id: i64,
    path: PathBuf,
    stamp: Stamp,
    state: String,
    error: Option<String>,
    empty: bool,
}

impl Document {
    fn from_row(row: &Row) -> Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            path: PathBuf::from(row.get::<_, String>("path")?),
            stamp: Stamp { size: row.get("size")?, modified: row.get("modified")? },
            state: row.get("state")?,
            error: row.get("error")?,
            empty: row.get("empty")?,
        })
    }

    fn source(&self) -> Source {
        match Stamp::of(&self.path) {
            None => Source::Missing,
            Some(now) if now == self.stamp => Source::Same,
            Some(_) => Source::Changed,
        }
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
    database: Mutex<Connection>,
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
                source: document.source(),
                error: document.error,
                empty: document.empty,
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

    pub fn enabled(&self) -> Result<Option<bool>> {
        if self.managed {
            return Ok(Some(false));
        }
        Ok(self.setting("enabled")?.map(|value| value == "1"))
    }

    pub fn enable(&self, on: bool) -> Result<()> {
        self.set("enabled", if on { "1" } else { "0" })
    }

    /// 멈추면 하던 문서도 놓는다. 다시 시작하면 그 문서부터 새로 읽는다.
    pub fn pause(&self, on: bool) {
        self.paused.store(on, Ordering::Relaxed);
        if on {
            self.running.lock().unwrap().clear();
        }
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
    pub fn begin(&self, path: &Path, hash: &str, stamp: Option<Stamp>, window: &str) -> Result<Option<i64>> {
        if !self.allows(path)? {
            return Ok(None);
        }
        self.follow_move(path, hash)?;
        self.add(path)?;
        if self.paused() {
            return Ok(None);
        }
        let Some(document) = self.find(path)? else { return Ok(None) };
        let known: String = self.database.lock().unwrap().query_row(
            "SELECT hash FROM documents WHERE id = ?1",
            [document.id],
            |row| row.get(0),
        )?;
        if document.state == "done" && known == hash {
            if let Some(stamp) = stamp {
                self.database.lock().unwrap().execute(
                    "UPDATE documents SET size = ?2, modified = ?3 WHERE id = ?1",
                    params![document.id, stamp.size, stamp.modified],
                )?;
            }
            return Ok(None);
        }
        let mut running = self.running.lock().unwrap();
        if running.contains_key(&document.id) {
            return Ok(None);
        }
        running.insert(document.id, Running { window: window.to_owned(), stamp });
        Ok(Some(document.id))
    }

    pub fn paused(&self) -> bool {
        self.paused.load(Ordering::Relaxed)
    }

    /// 창 없이 색인할 다음 문서. 한 번에 하나만 맡긴다.
    pub fn next(&self, window: &str) -> Result<Option<Job>> {
        if self.paused() || self.enabled()? != Some(true) {
            return Ok(None);
        }
        let waiting = self.documents("WHERE state = 'waiting' ORDER BY id")?;
        let mut running = self.running.lock().unwrap();
        if !running.is_empty() {
            return Ok(None);
        }
        let Some(document) = waiting.into_iter().find(|document| document.path.is_file()) else { return Ok(None) };
        running.insert(document.id, Running { window: window.to_owned(), stamp: None });
        Ok(Some(Job { id: document.id, name: name(&document.path) }))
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

    pub fn save(&self, id: i64, window: &str, hash: &str, pages: &[PageText]) -> Result<()> {
        let Some(job) = self.release(id, window) else { return Ok(()) };
        let stamp = job.stamp.unwrap_or(Stamp { size: 0, modified: 0 });
        let mut database = self.database.lock().unwrap();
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
            "UPDATE documents SET hash = ?2, size = ?3, modified = ?4, state = 'done', error = NULL, empty = ?5 WHERE id = ?1",
            params![id, hash, stamp.size, stamp.modified, pages.iter().all(|page| page.folded.is_empty())],
        )?;
        change.commit()
    }

    pub fn fail(&self, id: i64, window: &str, reason: &str) -> Result<()> {
        let Some(job) = self.release(id, window) else { return Ok(()) };
        let stamp = job.stamp.unwrap_or(Stamp { size: 0, modified: 0 });
        self.database.lock().unwrap().execute(
            "UPDATE documents SET state = 'failed', error = ?2, size = ?3, modified = ?4 WHERE id = ?1",
            params![id, reason, stamp.size, stamp.modified],
        )?;
        Ok(())
    }

    /// 실패한 문서를 다시 줄에 세운다.
    pub fn retry(&self, id: i64) -> Result<()> {
        self.database.lock().unwrap().execute("UPDATE documents SET state = 'waiting', error = NULL WHERE id = ?1", [id])?;
        Ok(())
    }

    /// 하던 색인을 그만둔다. 문서는 기다리는 상태로 남아 다음에 이어진다.
    fn release(&self, id: i64, window: &str) -> Option<Running> {
        let mut running = self.running.lock().unwrap();
        running.get(&id).filter(|job| job.window == window)?;
        running.remove(&id)
    }

    /// 창이 닫히면 그 창이 맡은 색인을 놓는다.
    pub fn forget_window(&self, window: &str) {
        self.running.lock().unwrap().retain(|_, job| job.window != window);
    }

    pub fn remove(&self, id: i64) -> Result<()> {
        self.running.lock().unwrap().remove(&id);
        self.database.lock().unwrap().execute("DELETE FROM documents WHERE id = ?1", [id])?;
        Ok(())
    }

    /// 저장한 글을 모두 지우고 파일 크기도 줄인다. 켜고 끈 설정과 제외 폴더는 남긴다.
    pub fn clear(&self) -> Result<()> {
        self.running.lock().unwrap().clear();
        self.database.lock().unwrap().execute_batch("DELETE FROM documents; VACUUM;")
    }

    pub fn path(&self, id: i64) -> Result<Option<PathBuf>> {
        let database = self.database.lock().unwrap();
        database
            .query_row("SELECT path FROM documents WHERE id = ?1", [id], |row| row.get::<_, String>(0))
            .optional()
            .map(|path| path.map(PathBuf::from))
    }

    /// `wanted` 가 든 쪽을 문서별로 묶는다. `first` 가 든 쪽을 앞에 둔다(조문 제목).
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
                source: document.source(),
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
    if version != VERSION {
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
             empty INTEGER NOT NULL DEFAULT 0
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
        let id = index.begin(path, hash, Stamp::of(path), WINDOW).unwrap().unwrap();
        index.save(id, WINDOW, hash, pages).unwrap();
    }

    #[test]
    fn nothing_is_kept_until_the_user_agrees() {
        let (index, folder) = index("consent");
        index.set("enabled", "0").unwrap();
        assert_eq!(index.begin(&folder.join("a.hwp"), "1", None, WINDOW).unwrap(), None);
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
        assert_eq!(index.begin(&path, "1", Stamp::of(&path), WINDOW).unwrap(), None);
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
        assert_eq!(index.begin(&new, "1", Stamp::of(&new), WINDOW).unwrap(), None);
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
        index.begin(&path, "1", None, WINDOW).unwrap().unwrap();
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
        index.save(job.id, WINDOW, "1", &[page("글")]).unwrap();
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
        assert_eq!(index.begin(&path, "1", None, WINDOW).unwrap(), None);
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
}
