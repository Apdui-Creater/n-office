//! 새 정식판이 나왔는지 묻는다. GitHub 의 "최신 릴리스" 주소가 넘겨주는 곳(…/releases/tag/v1.0.0)에서 버전만 읽는다.
//! 시험판은 나오지 않고, 문서나 사용자에 대한 것은 보내지 않는다. 화면 쪽은 인터넷에 닿지 못하게 두고 여기서만 묻는다.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, State};

const HOST: &str = "github.com";
const LATEST: &str = "/apdui-creater/n-office/releases/latest";
const CONTACT: &str = "ndir.supply@gmail.com";

const HOUR: Duration = Duration::from_secs(3600);
const MINUTE: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Latest {
    /// 아직 공개된 정식판이 없으면 비어 있다.
    version: Option<String>,
    /// 지금 쓰는 판보다 새롭다.
    newer: bool,
}

struct Asked {
    at: Instant,
    found: Result<Latest, String>,
}

/// 마지막으로 물은 결과. 창이 여럿이어도 한 번만 묻는다.
#[derive(Default)]
pub struct Updates(Mutex<Option<Asked>>);

/// `now` 는 정보 창을 열 때다. 그 밖에는 여섯 시간에 한 번만 묻는다. 묻지 못했으면 조금 뒤에 다시 묻는다.
#[tauri::command(async)]
pub fn latest_version(app: AppHandle, updates: State<Updates>, now: bool) -> Result<Latest, String> {
    let mut last = updates.0.lock().unwrap_or_else(|broken| broken.into_inner());
    if let Some(Asked { at, found }) = &*last {
        let wait = match (now, found.is_ok()) {
            (true, true) => 10 * MINUTE,
            (true, false) => Duration::ZERO,
            (false, true) => 6 * HOUR,
            (false, false) => 30 * MINUTE,
        };
        if at.elapsed() < wait {
            return found.clone();
        }
    }
    let mine = app.package_info().version.to_string();
    let found = ask(LATEST).map(|version| Latest { newer: version.as_deref().is_some_and(|it| key(it) > key(&mine)), version });
    *last = Some(Asked { at: Instant::now(), found: found.clone() });
    found
}

/// 화면 쪽이 여는 주소를 정하지 못하게, 갈 곳은 여기서 정한다.
#[tauri::command(async)]
pub fn open_outside(app: AppHandle, what: &str) -> Result<(), String> {
    let version = app.package_info().version.to_string();
    let address = match what {
        "download" => format!("https://{HOST}{LATEST}"),
        "report" => mail(&format!("N-Vkit {version} 오류 제보"), &format!("어떤 파일에서 생겼나요? (확장자):\r\n무엇을 하다가 생겼나요?:\r\n어떻게 보였나요?:\r\n\r\n쓰는 버전: N-Vkit {version}\r\n")),
        "suggest" => mail(&format!("N-Vkit {version} 개선 제안"), ""),
        "defaults" => "ms-settings:defaultapps?registeredAppUser=N-Vkit".into(),
        _ => return Err("모르는 곳".into()),
    };
    open(&address)
}

fn mail(subject: &str, body: &str) -> String {
    format!("mailto:{CONTACT}?subject={}&body={}", escape(subject), escape(body))
}

fn escape(text: &str) -> String {
    text.bytes()
        .map(|byte| if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) { char::from(byte).to_string() } else { format!("%{byte:02X}") })
        .collect()
}

/// "https://github.com/…/releases/tag/v1.0.0" → "1.0.0"
fn tag_of(address: &str) -> Option<&str> {
    let version = address.trim().rsplit_once("/releases/tag/")?.1.trim_start_matches('v');
    key(version).map(|_| version)
}

/// 견주는 값. 숫자 셋이 같으면 시험판('-' 가 붙은 것)이 정식판보다 앞이다.
fn key(version: &str) -> Option<([u32; 3], bool)> {
    let (numbers, trial) = version.split_once('-').map_or((version, false), |(numbers, _)| (numbers, true));
    let mut parts = [0; 3];
    let mut given = numbers.split('.');
    for part in &mut parts {
        let Some(text) = given.next() else { break };
        *part = text.parse().ok()?;
    }
    given.next().is_none().then_some((parts, !trial))
}

/// 가장 새 정식판. 저장소가 비공개이거나 정식판이 없으면 없다.
fn ask(path: &str) -> Result<Option<String>, String> {
    let (status, location) = head(path)?;
    match status {
        404 => Ok(None),
        300..=399 if location.ends_with("/releases") => Ok(None),
        300..=399 => tag_of(&location).map(|version| Some(version.to_owned())).ok_or(format!("모르는 곳으로 넘겨줌: {location}")),
        _ => Err(format!("답이 {status}")),
    }
}

/// Windows 에 든 통신 기능을 쓴다. 회사 PC 의 프록시와 인증서 설정을 그대로 따른다.
#[cfg(windows)]
fn head(path: &str) -> Result<(u32, String), String> {
    use std::ffi::c_void;
    use windows::core::{w, Error, HSTRING, PCWSTR};
    use windows::Win32::Networking::WinHttp::*;

    struct Handle(*mut c_void);
    impl Drop for Handle {
        fn drop(&mut self) {
            let _ = unsafe { WinHttpCloseHandle(self.0) };
        }
    }
    let own = |handle: *mut c_void| if handle.is_null() { Err(Error::from_thread()) } else { Ok(Handle(handle)) };
    let get = || unsafe {
        let session = own(WinHttpOpen(w!("N-Vkit"), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, PCWSTR::null(), PCWSTR::null(), 0))?;
        WinHttpSetTimeouts(session.0, 10_000, 10_000, 10_000, 10_000)?;
        let connection = own(WinHttpConnect(session.0, &HSTRING::from(HOST), INTERNET_DEFAULT_HTTPS_PORT, 0))?;
        let request = own(WinHttpOpenRequest(
            connection.0,
            w!("HEAD"),
            &HSTRING::from(path),
            PCWSTR::null(),
            PCWSTR::null(),
            std::ptr::null(),
            WINHTTP_FLAG_SECURE,
        ))?;
        // 넘겨주는 주소만 읽으면 되므로 따라가지 않는다.
        WinHttpSetOption(Some(request.0), WINHTTP_OPTION_DISABLE_FEATURE, Some(&WINHTTP_DISABLE_REDIRECTS.to_ne_bytes()))?;
        WinHttpSendRequest(request.0, None, None, 0, 0, 0)?;
        WinHttpReceiveResponse(request.0, std::ptr::null_mut())?;
        let mut status = 0u32;
        let mut size = size_of::<u32>() as u32;
        WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some((&raw mut status).cast()),
            &mut size,
            std::ptr::null_mut(),
        )?;
        let mut location = [0u16; 1024];
        let mut size = size_of_val(&location) as u32; // 바이트 수
        let found = WinHttpQueryHeaders(request.0, WINHTTP_QUERY_LOCATION, PCWSTR::null(), Some(location.as_mut_ptr().cast()), &mut size, std::ptr::null_mut());
        let length = if found.is_ok() { size as usize / 2 } else { 0 };
        Ok::<_, Error>((status, String::from_utf16_lossy(&location[..length])))
    };
    get().map_err(|error| error.to_string())
}

#[cfg(not(windows))]
fn head(_: &str) -> Result<(u32, String), String> {
    Err("Windows 에서만 묻는다".into())
}

#[cfg(windows)]
fn open(address: &str) -> Result<(), String> {
    use windows::core::{w, HSTRING, PCWSTR};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let done = unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(address), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
    // 32 까지는 오류 번호이다.
    if done.0 as isize > 32 { Ok(()) } else { Err(format!("열지 못함 {:?}", done.0)) }
}

#[cfg(not(windows))]
fn open(_: &str) -> Result<(), String> {
    Err("Windows 에서만 연다".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newer_version_is_found() {
        assert_eq!(tag_of("https://github.com/a/b/releases/tag/v1.0.8"), Some("1.0.8"));
        assert_eq!(tag_of("https://github.com/login"), None);
        assert_eq!(tag_of("https://github.com/a/b/releases/tag/latest"), None);
        for (mine, latest, newer) in [
            ("0.19.0", "1.0.0", true),
            ("1.0.8", "1.0.10", true),
            ("1.0.8", "1.0.8", false),
            ("1.1", "1.1.0", false),
            ("1.1.0", "1.0.9", false),
            ("1.1.0-beta.2", "1.1.0", true),
        ] {
            assert_eq!(key(latest) > key(mine), newer, "{mine} / {latest}");
        }
    }

    #[test]
    fn mail_address_keeps_korean() {
        assert_eq!(mail("오류 1", "a\r\n&"), "mailto:ndir.supply@gmail.com?subject=%EC%98%A4%EB%A5%98%201&body=a%0D%0A%26");
    }

    /// 실제로 묻는다. 인터넷이 확실한 GitHub Actions 의 Windows 에서만 돈다.
    #[test]
    fn asks_github() {
        if cfg!(not(windows)) || std::env::var_os("GITHUB_ACTIONS").is_none() {
            return;
        }
        // 정식판이 나와 있는 같은 사람의 공개 저장소
        assert!(ask("/Apdui-Creater/N-dir/releases/latest").unwrap().is_some());
        assert_eq!(ask("/apdui-creater/n-office-not-here/releases/latest"), Ok(None));
    }
}
