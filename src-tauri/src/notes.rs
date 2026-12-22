//! 발표노트. 문서마다 파일 하나에 저장하고, 원본 문서에는 쓰지 않는다.
//! 노트를 쪽에 연결하는 일은 화면 쪽이 하고, 여기서는 어느 문서의 노트인지만 가린다.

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
    /// 모두 지운 횟수. 여러 창이 같은 때에 읽고 쓰지 않게 하는 자물쇠이기도 하다.
    cleared: Mutex<u64>,
}

/// 불러온 노트와, 저장할 때 함께 돌려줄 값
#[derive(Debug, PartialEq, Serialize)]
pub struct Loaded {
    notes: Option<Value>,
    cleared: u64,
}

impl Notes {
    pub fn new(folder: PathBuf) -> Self {
        Self { folder, cleared: Mutex::new(0) }
    }

    /// 이 문서의 노트. 파일을 옮겼으면 내용이 같은 문서의 노트를 이어 쓴다.
    pub fn load(&self, path: &Path, hash: &str) -> io::Result<Loaded> {
        let cleared = self.cleared.lock().unwrap();
        Ok(Loaded { notes: self.find(path, hash)?, cleared: *cleared })
    }

    fn find(&self, path: &Path, hash: &str) -> io::Result<Option<Value>> {
        let records = self.records()?;
        let same_path = records.iter().find(|(_, record)| record.path == path);
        let found = same_path.or_else(|| records.iter().find(|(_, record)| record.hash == hash));
        let Some((file, record)) = found else { return Ok(None) };
        // 원본이 그대로 있으면 사본이다. 사본의 노트는 처음 저장할 때 따로 생긴다.
        if record.path != path && !record.path.exists() {
            store::write(file, &serde_json::to_vec(&Record { path: path.to_owned(), ..record.clone() })?)?;
        }
        Ok(Some(record.notes.clone()))
    }

    /// 불러온 뒤에 모두 지웠으면 저장하지 않고 false 를 준다. 늦게 온 저장이 지운 노트를 되살리지 않게 한다.
    pub fn save(&self, path: &Path, hash: &str, notes: Value, cleared: u64) -> io::Result<bool> {
        let now = self.cleared.lock().unwrap();
        if *now != cleared {
            return Ok(false);
        }
        let file = match self.records()?.into_iter().find(|(_, record)| record.path == path) {
            Some((file, _)) => file,
            None => self.free_name(hash),
        };
        let record = Record { path: path.to_owned(), hash: hash.to_owned(), notes };
        store::write(&file, &serde_json::to_vec(&record)?)?;
        Ok(true)
    }

    /// 이 프로그램이 이름을 바꾼 문서의 노트를 따라 옮긴다. 이름을 서로 넘겨받아도 섞이지 않게 한꺼번에 한다.
    pub fn follow(&self, moves: &[(PathBuf, PathBuf)]) -> io::Result<()> {
        let _guard = self.cleared.lock().unwrap();
        let mut result = Ok(());
        for (file, record) in self.records()? {
            let path = match moves.iter().find(|(from, _)| *from == record.path) {
                Some((_, to)) => to.clone(),
                // 그 이름을 쓰던 옛 문서의 노트. 자리만 떼어 두면 같은 내용의 문서를 열 때 다시 이어진다.
                None if moves.iter().any(|(_, to)| *to == record.path) => PathBuf::new(),
                None => continue,
            };
            let saved = store::write(&file, &serde_json::to_vec(&Record { path, ..record })?);
            result = result.and(saved);
        }
        result
    }

    pub fn remove(&self, path: &Path) -> io::Result<()> {
        let _guard = self.cleared.lock().unwrap();
        for (file, record) in self.records()? {
            if record.path == path {
                fs::remove_file(file)?;
            }
        }
        Ok(())
    }

    /// 지우지 못한 파일이 있어도 나머지는 지운다.
    pub fn clear(&self) -> io::Result<()> {
        let mut cleared = self.cleared.lock().unwrap();
        *cleared += 1;
        let files = match fs::read_dir(&self.folder) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            files => files?,
        };
        files.map(|file| fs::remove_file(file?.path())).fold(Ok(()), |all, one| all.and(one))
    }

    /// 읽지 못하는 파일은 건너뛰되 지우지 않는다.
    fn records(&self) -> io::Result<Vec<(PathBuf, Record)>> {
        let files = match fs::read_dir(&self.folder) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            files => files?,
        };
        Ok(files
            .filter_map(|file| Some(file.ok()?.path()))
            .filter(|file| file.extension().is_some_and(|extension| extension == "json"))
            .filter_map(|file| {
                let record = serde_json::from_slice(&fs::read(&file).ok()?).ok()?;
                Some((file, record))
            })
            .collect())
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
}
