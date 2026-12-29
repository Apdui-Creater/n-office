//! 탐색기 같은 곳에서 끌어온 파일을 받는다.
//! tauri 도 받지만, 감춰 둔 채 초점 없이 만든 창에서는 그 등록이 때때로 풀려 파일을 놓을 수 없다(tauri-apps/wry#1639).
//! 그래서 화면을 다 읽었을 때와 창을 보여 줄 때, 화면 안의 창마다 다시 건다. 창 하나에는 받는 곳이 하나뿐이라 두 번 받지 않는다.

use std::path::PathBuf;

#[cfg(windows)]
use tauri::Manager;
use tauri::Webview;

/// 놓은 파일로 할 일. 창 스레드에서 부르므로 오래 걸리는 일은 다른 스레드에 맡겨야 한다.
pub type Take = fn(&Webview, Vec<PathBuf>);

#[cfg(not(windows))]
pub fn listen(_: &Webview, _: Take) {}

#[cfg(windows)]
pub fn listen(webview: &Webview, take: Take) {
    let (app, label) = (webview.app_handle().clone(), webview.label().to_owned());
    let _ = webview.with_webview(move |platform| {
        use windows::Win32::Foundation::HWND;
        let mut root = HWND::default();
        if unsafe { platform.controller().ParentWindow(&mut root) }.is_ok() {
            target::listen(root, &app, &label, take);
        }
    });
}

#[cfg(windows)]
mod target {
    use std::cell::Cell;
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use std::path::PathBuf;

    use tauri::{AppHandle, Manager};
    use windows::core::{implement, Ref, Result, BOOL};
    use windows::Win32::Foundation::{HWND, LPARAM, POINTL};
    use windows::Win32::System::Com::{CoTaskMemFree, IDataObject, DVASPECT_CONTENT, FORMATETC, TYMED_HGLOBAL};
    use windows::Win32::System::Ole::{
        IDropTarget, IDropTarget_Impl, RegisterDragDrop, ReleaseStgMedium, RevokeDragDrop, CF_HDROP, DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_NONE,
    };
    use windows::Win32::System::SystemServices::MODIFIERKEYS_FLAGS;
    use windows::Win32::UI::Shell::{DragQueryFileW, IShellItemArray, SHCreateShellItemArrayFromDataObject, HDROP, SIGDN_FILESYSPATH};
    use windows::Win32::UI::WindowsAndMessaging::EnumChildWindows;

    #[implement(IDropTarget)]
    struct Target {
        /// 등록을 풀지 못하면 이것이 끝까지 남을 수 있어, 화면을 붙잡지 않고 이름만 둔다.
        app: AppHandle,
        label: String,
        take: super::Take,
        /// 지금 끌고 있는 것에 대한 답
        answer: Cell<DROPEFFECT>,
    }

    pub fn listen(root: HWND, app: &AppHandle, label: &str, take: super::Take) {
        unsafe extern "system" fn push(hwnd: HWND, list: LPARAM) -> BOOL {
            unsafe { (*(list.0 as *mut Vec<HWND>)).push(hwnd) };
            true.into()
        }
        let mut inside: Vec<HWND> = Vec::new();
        let _ = unsafe { EnumChildWindows(Some(root), Some(push), LPARAM(&raw mut inside as isize)) };
        for hwnd in inside {
            let target: IDropTarget = Target { app: app.clone(), label: label.to_owned(), take, answer: Cell::new(DROPEFFECT_NONE) }.into();
            // 걸려 있지 않으면 푸는 것이 실패하는데, 그때도 새로 걸면 된다.
            let _ = unsafe { RevokeDragDrop(hwnd) };
            if let Err(error) = unsafe { RegisterDragDrop(hwnd, &target) } {
                eprintln!("끌어 놓기를 걸지 못함: {error}");
            }
        }
    }

    /// 디스크에 있는 파일과 폴더의 경로. 메일 첨부처럼 파일이 아닌 것은 뺀다.
    /// 경로 목록(CF_HDROP)만 주는 프로그램이 있고, 탐색기는 260자가 넘는 경로를 그 목록으로 주지 못해 둘 다 읽는다.
    fn paths(data: Option<&IDataObject>) -> Vec<PathBuf> {
        let Some(data) = data else { return Vec::new() };
        let listed = listed(data);
        if listed.is_empty() { items(data) } else { listed }
    }

    fn listed(data: &IDataObject) -> Vec<PathBuf> {
        let format = FORMATETC { cfFormat: CF_HDROP.0, ptd: std::ptr::null_mut(), dwAspect: DVASPECT_CONTENT.0, lindex: -1, tymed: TYMED_HGLOBAL.0 as u32 };
        let Ok(mut medium) = (unsafe { data.GetData(&format) }) else { return Vec::new() };
        let list = HDROP(unsafe { medium.u.hGlobal }.0);
        let count = unsafe { DragQueryFileW(list, u32::MAX, None) };
        let paths = (0..count)
            .map(|i| {
                let mut name = vec![0; unsafe { DragQueryFileW(list, i, None) } as usize + 1];
                let length = unsafe { DragQueryFileW(list, i, Some(&mut name)) } as usize;
                PathBuf::from(OsString::from_wide(&name[..length]))
            })
            .collect();
        unsafe { ReleaseStgMedium(&mut medium) };
        paths
    }

    fn items(data: &IDataObject) -> Vec<PathBuf> {
        let Ok(items) = (unsafe { SHCreateShellItemArrayFromDataObject::<_, IShellItemArray>(data) }) else { return Vec::new() };
        let count = unsafe { items.GetCount() }.unwrap_or(0);
        (0..count)
            .filter_map(|i| unsafe {
                let name = items.GetItemAt(i).ok()?.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
                let path = PathBuf::from(OsString::from_wide(name.as_wide()));
                CoTaskMemFree(Some(name.0 as _));
                Some(path)
            })
            .collect()
    }

    /// 보낸 쪽이 허락한 것으로만 답한다. "이동"으로 답하면 보낸 쪽이 원본을 지울 수 있어 쓰지 않는다.
    fn answer(allowed: DROPEFFECT) -> DROPEFFECT {
        [DROPEFFECT_COPY, DROPEFFECT_LINK].into_iter().find(|effect| allowed.contains(*effect)).unwrap_or(DROPEFFECT_NONE)
    }

    impl IDropTarget_Impl for Target_Impl {
        fn DragEnter(&self, data: Ref<'_, IDataObject>, _: MODIFIERKEYS_FLAGS, _: &POINTL, effect: *mut DROPEFFECT) -> Result<()> {
            let any = !paths(data.as_ref()).is_empty();
            unsafe {
                self.answer.set(if any { answer(*effect) } else { DROPEFFECT_NONE });
                *effect = self.answer.get();
            }
            Ok(())
        }

        fn DragOver(&self, _: MODIFIERKEYS_FLAGS, _: &POINTL, effect: *mut DROPEFFECT) -> Result<()> {
            unsafe { *effect = self.answer.get() };
            Ok(())
        }

        fn DragLeave(&self) -> Result<()> {
            Ok(())
        }

        fn Drop(&self, data: Ref<'_, IDataObject>, _: MODIFIERKEYS_FLAGS, _: &POINTL, effect: *mut DROPEFFECT) -> Result<()> {
            unsafe { *effect = self.answer.get() };
            if self.answer.get() != DROPEFFECT_NONE {
                if let Some(webview) = self.app.get_webview(&self.label) {
                    (self.take)(&webview, paths(data.as_ref()));
                }
            }
            Ok(())
        }
    }
}
