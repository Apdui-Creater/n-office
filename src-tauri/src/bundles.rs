//! 문서 묶음. 이름과 순서, 파일의 위치만 적고 원본은 옮기거나 베끼지 않는다.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{State, WebviewWindow};

use crate::images::{Benches, Item, Kind};
use crate::{store, NO_DOCUMENT};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Bundle {
    id: u64,
    name: String,
    files: Vec<Member>,
    /// 마지막으로 저장한 때(1970년부터 센 밀리초). 0.19.0 전에 적은 것에는 없다.
    #[serde(default)]
    saved: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Member {
    path: PathBuf,
    /// 발표를 시작할 페이지. 0부터
    start: u32,
}

pub struct Bundles {
    file: PathBuf,
    all: Mutex<Vec<Bundle>>,
    /// 이름이 바뀐 것을 파일에 아직 적지 못했다.
    behind: AtomicBool,
}

impl Bundles {
    /// 읽지 못하는 파일은 옆에 남겨 두고 빈 목록으로 시작한다. 그대로 두면 다음에 저장할 때 덮인다.
    pub fn load(file: PathBuf) -> Self {
        let all = match fs::read(&file) {
            Ok(data) => serde_json::from_slice(&data).unwrap_or_else(|error| {
                eprintln!("문서 묶음을 읽지 못함: {error}");
                let _ = fs::rename(&file, file.with_extension("bad"));
                Vec::new()
            }),
            Err(_) => Vec::new(),
        };
        Self { file, all: Mutex::new(all), behind: AtomicBool::default() }
    }

    /// 파일에 쓰지 못하면 목록도 바꾸지 않는다.
    fn change<T>(&self, edit: impl FnOnce(&mut Vec<Bundle>) -> T) -> io::Result<T> {
        let mut all = self.all.lock().unwrap();
        let mut next = all.clone();
        let result = edit(&mut next);
        if next != *all {
            store::write(&self.file, &serde_json::to_vec(&next)?)?;
            *all = next;
        }
        Ok(result)
    }

    /// 새 묶음은 맨 앞에 넣는다. 그사이 지운 묶음이면 새로 만든다.
    fn save(&self, id: Option<u64>, name: String, files: Vec<Member>) -> io::Result<u64> {
        let saved = Some(store::now());
        self.change(|all| {
            if let Some(bundle) = all.iter_mut().find(|bundle| Some(bundle.id) == id) {
                (bundle.name, bundle.files, bundle.saved) = (name, files, saved);
                return bundle.id;
            }
            let id = all.iter().map(|bundle| bundle.id).max().unwrap_or(0) + 1;
            all.insert(0, Bundle { id, name, files, saved });
            id
        })
    }

    pub fn saved_at(&self, id: u64) -> Option<u64> {
        self.all.lock().unwrap().iter().find(|bundle| bundle.id == id)?.saved
    }

    fn remove(&self, id: u64) -> io::Result<()> {
        self.change(|all| all.retain(|bundle| bundle.id != id))
    }

    /// 이 프로그램이 이름을 바꾼 파일을 따라간다. 이름은 이미 바뀌었으므로, 파일에 쓰지 못해도 목록은 바꾼다.
    pub fn follow(&self, moves: &[(PathBuf, PathBuf)]) -> io::Result<()> {
        let mut all = self.all.lock().unwrap();
        let mut changed = false;
        for member in all.iter_mut().flat_map(|bundle| &mut bundle.files) {
            if let Some((_, to)) = moves.iter().find(|(from, _)| *from == member.path) {
                member.path = to.clone();
                changed = true;
            }
        }
        self.behind.fetch_or(changed, Ordering::Relaxed);
        drop(all);
        self.settle()
    }

    /// 따라간 이름을 파일에 적지 못했으면 다시 적는다.
    pub fn settle(&self) -> io::Result<()> {
        if self.behind.load(Ordering::Relaxed) {
            store::write(&self.file, &serde_json::to_vec(&*self.all.lock().unwrap())?)?;
            self.behind.store(false, Ordering::Relaxed);
        }
        Ok(())
    }

    pub fn clear(&self) -> io::Result<()> {
        self.change(Vec::clear)
    }
}

/// 시작 화면에 보여 줄 한 줄
#[derive(Serialize)]
pub struct Listing {
    id: u64,
    name: String,
    files: Vec<String>,
    saved: Option<u64>,
}

fn name_of(path: &Path) -> String {
    path.file_name().unwrap_or_default().to_string_lossy().into_owned()
}

#[tauri::command]
pub fn bundles(bundles: State<Bundles>) -> Vec<Listing> {
    let all = bundles.all.lock().unwrap();
    all.iter().map(|Bundle { id, name, files, saved }| Listing { id: *id, name: name.clone(), files: files.iter().map(|each| name_of(&each.path)).collect(), saved: *saved }).collect()
}

#[derive(Serialize)]
pub struct Opened {
    name: String,
    files: Vec<OpenedFile>,
}

#[derive(Serialize)]
pub struct OpenedFile {
    file: Item,
    start: u32,
    missing: bool,
}

/// 묶음의 파일을 이 창에서 번호로 읽을 수 있게 한다. 묶음이 없으면 빈 묶음으로 시작한다.
#[tauri::command(async)]
pub fn open_bundle(window: WebviewWindow, bundles: State<Bundles>, benches: State<Benches>, id: Option<u64>) -> Opened {
    let found = bundles.all.lock().unwrap().iter().find(|bundle| Some(bundle.id) == id).cloned();
    benches.start(window.label(), Kind::Pdf);
    let Some(Bundle { name, files, .. }) = found else { return Opened { name: String::new(), files: Vec::new() } };
    let items = benches.add(window.label(), files.iter().map(|each| each.path.clone()).collect());
    let files = items.into_iter().zip(files).map(|(file, Member { path, start })| OpenedFile { file, start, missing: !path.is_file() }).collect();
    Opened { name, files }
}

/// `files` 는 이 창에 담은 파일의 번호와 시작 페이지다. 저장한 묶음의 번호를 돌려준다.
#[tauri::command(async)]
pub fn save_bundle(
    window: WebviewWindow,
    bundles: State<Bundles>,
    benches: State<Benches>,
    id: Option<u64>,
    name: String,
    files: Vec<(usize, u32)>,
) -> Result<u64, String> {
    let member = |(file, start)| Some(Member { path: benches.file(window.label(), file)?, start });
    let files = files.into_iter().map(member).collect::<Option<Vec<_>>>().ok_or(NO_DOCUMENT)?;
    bundles.save(id, name, files).map_err(|e| e.to_string())
}

/// 작업 표시줄에 묶음의 이름이 보이게 한다. 이름이 없으면 원래 제목으로 돌린다.
#[tauri::command]
pub fn title_bundle(window: WebviewWindow, name: Option<String>) -> tauri::Result<()> {
    window.set_title(&name.map_or_else(|| "N-Vkit".into(), |name| format!("{name} - N-Vkit")))
}

/// 저장하지 않은 묶음이 있으면 창을 닫기 전에 묻게 한다.
#[tauri::command]
pub fn mark_unsaved(window: WebviewWindow, benches: State<Benches>, unsaved: bool) {
    benches.set_unsaved(window.label(), unsaved);
}

#[tauri::command(async)]
pub fn remove_bundle(bundles: State<Bundles>, id: u64) -> Result<(), String> {
    bundles.remove(id).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn member(path: &str, start: u32) -> Member {
        Member { path: path.into(), start }
    }

    fn fresh(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("n-office-bundles-{name}"));
        let _ = fs::remove_dir_all(&folder);
        folder.join("bundles.json")
    }

    #[test]
    fn a_bundle_keeps_its_order_and_start_pages() {
        let file = fresh("save");
        let bundles = Bundles::load(file.clone());
        let first = bundles.save(None, "회의".into(), vec![member("b.pdf", 2), member("a.hwp", 0)]).unwrap();
        let second = bundles.save(None, "심사".into(), vec![member("c.pptx", 0)]).unwrap();
        assert_eq!(bundles.save(Some(first), "3월 회의".into(), vec![member("a.hwp", 1)]).unwrap(), first);
        let again = Bundles::load(file);
        assert_eq!(*again.all.lock().unwrap(), *bundles.all.lock().unwrap());
        let kept = again.all.lock().unwrap()[1].clone();
        assert!(kept.saved.is_some());
        assert_eq!((kept.id, kept.name, kept.files), (first, "3월 회의".into(), vec![member("a.hwp", 1)]));
        again.remove(second).unwrap();
        assert_eq!(again.all.lock().unwrap().len(), 1);
        // 다른 창에서 지운 묶음을 저장하면 새로 생긴다.
        again.save(Some(second), "심사".into(), Vec::new()).unwrap();
        assert_eq!(again.all.lock().unwrap().len(), 2);
    }

    #[test]
    fn bundles_follow_renamed_files() {
        let bundles = Bundles::load(fresh("follow"));
        bundles.save(None, "회의".into(), vec![member("a", 0), member("b", 3)]).unwrap();
        bundles.follow(&[("a".into(), "b".into()), ("b".into(), "a".into())]).unwrap();
        assert_eq!(bundles.all.lock().unwrap()[0].files, [member("b", 0), member("a", 3)]);
    }

    #[test]
    fn a_broken_file_is_kept_aside() {
        let file = fresh("broken");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, "깨짐").unwrap();
        let bundles = Bundles::load(file.clone());
        bundles.save(None, "회의".into(), Vec::new()).unwrap();
        assert_eq!(fs::read_to_string(file.with_extension("bad")).unwrap(), "깨짐");
    }
}
