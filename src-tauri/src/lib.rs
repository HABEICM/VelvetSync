mod media_resolver;
mod screen_capture;
mod updater;

use std::sync::{Arc, Mutex};

use media_resolver::{check_binary_available, ResolvedMediaResult};
use protocol::{MediaItem, MediaSourceType};
use serde::{Deserialize, Serialize};
use sync_server::{get_local_ipv4_addresses, start_embedded_server, EmbeddedServerHandle};
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder,
};
use url::Url;
use uuid::Uuid;

const CINEMA_WINDOW_LABEL: &str = "cinema-browser";
const CINEMA_EMBED_LABEL: &str = "cinema-embed";
const VK_SCRAPER_LABEL: &str = "vk-scraper";
const VK_SCRAPER_RESULT_HOST: &str = "velvetsync-vk-result.invalid";

const VK_SCRAPER_INIT_SCRIPT: &str = r#"
(function() {
  if (window.__velvetVkScraperInit) return;
  window.__velvetVkScraperInit = true;

  var started = Date.now();
  var maxWaitMs = 6000;
  var sent = false;
  var lastCount = 0;
  var stableTicks = 0;

  function cleanText(s) {
    return (s || '').replace(/\s+/g, ' ').trim();
  }

  function decodeHtmlEntities(str) {
    if (!str) return '';
    var txt = document.createElement('textarea');
    txt.innerHTML = str;
    return cleanText(txt.value);
  }

  function extractTracks() {
    var rows = document.querySelectorAll('.audio_row, .AudioRow, [data-audio]');
    var seen = {};
    var tracks = [];

    for (var i = 0; i < rows.length && tracks.length < 50; i++) {
      var row = rows[i];
      var title = '';
      var artist = '';

      var dataAudio = row.getAttribute('data-audio');
      if (dataAudio) {
        try {
          var parsed = JSON.parse(dataAudio);
          if (Array.isArray(parsed) && parsed.length >= 5) {
            if (typeof parsed[3] === 'string') title = decodeHtmlEntities(parsed[3]);
            if (typeof parsed[4] === 'string') artist = decodeHtmlEntities(parsed[4]);
          }
        } catch (_) {}
      }

      if (!title) {
        var titleEl = row.querySelector('.audio_row__title_inner_text, .audio_row__title_inner, .audio_row__title, [class*="title"]');
        if (titleEl) title = cleanText(titleEl.textContent);
      }
      if (!artist) {
        var artistEl = row.querySelector('.audio_row__performers, .audio_row__performer, [class*="performer"], [class*="artist"]');
        if (artistEl) artist = cleanText(artistEl.textContent);
      }

      if (!title) continue;
      var key = (artist + '::' + title).toLowerCase();
      if (seen[key]) continue;
      seen[key] = true;
      tracks.push({ title: title, artist: artist });
    }
    return tracks;
  }

  function finish(tracks) {
    if (sent) return;
    sent = true;
    try {
      window.location.href = 'https://velvetsync-vk-result.invalid/#' + encodeURIComponent(JSON.stringify(tracks));
    } catch (_) {}
  }

  var timer = setInterval(function() {
    if (sent) {
      clearInterval(timer);
      return;
    }
    var tracks = extractTracks();
    if (tracks.length > 0) {
      if (tracks.length === lastCount) {
        stableTicks++;
      } else {
        lastCount = tracks.length;
        stableTicks = 0;
      }
      if (stableTicks >= 2 || tracks.length >= 50) {
        clearInterval(timer);
        finish(tracks);
        return;
      }
    }
    if (Date.now() - started >= maxWaitMs) {
      clearInterval(timer);
      finish(tracks);
    }
  }, 250);
})();
"#;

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

#[derive(Debug, Deserialize)]
struct VkScrapedTrack {
    title: String,
    #[serde(default)]
    artist: String,
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn decode_vk_scraper_fragment(fragment: &str) -> Vec<(String, String)> {
    let decoded = percent_decode(fragment);
    let Ok(parsed) = serde_json::from_str::<Vec<VkScrapedTrack>>(&decoded) else {
        return Vec::new();
    };
    parsed
        .into_iter()
        .take(50)
        .filter_map(|t| {
            let title = t.title.trim().to_string();
            let artist = t.artist.trim().to_string();
            if title.is_empty() {
                None
            } else {
                Some((artist, title))
            }
        })
        .collect()
}

async fn resolve_vk_playlist_via_webview(
    app: &tauri::AppHandle,
    url: &str,
) -> Result<ResolvedMediaResult, String> {
    let vk_url = Url::parse(url).map_err(|_| "Некорректная ссылка VK плейлиста".to_string())?;
    if vk_url.scheme() != "http" && vk_url.scheme() != "https" {
        return Err("Поддерживаются только http:// и https:// ссылки".to_string());
    }

    if let Some(existing) = app.get_webview_window(VK_SCRAPER_LABEL) {
        let _ = existing.close();
    }

    let (tx, rx) = tokio::sync::oneshot::channel::<Vec<(String, String)>>();
    let tx_holder = Arc::new(Mutex::new(Some(tx)));
    let tx_nav = Arc::clone(&tx_holder);

    let window = WebviewWindowBuilder::new(app, VK_SCRAPER_LABEL, WebviewUrl::External(vk_url))
        .visible(false)
        .inner_size(900.0, 700.0)
        .initialization_script(VK_SCRAPER_INIT_SCRIPT)
        .on_navigation(move |nav_url| {
            if nav_url.host_str() == Some(VK_SCRAPER_RESULT_HOST) {
                let tracks = nav_url
                    .fragment()
                    .map(decode_vk_scraper_fragment)
                    .unwrap_or_default();
                if let Ok(mut guard) = tx_nav.lock() {
                    if let Some(sender) = guard.take() {
                        let _ = sender.send(tracks);
                    }
                }
                return false;
            }
            true
        })
        .build()
        .map_err(|e| format!("Не удалось запустить скрытый парсер VK: {e}"))?;

    let scraped = tokio::time::timeout(std::time::Duration::from_secs(8), rx)
        .await
        .ok()
        .and_then(|res| res.ok())
        .unwrap_or_default();

    let _ = window.close();

    let items: Vec<MediaItem> = scraped
        .into_iter()
        .take(50)
        .map(|(artist, title)| {
            let search_url = if artist.is_empty() {
                format!("lazy:ytsearch1:{title}")
            } else {
                format!("lazy:ytsearch1:{artist} {title}")
            };
            MediaItem {
                id: Uuid::new_v4().to_string(),
                url: search_url,
                original_url: url.to_string(),
                title,
                artist: if artist.is_empty() {
                    None
                } else {
                    Some(artist)
                },
                thumbnail: None,
                duration_sec: None,
                source_type: MediaSourceType::Direct,
                qualities: Vec::new(),
                needs_proxy: false,
            }
        })
        .collect();

    if items.is_empty() {
        return Err("Не удалось извлечь треки из плейлиста VK".to_string());
    }

    Ok(ResolvedMediaResult {
        items,
        resolved_via: "vk-webview".to_string(),
    })
}

#[tauri::command]
async fn resolve_media(
    app: tauri::AppHandle,
    url: String,
    mode: String,
) -> Result<ResolvedMediaResult, String> {
    let trimmed = url.trim();
    if mode.eq_ignore_ascii_case("music") && media_resolver::is_vk_music_playlist_url(trimmed) {
        if let Ok(result) = resolve_vk_playlist_via_webview(&app, trimmed).await {
            if !result.items.is_empty() {
                return Ok(result);
            }
        }
    }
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
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.center();
            }

            let open_item = MenuItemBuilder::with_id("open", "Открыть VelvetSync").build(app)?;
            let quit_item = MenuItemBuilder::with_id("quit", "Выйти полностью").build(app)?;
            let tray_menu = MenuBuilder::new(app)
                .item(&open_item)
                .separator()
                .item(&quit_item)
                .build()?;

            let mut tray_builder = TrayIconBuilder::new()
                .tooltip("VelvetSync")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(window) = tray.app_handle().get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            tray_builder.build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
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
            install_update,
            screen_capture::list_capture_sources,
            screen_capture::start_native_screen_share,
            screen_capture::stop_native_screen_share
        ])
        .run(tauri::generate_context!())
        .expect("error while running VelvetSync application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_vk_scraper_json_fragment() {
        let encoded = "%5B%7B%22title%22%3A%22Minor%22%2C%22artist%22%3A%22Miyagi%20%26%20Andy%20Panda%22%7D%2C%7B%22title%22%3A%22%22%2C%22artist%22%3A%22Skip%22%7D%5D";
        let tracks = decode_vk_scraper_fragment(encoded);
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].0, "Miyagi & Andy Panda");
        assert_eq!(tracks[0].1, "Minor");
    }
}
