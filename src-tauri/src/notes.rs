//! 발표노트. 문서마다 파일 하나에 저장하고, 원본 문서에는 쓰지 않는다.
//! 노트를 페이지에 연결하는 일은 화면 쪽이 하고, 여기서는 어느 문서의 노트인지만 가린다.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::store;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Record {
    path: PathBuf,
    /// 문서 내용의 고유값
    hash: String,
    notes: Value,
}

pub struct Notes {
    folder: PathBuf,
    /// 여러 창이 같은 때에 읽고 쓰지 않게 하는 자물쇠이기도 하다.
    state: Mutex<State>,
}

type Moves = Vec<(PathBuf, PathBuf)>;

#[derive(Default)]
struct State {
    /// 모두 지운 횟수
    cleared: u64,
    /// 아직 노트 파일마다 나누어 주지 못한 이름 바꾸기
    moves: Vec<Moves>,
    /// 노트 파일에 적지 못한 이름 바꾸기. 적을 때까지는 읽을 때마다 여기 것을 덧입혀, 다른 문서의 노트로 보이지 않게 한다.
    behind: HashMap<PathBuf, Vec<Moves>>,
}

/// 이름을 바꾼 뒤의 자리
fn moved(path: PathBuf, moves: &Moves) -> PathBuf {
    match moves.iter().find(|(from, _)| *from == path) {
        Some((_, to)) => to.clone(),
        // 그 이름을 쓰던 옛 문서의 노트. 자리만 떼어 두면 같은 내용의 문서를 열 때 다시 이어진다.
        None if moves.iter().any(|(_, to)| *to == path) => PathBuf::new(),
        None => path,
    }
}

/// 불러온 노트와, 저장할 때 함께 돌려줄 값
#[derive(Debug, PartialEq, Serialize)]
pub struct Loaded {
    notes: Option<Value>,
    cleared: u64,
}

/// 문서마다 노트를 고칠 수 있는 창. 묶음에 든 문서는 다른 창에도 열려 있을 수 있어, 먼저 연 창만 고치게 한다.
#[derive(Default)]
pub struct Writers(Mutex<HashMap<PathBuf, String>>);

impl Writers {
    /// 다른 창이 고치고 있으면 false
    pub fn claim(&self, path: &Path, label: &str) -> bool {
        self.0.lock().unwrap().entry(path.to_owned()).or_insert_with(|| label.to_owned()) == label
    }

    pub fn taken(&self, path: &Path) -> bool {
        self.0.lock().unwrap().contains_key(path)
    }

    /// 창이 `keep` 말고는 더 고치지 않는다.
    pub fn release(&self, label: &str, keep: Option<&Path>) {
        self.0.lock().unwrap().retain(|path, owner| owner != label || Some(path.as_path()) == keep);
    }
}

impl Notes {
    pub fn new(folder: PathBuf) -> Self {
        Self { folder, state: Mutex::default() }
    }

    /// 이 문서의 노트. 파일을 옮겼으면 내용이 같은 문서의 노트를 이어 쓴다.
    pub fn load(&self, path: &Path, hash: &str) -> io::Result<Loaded> {
        let mut state = self.state.lock().unwrap();
        let _ = self.write_moves(&mut state);
        Ok(Loaded { notes: self.find(&mut state, path, hash)?, cleared: state.cleared })
    }

    fn find(&self, state: &mut State, path: &Path, hash: &str) -> io::Result<Option<Value>> {
        let records = self.records(state)?;
        let same_path = records.iter().find(|(_, record)| record.path == path);
        let found = same_path.or_else(|| records.iter().find(|(_, record)| record.hash == hash));
        let Some((file, record)) = found else { return Ok(None) };
        // 원본이 그대로 있으면 사본이다. 사본의 노트는 처음 저장할 때 따로 생긴다.
        if record.path != path && !record.path.exists() {
            store::write(file, &serde_json::to_vec(&Record { path: path.to_owned(), ..record.clone() })?)?;
            state.behind.remove(file);
        }
        Ok(Some(record.notes.clone()))
    }

    /// 불러온 뒤에 모두 지웠으면 저장하지 않고 false 를 준다. 늦게 온 저장이 지운 노트를 되살리지 않게 한다.
    pub fn save(&self, path: &Path, hash: &str, notes: Value, cleared: u64) -> io::Result<bool> {
        let mut state = self.state.lock().unwrap();
        if state.cleared != cleared {
            return Ok(false);
        }
        let file = match self.records(&mut state)?.into_iter().find(|(_, record)| record.path == path) {
            Some((file, _)) => file,
            None => self.free_name(hash),
        };
        let record = Record { path: path.to_owned(), hash: hash.to_owned(), notes };
        store::write(&file, &serde_json::to_vec(&record)?)?;
        state.behind.remove(&file);
        Ok(true)
    }

    /// 다른 이름으로 저장한 문서에도 같은 노트를 준다. 내용이 달라져, 두면 새 문서의 노트를 찾지 못한다.
    pub fn copy(&self, from: &Path, to: &Path) -> io::Result<()> {
        let mut state = self.state.lock().unwrap();
        let records = self.records(&mut state)?;
        let Some((_, record)) = records.iter().find(|(_, record)| record.path == from) else { return Ok(()) };
        let file = records.iter().find(|(_, record)| record.path == to).map_or_else(|| self.free_name(&record.hash), |(file, _)| file.clone());
        store::write(&file, &serde_json::to_vec(&Record { path: to.to_owned(), ..record.clone() })?)?;
        state.behind.remove(&file);
        Ok(())
    }

    /// 이 프로그램이 이름을 바꾼 문서의 노트를 따라 옮긴다. 이름을 서로 넘겨받아도 섞이지 않게 한꺼번에 한다.
    /// 노트 파일에 적지 못했으면 Err 이지만, 프로그램이 떠 있는 동안은 새 이름으로 찾아진다.
    pub fn follow(&self, moves: &[(PathBuf, PathBuf)]) -> io::Result<()> {
        let mut state = self.state.lock().unwrap();
        state.moves.push(moves.to_vec());
        self.write_moves(&mut state)
    }

    /// 적지 못한 이름 바꾸기를 다시 적는다.
    pub fn settle(&self) -> io::Result<()> {
        self.write_moves(&mut self.state.lock().unwrap())
    }

    fn write_moves(&self, state: &mut State) -> io::Result<()> {
        self.share_moves(state)?;
        let mut result = Ok(());
        state.behind.retain(|file, moves| {
            let written = fs::read(file).and_then(|data| {
                // 깨진 파일에는 옮길 것이 없다.
                let Ok(record) = serde_json::from_slice::<Record>(&data) else { return Ok(()) };
                let path = moves.iter().fold(record.path.clone(), moved);
                if path == record.path { Ok(()) } else { store::write(file, &serde_json::to_vec(&Record { path, ..record })?) }
            });
            match written {
                Err(error) if error.kind() != io::ErrorKind::NotFound => {
                    result = Err(error);
                    true
                }
                _ => false,
            }
        });
        result
    }

    /// 바꾼 그때 있던 노트 파일에만 나누어 준다. 나중에 옛 이름으로 새로 쓴 노트는 옮기지 않는다.
    fn share_moves(&self, state: &mut State) -> io::Result<()> {
        if state.moves.is_empty() {
            return Ok(());
        }
        let files = self.files()?;
        for moves in state.moves.drain(..) {
            for file in &files {
                state.behind.entry(file.clone()).or_default().push(moves.clone());
            }
        }
        Ok(())
    }

    pub fn remove(&self, path: &Path) -> io::Result<()> {
        let mut state = self.state.lock().unwrap();
        for (file, record) in self.records(&mut state)? {
            if record.path == path {
                fs::remove_file(&file)?;
                state.behind.remove(&file);
            }
        }
        Ok(())
    }

    /// 지우지 못한 파일이 있어도 나머지는 지운다.
    pub fn clear(&self) -> io::Result<()> {
        let mut state = self.state.lock().unwrap();
        state.cleared += 1;
        let files = match fs::read_dir(&self.folder) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            files => files?,
        };
        let result = files.map(|file| fs::remove_file(file?.path())).fold(Ok(()), |all, one| all.and(one));
        state.behind.retain(|file, _| file.exists());
        result
    }

    /// 읽지 못하는 파일은 건너뛰되 지우지 않는다.
    fn records(&self, state: &mut State) -> io::Result<Vec<(PathBuf, Record)>> {
        self.share_moves(state)?;
        let read = |file: PathBuf| {
            let record: Record = serde_json::from_slice(&fs::read(&file).ok()?).ok()?;
            let path = state.behind.get(&file).into_iter().flatten().fold(record.path, moved);
            Some((file, Record { path, ..record }))
        };
        Ok(self.files()?.into_iter().filter_map(read).collect())
    }

    fn files(&self) -> io::Result<Vec<PathBuf>> {
        let files = match fs::read_dir(&self.folder) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            files => files?,
        };
        Ok(files.filter_map(|file| Some(file.ok()?.path())).filter(|file| file.extension().is_some_and(|extension| extension == "json")).collect())
    }

    fn free_name(&self, hash: &str) -> PathBuf {
        let stem: String = hash.chars().filter(char::is_ascii_alphanumeric).take(16).collect();
        (0..)
            .map(|n| self.folder.join(format!("{stem}-{n}.json")))
            .find(|file| !file.exists())
            .unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("n-office-notes-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn only_one_window_writes_notes() {
        let writers = Writers::default();
        let (a, b) = (Path::new("a"), Path::new("b"));
        assert!(writers.claim(a, "doc-0") && writers.claim(a, "doc-0") && writers.claim(b, "doc-0"));
        assert!(!writers.claim(a, "doc-1"));
        writers.release("doc-1", None);
        writers.release("doc-0", Some(b));
        assert!(writers.claim(a, "doc-1"));
        assert!(!writers.claim(b, "doc-1") && writers.taken(b));
    }

    #[test]
    fn changed_document_at_the_same_path_keeps_its_notes() {
        let notes = Notes::new(folder("changed").join("notes"));
        let path = Path::new("a.hwp");
        assert_eq!(notes.load(path, "1").unwrap().notes, None);
        notes.save(path, "1", json!("하나"), 0).unwrap();
        assert_eq!(notes.load(path, "2").unwrap().notes, Some(json!("하나")));
        notes.save(path, "2", json!("둘"), 0).unwrap();
        assert_eq!(notes.load(path, "2").unwrap().notes, Some(json!("둘")));
        notes.remove(path).unwrap();
        assert_eq!(notes.load(path, "2").unwrap().notes, None);
    }

    #[test]
    fn moved_document_takes_its_notes_along() {
        let notes = Notes::new(folder("moved").join("notes"));
        let (old, new) = (Path::new("없는 폴더/a.hwp"), Path::new("b.hwp"));
        notes.save(old, "1", json!("노트"), 0).unwrap();
        assert_eq!(notes.load(new, "1").unwrap().notes, Some(json!("노트")));
        assert_eq!(notes.load(new, "2").unwrap().notes, Some(json!("노트")));
        assert_eq!(notes.load(old, "2").unwrap().notes, None);
    }

    #[test]
    fn copy_gets_its_own_notes() {
        let folder = folder("copy");
        let notes = Notes::new(folder.join("notes"));
        let (original, copy) = (folder.join("a.hwp"), folder.join("b.hwp"));
        fs::write(&original, b"x").unwrap();
        notes.save(&original, "1", json!("원본"), 0).unwrap();
        assert_eq!(notes.load(&copy, "1").unwrap().notes, Some(json!("원본")));
        notes.save(&copy, "1", json!("사본"), 0).unwrap();
        assert_eq!(notes.load(&original, "1").unwrap().notes, Some(json!("원본")));
        assert_eq!(notes.load(&copy, "1").unwrap().notes, Some(json!("사본")));
    }

    #[test]
    fn document_saved_under_another_name_takes_a_copy_of_the_notes() {
        let folder = folder("save-as");
        let notes = Notes::new(folder.join("notes"));
        let (old, new) = (folder.join("a.docx"), folder.join("b.docx"));
        fs::write(&old, b"x").unwrap();
        notes.copy(&old, &new).unwrap();
        assert_eq!(notes.load(&new, "2").unwrap().notes, None);
        notes.save(&old, "1", json!("노트"), 0).unwrap();
        notes.save(&new, "3", json!("덮어쓰기 전"), 0).unwrap();
        notes.copy(&old, &new).unwrap();
        assert_eq!(notes.load(&new, "2").unwrap().notes, Some(json!("노트")));
        assert_eq!(notes.load(&old, "1").unwrap().notes, Some(json!("노트")));
    }

    #[test]
    fn save_that_started_before_clearing_does_not_bring_notes_back() {
        let folder = folder("clear").join("notes");
        let notes = Notes::new(folder.clone());
        let path = Path::new("a.hwp");
        assert!(notes.save(path, "1", json!("하나"), 0).unwrap());
        notes.clear().unwrap();
        assert!(!notes.save(path, "1", json!("늦은 저장"), 0).unwrap());
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
        // 지운 뒤에 새로 쓴 노트는 저장한다.
        let Loaded { notes: none, cleared } = notes.load(path, "1").unwrap();
        assert_eq!(none, None);
        assert!(notes.save(path, "1", json!("새 노트"), cleared).unwrap());
        assert_eq!(Notes::new(folder).load(path, "1").unwrap().notes, Some(json!("새 노트")));
    }

    #[test]
    fn clearing_continues_past_what_cannot_be_removed() {
        let folder = folder("partial").join("notes");
        let notes = Notes::new(folder.clone());
        for name in ["a", "b", "c"] {
            notes.save(Path::new(name), name, json!(name), 0).unwrap();
        }
        fs::create_dir(folder.join("b-1.json")).unwrap(); // 파일이 아니어서 지우지 못한다
        assert!(notes.clear().is_err());
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
    }

    #[test]
    fn notes_follow_shifted_and_swapped_names() {
        let folder = folder("follow");
        let notes = Notes::new(folder.join("notes"));
        let at = |name: &str| folder.join(name);
        for name in ["1", "2", "3", "옛"] {
            notes.save(&at(name), &format!("hash{name}"), json!(name), 0).unwrap();
        }
        let moves = [("1", "2"), ("2", "1"), ("3", "옛")].map(|(from, to)| (at(from), at(to)));
        notes.follow(&moves).unwrap();
        for (name, hash, wanted) in [("2", "hash1", "1"), ("1", "hash2", "2"), ("옛", "hash3", "3"), ("다른 곳", "hash옛", "옛")] {
            assert_eq!(notes.load(&at(name), hash).unwrap().notes, Some(json!(wanted)));
        }
    }

    #[test]
    fn notes_that_could_not_be_moved_are_still_found_and_move_later() {
        let folder = folder("behind");
        let notes = Notes::new(folder.join("notes"));
        let at = |name: &str| folder.join(name);
        for name in ["1", "2"] {
            notes.save(&at(name), &format!("hash{name}"), json!(name), 0).unwrap();
        }
        // 쓰던 파일을 둘 자리에 폴더가 있어 하나만 적지 못한다.
        let blocked = folder.join("notes").join("hash1-0.tmp");
        fs::create_dir(&blocked).unwrap();
        assert!(notes.follow(&[("1", "2"), ("2", "1")].map(|(from, to)| (at(from), at(to)))).is_err());
        assert!(notes.settle().is_err());
        for (name, hash, wanted) in [("2", "hash1", "1"), ("1", "hash2", "2")] {
            assert_eq!(notes.load(&at(name), hash).unwrap().notes, Some(json!(wanted)));
        }
        // 한 번 더 바꿔도 이어진다.
        assert!(notes.follow(&[(at("2"), at("3"))]).is_err());
        fs::remove_dir(&blocked).unwrap();
        notes.settle().unwrap();
        let again = Notes::new(folder.join("notes"));
        for (name, wanted) in [("3", Some(json!("1"))), ("1", Some(json!("2"))), ("2", None)] {
            assert_eq!(again.load(&at(name), "다른 내용").unwrap().notes, wanted);
        }
    }
}
