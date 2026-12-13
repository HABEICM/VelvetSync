mod media_resolver;
mod updater;

use std::sync::Mutex;

use media_resolver::{check_binary_available, ResolvedMediaResult};
use protocol::MediaItem;
use serde::{Deserialize, Serialize};
use sync_server::{get_local_ipv4_addresses, start_embedded_server, EmbeddedServerHandle};
use tauri::{LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder};
use url::Url;

const CINEMA_WINDOW_LABEL: &str = "cinema-browser";
const CINEMA_EMBED_LABEL: &str = "cinema-embed";

const CINEMA_INIT_SCRIPT: &str = r#"
(function() {
  if (window.__velvetCinemaInit) return;
  window.__velvetCinemaInit = true;

  function findPrimaryVideo(root) {
    var best = null;
    var bestArea = -1;
    var videos = root.querySelectorAll('video');
    for (var i = 0; i < videos.length; i++) {
      var v = videos[i];
      var rect = v.getBoundingClientRect();
      var area = rect.width * rect.height;
      if (area > bestArea) {
        bestArea = area;
        best = v;
      }
    }
    var iframes = root.querySelectorAll('iframe');
    for (var j = 0; j < iframes.length; j++) {
      try {
        var doc = iframes[j].contentDocument;
        if (doc) {
          var inner = findPrimaryVideo(doc);
          if (inner) return inner;
        }
      } catch (_) {}
    }
    return best;
  }

  window.__velvetControl = function(action, position) {
    var v = findPrimaryVideo(document);
    if (!v) return;
    if (typeof position === 'number' && isFinite(position) && position >= 0) {
      if (Math.abs((v.currentTime || 0) - position) > 0.75 || action === 'seek') {
        try { v.currentTime = position; } catch (_) {}
      }
    }
    if (action === 'play') {
      try { var p = v.play(); if (p && p.catch) p.catch(function() {}); } catch (_) {}
    } else if (action === 'pause') {
      try { v.pause(); } catch (_) {}
    }
  };
})();
"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerInfo {
    pub ws_url: String,
    pub local_ips: Vec<String>,
    pub port: u16,
    pub running: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DependenciesStatus {
    pub yt_dlp_available: bool,
    pub ffmpeg_available: bool,
}

struct AppServerState {
    handle: Mutex<Option<EmbeddedServerHandle>>,
}

impl Default for AppServerState {
    fn default() -> Self {
        Self {
            handle: Mutex::new(None),
        }
    }
}

fn build_server_info(guard: &Option<EmbeddedServerHandle>) -> ServerInfo {
    match guard {
        Some(handle) => {
            let primary_ip = handle
                .local_ips
                .first()
                .cloned()
                .unwrap_or_else(|| "127.0.0.1".to_string());
            ServerInfo {
                ws_url: format!("ws://{primary_ip}:{}/ws", handle.port),
                local_ips: handle.local_ips.clone(),
                port: handle.port,
                running: true,
            }
        }
        None => ServerInfo {
            ws_url: String::new(),
            local_ips: get_local_ipv4_addresses(),
            port: 0,
            running: false,
        },
    }
}

#[tauri::command]
async fn start_local_server(
    port: u16,
    state: tauri::State<'_, AppServerState>,
) -> Result<ServerInfo, String> {
    // Stop any previously running embedded server first
    {
        let mut guard = state
            .handle
            .lock()
            .map_err(|_| "Server state lock poisoned".to_string())?;
        if let Some(mut existing) = guard.take() {
            existing.shutdown();
        }
    }

    let handle = start_embedded_server(port).await?;
    let mut guard = state
        .handle
        .lock()
        .map_err(|_| "Server state lock poisoned".to_string())?;
    *guard = Some(handle);

    Ok(build_server_info(&guard))
}

#[tauri::command]
fn stop_local_server(state: tauri::State<'_, AppServerState>) -> Result<(), String> {
    let mut guard = state
        .handle
        .lock()
        .map_err(|_| "Server state lock poisoned".to_string())?;
    if let Some(mut handle) = guard.take() {
        handle.shutdown();
    }
    Ok(())
}

#[tauri::command]
fn get_server_status(state: tauri::State<'_, AppServerState>) -> ServerInfo {
    match state.handle.lock() {
        Ok(guard) => build_server_info(&guard),
        Err(_) => ServerInfo {
            ws_url: String::new(),
            local_ips: get_local_ipv4_addresses(),
            port: 0,
            running: false,
        },
    }
}

#[tauri::command]
async fn resolve_media(url: String, mode: String) -> Result<ResolvedMediaResult, String> {
    media_resolver::resolve_media(url, mode).await
}

#[tauri::command]
async fn resolve_track_stream(target: String) -> Result<MediaItem, String> {
    media_resolver::resolve_track_stream(target).await
}

#[tauri::command]
async fn check_dependencies() -> DependenciesStatus {
    let (yt_dlp_available, ffmpeg_available) = tokio::join!(
        check_binary_available("yt-dlp"),
        check_binary_available("ffmpeg")
    );
    DependenciesStatus {
        yt_dlp_available,
        ffmpeg_available,
    }
}

#[tauri::command]
async fn embed_cinema_webview(
    app: tauri::AppHandle,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let trimmed = url.trim();
    let parsed_url =
        Url::parse(trimmed).map_err(|_| "Некорректный URL для встроенного плеера".to_string())?;
    if parsed_url.scheme() != "http" && parsed_url.scheme() != "https" {
        return Err("Поддерживаются только http:// и https:// ссылки".to_string());
    }

    if let Some(existing) = app.get_webview(CINEMA_EMBED_LABEL) {
        let _ = existing.close();
    }
    if let Some(existing_popup) = app.get_webview_window(CINEMA_WINDOW_LABEL) {
        let _ = existing_popup.close();
    }

    let main_window = app
        .get_window("main")
        .ok_or_else(|| "Главное окно VelvetSync не найдено".to_string())?;

    let builder = tauri::webview::WebviewBuilder::new(
        CINEMA_EMBED_LABEL,
        WebviewUrl::External(parsed_url),
    )
    .initialization_script(CINEMA_INIT_SCRIPT);

    main_window
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width.max(100.0), height.max(100.0)),
        )
        .map_err(|e| format!("Не удалось встроить кино-плеер: {e}"))?;

    Ok(())
}

#[tauri::command]
async fn resize_cinema_webview(
    app: tauri::AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if let Some(webview) = app.get_webview(CINEMA_EMBED_LABEL) {
        webview
            .set_position(LogicalPosition::new(x, y))
            .map_err(|e| format!("Не удалось переместить кино-плеер: {e}"))?;
        webview
            .set_size(LogicalSize::new(width.max(1.0), height.max(1.0)))
            .map_err(|e| format!("Не удалось изменить размер кино-плеера: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
async fn close_cinema_webview(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(webview) = app.get_webview(CINEMA_EMBED_LABEL) {
        let _ = webview.close();
    }
    if let Some(window) = app.get_webview_window(CINEMA_WINDOW_LABEL) {
        let _ = window.close();
    }
    Ok(())
}

#[tauri::command]
async fn open_cinema_browser(
    app: tauri::AppHandle,
    url: String,
    title: Option<String>,
) -> Result<(), String> {
    let trimmed = url.trim();
    let parsed_url = Url::parse(trimmed).map_err(|_| "Некорректный URL для кино-браузера".to_string())?;
    if parsed_url.scheme() != "http" && parsed_url.scheme() != "https" {
        return Err("Поддерживаются только http:// и https:// ссылки".to_string());
    }

    if let Some(existing) = app.get_webview_window(CINEMA_WINDOW_LABEL) {
        let _ = existing.close();
    }

    let suffix = title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| parsed_url.host_str().unwrap_or("Просмотр"));
    let window_title = format!("VelvetSync Кино-браузер — {suffix}");

    WebviewWindowBuilder::new(&app, CINEMA_WINDOW_LABEL, WebviewUrl::External(parsed_url))
        .title(window_title)
        .inner_size(1100.0, 700.0)
        .min_inner_size(800.0, 500.0)
        .resizable(true)
        .initialization_script(CINEMA_INIT_SCRIPT)
        .build()
        .map_err(|e| format!("Не удалось открыть кино-браузер: {e}"))?;

    Ok(())
}

#[tauri::command]
async fn control_cinema_browser(
    app: tauri::AppHandle,
    action: String,
    position: f64,
) -> Result<(), String> {
    let safe_action = match action.trim().to_ascii_lowercase().as_str() {
        "play" => "play",
        "pause" => "pause",
        "seek" => "seek",
        _ => return Err(format!("Unsupported cinema action: {action}")),
    };
    let safe_pos = if position.is_finite() && position >= 0.0 {
        position
    } else {
        0.0
    };

    let script = format!(
        r#"(function() {{
            if (typeof window.__velvetControl === 'function') {{
                window.__velvetControl('{safe_action}', {safe_pos});
                return;
            }}
            var v = document.querySelector('video');
            if (!v) return;
            if ('{safe_action}' === 'seek' || Math.abs((v.currentTime || 0) - {safe_pos}) > 0.75) {{
                try {{ v.currentTime = {safe_pos}; }} catch (_) {{}}
            }}
            if ('{safe_action}' === 'play') {{
                try {{ var p = v.play(); if (p && p.catch) p.catch(function() {{}}); }} catch (_) {{}}
            }} else if ('{safe_action}' === 'pause') {{
                try {{ v.pause(); }} catch (_) {{}}
            }}
        }})();"#,
    );

    if let Some(webview) = app.get_webview(CINEMA_EMBED_LABEL) {
        return webview
            .eval(&script)
            .map_err(|e| format!("Не удалось отправить команду во встроенный плеер: {e}"));
    }

    if let Some(window) = app.get_webview_window(CINEMA_WINDOW_LABEL) {
        return window
            .eval(&script)
            .map_err(|e| format!("Не удалось отправить команду в кино-браузер: {e}"));
    }

    Ok(())
}

#[tauri::command]
async fn close_cinema_browser(app: tauri::AppHandle) -> Result<(), String> {
    close_cinema_webview(app).await
}

#[tauri::command]
async fn check_for_updates() -> Result<updater::UpdateInfo, String> {
    updater::check_for_updates().await
}

#[tauri::command]
async fn install_update(app: tauri::AppHandle, download_url: String) -> Result<(), String> {
    updater::install_update(download_url).await?;
    app.exit(0);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppServerState::default())
        .invoke_handler(tauri::generate_handler![
            start_local_server,
            stop_local_server,
            get_server_status,
            resolve_media,
            resolve_track_stream,
            check_dependencies,
            embed_cinema_webview,
            resize_cinema_webview,
            close_cinema_webview,
            open_cinema_browser,
            control_cinema_browser,
            close_cinema_browser,
            check_for_updates,
            install_update
        ])
        .run(tauri::generate_context!())
        .expect("error while running VelvetSync application");
}
