//! 최근 문서와 문서별 보기 상태. 문서 내용은 저장하지 않는다.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::store;

const LIMIT: usize = 100;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Fit {
    Width,
    Page,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Pane {
    Outline,
    Pages,
    Search,
    Summary,
    Lights,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct View {
    /// 0부터
    pub page: u32,
    pub scale: f64,
    pub fit: Option<Fit>,
    pub pane: Option<Pane>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Entry {
    path: PathBuf,
    /// 한 번도 저장하지 않았으면 없다.
    view: Option<View>,
    /// 마지막으로 연 때(1970년부터 센 밀리초). 0.19.0 전에 적은 것에는 없다.
    #[serde(default)]
    opened: Option<u64>,
}

/// 화면에 보여 줄 한 줄
#[derive(Debug, PartialEq, Serialize)]
pub struct Listing {
    path: PathBuf,
    name: String,
    folder: String,
    page: u32,
    opened: Option<u64>,
}

/// 가장 최근에 연 문서가 앞에 온다.
pub struct Recent {
    file: PathBuf,
    entries: Mutex<Vec<Entry>>,
}

impl Recent {
    /// 기록이 없거나 깨졌으면 빈 목록으로 시작한다. 기록 때문에 프로그램이 안 켜지면 안 된다.
    pub fn load(file: PathBuf) -> Self {
        let entries = fs::read(&file)
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok())
            .unwrap_or_default();
        Self { file, entries: Mutex::new(entries) }
    }

    pub fn list(&self) -> Vec<Listing> {
        let text = |part: Option<&std::ffi::OsStr>| part.unwrap_or_default().to_string_lossy().into_owned();
        let entries = self.entries.lock().unwrap();
        entries
            .iter()
            .map(|entry| Listing {
                path: entry.path.clone(),
                name: text(entry.path.file_name()),
                folder: text(entry.path.parent().map(Path::as_os_str)),
                page: entry.view.map_or(0, |view| view.page),
                opened: entry.opened,
            })
            .collect()
    }

    pub fn paths(&self) -> Vec<PathBuf> {
        self.entries.lock().unwrap().iter().map(|entry| entry.path.clone()).collect()
    }

    pub fn contains(&self, path: &Path) -> bool {
        self.entries.lock().unwrap().iter().any(|entry| entry.path == path)
    }

    /// 맨 앞에 올리고 지난번 보기 상태를 돌려준다.
    pub fn open(&self, path: &Path) -> io::Result<Option<View>> {
        self.change(|entries| {
            let view = entries.iter().position(|e| e.path == path).and_then(|i| entries.remove(i).view);
            entries.insert(0, Entry { path: path.to_owned(), view, opened: Some(store::now()) });
            entries.truncate(LIMIT);
            view
        })
    }

    /// 목록에서 지운 문서는 열려 있더라도 다시 넣지 않는다.
    pub fn save(&self, path: &Path, view: View) -> io::Result<()> {
        self.change(|entries| {
            if let Some(entry) = entries.iter_mut().find(|e| e.path == path) {
                entry.view = Some(view);
            }
        })
    }

    pub fn relocate(&self, from: &Path, to: &Path) -> io::Result<()> {
        self.change(|entries| {
            entries.retain(|e| e.path != to);
            if let Some(entry) = entries.iter_mut().find(|e| e.path == from) {
                entry.path = to.to_owned();
            }
        })
    }

    /// 이름을 바꾼 문서들을 한꺼번에 따라간다. 이름은 이미 바뀌었으므로, 파일에 쓰지 못해도 목록은 바꾼다.
    pub fn follow(&self, moves: &[(PathBuf, PathBuf)]) -> io::Result<()> {
        let mut entries = self.entries.lock().unwrap();
        let moved = |path: &PathBuf| moves.iter().any(|(from, _)| from == path);
        // 그 이름을 쓰던 문서는 이제 없다.
        entries.retain(|e| moved(&e.path) || moves.iter().all(|(_, to)| *to != e.path));
        for entry in entries.iter_mut() {
            if let Some((_, to)) = moves.iter().find(|(from, _)| *from == entry.path) {
                entry.path = to.clone();
            }
        }
        drop(entries);
        self.settle()
    }

    /// 지금 목록을 파일에 다시 쓴다.
    pub fn settle(&self) -> io::Result<()> {
        self.change(|_| ())
    }

    pub fn remove(&self, path: &Path) -> io::Result<()> {
        self.change(|entries| entries.retain(|e| e.path != path))
    }

    pub fn clear(&self) -> io::Result<()> {
        self.change(Vec::clear)
    }

    /// 파일에 쓰지 못하면 목록도 바꾸지 않아, 화면과 파일이 어긋나지 않는다.
    fn change<T>(&self, edit: impl FnOnce(&mut Vec<Entry>) -> T) -> io::Result<T> {
        let mut entries = self.entries.lock().unwrap();
        let mut changed = entries.clone();
        let result = edit(&mut changed);
        store::write(&self.file, &serde_json::to_vec(&changed)?)?;
        *entries = changed;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const VIEW: View = View { page: 41, scale: 1.25, fit: None, pane: Some(Pane::Search) };

    fn store(name: &str) -> Recent {
        let file = std::env::temp_dir().join(format!("n-office-{name}-{}", std::process::id())).join("recent.json");
        let _ = fs::remove_file(&file);
        Recent::load(file)
    }

    fn paths(recent: &Recent) -> Vec<PathBuf> {
        recent.list().into_iter().map(|entry| entry.path).collect()
    }

    #[test]
    fn view_survives_restart_and_reopening_moves_to_front() {
        let recent = store("restart");
        let (a, b) = (Path::new("a.hwp"), Path::new("b.pdf"));
        assert_eq!(recent.open(a).unwrap(), None);
        recent.save(a, VIEW).unwrap();
        recent.open(b).unwrap();
        let recent = Recent::load(recent.file);
        assert_eq!(paths(&recent), [b, a]);
        assert_eq!(recent.open(a).unwrap(), Some(VIEW));
        assert_eq!(paths(&recent), [a, b]);
    }

    #[test]
    fn relocated_document_keeps_its_view() {
        let recent = store("relocate");
        recent.open(Path::new("old.hwp")).unwrap();
        recent.save(Path::new("old.hwp"), VIEW).unwrap();
        recent.relocate(Path::new("old.hwp"), Path::new("new.hwp")).unwrap();
        assert!(!recent.contains(Path::new("old.hwp")));
        assert_eq!(recent.open(Path::new("new.hwp")).unwrap(), Some(VIEW));
    }

    #[test]
    fn removed_document_does_not_come_back_while_still_open() {
        let recent = store("remove");
        recent.open(Path::new("a.hwp")).unwrap();
        recent.remove(Path::new("a.hwp")).unwrap();
        recent.save(Path::new("a.hwp"), VIEW).unwrap();
        assert!(paths(&recent).is_empty());
    }

    #[test]
    fn records_of_older_versions_are_read_without_a_time() {
        let recent = store("older");
        fs::create_dir_all(recent.file.parent().unwrap()).unwrap();
        fs::write(&recent.file, br#"[{"path":"a.hwp","view":null}]"#).unwrap();
        let recent = Recent::load(recent.file);
        assert_eq!(recent.list()[0].opened, None);
        recent.open(Path::new("a.hwp")).unwrap();
        assert!(Recent::load(recent.file).list()[0].opened.is_some());
    }

    #[test]
    fn list_stays_when_the_file_cannot_be_written() {
        let recent = store("unwritable");
        recent.open(Path::new("a.hwp")).unwrap();
        fs::create_dir_all(recent.file.with_extension("tmp")).unwrap();
        assert!(recent.clear().is_err());
        assert_eq!(paths(&recent), [Path::new("a.hwp")]);
        fs::remove_dir(recent.file.with_extension("tmp")).unwrap();
        recent.clear().unwrap();
        assert!(paths(&Recent::load(recent.file)).is_empty());
    }

    #[test]
    fn broken_file_starts_empty_and_list_is_limited() {
        let recent = store("broken");
        fs::create_dir_all(recent.file.parent().unwrap()).unwrap();
        fs::write(&recent.file, b"{").unwrap();
        let recent = Recent::load(recent.file);
        for i in 0..LIMIT + 5 {
            recent.open(Path::new(&format!("{i}.hwp"))).unwrap();
        }
        assert_eq!(paths(&recent).len(), LIMIT);
        assert_eq!(paths(&recent)[0], Path::new(&format!("{}.hwp", LIMIT + 4)));
    }

    #[test]
    fn renamed_documents_keep_their_views() {
        let recent = store("follow");
        for path in ["a", "b", "옛"] {
            recent.open(Path::new(path)).unwrap();
        }
        recent.save(Path::new("a"), VIEW).unwrap();
        recent.follow(&[("a", "b"), ("b", "옛")].map(|(from, to)| (from.into(), to.into()))).unwrap();
        assert_eq!(paths(&recent), [Path::new("옛"), Path::new("b")]);
        assert_eq!(recent.open(Path::new("b")).unwrap(), Some(VIEW));
    }

    #[test]
    fn renamed_documents_are_followed_even_before_they_can_be_written() {
        let recent = store("behind");
        recent.open(Path::new("a")).unwrap();
        fs::create_dir_all(recent.file.with_extension("tmp")).unwrap();
        assert!(recent.follow(&[("a".into(), "b".into())]).is_err());
        assert_eq!(paths(&recent), [Path::new("b")]);
        fs::remove_dir(recent.file.with_extension("tmp")).unwrap();
        recent.settle().unwrap();
        assert_eq!(paths(&Recent::load(recent.file)), [Path::new("b")]);
    }
}
