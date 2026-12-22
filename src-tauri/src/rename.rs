//! 여러 파일의 이름을 한꺼번에 바꾸고 되돌린다. 있는 파일을 덮지 않으며, 하나라도 안 되면 모두 원래대로 둔다.

use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use file_id::FileId;

/// 바꾼 차례대로 적은 옛 자리와 새 자리
pub type Steps = Vec<(PathBuf, PathBuf)>;

/// 한 번에 바꾼 것. 파일마다 처음 자리와 마지막 자리만 남긴다.
#[derive(Clone, Debug, Default)]
pub struct Done {
    pub moves: Steps,
    /// moves 와 같은 차례. 되돌릴 때 같은 파일인지 가린다.
    marks: Vec<Option<Mark>>,
}

impl Done {
    fn new(steps: &Steps) -> Self {
        let moves = moves(steps);
        let marks = moves.iter().map(|(_, now)| Mark::of(now)).collect();
        Self { moves, marks }
    }

    /// 파일을 가릴 수 없어 되돌릴 수 없는 수
    pub fn stuck(&self) -> usize {
        self.marks.iter().filter(|mark| mark.is_none()).count()
    }
}

/// 이름이 같아도 다른 파일인지 가리는 값. 내용을 고쳐도 같다.
/// NTFS 는 번호를 다시 쓰지 않는다. 다른 드라이브는 다시 쓰기도 하므로 만든 때도 본다.
#[derive(Clone, Debug, PartialEq)]
struct Mark {
    id: FileId,
    created: Option<SystemTime>,
}

impl Mark {
    fn of(path: &Path) -> Option<Self> {
        let id = file_id::get_file_id(path).ok()?;
        // 번호를 주지 않는 드라이브는 0을 돌려준다.
        let known = match id {
            FileId::Inode { inode_number, .. } => inode_number != 0,
            FileId::LowRes { file_index, .. } => file_index != 0,
            FileId::HighRes { file_id, .. } => file_id != 0,
        };
        let created = if matches!(id, FileId::HighRes { .. }) { None } else { path.metadata().and_then(|data| data.created()).ok() };
        known.then_some(Self { id, created })
    }
}

const RESERVED: &[&str] = &["CON", "PRN", "AUX", "NUL"];

/// Windows 가 받아들이는 이름인가. 받지 않는 글자는 저절로 바꾸지 않고 알린다.
fn valid(stem: &str, name: &str) -> bool {
    let device = stem.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
    let numbered = ["COM", "LPT"].iter().any(|port| device.strip_prefix(port).is_some_and(|rest| rest.chars().count() == 1 && rest.contains(|c| "123456789¹²³".contains(c))));
    !stem.trim().is_empty()
        && !stem.starts_with(' ')
        && !name.ends_with(['.', ' '])
        && !name.chars().any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        && !RESERVED.contains(&device.as_str())
        && !numbered
        && name.encode_utf16().count() <= 255
}

/// Windows 는 대소문자가 다른 이름을 같은 파일로 본다.
fn key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}

/// 확장자는 그대로 두고 앞부분만 바꾼 자리
pub fn target(from: &Path, stem: &str) -> Result<PathBuf, String> {
    let name = match from.extension() {
        Some(extension) => format!("{stem}.{}", extension.to_string_lossy()),
        None => stem.to_owned(),
    };
    if !valid(stem, &name) {
        return Err(format!("쓸 수 없는 이름입니다: {name}"));
    }
    Ok(from.with_file_name(name))
}

/// 모두 바꾸거나, 하나도 바꾸지 않는다. 서로 이름을 맞바꾸는 것도 된다.
pub fn run(changes: Vec<(PathBuf, PathBuf)>) -> Result<Done, String> {
    let changes: Vec<_> = changes.into_iter().filter(|(from, to)| from != to).collect();
    let sources: HashSet<String> = changes.iter().map(|(from, _)| key(from)).collect();
    let mut targets = HashSet::new();
    for (_, to) in &changes {
        if !targets.insert(key(to)) {
            return Err(format!("같은 이름이 둘 이상 생깁니다: {}", name(to)));
        }
        if !sources.contains(&key(to)) && to.symlink_metadata().is_ok() {
            return Err(format!("이미 있는 이름입니다: {}", name(to)));
        }
    }
    let mut done = Steps::new();
    apply(changes, &mut done).map_err(|(path, error)| {
        eprintln!("이름을 바꾸지 못함: {error}");
        let what = format!("{}의 이름을 바꿀 수 없습니다. 다른 프로그램에서 열려 있는지 확인해 주세요", name(&path));
        match back(&done) {
            Ok(()) => what,
            Err(error) => {
                eprintln!("되돌리지 못함: {error}");
                format!("{what}. 일부 파일은 이름이 바뀐 채로 남았습니다")
            }
        }
    })?;
    Ok(Done::new(&done))
}

fn name(path: &Path) -> String {
    path.file_name().unwrap_or_default().to_string_lossy().into_owned()
}

fn apply(mut waiting: Vec<(PathBuf, PathBuf)>, done: &mut Steps) -> Result<(), (PathBuf, io::Error)> {
    while !waiting.is_empty() {
        let before = waiting.len();
        let mut held: HashSet<String> = waiting.iter().map(|(from, _)| key(from)).collect();
        let mut stuck = Vec::new();
        for (from, to) in waiting {
            // 대소문자만 바꾸는 것은 제자리에서 바꿀 수 있다.
            if held.contains(&key(&to)) && key(&from) != key(&to) {
                stuck.push((from, to));
                continue;
            }
            step(&from, &to, done).map_err(|error| (from.clone(), error))?;
            held.remove(&key(&from));
        }
        // 서로 물고 있으면 하나를 잠시 비켜 둔다.
        if stuck.len() == before {
            let aside = (0..).map(|n| stuck[0].0.with_file_name(format!("~n-vkit-{n}.tmp"))).find(|path| path.symlink_metadata().is_err()).unwrap();
            step(&stuck[0].0, &aside, done).map_err(|error| (stuck[0].0.clone(), error))?;
            stuck[0].0 = aside;
        }
        waiting = stuck;
    }
    Ok(())
}

/// rename 은 있는 파일을 덮으므로 바로 앞에서 다시 본다.
fn step(from: &Path, to: &Path, done: &mut Steps) -> io::Result<()> {
    if key(from) != key(to) && to.symlink_metadata().is_ok() {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    std::fs::rename(from, to)?;
    done.push((from.to_owned(), to.to_owned()));
    Ok(())
}

/// 한 일을 거꾸로 한다. 그사이 옛 이름의 파일이 생겼으면 덮지 않고 멈춘다.
fn back(done: &[(PathBuf, PathBuf)]) -> io::Result<()> {
    done.iter().rev().try_for_each(|(from, to)| step(to, from, &mut Steps::new()))
}

/// 옛 이름으로 되돌린다. 그사이 옮기거나 지웠거나 다른 파일로 바뀐 것은 빼고 나머지만 한다.
pub fn undo(done: &Done) -> Result<Done, String> {
    let same = |((_, now), mark): &(&(PathBuf, PathBuf), &Option<Mark>)| mark.is_some() && Mark::of(now) == **mark;
    let back: Steps = done.moves.iter().zip(&done.marks).filter(same).map(|((from, to), _)| (to.clone(), from.clone())).collect();
    if back.is_empty() {
        return Err("되돌릴 파일이 없습니다. 그사이 옮기거나 지웠거나 다른 파일로 바뀌었습니다".into());
    }
    run(back)
}

/// 처음 이름에서 마지막 이름으로. 잠시 비켜 둔 것은 하나로 잇는다.
fn moves(done: &Steps) -> Steps {
    let mut made = Steps::new();
    for (from, to) in done {
        match made.iter_mut().find(|(_, last)| last == from) {
            Some(whole) => whole.1 = to.clone(),
            None => made.push((from.clone(), to.clone())),
        }
    }
    made
}

/// 이름을 바꾼 뒤 되돌릴 때 같은 파일인지 가릴 수 있는가
pub fn can_undo(path: &Path) -> bool {
    Mark::of(path).is_some()
}

/// 파일을 고친 때(1970년부터의 밀리초)와, 사진이면 찍은 때("2026-12-22 13:40:51")
pub fn dates(path: &Path) -> (Option<u64>, Option<String>) {
    let modified = path.metadata().and_then(|data| data.modified()).ok();
    let modified = modified.and_then(|time| time.duration_since(UNIX_EPOCH).ok()).map(|time| time.as_millis() as u64);
    (modified, taken(path))
}

fn taken(path: &Path) -> Option<String> {
    use exif::{DateTime, In, Reader, Tag, Value};
    let file = std::fs::File::open(path).ok()?;
    let exif = Reader::new().read_from_container(&mut io::BufReader::new(file)).ok()?;
    // 고친 때(DateTime)는 찍은 때가 아니므로 쓰지 않는다.
    let Value::Ascii(ref text) = exif.get_field(Tag::DateTimeOriginal, In::PRIMARY)?.value else { return None };
    let time = DateTime::from_ascii(text.first()?).ok()?;
    ((1..=12).contains(&time.month) && (1..=31).contains(&time.day)).then(|| time.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str, files: &[&str]) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("n-vkit-rename-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        for file in files {
            std::fs::write(folder.join(file), file).unwrap();
        }
        folder
    }

    /// "이름=내용" 을 이름 순서로. 내용은 처음 이름이다.
    fn look(folder: &Path) -> String {
        let mut found: Vec<_> = std::fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .map(|path| format!("{}={}", name(&path), std::fs::read_to_string(&path).unwrap()))
            .collect();
        found.sort();
        found.join(" ")
    }

    fn plan(folder: &Path, changes: &[(&str, &str)]) -> Vec<(PathBuf, PathBuf)> {
        changes.iter().map(|(from, to)| (folder.join(from), folder.join(to))).collect()
    }

    #[test]
    fn names_can_shift_and_swap_and_come_back() {
        let folder = folder("swap", &["1", "2", "3", "a", "b"]);
        let done = run(plan(&folder, &[("1", "2"), ("2", "3"), ("3", "4"), ("a", "b"), ("b", "a")])).unwrap();
        assert_eq!(look(&folder), "2=1 3=2 4=3 a=b b=a");
        assert_eq!(done.moves.len(), 5);
        assert!(done.moves.contains(&(folder.join("a"), folder.join("b"))));
        undo(&done).unwrap();
        assert_eq!(look(&folder), "1=1 2=2 3=3 a=a b=b");
    }

    #[test]
    fn nothing_is_overwritten() {
        let folder = folder("keep", &["1", "2", "있음"]);
        assert!(run(plan(&folder, &[("1", "새"), ("2", "있음")])).unwrap_err().contains("이미 있는"));
        assert!(run(plan(&folder, &[("1", "Ab"), ("2", "aB")])).unwrap_err().contains("같은 이름"));
        assert_eq!(look(&folder), "1=1 2=2 있음=있음");
        let done = run(plan(&folder, &[("1", "새")])).unwrap();
        std::fs::write(folder.join("1"), "그사이").unwrap();
        assert!(undo(&done).unwrap_err().contains("이미 있는"));
        assert_eq!(look(&folder), "1=그사이 2=2 새=1 있음=있음");
    }

    #[test]
    fn a_missing_file_does_not_stop_the_others() {
        let folder = folder("lost", &["1", "2", "3"]);
        let done = run(plan(&folder, &[("1", "2"), ("2", "3"), ("3", "1")])).unwrap();
        std::fs::remove_file(folder.join("3")).unwrap();
        assert_eq!(undo(&done).unwrap().moves.len(), 2);
        assert_eq!(look(&folder), "1=1 3=3");
        assert!(undo(&Done::new(&vec![(folder.join("a"), folder.join("b"))])).is_err());
        assert_eq!((done.stuck(), Done::new(&vec![(folder.join("a"), folder.join("b"))]).stuck()), (0, 1));
    }

    #[test]
    fn another_file_that_took_the_name_is_left_alone() {
        let folder = folder("replaced", &["1", "2"]);
        let done = run(plan(&folder, &[("1", "하나"), ("2", "둘")])).unwrap();
        // 고쳐 쓴 파일은 같은 파일이다.
        std::fs::write(folder.join("둘"), "고침").unwrap();
        std::fs::remove_file(folder.join("하나")).unwrap();
        std::fs::write(folder.join("하나"), "다른 파일").unwrap();
        assert_eq!(undo(&done).unwrap().moves.len(), 1);
        assert_eq!(look(&folder), "2=고침 하나=다른 파일");
        assert!(undo(&done).is_err());
    }

    #[test]
    fn a_failure_puts_everything_back() {
        let folder = folder("back", &["1", "2"]);
        assert!(run(plan(&folder, &[("1", "하나"), ("2", "둘"), ("없음", "셋")])).is_err());
        assert_eq!(look(&folder), "1=1 2=2");
    }

    #[test]
    fn only_names_windows_takes() {
        let from = Path::new("/x/1.jpg");
        assert_eq!(target(from, "여행 1").unwrap(), Path::new("/x/여행 1.jpg"));
        for bad in ["", " ", "a/b", "a:b", "con", "NUL.x", "COM1", " a"] {
            assert!(target(from, bad).is_err(), "{bad:?}");
        }
        assert!(target(Path::new("/x/읽기"), "끝점.").is_err());
        assert!(target(from, &"가".repeat(252)).is_err());
        assert!(target(from, "COMET").is_ok() && target(from, "comp").is_ok());
    }
}
