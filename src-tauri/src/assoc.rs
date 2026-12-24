//! 기본 앱으로 골라도 파일이 저마다의 아이콘으로 보이게, 형식마다 따로 Windows 에 등록한다.
//! 등록하지 않으면 Windows 가 모든 형식에 이 프로그램의 아이콘을 씌워 Word 인지 PDF 인지 알아볼 수 없다.
//! 지금 사용자(HKCU)에만 적는다.
//!
//! 설치할 때 고른 종류는 확장자의 기본 이름(`Software\Classes\.pdf`)에 이어 두 번 누르면 바로 이 프로그램으로 열린다.
//! 사용자가 이미 기본 앱을 고른 확장자는 Windows 가 그 선택(UserChoice)을 앞세우고 프로그램이 바꾸지 못하게 막는다.
//! 그 선택은 건드리지 않는다. 대신 새 프로그램을 설치한 뒤 그 형식의 파일을 처음 열 때 Windows 가 스스로 띄우는
//! "앱 선택" 창을, 확인용 파일을 열어 설치하는 그 자리에서 뜨게 한다. 사용자는 N-Vkit 와 [항상]만 누르면 된다.

use serde::Serialize;

/// (확장자, 탐색기의 "유형" 칸에 보일 이름, 직접 그린 아이콘)
#[cfg(any(windows, test))]
const TYPES: &[(&str, &str, &str)] = &[
    ("hwp", "한글 문서", "hwp"),
    ("hwpx", "한글 문서", "hwp"),
    ("show", "한쇼 문서", "show"),
    ("pptx", "PowerPoint 문서", "pptx"),
    ("pdf", "PDF 문서", "pdf"),
    ("docx", "Word 문서", "docx"),
    ("xlsx", "Excel 문서", "xlsx"),
    ("xlsm", "Excel 매크로 문서", "xlsx"),
    ("jpg", "JPG 사진", "photo"),
    ("jpeg", "JPG 사진", "photo"),
    ("jfif", "JPG 사진", "photo"),
    ("png", "PNG 사진", "photo"),
    ("gif", "GIF 사진", "photo"),
    ("webp", "WebP 사진", "photo"),
    ("bmp", "BMP 사진", "photo"),
    ("svg", "SVG 그림", "photo"),
    ("avif", "AVIF 사진", "photo"),
    ("tif", "TIFF 사진", "photo"),
    ("tiff", "TIFF 사진", "photo"),
];

/// 설치 창에서 고르는 종류. `TYPES` 의 아이콘 이름이고, 자리 번호가 hooks.nsh 와 주고받는 비트다.
#[cfg(any(windows, test))]
const KINDS: &[&str] = &["pdf", "hwp", "show", "pptx", "docx", "xlsx", "photo"];

/// 처음 설치할 때 미리 골라 두는 종류
#[cfg(any(windows, test))]
const FIRST: &[&str] = &["pdf", "hwp", "show"];

/// 확인용 파일이 있는 형식: (확장자, 파일). 사진은 흔한 두 가지만 묻는다.
#[cfg(any(windows, test))]
const SAMPLES: &[(&str, &str)] =
    &[("pdf", "pdf"), ("hwp", "hwp"), ("hwpx", "hwpx"), ("show", "pptx"), ("pptx", "pptx"), ("docx", "docx"), ("xlsx", "xlsx"), ("jpg", "jpg"), ("png", "png")];

/// 확인용 파일을 두는 임시 폴더. 여기 있는 파일로 켜지면 고른 결과일 뿐이므로 창을 띄우지 않는다.
const SAMPLE_FOLDER: &str = "N-Vkit 기본 앱 확인";

fn is_sample(argument: &str) -> bool {
    std::path::Path::new(argument).parent().and_then(|folder| folder.file_name()).is_some_and(|name| name == SAMPLE_FOLDER)
}

#[cfg(any(windows, test))]
fn bits(kinds: impl Fn(&str) -> bool) -> i32 {
    KINDS.iter().enumerate().filter(|(_, kind)| kinds(kind)).map(|(at, _)| 1 << at).sum()
}

/// 설치 프로그램이 넘기거나 적어 둔 "pdf hwp show" 를 읽는다. 하나도 고르지 않은 것은 "-" 이다.
#[cfg(any(windows, test))]
fn kinds_in(text: &str) -> Vec<&'static str> {
    KINDS.iter().copied().filter(|kind| text.split_whitespace().any(|it| it == *kind)).collect()
}

/// 확장자에 등록된 이름이 비어 있을 때 찾아볼, 그 형식의 원래 프로그램이 쓰는 이름
#[cfg(any(windows, test))]
fn makers(extension: &str) -> &'static [&'static str] {
    match extension {
        "docx" => &["Word.Document.12"],
        "pptx" => &["PowerPoint.Show.12"],
        "xlsx" => &["Excel.Sheet.12"],
        "xlsm" => &["Excel.SheetMacroEnabled.12"],
        "pdf" => &["Acrobat.Document.DC", "AcroExch.Document.DC", "MSEdgePDF"],
        "jpg" | "jpeg" | "jfif" => &["jpegfile"],
        "png" => &["pngfile"],
        "gif" => &["giffile"],
        "bmp" => &["Paint.Picture"],
        "tif" | "tiff" => &["TIFImage.Document"],
        _ => &[],
    }
}

/// `"C:\Program Files\a.exe",3` → (`C:\Program Files\a.exe`, 3)
#[cfg(any(windows, test))]
fn split_icon(icon: &str) -> (&str, i32) {
    let (file, index) = icon
        .rsplit_once(',')
        .and_then(|(file, index)| Some((file, index.trim().parse().ok()?)))
        .unwrap_or((icon, 0));
    (file.trim().trim_matches('"'), index)
}

/// 형식을 알아볼 수 있는 아이콘인가. 프로그램의 대표 아이콘(`.exe` 의 첫 그림)은 여러 형식에 똑같이 쓰여 뺀다.
#[cfg(any(windows, test))]
fn tells_type(file: &str, index: i32) -> bool {
    let lower = file.to_lowercase();
    !lower.is_empty() && !lower.contains('%') && !lower.starts_with('@') && !lower.ends_with("n-vkit.exe") && !(lower.ends_with(".exe") && index == 0)
}

/// 이 프로그램이 기본 앱인 형식
#[derive(Default, Serialize)]
pub struct Defaults {
    /// 원래 아이콘으로 보이는 형식
    own: Vec<&'static str>,
    /// 등록하기 전에 골라 모두 같은 아이콘으로 보이는 형식. 한 번 더 골라야 바뀐다.
    plain: Vec<&'static str>,
    /// 설치할 때 골랐지만 다른 기본 앱이 정해져 있어 Windows 설정에서 골라야 하는 형식
    waiting: Vec<&'static str>,
}

#[tauri::command(async)]
pub fn default_types() -> Defaults {
    #[cfg(windows)]
    return registry::defaults();
    #[cfg(not(windows))]
    Defaults::default()
}

/// 설치 프로그램에 실패를 알리는 끝냄 번호. 종류의 비트와 겹치지 않는다.
const FAILED: i32 = 256;

/// 설치·제거 프로그램이 부른 것이면 그 일만 하고 끝냄 번호를 준다. 창은 띄우지 않는다.
///
/// - `--kinds [종류…]`: 설치 창에서 미리 골라 둘 종류의 비트. 종류를 주면 전에 고른 것으로 본다.
/// - `--defaults 종류…`: 고른 종류를 기본 앱으로 잇고, Windows 설정에서 직접 골라야 하는 종류의 비트를 준다.
/// - `--blocked`: 다른 기본 앱이 정해져 있어 Windows 가 한 번 더 묻는 종류의 비트
/// - `--told`: 그 가운데 Windows 가 다시 묻지 않아 Windows 설정에서 바꿔야 하는 종류의 비트
/// - `--ask 종류…`: 막힌 종류마다 Windows 의 "앱 선택" 창을 띄우고, 그래도 남은 종류의 비트를 준다.
pub fn asked_by_installer() -> Option<i32> {
    let mut args = std::env::args().skip(1);
    let asked = args.next()?;
    let rest = args.collect::<Vec<_>>().join(" ");
    let done = match asked.as_str() {
        "--register" => register().map(|()| 0),
        "--unregister" => unregister().map(|()| 0),
        "--kinds" => Ok(first_kinds(&rest)),
        "--defaults" => set_defaults(&rest),
        "--blocked" => Ok(blocked("")),
        "--told" => Ok(told()),
        "--ask" => Ok(ask(&rest)),
        file if is_sample(file) => Ok(0),
        _ => return None,
    };
    Some(done.unwrap_or_else(|error| {
        eprintln!("파일 형식을 등록하지 못함: {error}");
        FAILED
    }))
}

/// Word 를 새로 깔거나 지우면 아이콘의 자리가 달라지므로 켤 때마다 맞춘다. 설치한 프로그램에서만 한다.
pub fn refresh() {
    #[cfg(windows)]
    std::thread::spawn(|| {
        if registry::is_registered() {
            if let Err(error) = register() {
                eprintln!("파일 형식을 등록하지 못함: {error}");
            }
        }
    });
}

#[cfg(windows)]
use registry::{ask, blocked, first_kinds, register, set_defaults, told, unregister};
#[cfg(not(windows))]
fn register() -> Result<(), String> {
    Ok(())
}
#[cfg(not(windows))]
fn unregister() -> Result<(), String> {
    Ok(())
}
#[cfg(not(windows))]
fn first_kinds(_: &str) -> i32 {
    0
}
#[cfg(not(windows))]
fn blocked(_: &str) -> i32 {
    0
}
#[cfg(not(windows))]
fn told() -> i32 {
    0
}
#[cfg(not(windows))]
fn ask(_: &str) -> i32 {
    0
}
#[cfg(not(windows))]
fn set_defaults(_: &str) -> Result<i32, String> {
    Ok(0)
}

#[cfg(windows)]
mod registry {
    use std::path::{Path, PathBuf};
    use std::thread::sleep;
    use std::time::{Duration, Instant};

    use windows::core::{w, HSTRING, PCWSTR, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HWND};
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::UI::Shell::{SHChangeNotify, ShellExecuteW, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
    use windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, FindWindowExW, GetWindowThreadProcessId, IsWindowVisible, ASFW_ANY, SW_SHOWNORMAL};
    use windows_registry::{Key, CLASSES_ROOT, CURRENT_USER, LOCAL_MACHINE};

    use super::{bits, kinds_in, makers, split_icon, tells_type, Defaults, FIRST, KINDS, SAMPLES, SAMPLE_FOLDER, TYPES};

    const CLASSES: &str = r"Software\Classes";
    const APP: &str = r"Software\N-Vkit";
    const CAPABILITIES: &str = r"Software\N-Vkit\Capabilities";
    /// 우리가 이어 놓기 전에 확장자마다 적혀 있던 이름. 되돌릴 때 쓴다.
    const BEFORE: &str = r"Software\N-Vkit\Before";
    /// 설치할 때 고른 종류가 적히는 이름. 하나도 고르지 않았으면 "-" 이다. hooks.nsh 도 읽는다.
    const WANTED: &str = "DefaultKinds";
    const APPS: &str = r"Software\RegisteredApplications";
    const CHOICES: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts";
    /// Windows 가 "앱 선택" 창에서 이미 알린 프로그램. 읽기만 한다.
    const TOLD: &str = r"Software\Microsoft\Windows\CurrentVersion\ApplicationAssociationToasts";

    fn id(extension: &str) -> String {
        format!("NVkit.{extension}")
    }

    fn read(root: &Key, path: &str, name: &str) -> Option<String> {
        root.open(path).ok()?.get_string(name).ok().filter(|text| !text.is_empty())
    }

    /// 달라졌을 때만 쓰고, 썼으면 true
    fn write(path: &str, name: &str, value: &str) -> windows_registry::Result<bool> {
        if read(CURRENT_USER, path, name).as_deref() == Some(value) {
            return Ok(false);
        }
        CURRENT_USER.create(path)?.set_string(name, value)?;
        Ok(true)
    }

    /// 사용자가 고른 기본 앱의 이름
    fn chosen(extension: &str) -> Option<String> {
        let path = format!(r"{CHOICES}\.{extension}");
        read(CURRENT_USER, &format!(r"{path}\UserChoiceLatest\ProgId"), "ProgId").or_else(|| read(CURRENT_USER, &format!(r"{path}\UserChoice"), "ProgId"))
    }

    fn is_ours(program: &str, extension: &str) -> bool {
        program == id(extension) || is_plain(program)
    }

    /// 등록하기 전에 "연결 프로그램"에서 고르면 Windows 가 붙이는 이름
    fn is_plain(program: &str) -> bool {
        program.eq_ignore_ascii_case(r"Applications\n-vkit.exe")
    }

    /// 두 번 누르면 열리는 프로그램의 이름. 사용자가 고른 것이 먼저다.
    fn current(extension: &str) -> Option<String> {
        chosen(extension).or_else(|| read(CLASSES_ROOT, &format!(".{extension}"), ""))
    }

    fn extensions(kind: &str) -> impl Iterator<Item = &'static str> + '_ {
        TYPES.iter().filter(move |it| it.2 == kind).map(|it| it.0)
    }

    /// 확장자를 이 프로그램에 잇는다. 적혀 있던 이름은 남겨 둔다.
    fn take(extension: &str) -> windows_registry::Result<()> {
        let path = format!(r"{CLASSES}\.{extension}");
        let before = read(CURRENT_USER, &path, "").unwrap_or_default();
        if before != id(extension) {
            CURRENT_USER.create(BEFORE)?.set_string(extension, &before)?;
            CURRENT_USER.create(path)?.set_string("", id(extension))?;
        }
        Ok(())
    }

    /// 이어 둔 것을 되돌린다. 그사이 다른 프로그램이 가져갔으면 그대로 둔다.
    fn give_back(extension: &str) -> windows_registry::Result<()> {
        let path = format!(r"{CLASSES}\.{extension}");
        if read(CURRENT_USER, &path, "").as_deref() != Some(&id(extension)) {
            return Ok(());
        }
        let key = CURRENT_USER.options().read().write().open(path)?;
        // 그사이 지워진 프로그램의 이름으로는 되돌리지 않는다.
        match read(CURRENT_USER, BEFORE, extension).filter(|it| CLASSES_ROOT.open(it).is_ok()) {
            Some(before) => key.set_string("", before),
            None => key.remove_value(""),
        }
    }

    pub fn first_kinds(before: &str) -> i32 {
        let before = Some(before.to_owned()).filter(|it| !it.is_empty()).or_else(|| read(CURRENT_USER, APP, WANTED));
        let before = before.map_or(FIRST.to_vec(), |it| kinds_in(&it));
        // 그 뒤에 Windows 설정으로 고른 것도 골라진 것으로 보인다.
        bits(|kind| before.contains(&kind) || extensions(kind).any(|it| current(it).is_some_and(|program| is_ours(&program, it))))
    }

    pub fn set_defaults(asked: &str) -> Result<i32, String> {
        let wanted = kinds_in(asked);
        let text = if wanted.is_empty() { "-".to_owned() } else { wanted.join(" ") };
        let apply = || -> windows_registry::Result<()> {
            CURRENT_USER.create(APP)?.set_string(WANTED, &text)?;
            for (extension, _, kind) in TYPES {
                if wanted.contains(kind) { take(extension)? } else { give_back(extension)? }
            }
            Ok(())
        };
        let done = apply();
        announce();
        done.map_err(|e| e.to_string())?;
        // 골랐는데 다른 앱이 열거나, 고르지 않았는데 이 프로그램이 여는 것은 사용자가 Windows 설정에서 바꿔야 한다.
        Ok(bits(|kind| extensions(kind).any(|it| chosen(it).is_some_and(|program| is_ours(&program, it) != wanted.contains(&kind)))))
    }

    /// 사용자가 다른 프로그램을 골라 두어 프로그램이 바꿀 수 없는 형식
    fn is_blocked(extension: &str) -> bool {
        chosen(extension).is_some_and(|program| !is_ours(&program, extension))
    }

    pub fn blocked(asked: &str) -> i32 {
        let kinds = if asked.is_empty() { KINDS.to_vec() } else { kinds_in(asked) };
        bits(|kind| kinds.contains(&kind) && extensions(kind).any(is_blocked))
    }

    /// 막혀 있으면서, 확인용 파일을 열면 Windows 가 물을 형식. 이미 알린 형식은 창이 뜨지 않고 지금 쓰는 프로그램이 파일을 열어 버린다.
    fn can_ask(extension: &str) -> bool {
        is_blocked(extension) && !CURRENT_USER.open(TOLD).is_ok_and(|key| key.get_type(format!("{}_.{extension}", id(extension))).is_ok())
    }

    pub fn told() -> i32 {
        let asked = |kind: &str| extensions(kind).any(|it| SAMPLES.iter().any(|(sample, _)| *sample == it) && can_ask(it));
        bits(|kind| extensions(kind).any(is_blocked) && !asked(kind))
    }

    /// 고른 종류 가운데 막힌 형식마다 확인용 파일을 열어 Windows 가 묻게 한다. 답은 사용자가 고르고 Windows 가 적는다.
    pub fn ask(asked: &str) -> i32 {
        let wanted = kinds_in(asked);
        let folder = std::env::temp_dir().join(SAMPLE_FOLDER);
        for (extension, sample) in SAMPLES {
            let picked = TYPES.iter().any(|(it, _, kind)| it == extension && wanted.contains(kind));
            if !picked || !can_ask(extension) {
                continue;
            }
            match ask_windows(&folder, extension, sample) {
                Ok(true) => (),
                // 창을 띄우지 않는 Windows 이거나 창을 그대로 두었다. 더 열면 파일만 줄줄이 열린다.
                Ok(false) => break,
                Err(error) => {
                    eprintln!("{extension} 확인용 파일을 열지 못함: {error}");
                    break;
                }
            }
        }
        let _ = std::fs::remove_dir_all(folder);
        blocked(asked)
    }

    /// 창이 떴다가 닫혔으면 true
    fn ask_windows(folder: &Path, extension: &str, sample: &str) -> std::io::Result<bool> {
        let source = std::env::current_exe()?.with_file_name("samples").join(format!("sample.{sample}"));
        let file = folder.join(format!("N-Vkit 확인용.{extension}"));
        std::fs::create_dir_all(folder)?;
        std::fs::copy(source, &file)?;
        let opened = unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
            ShellExecuteW(None, w!("open"), &HSTRING::from(file.as_path()), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL)
        };
        if opened.0 as isize <= 32 {
            return Err(std::io::Error::other(format!("{:?}", opened.0)));
        }
        let waits = |most: u64, done: &dyn Fn() -> bool| {
            let end = Instant::now() + Duration::from_secs(most);
            while !done() {
                if Instant::now() >= end {
                    return false;
                }
                sleep(Duration::from_millis(200));
            }
            true
        };
        let answered = waits(10, &|| is_asking() || !is_blocked(extension)) && waits(180, &|| is_over() || !is_blocked(extension));
        if answered {
            // 창이 닫힌 뒤에 고른 것이 적힌다.
            waits(2, &|| !is_blocked(extension));
        }
        Ok(answered)
    }

    /// 창이 닫혔는가. 훑는 사이에 다른 창이 사라져 한 번 놓칠 수 있어, 이어서 세 번 안 보여야 닫힌 것으로 본다.
    fn is_over() -> bool {
        (0..3).all(|_| {
            sleep(Duration::from_millis(100));
            !is_asking()
        })
    }

    /// Windows 의 "앱 선택" 창이 떠 있는가. 시작 메뉴처럼 특별한 층에 뜨는 창이라 `EnumWindows` 에는 나오지 않는다.
    fn is_asking() -> bool {
        let mut last = None;
        for _ in 0..10_000 {
            let Ok(window) = (unsafe { FindWindowExW(None, last, PCWSTR::null(), PCWSTR::null()) }) else { return false };
            if unsafe { IsWindowVisible(window).as_bool() && program_of(window).is_some_and(|it| it.to_lowercase().ends_with(r"\openwith.exe")) } {
                return true;
            }
            last = Some(window);
        }
        false
    }

    unsafe fn program_of(window: HWND) -> Option<String> {
        let mut id = 0;
        GetWindowThreadProcessId(window, Some(&mut id));
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, id).ok()?;
        let mut name = [0u16; 1024];
        let mut length = name.len() as u32;
        let read = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(name.as_mut_ptr()), &mut length);
        let _ = CloseHandle(process);
        read.ok()?;
        Some(String::from_utf16_lossy(&name[..length as usize]))
    }

    /// "%SystemRoot%\a.dll" 의 % 부분을 채운다. 모르는 이름이 있으면 없다.
    fn expand(text: &str) -> Option<String> {
        let mut parts = text.split('%');
        let mut whole = parts.next()?.to_owned();
        while let Some(name) = parts.next() {
            whole += &std::env::var(name).ok()?;
            whole += parts.next()?;
        }
        Some(whole)
    }

    fn usable(icon: &str) -> Option<String> {
        let icon = expand(icon)?;
        let (file, index) = split_icon(&icon);
        // 폴더 없이 적힌 이름은 Windows 폴더의 것이다.
        let file = if Path::new(file).is_absolute() { PathBuf::from(file) } else { PathBuf::from(expand(r"%SystemRoot%\System32")?).join(file) };
        let text = file.to_str()?;
        (tells_type(text, index) && file.is_file()).then(|| format!("{text},{index}"))
    }

    fn icon_of(program: &str) -> Option<String> {
        usable(&read(CLASSES_ROOT, &format!(r"{program}\DefaultIcon"), "")?)
    }

    /// 지금까지 보이던 아이콘을 그대로 쓰고, 없으면 그 형식의 원래 프로그램, 그것도 없으면 직접 그린 것을 쓴다.
    fn icon(extension: &str, drawn: &Path) -> String {
        let mine = id(extension);
        let current = current(extension);
        // 기본 앱이 된 뒤에는 바꾸기 전의 아이콘을 알 수 없으므로 적어 둔 것을 지킨다.
        let kept = current.as_deref().is_some_and(|it| it == mine).then(|| icon_of(&mine)).flatten();
        let kept = kept.filter(|icon| Path::new(split_icon(icon).0) != drawn);
        let named = [
            current,
            read(CLASSES_ROOT, &format!(".{extension}"), ""),
            read(CURRENT_USER, BEFORE, extension),
            // 우리가 이은 뒤에 설치한 프로그램의 이름은 여기에만 보인다.
            read(LOCAL_MACHINE, &format!(r"{CLASSES}\.{extension}"), ""),
        ];
        let programs = named.iter().flatten().map(String::as_str).chain(makers(extension).iter().copied());
        kept.or_else(|| programs.filter(|it| *it != mine).find_map(icon_of)).unwrap_or_else(|| format!("{},0", drawn.display()))
    }

    pub fn is_registered() -> bool {
        CURRENT_USER.open(CAPABILITIES).is_ok()
    }

    pub fn register() -> Result<(), String> {
        let program = std::env::current_exe().map_err(|e| e.to_string())?;
        let drawn = program.with_file_name("file-icons");
        let changed = write_all(&program.display().to_string(), &drawn).map_err(|e| e.to_string())?;
        if changed {
            announce();
        }
        Ok(())
    }

    fn write_all(program: &str, drawn: &Path) -> windows_registry::Result<bool> {
        let mut changed = false;
        for (extension, name, picture) in TYPES {
            let mine = id(extension);
            let class = format!(r"{CLASSES}\{mine}");
            changed |= write(&format!(r"{class}\DefaultIcon"), "", &icon(extension, &drawn.join(format!("{picture}.ico"))))?;
            changed |= write(&class, "", name)?;
            changed |= write(&format!(r"{class}\shell\open\command"), "", &format!("\"{program}\" \"%1\""))?;
            let with = CURRENT_USER.create(format!(r"{CLASSES}\.{extension}\OpenWithProgids"))?;
            if with.get_string(&mine).is_err() {
                with.set_string(&mine, "")?;
                changed = true;
            }
            changed |= write(&format!(r"{CAPABILITIES}\FileAssociations"), &format!(".{extension}"), &mine)?;
        }
        changed |= write(CAPABILITIES, "ApplicationName", "N-Vkit")?;
        changed |= write(CAPABILITIES, "ApplicationDescription", "문서와 사진을 열고 발표합니다.")?;
        changed |= write(APPS, "N-Vkit", CAPABILITIES)?;
        Ok(changed)
    }

    /// 등록한 것만 지운다. 하나를 지우지 못해도 나머지는 지운다.
    pub fn unregister() -> Result<(), String> {
        for (extension, ..) in TYPES {
            let mine = id(extension);
            let _ = give_back(extension);
            let _ = CURRENT_USER.remove_tree(format!(r"{CLASSES}\{mine}"));
            if let Ok(with) = CURRENT_USER.options().read().write().open(format!(r"{CLASSES}\.{extension}\OpenWithProgids")) {
                let _ = with.remove_value(&mine);
            }
        }
        if let Ok(apps) = CURRENT_USER.options().read().write().open(APPS) {
            let _ = apps.remove_value("N-Vkit");
        }
        let _ = CURRENT_USER.remove_tree(APP);
        announce();
        if is_registered() { Err("등록한 것이 남아 있음".into()) } else { Ok(()) }
    }

    /// 탐색기가 아이콘을 다시 읽게 한다.
    fn announce() {
        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
    }

    pub fn defaults() -> Defaults {
        let mut found = Defaults::default();
        let wanted = kinds_in(&read(CURRENT_USER, APP, WANTED).unwrap_or_default());
        for (extension, _, kind) in TYPES {
            match current(extension) {
                Some(it) if it == id(extension) => found.own.push(extension),
                Some(it) if is_plain(&it) => found.plain.push(extension),
                _ if wanted.contains(kind) => found.waiting.push(extension),
                _ => {}
            }
        }
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_type_is_openable_and_drawn() {
        let known = [crate::EXTENSIONS, crate::images::EXTENSIONS].concat();
        assert_eq!(TYPES.iter().map(|it| it.0).collect::<Vec<_>>(), known);
        for (.., picture) in TYPES {
            let drawn = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("file-icons/{picture}.ico"));
            assert!(drawn.is_file(), "{picture}");
        }
    }

    #[test]
    fn every_type_belongs_to_a_kind_in_the_installer() {
        let hooks = include_str!("../hooks.nsh");
        for (at, kind) in KINDS.iter().enumerate() {
            assert!(TYPES.iter().any(|it| it.2 == *kind), "{kind}");
            assert!(hooks.contains(&format!("{} {kind} ", 1 << at)), "{kind}");
        }
        assert!(TYPES.iter().all(|it| KINDS.contains(&it.2)));
        assert_eq!(bits(|kind| FIRST.contains(&kind)), 7);
    }

    #[test]
    fn every_kind_can_be_asked_with_a_sample() {
        for kind in KINDS {
            assert!(TYPES.iter().any(|it| it.2 == *kind && SAMPLES.iter().any(|(extension, _)| *extension == it.0)), "{kind}");
        }
        for (extension, sample) in SAMPLES {
            assert!(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("samples/sample.{sample}")).is_file(), "{extension}");
        }
    }

    #[test]
    fn only_samples_are_not_opened() {
        let at = |folder: &str| std::env::temp_dir().join(folder).join("a.pdf").to_string_lossy().into_owned();
        assert!(is_sample(&at(SAMPLE_FOLDER)));
        assert!(!is_sample(&at("문서")));
        assert!(!is_sample("a.pdf"));
    }

    #[test]
    fn kinds_are_read_as_the_installer_writes_them() {
        assert_eq!(kinds_in(" show pdf"), ["pdf", "show"]);
        assert!(kinds_in("-").is_empty());
        assert!(kinds_in("").is_empty());
    }

    #[test]
    fn icon_paths_are_read_as_windows_writes_them() {
        assert_eq!(split_icon(r"C:\Windows\Installer\{90}\wordicon.exe,1"), (r"C:\Windows\Installer\{90}\wordicon.exe", 1));
        assert_eq!(split_icon(r#""C:\Program Files\a, b\pdf.dll", -201"#), (r"C:\Program Files\a, b\pdf.dll", -201));
        assert_eq!(split_icon(r"C:\a, b\hwp.ico"), (r"C:\a, b\hwp.ico", 0));
    }

    #[test]
    fn icons_shared_by_all_types_are_skipped() {
        assert!(tells_type(r"C:\Office\wordicon.exe", 13));
        assert!(tells_type(r"C:\a\pdf.ico", 0));
        for (file, index) in [(r"C:\Apps\viewer.EXE", 0), (r"C:\N-Vkit\n-vkit.exe", 1), ("%1", 0), ("@{Photos.png}", 0), ("", 0)] {
            assert!(!tells_type(file, index), "{file}");
        }
    }
}
