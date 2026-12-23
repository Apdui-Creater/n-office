//! 화면이 인쇄용으로 늘어놓은 페이지를 WebView2 의 인쇄 기능으로 PDF 로 만든다.

use tauri::ipc::Response;
use tauri::WebviewWindow;

/// 용지 크기와 여백은 화면 쪽이 적은 것(@page)을 따른다.
#[tauri::command(async)]
pub fn print_page(window: WebviewWindow) -> Result<Response, String> {
    print(&window).map(Response::new)
}

#[cfg(windows)]
fn print(window: &WebviewWindow) -> Result<Vec<u8>, String> {
    use base64::prelude::{Engine, BASE64_STANDARD};
    use serde_json::json;

    /// 한 번에 받을 크기. 통째로 받으면 큰 문서에서 기억 공간을 몇 배로 쓴다.
    const CHUNK: usize = 4 << 20;

    let made = devtools(window, "Page.printToPDF", &json!({ "printBackground": true, "preferCSSPageSize": true, "transferMode": "ReturnAsStream" }))?;
    let stream = &made["stream"];
    let mut data = Vec::new();
    let read = loop {
        let part = match devtools(window, "IO.read", &json!({ "handle": stream, "size": CHUNK })) {
            Ok(part) => part,
            Err(error) => break Err(error),
        };
        let text = part["data"].as_str().unwrap_or_default();
        if part["base64Encoded"] == true {
            if let Err(error) = BASE64_STANDARD.decode_vec(text, &mut data) {
                break Err(error.to_string());
            }
        } else {
            data.extend_from_slice(text.as_bytes());
        }
        if part["eof"] == true {
            break Ok(());
        }
    };
    let _ = devtools(window, "IO.close", &json!({ "handle": stream }));
    read.map(|()| data)
}

/// WebView2 의 개발자 도구 기능을 하나 부르고 답을 기다린다. 창 스레드에서 부르면 답이 오지 않는다.
#[cfg(windows)]
fn devtools(window: &WebviewWindow, method: &'static str, params: &serde_json::Value) -> Result<serde_json::Value, String> {
    use std::sync::mpsc::channel;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::HSTRING;

    let (answer, answered) = channel();
    let params = HSTRING::from(params.to_string());
    window
        .with_webview(move |webview| {
            let later = answer.clone();
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, json| {
                let _ = later.send(result.map(|()| json).map_err(|e| e.to_string()));
                Ok(())
            }));
            let method = HSTRING::from(method);
            let called = unsafe { webview.controller().CoreWebView2().and_then(|core| core.CallDevToolsProtocolMethod(&method, &params, &handler)) };
            if let Err(error) = called {
                let _ = answer.send(Err(error.to_string()));
            }
        })
        .map_err(|e| e.to_string())?;
    // 창이 닫히면 답을 보낼 페이지가 사라져 여기서 끝난다.
    let json = answered.recv().map_err(|e| e.to_string())??;
    serde_json::from_str(&json).map_err(|e| e.to_string())
}

#[cfg(not(windows))]
fn print(_: &WebviewWindow) -> Result<Vec<u8>, String> {
    Err("Windows 에서만 됩니다".into())
}
