//! 기본 앱으로 골라도 파일이 저마다의 아이콘으로 보이게, 형식마다 따로 Windows 에 등록한다.
//! 등록하지 않으면 Windows 가 모든 형식에 이 프로그램의 아이콘을 씌워 Word 인지 PDF 인지 알아볼 수 없다.
//! 지금 사용자(HKCU)에만 적고, 무엇이 기본 앱인지는 건드리지 않는다.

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
}

#[tauri::command(async)]
pub fn default_types() -> Defaults {
    #[cfg(windows)]
    return registry::defaults();
    #[cfg(not(windows))]
    Defaults::default()
}

/// 설치·제거 프로그램이 부른 것이면 그 일만 하고 true. 창은 띄우지 않는다.
pub fn asked_by_installer() -> bool {
    let Some(asked) = std::env::args().nth(1) else { return false };
    let done = match asked.as_str() {
        "--register" => register(),
        "--unregister" => unregister(),
        _ => return false,
    };
    if let Err(error) = done {
        eprintln!("파일 형식을 등록하지 못함: {error}");
    }
    true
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
use registry::{register, unregister};
#[cfg(not(windows))]
fn register() -> Result<(), String> {
    Ok(())
}
#[cfg(not(windows))]
fn unregister() -> Result<(), String> {
    Ok(())
}

#[cfg(windows)]
mod registry {
    use std::path::{Path, PathBuf};

    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
    use windows_registry::{Key, CLASSES_ROOT, CURRENT_USER};

    use super::{makers, split_icon, tells_type, Defaults, TYPES};

    const CLASSES: &str = r"Software\Classes";
    const APP: &str = r"Software\N-Vkit";
    const CAPABILITIES: &str = r"Software\N-Vkit\Capabilities";
    const APPS: &str = r"Software\RegisteredApplications";
    const CHOICES: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts";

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
        let chosen = chosen(extension);
        // 기본 앱이 된 뒤에는 바꾸기 전의 아이콘을 알 수 없으므로 적어 둔 것을 지킨다.
        let kept = chosen.as_deref().is_some_and(|it| it == mine).then(|| icon_of(&mine)).flatten();
        let kept = kept.filter(|icon| Path::new(split_icon(icon).0) != drawn);
        let named = [chosen, read(CLASSES_ROOT, &format!(".{extension}"), "")];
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
        for (extension, ..) in TYPES {
            match chosen(extension) {
                Some(it) if it == id(extension) => found.own.push(extension),
                Some(it) if it.eq_ignore_ascii_case(r"Applications\n-vkit.exe") => found.plain.push(extension),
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
