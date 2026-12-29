//! 한 창에 문서를 탭으로 모은다. 탭마다 화면(webview)이 따로라서, 옮겨도 다시 읽지 않고 서로의 문서를 볼 수 없다.
//! 창 맨 위의 탭 줄도 따로 뜬 화면이라, 큰 문서를 여는 동안에도 다른 탭으로 갈 수 있다.
//! 보이지 않는 탭은 감추지 않고 창 밖으로 밀어 둔다. 감추면 저장이나 변환이 멈춘다.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::menu::{Menu, MenuItem};
use tauri::webview::WebviewBuilder;
use tauri::window::WindowBuilder;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Position, Rect, Size, State, Webview, WebviewUrl, Window};

use crate::bounds::LastBounds;
use crate::edit::Edits;
use crate::images::Benches;
use crate::index::Index;
use crate::notes::Writers;
use crate::windows::{is_document, Tasks, HOME};
use crate::{dropped, drops, panels, show, Documents};

/// 탭을 담는 창과 그 창의 탭 줄. 뒤에 같은 번호가 붙는다.
const FRAME: &str = "win-";
const BAR: &str = "tabs-";
/// 탭 줄의 높이. style.css 의 #tabs 와 같아야 한다.
const HEIGHT: f64 = 40.0;
/// 메뉴에서 고른 일. 뒤에 탭 이름이 붙는다.
const DETACH: &str = "tab-detach:";
const CLOSE: &str = "tab-close:";
const OTHERS: &str = "tab-others:";

pub fn is_frame(label: &str) -> bool {
    label.starts_with(FRAME)
}

/// 떨어뜨린 파일을 여는 화면. 문서와 탭 줄이고, 도움말이나 청중 화면은 아니다.
pub fn takes_files(label: &str) -> bool {
    is_document(label) || label.starts_with(BAR)
}

fn bar_of(frame: &str) -> String {
    format!("{BAR}{}", frame.trim_start_matches(FRAME))
}

#[derive(Clone, Debug, PartialEq)]
struct Strip {
    frame: String,
    /// 홈이 있으면 언제나 맨 앞이다.
    tabs: Vec<String>,
    active: String,
    /// 발표나 사진 전체 화면이라 탭 줄을 감춘다.
    full: bool,
}

/// 어느 창에 어떤 탭이 있는지. 창은 마지막으로 쓴 것이 앞이다.
#[derive(Default)]
struct Layout {
    strips: Vec<Strip>,
    titles: HashMap<String, String>,
}

/// 탭을 뺀 뒤 창에 남은 것
#[derive(Debug, PartialEq)]
enum Left {
    Tabs,
    Nothing,
}

impl Layout {
    fn at(&self, frame: &str) -> Option<&Strip> {
        self.strips.iter().find(|strip| strip.frame == frame)
    }

    fn at_mut(&mut self, frame: &str) -> Option<&mut Strip> {
        self.strips.iter_mut().find(|strip| strip.frame == frame)
    }

    /// 탭이나 탭 줄이 있는 창
    fn frame_of(&self, label: &str) -> Option<&str> {
        self.strips.iter().find(|strip| strip.tabs.iter().any(|tab| tab == label) || bar_of(&strip.frame) == label).map(|strip| strip.frame.as_str())
    }

    /// 새 탭을 넣을 창. 발표하는 창에는 넣지 않는다.
    fn room(&self, from: Option<&str>) -> Option<&str> {
        let near = from.and_then(|label| self.frame_of(label)).and_then(|frame| self.at(frame));
        near.into_iter().chain(&self.strips).find(|strip| !strip.full).map(|strip| strip.frame.as_str())
    }

    /// 같은 창의 다른 탭이 전체 화면이라 보일 수 없는 탭인가
    fn covered(&self, label: &str) -> bool {
        self.frame_of(label).and_then(|frame| self.at(frame)).is_some_and(|strip| strip.full && strip.active != label)
    }

    fn drop_strip(&mut self, frame: &str) -> Option<Strip> {
        let at = self.strips.iter().position(|strip| strip.frame == frame)?;
        Some(self.strips.remove(at))
    }

    fn has_home(&self) -> bool {
        self.frame_of(HOME).is_some()
    }

    fn add(&mut self, frame: &str, label: &str, active: bool) {
        let Some(strip) = self.at_mut(frame) else { return };
        let at = if label == HOME { 0 } else { strip.tabs.len() };
        strip.tabs.insert(at, label.to_owned());
        if active || strip.active.is_empty() {
            strip.active = label.to_owned();
        }
    }

    /// 보던 탭을 빼면 오른쪽, 없으면 왼쪽 탭을 보여 준다.
    fn take(&mut self, label: &str) -> Option<(String, Left)> {
        let frame = self.frame_of(label)?.to_owned();
        let strip = self.at_mut(&frame)?;
        let at = strip.tabs.iter().position(|tab| tab == label)?;
        strip.tabs.remove(at);
        if strip.active == label {
            strip.active = strip.tabs.get(at).or(strip.tabs.last()).cloned().unwrap_or_default();
        }
        let left = if strip.tabs.is_empty() { Left::Nothing } else { Left::Tabs };
        Some((frame, left))
    }

    /// 같은 창 안에서 자리를 옮긴다. 홈보다 앞으로는 가지 않는다.
    fn shift(&mut self, label: &str, to: usize) {
        let Some(frame) = self.frame_of(label).map(str::to_owned) else { return };
        let Some(strip) = self.at_mut(&frame) else { return };
        let Some(at) = strip.tabs.iter().position(|tab| tab == label).filter(|_| label != HOME) else { return };
        let tab = strip.tabs.remove(at);
        let first = usize::from(strip.tabs.first().is_some_and(|tab| tab == HOME));
        strip.tabs.insert(to.clamp(first, strip.tabs.len()), tab);
    }

    fn touch(&mut self, frame: &str) {
        if let Some(at) = self.strips.iter().position(|strip| strip.frame == frame) {
            self.strips[..=at].rotate_right(1);
        }
    }

    fn title(&self, label: &str) -> String {
        self.titles.get(label).cloned().unwrap_or_default()
    }
}

#[derive(Default)]
pub struct Tabs {
    layout: Mutex<Layout>,
    /// 창과 탭을 만들고 옮기는 동안 잡는다. 창 스레드에서는 잡지 않는다.
    building: Mutex<()>,
}

impl Tabs {
    fn with<T>(&self, act: impl FnOnce(&mut Layout) -> T) -> T {
        act(&mut self.layout.lock().unwrap_or_else(|broken| broken.into_inner()))
    }

    fn frame_of(&self, label: &str) -> Option<String> {
        self.with(|layout| layout.frame_of(label).map(str::to_owned))
    }
}

/// 탭 줄에 보일 탭
#[derive(Clone, Serialize)]
pub struct Tab {
    id: String,
    /// 홈이면 비어 있다.
    name: String,
    home: bool,
    active: bool,
}

fn tabs_in(app: &AppHandle, frame: &str) -> Vec<Tab> {
    app.state::<Tabs>().with(|layout| {
        let Some(strip) = layout.at(frame) else { return Vec::new() };
        strip.tabs.iter().map(|id| Tab { id: id.clone(), name: layout.title(id), home: id == HOME, active: *id == strip.active }).collect()
    })
}

fn window_title(name: &str) -> String {
    if name.is_empty() { "N-Vkit".into() } else { format!("{name} - N-Vkit") }
}

/// 탭 줄과 창 제목을 지금 탭에 맞춘다.
fn announce(app: &AppHandle, frame: &str) {
    let _ = app.emit_to(bar_of(frame), "tabs", tabs_in(app, frame));
    let title = app.state::<Tabs>().with(|layout| layout.at(frame).map(|strip| window_title(&layout.title(&strip.active))));
    if let (Some(window), Some(title)) = (app.get_window(frame), title) {
        let _ = window.set_title(&title);
    }
}

/// 탭의 이름을 정한다. 없으면 지운다.
pub fn name_tab(webview: &Webview, name: Option<&str>) {
    let app = webview.app_handle();
    let tabs = app.state::<Tabs>();
    tabs.with(|layout| match name {
        Some(name) => layout.titles.insert(webview.label().to_owned(), name.to_owned()),
        None => layout.titles.remove(webview.label()),
    });
    if let Some(frame) = tabs.frame_of(webview.label()) {
        announce(app, &frame);
    }
}

fn place(webview: &Webview, x: i32, y: i32, width: u32, height: u32) {
    let bounds = Rect { position: Position::Physical(PhysicalPosition::new(x, y)), size: Size::Physical(PhysicalSize::new(width, height)) };
    if let Err(error) = webview.set_bounds(bounds) {
        eprintln!("탭 자리를 맞추지 못함: {error}");
    }
}

/// 창 크기에 맞춰 탭 줄과 보이는 탭을 놓고, 나머지는 창 밖으로 민다.
pub fn arrange(app: &AppHandle, frame: &str) {
    let Some(window) = app.get_window(frame) else { return };
    let Some(strip) = app.state::<Tabs>().with(|layout| layout.at(frame).cloned()) else { return };
    let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) else { return };
    if size.width == 0 || size.height == 0 {
        return; // 최소화했다.
    }
    let bar = if strip.full { 0 } else { (HEIGHT * scale).round() as u32 };
    let rest = size.height.saturating_sub(bar);
    let away = -(size.width as i32) - 100;
    if let Some(shown) = app.get_webview(&strip.active) {
        place(&shown, 0, bar as i32, size.width, rest);
    }
    if let Some(line) = app.get_webview(&bar_of(frame)) {
        place(&line, if strip.full { away } else { 0 }, 0, size.width, bar.max(1));
    }
    for tab in strip.tabs.iter().filter(|tab| **tab != strip.active) {
        if let Some(hidden) = app.get_webview(tab) {
            place(&hidden, away, bar as i32, size.width, rest);
        }
    }
}

/// 창이 움직이면 목록 상자 같은 것이 뜰 자리도 따라가게 한다.
pub fn moved(app: &AppHandle, frame: &str) {
    #[cfg(windows)]
    if let Some(shown) = app.state::<Tabs>().with(|layout| layout.at(frame).map(|strip| strip.active.clone())).and_then(|label| app.get_webview(&label)) {
        let _ = shown.with_webview(|webview| unsafe {
            let _ = webview.controller().NotifyParentWindowPositionChanged();
        });
    }
    #[cfg(not(windows))]
    let _ = (app, frame);
}

/// 보이는 화면이 끌어온 파일을 받게 한다.
fn take_drops(app: &AppHandle, frame: &str) {
    let active = app.state::<Tabs>().with(|layout| layout.at(frame).map(|strip| strip.active.clone()));
    for webview in active.into_iter().chain([bar_of(frame)]).filter_map(|label| app.get_webview(&label)) {
        drops::listen(&webview, dropped);
    }
}

/// 창이 앞에 나왔다. 입력을 받는 화면이 없으면 지금 탭이 받게 한다. 이미 있으면 그대로 두어야 초점이 오가며 되풀이되지 않는다.
pub fn focused(app: &AppHandle, frame: &str) {
    app.state::<Tabs>().with(|layout| layout.touch(frame));
    take_drops(app, frame);
    give_focus(app, frame, false);
}

/// 지금 탭이 입력을 받게 한다. 창을 앞으로 가져온 뒤에 하도록 창 스레드에 차례로 맡긴다.
fn focus_tab(app: &AppHandle, frame: &str) {
    app.state::<Tabs>().with(|layout| layout.touch(frame));
    take_drops(app, frame);
    let (handle, frame) = (app.clone(), frame.to_owned());
    let _ = app.run_on_main_thread(move || give_focus(&handle, &frame, true));
}

fn give_focus(app: &AppHandle, frame: &str, always: bool) {
    let active = app.state::<Tabs>().with(|layout| layout.at(frame).map(|strip| strip.active.clone()));
    let (Some(window), Some(shown)) = (app.get_window(frame), active.and_then(|label| app.get_webview(&label))) else { return };
    if can_focus(&window, always) {
        let _ = shown.set_focus();
    }
}

/// 앞에 있는 창에만 초점을 준다. 뒤에 있는 창의 화면에 주면 그 창이 앞으로 나온다. 창 스레드에서만 부른다.
#[cfg(windows)]
fn can_focus(window: &Window, always: bool) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetFocus;
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    let Ok(own) = window.hwnd() else { return false };
    let (front, holder) = unsafe { (GetForegroundWindow(), GetFocus()) };
    front.0 == own.0 && (always || holder.is_invalid() || holder.0 == own.0)
}

/// 창이 앞에 나오는 것을 직접 지켜본다. 옮겨 온 탭의 초점 변화는 tauri 가 옛 창의 것으로 적어, 창의 `Focused` 가 오지 않을 때가 있다.
#[cfg(windows)]
fn watch_front(window: &Window) -> tauri::Result<()> {
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{WM_ACTIVATE, WM_NCDESTROY};

    type Watched = (AppHandle, String);
    unsafe extern "system" fn watch(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, _: usize, data: usize) -> LRESULT {
        let watched = data as *mut Watched;
        if message == WM_ACTIVATE && wparam.0 & 0xffff != 0 {
            let (app, frame) = unsafe { (*watched).clone() };
            // 창이 앞에 나오는 일을 다 마친 뒤에 하도록 다른 스레드를 거쳐 창 스레드에 맡긴다.
            std::thread::spawn(move || {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || focused(&handle, &frame));
            });
        }
        if message == WM_NCDESTROY {
            drop(unsafe { Box::from_raw(watched) });
        }
        unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
    }

    let watched: Watched = (window.app_handle().clone(), window.label().to_owned());
    let kept = window.clone();
    window.run_on_main_thread(move || {
        let Ok(own) = kept.hwnd() else { return };
        let data = Box::into_raw(Box::new(watched));
        if !unsafe { SetWindowSubclass(HWND(own.0), Some(watch), 1, data as usize) }.as_bool() {
            drop(unsafe { Box::from_raw(data) });
        }
    })
}

#[cfg(not(windows))]
fn watch_front(_: &Window) -> tauri::Result<()> {
    Ok(())
}

#[cfg(not(windows))]
fn can_focus(_: &Window, _: bool) -> bool {
    true
}

/// 빈 창을 만든다. 자리와 크기를 맞춘 뒤에 보여야 창이 튀지 않으므로 감춰 둔다.
fn build_frame(app: &AppHandle) -> tauri::Result<Window> {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let label = format!("{FRAME}{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let window = WindowBuilder::new(app, &label).title("N-Vkit").inner_size(1100.0, 800.0).min_inner_size(480.0, 360.0).visible(false).build()?;
    app.state::<Tabs>().with(|layout| layout.strips.insert(0, Strip { frame: label.clone(), tabs: Vec::new(), active: String::new(), full: false }));
    let bar = WebviewBuilder::new(bar_of(&label), WebviewUrl::App("tabs.html".into())).focused(false);
    if let Err(error) = window.add_child(bar, PhysicalPosition::new(0, 0), LogicalSize::new(1100.0, HEIGHT)) {
        let _ = discard(app, &window);
        return Err(error);
    }
    watch_front(&window)?;
    Ok(window)
}

/// 빈 창을 없앤다. 창이 사라지기 전에 여는 문서가 들어가지 않게 목록에서 먼저 뺀다.
fn discard(app: &AppHandle, window: &Window) -> tauri::Result<()> {
    app.state::<Tabs>().with(|layout| layout.drop_strip(window.label()));
    window.destroy()
}

/// 탭의 화면이 아직 없으면 만든다. 홈은 처음 볼 때 만든다.
fn fill(app: &AppHandle, window: &Window, label: &str) -> tauri::Result<Webview> {
    if let Some(made) = app.get_webview(label) {
        return Ok(made);
    }
    let size = window.inner_size()?;
    // 창 밖에 만들어 두고, 자리를 맞출 때 들여온다. 뒤에 여는 탭이 보던 탭의 입력을 빼앗지 않게 한다.
    window.add_child(WebviewBuilder::new(label, WebviewUrl::default()).focused(false), PhysicalPosition::new(-(size.width as i32) - 100, 0), size)
}

fn reveal(window: &Window) -> tauri::Result<()> {
    window.show()?;
    window.unminimize()?;
    window.set_focus()
}

fn building(app: &AppHandle, act: impl FnOnce() -> tauri::Result<()>) -> tauri::Result<()> {
    let tabs = app.state::<Tabs>();
    let _building = tabs.building.lock().unwrap_or_else(|broken| broken.into_inner());
    act()
}

/// 새 탭을 연다. `from` 이 있는 창, 없으면 마지막에 쓴 창에 넣는다. 넣을 창이 없으면 만들고, 홈도 첫 탭으로 둔다.
pub fn open(app: &AppHandle, label: &str, from: Option<&str>, active: bool) -> tauri::Result<()> {
    building(app, || {
        let tabs = app.state::<Tabs>();
        let room = tabs.with(|layout| layout.room(from).map(str::to_owned)).and_then(|frame| app.get_window(&frame));
        let fresh = room.is_none();
        let window = match room {
            Some(window) => window,
            None => {
                let first = tabs.with(|layout| layout.strips.is_empty());
                let window = build_frame(app)?;
                if let Err(error) = app.state::<LastBounds>().restore(&window, first) {
                    eprintln!("창 자리를 되살리지 못함: {error}");
                }
                window
            }
        };
        let frame = window.label();
        tabs.with(|layout| {
            if fresh && !layout.has_home() && label != HOME {
                layout.add(frame, HOME, false);
            }
            layout.add(frame, label, active || fresh);
        });
        if let Err(error) = fill(app, &window, label) {
            tabs.with(|layout| layout.take(label));
            if fresh {
                let _ = discard(app, &window);
            }
            return Err(error);
        }
        arrange(app, frame);
        announce(app, frame);
        if active || fresh {
            reveal(&window)?;
            focus_tab(app, frame);
        }
        Ok(())
    })
}

/// 이미 있는 탭을 보여 주고 그 창을 앞으로 가져온다. 아직 만드는 중이면 그대로 둔다.
/// 그 창에서 다른 탭이 발표 중이면 발표를 가리지 않고 창만 앞으로 가져온다.
pub fn select(app: &AppHandle, label: &str) -> tauri::Result<()> {
    bring(app, label, false)
}

/// `leave_full` 이면 전체 화면을 끝내고라도 보여 준다. 닫기 전에 물을 때만 쓴다.
fn bring(app: &AppHandle, label: &str, leave_full: bool) -> tauri::Result<()> {
    building(app, || {
        let tabs = app.state::<Tabs>();
        let Some(window) = tabs.frame_of(label).and_then(|frame| app.get_window(&frame)) else { return Ok(()) };
        let frame = window.label();
        if tabs.with(|layout| layout.covered(label)) {
            if !leave_full {
                return reveal(&window);
            }
            window.set_fullscreen(false)?;
            if let Some(shown) = tabs.with(|layout| layout.at(frame).map(|strip| strip.active.clone())) {
                let _ = app.emit_to(shown, "full-ended", ());
            }
        }
        fill(app, &window, label)?;
        tabs.with(|layout| {
            if let Some(strip) = layout.at_mut(frame) {
                strip.full &= strip.active == label;
                strip.active = label.to_owned();
            }
        });
        arrange(app, frame);
        announce(app, frame);
        reveal(&window)?;
        focus_tab(app, frame);
        Ok(())
    })
}

/// 홈을 보여 준다. 닫힌 창에 있었으면 `from` 이 있는 창의 첫 탭으로 다시 넣는다.
pub fn home(app: &AppHandle, from: Option<&str>) -> tauri::Result<()> {
    if app.state::<Tabs>().with(|layout| layout.has_home()) { select(app, HOME) } else { open(app, HOME, from, true) }
}

/// 탭을 닫아도 되는가. 발표 중이거나 저장하지 않은 것이 있으면 그 탭에 묻게 한다.
fn must_ask(app: &AppHandle, label: &str) -> bool {
    if show::hold_close(app, label) {
        return true;
    }
    let unsaved = app.state::<Benches>().is_unsaved(label) || app.state::<Edits>().is_unsaved(label);
    if unsaved {
        let _ = app.emit_to(label, "close-asked", ());
    }
    unsaved
}

/// 창을 닫으려 할 때 먼저 물어야 하는 탭이 있으면 그 탭을 보여 주고 true.
pub fn hold_frame(app: &AppHandle, frame: &str) -> bool {
    let Some(strip) = app.state::<Tabs>().with(|layout| layout.at(frame).cloned()) else { return false };
    // 보고 있는 탭부터 묻는다.
    let hidden = strip.tabs.into_iter().filter(|tab| *tab != strip.active);
    let Some(asked) = std::iter::once(strip.active.clone()).chain(hidden).find(|label| must_ask(app, label)) else { return false };
    // 창 스레드에서 탭을 바꾸면 멈춘다.
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(error) = bring(&app, &asked, true) {
            eprintln!("탭을 보이지 못함: {error}");
        }
    });
    true
}

fn cleanup(app: &AppHandle, label: &str) {
    app.state::<Documents>().forget(label);
    app.state::<Tasks>().forget(label);
    app.state::<Benches>().forget(label);
    app.state::<Edits>().forget(label);
    app.state::<Writers>().release(label, None);
    app.state::<Index>().forget_window(label);
    app.state::<Tabs>().with(|layout| layout.titles.remove(label));
    show::forget(app, label);
}

/// 창이 사라진 뒤 그 창에 있던 탭의 일을 정리한다.
pub fn frame_gone(app: &AppHandle, frame: &str) {
    let gone = app.state::<Tabs>().with(|layout| layout.drop_strip(frame));
    for label in gone.map(|strip| strip.tabs).unwrap_or_default() {
        cleanup(app, &label);
    }
    panels::close_alone(app, frame);
}

/// 묻지 않고 탭을 닫는다. 마지막 탭이면 창도 닫는다.
pub fn close(app: &AppHandle, label: &str) -> tauri::Result<()> {
    building(app, || {
        let Some((frame, left)) = app.state::<Tabs>().with(|layout| layout.take(label)) else { return Ok(()) };
        let window = app.get_window(&frame);
        if let (Left::Nothing, Some(window)) = (&left, &window) {
            let _ = app.state::<LastBounds>().save(window);
            cleanup(app, label);
            return discard(app, window);
        }
        let (active, full) = app.state::<Tabs>().with(|layout| layout.at_mut(&frame).map(|strip| (strip.active.clone(), std::mem::take(&mut strip.full)))).unwrap_or_default();
        if let Some(window) = &window {
            if full {
                window.set_fullscreen(false)?;
            }
            fill(app, window, &active)?;
        }
        arrange(app, &frame);
        announce(app, &frame);
        if window.is_some_and(|window| window.is_focused().unwrap_or(false)) {
            focus_tab(app, &frame);
        }
        let gone = app.get_webview(label).map(|webview| webview.close());
        cleanup(app, label);
        gone.unwrap_or(Ok(()))
    })
}

/// 저장하지 않은 것이 있으면 탭을 보여 주고 묻는다.
fn ask_to_close(app: &AppHandle, label: &str) -> tauri::Result<()> {
    if label == HOME {
        return Ok(());
    }
    if must_ask(app, label) { bring(app, label, true) } else { close(app, label) }
}

/// 탭을 끌어다 놓은 곳. 다른 창의 탭 줄이면 그 창, 아니면 없다.
fn frame_under(app: &AppHandle, at: PhysicalPosition<f64>, except: &str) -> Option<Window> {
    let frames = app.state::<Tabs>().with(|layout| layout.strips.iter().filter(|strip| !strip.full && strip.frame != except).map(|strip| strip.frame.clone()).collect::<Vec<_>>());
    frames.iter().filter_map(|frame| app.get_window(frame)).find(|window| {
        let (Ok(corner), Ok(size), Ok(scale)) = (window.inner_position(), window.inner_size(), window.scale_factor()) else { return false };
        let (x, y) = (at.x - f64::from(corner.x), at.y - f64::from(corner.y));
        x >= 0.0 && x < f64::from(size.width) && y >= 0.0 && y < HEIGHT * scale && on_top(window, at)
    })
}

/// 그 자리에서 다른 창에 가리지 않고 보이는 창인가
#[cfg(windows)]
fn on_top(window: &Window, at: PhysicalPosition<f64>) -> bool {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT};
    let seen = unsafe { GetAncestor(WindowFromPoint(POINT { x: at.x as i32, y: at.y as i32 }), GA_ROOT) };
    window.hwnd().is_ok_and(|own| own.0 == seen.0)
}

#[cfg(not(windows))]
fn on_top(_: &Window, _: PhysicalPosition<f64>) -> bool {
    true
}

/// 탭을 놓은 자리가 탭 줄의 그 탭쯤이 되는 창의 자리. 제목 줄은 언제나 화면 안에 둔다.
fn corner(app: &AppHandle, at: PhysicalPosition<f64>, scale: f64) -> PhysicalPosition<i32> {
    let (monitor, y) = (app.monitor_from_point(at.x, at.y).ok().flatten(), (at.y - 50.0 * scale) as i32);
    let y = monitor.map_or(y, |monitor| {
        let area = monitor.work_area();
        keep_title(y, area.position.y, area.size.height, monitor.scale_factor())
    });
    PhysicalPosition::new((at.x - 120.0 * scale) as i32, y)
}

fn keep_title(y: i32, top: i32, height: u32, scale: f64) -> i32 {
    let lowest = top + height as i32 - (2.0 * HEIGHT * scale) as i32;
    y.clamp(top, lowest.max(top))
}

/// 탭을 빼내 다른 창에 붙이거나 새 창으로 만든다. 화면을 그대로 옮기므로 보던 자리와 하던 일이 남는다.
fn detach(app: &AppHandle, label: &str, at: Option<PhysicalPosition<f64>>) -> tauri::Result<()> {
    building(app, || {
        let tabs = app.state::<Tabs>();
        let (Some(from), Some(webview)) = (tabs.frame_of(label), app.get_webview(label)) else { return Ok(()) };
        let Some(old) = app.get_window(&from).filter(|_| label != HOME) else { return Ok(()) };
        // 끌어내는 사이에 발표가 시작됐으면 그대로 둔다.
        let Some(alone) = tabs.with(|layout| layout.at(&from).filter(|strip| !strip.full).map(|strip| strip.tabs.len() == 1)) else { return Ok(()) };
        let onto = at.and_then(|at| frame_under(app, at, &from));
        if alone && onto.is_none() {
            let Some(at) = at else { return Ok(()) };
            return old.set_position(corner(app, at, old.scale_factor()?));
        }
        let fresh = onto.is_none();
        let window = onto.map_or_else(|| build_frame(app), Ok)?;
        let moved = if fresh { place_beside(app, &window, &old, at) } else { Ok(()) };
        if let Err(error) = moved.and_then(|()| move_into(app, &webview, &window)) {
            if fresh {
                let _ = discard(app, &window);
            }
            return Err(error);
        }
        let left = tabs.with(|layout| {
            let left = layout.take(label);
            layout.add(window.label(), label, true);
            left
        });
        arrange(app, window.label());
        announce(app, window.label());
        reveal(&window)?;
        focus_tab(app, window.label());
        if let Some((_, Left::Nothing)) = left {
            return discard(app, &old);
        }
        let active = tabs.with(|layout| layout.at(&from).map(|strip| strip.active.clone())).unwrap_or_default();
        fill(app, &old, &active)?;
        arrange(app, &from);
        announce(app, &from);
        Ok(())
    })
}

/// 화면을 다른 창으로 옮긴다. `reparent` 는 화면의 잠금을 쥔 채 창 스레드를 기다리므로, 다른 스레드에서 부르면
/// 그 사이 초점이 바뀐 것을 처리하는 창 스레드와 서로 기다리다 멈출 수 있다. 그래서 창 스레드에서 부른다.
fn move_into(app: &AppHandle, webview: &Webview, window: &Window) -> tauri::Result<()> {
    let (done, wait) = std::sync::mpsc::channel();
    let (webview, window) = (webview.clone(), window.clone());
    app.run_on_main_thread(move || {
        let _ = done.send(webview.reparent(&window));
    })?;
    wait.recv().unwrap_or_else(|_| Err(std::io::Error::other("창 스레드가 끝남").into()))
}

/// 빼낸 탭의 새 창을 놓은 자리에, 놓은 자리가 없으면 있던 창 옆에 같은 크기로 둔다.
fn place_beside(app: &AppHandle, window: &Window, old: &Window, at: Option<PhysicalPosition<f64>>) -> tauri::Result<()> {
    let size: LogicalSize<f64> = if old.is_maximized()? { LogicalSize::new(1100.0, 800.0) } else { old.inner_size()?.to_logical(old.scale_factor()?) };
    let near = old.outer_position()?;
    let spot = at.and_then(|at| Some(corner(app, at, app.monitor_from_point(at.x, at.y).ok().flatten()?.scale_factor())));
    // 배율이 다른 모니터로 옮기면 크기가 바뀌므로 자리를 먼저 정한다.
    window.set_position(spot.unwrap_or(PhysicalPosition::new(near.x + 40, near.y + 40)))?;
    window.set_size(size)
}

/// 발표나 사진을 전체 화면으로 보는 동안 탭 줄을 감춘다. 탭을 옮기는 중이면 다 옮긴 뒤에 하므로, 창은 이 다음에 찾아야 한다.
pub fn set_full(webview: &Webview, full: bool) {
    let app = webview.app_handle();
    let tabs = app.state::<Tabs>();
    let _building = tabs.building.lock().unwrap_or_else(|broken| broken.into_inner());
    let Some(frame) = tabs.frame_of(webview.label()) else { return };
    tabs.with(|layout| {
        if let Some(strip) = layout.at_mut(&frame) {
            strip.full = full;
            if full {
                strip.active = webview.label().to_owned();
            }
        }
    });
    arrange(app, &frame);
    announce(app, &frame);
}

pub fn from_menu(app: &AppHandle, id: &str) {
    let (app, id) = (app.clone(), id.to_owned());
    std::thread::spawn(move || {
        let done = if let Some(label) = id.strip_prefix(DETACH) {
            detach(&app, label, None)
        } else if let Some(label) = id.strip_prefix(CLOSE) {
            ask_to_close(&app, label)
        } else if let Some(label) = id.strip_prefix(OTHERS) {
            let others = app.state::<Tabs>().with(|layout| layout.frame_of(label).and_then(|frame| layout.at(frame)).map(|strip| strip.tabs.clone())).unwrap_or_default();
            others.iter().filter(|tab| *tab != label).try_for_each(|tab| ask_to_close(&app, tab))
        } else {
            return;
        };
        if let Err(error) = done {
            eprintln!("탭 메뉴의 일을 하지 못함: {error}");
        }
    });
}

/// 탭 줄은 자기 창의 탭만 다룬다. 문서 화면은 이 명령을 쓰지 못한다.
fn own(webview: &Webview, tabs: &Tabs, id: &str) -> Result<(), String> {
    let frame = tabs.frame_of(id).ok_or("없는 탭")?;
    if webview.label() == bar_of(&frame) { Ok(()) } else { Err("이 창의 탭이 아님".into()) }
}

fn plain(result: tauri::Result<()>) -> Result<(), String> {
    result.map_err(|error| error.to_string())
}

#[tauri::command]
pub fn tabs_now(app: AppHandle, webview: Webview, tabs: State<Tabs>) -> Vec<Tab> {
    tabs.frame_of(webview.label()).filter(|frame| bar_of(frame) == webview.label()).map(|frame| tabs_in(&app, &frame)).unwrap_or_default()
}

#[tauri::command(async)]
pub fn select_tab(app: AppHandle, webview: Webview, tabs: State<Tabs>, id: String) -> Result<(), String> {
    own(&webview, &tabs, &id)?;
    plain(select(&app, &id))
}

#[tauri::command(async)]
pub fn close_tab(app: AppHandle, webview: Webview, tabs: State<Tabs>, id: String) -> Result<(), String> {
    own(&webview, &tabs, &id)?;
    plain(ask_to_close(&app, &id))
}

#[tauri::command(async)]
pub fn move_tab(app: AppHandle, webview: Webview, tabs: State<Tabs>, id: String, to: usize) -> Result<(), String> {
    own(&webview, &tabs, &id)?;
    tabs.with(|layout| layout.shift(&id, to));
    if let Some(frame) = tabs.frame_of(&id) {
        announce(&app, &frame);
    }
    Ok(())
}

/// 탭을 탭 줄 밖에 놓았다. 놓은 자리는 화면 쪽을 믿지 않고 여기서 읽는다.
#[tauri::command(async)]
pub fn drop_tab(app: AppHandle, webview: Webview, tabs: State<Tabs>, id: String) -> Result<(), String> {
    own(&webview, &tabs, &id)?;
    let at = app.cursor_position().map_err(|e| e.to_string())?;
    plain(detach(&app, &id, Some(at)))
}

#[tauri::command(async)]
pub fn tab_menu(app: AppHandle, webview: Webview, tabs: State<Tabs>, id: String) -> Result<(), String> {
    own(&webview, &tabs, &id)?;
    let (alone, others) = tabs.with(|layout| {
        let all = layout.frame_of(&id).and_then(|frame| layout.at(frame)).map(|strip| strip.tabs.clone()).unwrap_or_default();
        (all.len() == 1, all.iter().any(|tab| *tab != id && tab != HOME))
    });
    let item = |what: &str, text: &str, enabled: bool| MenuItem::with_id(&app, format!("{what}{id}"), text, enabled, None::<&str>);
    let menu = || Menu::with_items(&app, &[&item(DETACH, "별도 창으로 빼내기", !alone)?, &item(CLOSE, "탭 닫기", true)?, &item(OTHERS, "다른 탭 모두 닫기", others)?]);
    plain(menu().and_then(|menu| webview.window().popup_menu(&menu)))
}

/// 단축키로 옆 탭에 간다. 끝에서는 반대쪽으로 돈다.
#[tauri::command(async)]
pub fn step_tab(app: AppHandle, webview: Webview, tabs: State<Tabs>, by: isize) -> Result<(), String> {
    let next = tabs.with(|layout| {
        let strip = layout.at(layout.frame_of(webview.label())?).filter(|strip| !strip.full)?;
        let at = strip.tabs.iter().position(|tab| *tab == strip.active)? as isize;
        strip.tabs.get((at + by.signum()).rem_euclid(strip.tabs.len() as isize) as usize).cloned()
    });
    next.map_or(Ok(()), |next| plain(select(&app, &next)))
}

/// 단축키로 지금 탭을 닫는다.
#[tauri::command(async)]
pub fn close_this(app: AppHandle, webview: Webview, tabs: State<Tabs>) -> Result<(), String> {
    let active = tabs.with(|layout| layout.frame_of(webview.label()).and_then(|frame| layout.at(frame)).map(|strip| strip.active.clone()));
    active.map_or(Ok(()), |active| plain(ask_to_close(&app, &active)))
}

/// 물어본 뒤 닫겠다고 답했을 때 쓴다. 탭이 아닌 창은 창을 닫는다.
#[tauri::command(async)]
pub fn close_window(app: AppHandle, webview: Webview) -> Result<(), String> {
    plain(if is_document(webview.label()) { close(&app, webview.label()) } else { webview.window().destroy() })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout(strips: &[(&str, &[&str], &str)]) -> Layout {
        let strips = strips.iter().map(|(frame, tabs, active)| Strip { frame: frame.to_string(), tabs: tabs.iter().map(|tab| tab.to_string()).collect(), active: active.to_string(), full: false });
        Layout { strips: strips.collect(), titles: HashMap::new() }
    }

    #[test]
    fn closing_the_shown_tab_shows_its_neighbour() {
        let mut layout = layout(&[("win-0", &[HOME, "doc-1", "doc-2"], "doc-1")]);
        assert_eq!(layout.take("doc-1"), Some(("win-0".into(), Left::Tabs)));
        assert_eq!(layout.at("win-0").unwrap().active, "doc-2");
        layout.take("doc-2");
        assert_eq!(layout.at("win-0").unwrap().active, HOME);
        assert_eq!(layout.take(HOME), Some(("win-0".into(), Left::Nothing)));
        assert_eq!(layout.take("doc-9"), None);
    }

    #[test]
    fn closing_another_tab_keeps_the_shown_one() {
        let mut layout = layout(&[("win-0", &[HOME, "doc-1", "doc-2"], "doc-2")]);
        layout.take("doc-1");
        assert_eq!(layout.at("win-0").unwrap().active, "doc-2");
    }

    #[test]
    fn home_stays_first() {
        let mut layout = layout(&[("win-0", &["doc-1", "doc-2"], "doc-1")]);
        layout.add("win-0", HOME, false);
        layout.shift("doc-2", 0);
        assert_eq!(layout.at("win-0").unwrap().tabs, [HOME, "doc-2", "doc-1"]);
        layout.shift(HOME, 2);
        layout.shift("doc-2", 9);
        assert_eq!(layout.at("win-0").unwrap().tabs, [HOME, "doc-1", "doc-2"]);
        assert_eq!(layout.at("win-0").unwrap().active, "doc-1");
    }

    #[test]
    fn a_presenting_tab_covers_the_others() {
        let mut layout = layout(&[("win-0", &[HOME, "doc-1"], "doc-1"), ("win-1", &["doc-2"], "doc-2")]);
        assert!(!layout.covered(HOME));
        layout.at_mut("win-0").unwrap().full = true;
        assert!(layout.covered(HOME));
        assert!(!layout.covered("doc-1"));
        assert!(!layout.covered("doc-2"));
        assert_eq!(layout.drop_strip("win-0").unwrap().tabs, [HOME, "doc-1"]);
        assert_eq!(layout.drop_strip("win-0"), None);
        assert_eq!(layout.room(None), Some("win-1"));
    }

    #[test]
    fn a_dropped_window_keeps_its_title_on_screen() {
        assert_eq!(keep_title(-45, 0, 1040, 1.0), 0);
        assert_eq!(keep_title(300, 0, 1040, 1.0), 300);
        assert_eq!(keep_title(1030, 0, 1040, 1.0), 960);
        assert_eq!(keep_title(-1130, -1080, 1080, 1.0), -1080);
    }

    #[test]
    fn new_tabs_avoid_a_window_that_is_presenting() {
        let mut layout = layout(&[("win-0", &[HOME], HOME), ("win-1", &["doc-1"], "doc-1")]);
        assert_eq!(layout.room(Some("doc-1")), Some("win-1"));
        assert_eq!(layout.room(Some("tabs-1")), Some("win-1"));
        assert_eq!(layout.room(None), Some("win-0"));
        layout.touch("win-1");
        assert_eq!(layout.room(None), Some("win-1"));
        layout.at_mut("win-1").unwrap().full = true;
        assert_eq!(layout.room(Some("doc-1")), Some("win-0"));
        layout.at_mut("win-0").unwrap().full = true;
        assert_eq!(layout.room(None), None);
    }
}
