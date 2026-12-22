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
    /// 여러 창이 같은 때에 읽고 쓰지 않게 한다.
    lock: Mutex<()>,
}

impl Notes {
    pub fn new(folder: PathBuf) -> Self {
        Self { folder, lock: Mutex::new(()) }
    }

    /// 이 문서의 노트. 파일을 옮겼으면 내용이 같은 문서의 노트를 이어 쓴다.
    pub fn load(&self, path: &Path, hash: &str) -> io::Result<Option<Value>> {
        let _guard = self.lock.lock().unwrap();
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

    pub fn save(&self, path: &Path, hash: &str, notes: Value) -> io::Result<()> {
        let _guard = self.lock.lock().unwrap();
        let file = match self.records()?.into_iter().find(|(_, record)| record.path == path) {
            Some((file, _)) => file,
            None => self.free_name(hash),
        };
        let record = Record { path: path.to_owned(), hash: hash.to_owned(), notes };
        store::write(&file, &serde_json::to_vec(&record)?)
    }

    pub fn remove(&self, path: &Path) -> io::Result<()> {
        let _guard = self.lock.lock().unwrap();
        for (file, record) in self.records()? {
            if record.path == path {
                fs::remove_file(file)?;
            }
        }
        Ok(())
    }

    pub fn clear(&self) -> io::Result<()> {
        let _guard = self.lock.lock().unwrap();
        match fs::remove_dir_all(&self.folder) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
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
        assert_eq!(notes.load(path, "1").unwrap(), None);
        notes.save(path, "1", json!("하나")).unwrap();
        assert_eq!(notes.load(path, "2").unwrap(), Some(json!("하나")));
        notes.save(path, "2", json!("둘")).unwrap();
        assert_eq!(notes.load(path, "2").unwrap(), Some(json!("둘")));
        notes.remove(path).unwrap();
        assert_eq!(notes.load(path, "2").unwrap(), None);
    }

    #[test]
    fn moved_document_takes_its_notes_along() {
        let notes = Notes::new(folder("moved").join("notes"));
        let (old, new) = (Path::new("없는 폴더/a.hwp"), Path::new("b.hwp"));
        notes.save(old, "1", json!("노트")).unwrap();
        assert_eq!(notes.load(new, "1").unwrap(), Some(json!("노트")));
        assert_eq!(notes.load(new, "2").unwrap(), Some(json!("노트")));
        assert_eq!(notes.load(old, "2").unwrap(), None);
    }

    #[test]
    fn copy_gets_its_own_notes() {
        let folder = folder("copy");
        let notes = Notes::new(folder.join("notes"));
        let (original, copy) = (folder.join("a.hwp"), folder.join("b.hwp"));
        fs::write(&original, b"x").unwrap();
        notes.save(&original, "1", json!("원본")).unwrap();
        assert_eq!(notes.load(&copy, "1").unwrap(), Some(json!("원본")));
        notes.save(&copy, "1", json!("사본")).unwrap();
        assert_eq!(notes.load(&original, "1").unwrap(), Some(json!("원본")));
        assert_eq!(notes.load(&copy, "1").unwrap(), Some(json!("사본")));
    }
}
