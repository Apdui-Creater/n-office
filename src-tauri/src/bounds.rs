//! 마지막으로 쓴 창의 크기와 자리.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow, Window};

use crate::store;

/// 저장한 자리가 화면에 이만큼은 걸쳐 있어야 그대로 쓴다. 제목 줄을 잡을 수 있어야 한다.
const VISIBLE: i32 = 80;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Bounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

pub struct LastBounds {
    file: PathBuf,
    last: Mutex<Option<Bounds>>,
}

impl LastBounds {
    pub fn load(file: PathBuf) -> Self {
        let last = std::fs::read(&file).ok().and_then(|data| serde_json::from_slice(&data).ok());
        Self { file, last: Mutex::new(last) }
    }

    /// 최대화하거나 최소화한 창은 원래 크기를 알 수 없으므로 앞서 저장한 크기를 남긴다.
    pub fn save(&self, window: &Window) -> tauri::Result<()> {
        if window.is_minimized()? || window.is_fullscreen()? {
            return Ok(());
        }
        let maximized = window.is_maximized()?;
        let mut last = self.last.lock().unwrap();
        let next = match *last {
            Some(before) if maximized => Bounds { maximized, ..before },
            _ => {
                let (position, size) = (window.outer_position()?, window.inner_size()?);
                Bounds { x: position.x, y: position.y, width: size.width, height: size.height, maximized }
            }
        };
        if *last != Some(next) {
            *last = Some(next);
            store::write(&self.file, &serde_json::to_vec(&next)?)?;
        }
        Ok(())
    }

    /// 첫 창은 저장한 자리에, 그 뒤의 창은 크기만 맞춰 겹치지 않게 연다. 그 자리의 모니터가 없으면 크기만 맞춘다.
    pub fn restore(&self, window: &WebviewWindow, first: bool) -> tauri::Result<()> {
        let Some(last) = *self.last.lock().unwrap() else { return Ok(()) };
        let on_screen = window.available_monitors()?.iter().any(|monitor| {
            let (position, size) = (monitor.position(), monitor.size());
            shows(last, position.x, position.y, size.width, size.height)
        });
        if on_screen && first {
            // 배율이 다른 모니터로 옮기면 크기가 바뀌므로 자리를 먼저 정한다.
            window.set_position(PhysicalPosition::new(last.x, last.y))?;
        }
        window.set_size(PhysicalSize::new(last.width, last.height))?;
        if last.maximized {
            window.maximize()?;
        }
        Ok(())
    }
}

fn shows(bounds: Bounds, x: i32, y: i32, width: u32, height: u32) -> bool {
    let (right, bottom) = (x + width as i32, y + height as i32);
    bounds.x + bounds.width as i32 >= x + VISIBLE && bounds.x + VISIBLE <= right && bounds.y >= y - 8 && bounds.y + VISIBLE <= bottom
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn position_off_every_monitor_is_not_used() {
        let at = |x, y| Bounds { x, y, width: 1000, height: 700, maximized: false };
        assert!(shows(at(100, 100), 0, 0, 1920, 1080));
        assert!(shows(at(-8, -8), 0, 0, 1920, 1080));
        assert!(!shows(at(2000, 100), 0, 0, 1920, 1080));
        assert!(shows(at(2000, 100), 1920, 0, 1920, 1080));
        assert!(!shows(at(-1500, 100), 0, 0, 1920, 1080));
        assert!(!shows(at(100, 1050), 0, 0, 1920, 1080));
    }
}
