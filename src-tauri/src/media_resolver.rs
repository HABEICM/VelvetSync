use std::{
    collections::BTreeMap,
    ffi::OsStr,
    path::PathBuf,
};

use protocol::{MediaItem, MediaQuality, MediaSourceType};
use regex::Regex;
use serde::{Deserialize, Serialize};
use tokio::process::Command;
use url::Url;
use uuid::Uuid;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const DESKTOP_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const DIRECT_MEDIA_EXTENSIONS: &[&str] = &[
    ".mp4", ".webm", ".mkv", ".mp3", ".ogg", ".wav", ".m4a", ".flac",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedMediaResult {
    pub items: Vec<MediaItem>,
    pub resolved_via: String,
}

#[derive(Debug, Deserialize)]
struct YtDlpFormat {
    url: Option<String>,
    ext: Option<String>,
    protocol: Option<String>,
    vcodec: Option<String>,
    acodec: Option<String>,
    height: Option<u32>,
    tbr: Option<f64>,
    format_note: Option<String>,
}

#[derive(Debug, Deserialize)]
struct YtDlpEntry {
    id: Option<String>,
    title: Option<String>,
    uploader: Option<String>,
    artist: Option<String>,
    channel: Option<String>,
    thumbnail: Option<String>,
    duration: Option<f64>,
    url: Option<String>,
    webpage_url: Option<String>,
    original_url: Option<String>,
    protocol: Option<String>,
    #[serde(default)]
    formats: Vec<YtDlpFormat>,
    entries: Option<Vec<serde_json::Value>>,
}

#[derive(Debug, Deserialize)]
struct SpotifyOEmbed {
    title: Option<String>,
    author_name: Option<String>,
    thumbnail_url: Option<String>,
}

fn new_hidden_command<S: AsRef<OsStr>>(program: S) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

pub fn find_binary_path(base_name: &str) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) && !base_name.ends_with(".exe") {
        format!("{base_name}.exe")
    } else {
        base_name.to_string()
    };

    // a) Next to std::env::current_exe() (portable bundle support)
    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(dir) = current_exe.parent() {
            let candidate = dir.join(&exe_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    // b) Search PATH
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(&exe_name);
            if candidate.is_file() {
                return Some(candidate);
            }
            if cfg!(windows) {
                let plain = dir.join(base_name);
                if plain.is_file() {
                    return Some(plain);
                }
            }
        }
    }

    // c) %LOCALAPPDATA%\Microsoft\WinGet\Links\<exe_name>
    if cfg!(windows) {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let winget_candidate = PathBuf::from(local_app_data)
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join(&exe_name);
            if winget_candidate.is_file() {
                return Some(winget_candidate);
            }
        }
    }

    None
}

pub fn find_yt_dlp_bin() -> Option<PathBuf> {
    find_binary_path("yt-dlp")
}

pub async fn check_binary_available(name: &str) -> bool {
    let program = if name == "yt-dlp" {
        match find_yt_dlp_bin() {
            Some(p) => p,
            None => return false,
        }
    } else {
        find_binary_path(name).unwrap_or_else(|| PathBuf::from(name))
    };

    let mut cmd = new_hidden_command(program);
    cmd.arg("--version");
    match cmd.output().await {
        Ok(out) => out.status.success(),
        Err(_) => false,
    }
}

pub fn extract_youtube_video_id(url: &str) -> Option<String> {
    let parsed = Url::parse(url).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();

    let is_valid_id = |id: &str| {
        id.len() == 11
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };

    if host == "youtu.be" || host.ends_with(".youtu.be") {
        let seg = parsed.path_segments()?.find(|s| !s.is_empty())?;
        if is_valid_id(seg) {
            return Some(seg.to_string());
        }
    }

    if host == "youtube.com"
        || host.ends_with(".youtube.com")
        || host == "youtube-nocookie.com"
        || host.ends_with(".youtube-nocookie.com")
    {
        if let Some((_, v)) = parsed.query_pairs().find(|(k, _)| k == "v") {
            if is_valid_id(&v) {
                return Some(v.into_owned());
            }
        }

        let segments: Vec<&str> = parsed
            .path_segments()?
            .filter(|s| !s.is_empty())
            .collect();
        if segments.len() >= 2
            && matches!(segments[0], "shorts" | "embed" | "live" | "v")
            && is_valid_id(segments[1])
        {
            return Some(segments[1].to_string());
        }
    }

    None
}

pub fn is_cinema_browser_site(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    [
        "zona.",
        "lordfilm",
        "kinogo",
        "rezka",
        "hdrezka",
        "animego",
        "jut.su",
        "filmix",
        "seasonvar",
        "lostfilm",
    ]
    .iter()
    .any(|kw| host.contains(kw))
}

const CLOUD_PLAYLIST_API: &str = "https://velvetsync-server.onrender.com/api/playlist";
const CLOUD_AUDIO_STREAM_API: &str = "https://velvetsync-server.onrender.com/api/audio-stream";

pub fn build_cloud_audio_stream_url(query_or_url: &str) -> String {
    format!(
        "{CLOUD_AUDIO_STREAM_API}?q={}",
        percent_encode(query_or_url)
    )
}

fn is_vk_host(host: &str) -> bool {
    host == "vk.com"
        || host.ends_with(".vk.com")
        || host == "vk.ru"
        || host.ends_with(".vk.ru")
}

pub fn is_vk_video_url(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let path = parsed.path().to_ascii_lowercase();
    (is_vk_host(&host) && path.contains("video"))
        || host == "vkvideo.ru"
        || host.ends_with(".vkvideo.ru")
}

pub fn detect_direct_source_type(url: &str) -> Option<MediaSourceType> {
    let parsed = Url::parse(url).ok()?;
    let path_lower = parsed.path().to_ascii_lowercase();

    if path_lower.ends_with(".m3u8") {
        return Some(MediaSourceType::Hls);
    }

    if DIRECT_MEDIA_EXTENSIONS
        .iter()
        .any(|ext| path_lower.ends_with(ext))
    {
        return Some(MediaSourceType::Direct);
    }

    None
}

pub fn title_from_url(url: &str) -> String {
    if let Ok(parsed) = Url::parse(url) {
        if let Some(segments) = parsed.path_segments() {
            if let Some(last) = segments.filter(|s| !s.is_empty()).last() {
                let cleaned = last.replace(['_', '-'], " ");
                if !cleaned.trim().is_empty() {
                    return cleaned;
                }
            }
        }
        if let Some(host) = parsed.host_str() {
            return host.to_string();
        }
    }
    "Untitled Media".to_string()
}

pub fn is_spotify_or_yandex_music(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    host.contains("open.spotify.com")
        || host.contains("music.yandex.ru")
        || host.contains("music.yandex.com")
}

pub fn is_vk_music_playlist_url(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let path = parsed.path().to_ascii_lowercase();

    is_vk_host(&host)
        && (path.contains("/music/playlist")
            || path.contains("/music/album")
            || parsed
                .query_pairs()
                .any(|(k, v)| k == "z" && v.contains("audio_playlist")))
}

pub fn is_music_playlist_url(url: &str) -> bool {
    if is_vk_music_playlist_url(url) {
        return true;
    }

    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let path = parsed.path().to_ascii_lowercase();

    if host.contains("youtube.com") || host.contains("youtu.be") {
        let has_list_param = parsed.query_pairs().any(|(k, v)| k == "list" && !v.is_empty());
        if has_list_param || path.contains("/playlist") {
            return true;
        }
    }

    if host.contains("soundcloud.com") && path.contains("/sets/") {
        return true;
    }

    false
}

pub fn parse_spotify_collection(url: &str) -> Option<(&'static str, String)> {
    let parsed = Url::parse(url).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if !host.contains("open.spotify.com") {
        return None;
    }
    let segments: Vec<&str> = parsed
        .path_segments()?
        .filter(|s| !s.is_empty())
        .collect();
    for pair in segments.windows(2) {
        let kind = match pair[0].to_ascii_lowercase().as_str() {
            "playlist" => "playlist",
            "album" => "album",
            _ => continue,
        };
        let id = pair[1].trim();
        if !id.is_empty() {
            return Some((kind, id.to_string()));
        }
    }
    None
}

pub fn is_yandex_music_collection(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let path = parsed.path().to_ascii_lowercase();
    (host.contains("music.yandex.ru") || host.contains("music.yandex.com"))
        && (path.contains("/playlists/") || (path.contains("/album/") && !path.contains("/track/")))
}

pub async fn resolve_track_stream(target: String) -> Result<MediaItem, String> {
    let trimmed = target.trim();
    let clean_target = trimmed.strip_prefix("lazy:").unwrap_or(trimmed).trim();
    if clean_target.is_empty() {
        return Err("Empty track target".to_string());
    }

    if let Ok(items) = resolve_via_yt_dlp(clean_target, true).await {
        if let Some(item) = items.into_iter().next() {
            return Ok(item);
        }
    }

    Ok(MediaItem {
        id: Uuid::new_v4().to_string(),
        url: build_cloud_audio_stream_url(clean_target),
        original_url: clean_target.to_string(),
        title: clean_target.trim_start_matches("ytsearch1:").to_string(),
        artist: None,
        thumbnail: None,
        duration_sec: None,
        source_type: MediaSourceType::Direct,
        qualities: Vec::new(),
        needs_proxy: false,
    })
}

pub async fn resolve_media(url: String, mode: String) -> Result<ResolvedMediaResult, String> {
    let trimmed = url.trim().to_string();
    if trimmed.is_empty() {
        return Err("URL cannot be empty".to_string());
    }

    let is_music = mode.eq_ignore_ascii_case("music");

    // Plain-text music search (e.g., "Miyagi Minor" or "Кино Группа крови")
    if is_music && !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        let search_query = format!("ytsearch1:{trimmed}");
        if let Ok(items) = resolve_via_yt_dlp(&search_query, true).await {
            if !items.is_empty() {
                return Ok(ResolvedMediaResult {
                    items,
                    resolved_via: "music-search".to_string(),
                });
            }
        }
        return Ok(ResolvedMediaResult {
            items: vec![MediaItem {
                id: Uuid::new_v4().to_string(),
                url: build_cloud_audio_stream_url(&search_query),
                original_url: trimmed.clone(),
                title: trimmed,
                artist: None,
                thumbnail: None,
                duration_sec: None,
                source_type: MediaSourceType::Direct,
                qualities: Vec::new(),
                needs_proxy: false,
            }],
            resolved_via: "cloud-audio-stream".to_string(),
        });
    }

    let parsed = Url::parse(&trimmed).map_err(|_| "Invalid URL format".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only http:// and https:// URLs are supported".to_string());
    }

    // 1. Direct media files & .m3u8 playlists
    if let Some(source_type) = detect_direct_source_type(&trimmed) {
        let item = MediaItem {
            id: Uuid::new_v4().to_string(),
            url: trimmed.clone(),
            original_url: trimmed.clone(),
            title: title_from_url(&trimmed),
            artist: None,
            thumbnail: None,
            duration_sec: None,
            source_type,
            qualities: Vec::new(),
            needs_proxy: source_type == MediaSourceType::Hls,
        };
        return Ok(ResolvedMediaResult {
            items: vec![item],
            resolved_via: "direct".to_string(),
        });
    }

    // 2. Music playlists & Spotify / Yandex Music links in music mode
    if is_music {
        if is_spotify_or_yandex_music(&trimmed) {
            if let Ok(result) = resolve_music_platform_link(&trimmed).await {
                return Ok(result);
            }
        }
        if is_music_playlist_url(&trimmed) {
            if let Ok(items) = resolve_flat_playlist_via_yt_dlp(&trimmed).await {
                if !items.is_empty() {
                    return Ok(ResolvedMediaResult {
                        items,
                        resolved_via: "yt-dlp-playlist".to_string(),
                    });
                }
            }
        }
    }

    // 2b. Fast, reliable YouTube embed in video mode (instant load + IFrame API sync, avoids googlevideo 403/hangs)
    if !is_music {
        if let Some(video_id) = extract_youtube_video_id(&trimmed) {
            let embed_url = format!(
                "https://www.youtube.com/embed/{video_id}?enablejsapi=1&autoplay=1&rel=0&playsinline=1"
            );
            let title = fetch_youtube_oembed_title(&trimmed)
                .await
                .unwrap_or_else(|| format!("YouTube ({video_id})"));
            let item = MediaItem {
                id: video_id.clone(),
                url: embed_url,
                original_url: trimmed.clone(),
                title,
                artist: None,
                thumbnail: Some(format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg")),
                duration_sec: None,
                source_type: MediaSourceType::Embed,
                qualities: Vec::new(),
                needs_proxy: false,
            };
            return Ok(ResolvedMediaResult {
                items: vec![item],
                resolved_via: "youtube-embed".to_string(),
            });
        }
    }

    // 2c. Known cinema sites (Zona, LordFilm, Kinogo, Rezka, etc.): skip slow yt-dlp, resolve fast for Cinema Browser
    if !is_music && is_cinema_browser_site(&trimmed) {
        return resolve_via_html_fallback(&trimmed).await;
    }

    // 3. yt-dlp resolution (VK Video, Twitch, Rutube, SoundCloud, YouTube music audio, etc.)
    match resolve_via_yt_dlp(&trimmed, is_music).await {
        Ok(items) if !items.is_empty() => {
            return Ok(ResolvedMediaResult {
                items,
                resolved_via: "yt-dlp".to_string(),
            });
        }
        Ok(_) => {}
        Err(_) => {}
    }

    // 3a. Cloud audio stream fallback in music mode (bypasses local ISP DNS blocks)
    if is_music {
        let video_id = extract_youtube_video_id(&trimmed);
        let title = if let Some(ref vid) = video_id {
            fetch_youtube_oembed_title(&trimmed)
                .await
                .unwrap_or_else(|| format!("YouTube ({vid})"))
        } else {
            title_from_url(&trimmed)
        };
        let thumbnail = video_id
            .as_deref()
            .map(|vid| format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg"));
        return Ok(ResolvedMediaResult {
            items: vec![MediaItem {
                id: Uuid::new_v4().to_string(),
                url: build_cloud_audio_stream_url(&trimmed),
                original_url: trimmed,
                title,
                artist: None,
                thumbnail,
                duration_sec: None,
                source_type: MediaSourceType::Direct,
                qualities: Vec::new(),
                needs_proxy: false,
            }],
            resolved_via: "cloud-audio-stream".to_string(),
        });
    }

    // 3b. Guaranteed YouTube nocookie embed fallback if yt-dlp fails or is unavailable
    if let Some(video_id) = extract_youtube_video_id(&trimmed) {
        let embed_url = format!(
            "https://www.youtube-nocookie.com/embed/{video_id}?enablejsapi=1&autoplay=0&rel=0"
        );
        let item = MediaItem {
            id: video_id.clone(),
            url: embed_url,
            original_url: trimmed.clone(),
            title: format!("YouTube ({video_id})"),
            artist: None,
            thumbnail: Some(format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg")),
            duration_sec: None,
            source_type: MediaSourceType::Embed,
            qualities: Vec::new(),
            needs_proxy: false,
        };
        return Ok(ResolvedMediaResult {
            items: vec![item],
            resolved_via: "youtube-embed".to_string(),
        });
    }

    // 4. Fallback for cinema sites (LordFilm, Zona, etc.): HTML scan for .m3u8/.mp4/iframe
    resolve_via_html_fallback(&trimmed).await
}

async fn fetch_youtube_oembed_title(url: &str) -> Option<String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .user_agent(DESKTOP_USER_AGENT)
        .build()
        .ok()?;
    let oembed_url = format!(
        "https://www.youtube.com/oembed?url={}&format=json",
        percent_encode(url)
    );
    let resp = client.get(&oembed_url).send().await.ok()?;
    let meta = resp.json::<SpotifyOEmbed>().await.ok()?;
    meta.title.filter(|t| !t.trim().is_empty())
}

async fn resolve_music_platform_link(url: &str) -> Result<ResolvedMediaResult, String> {
    let client = build_http_client()?;

    // Spotify playlist / album -> fast embed scrape returning lazy:ytsearch1 items,
    // with automatic European cloud fallback if local region is geo-blocked
    if let Some((kind, id)) = parse_spotify_collection(url) {
        let embed_url = format!("https://open.spotify.com/embed/{kind}/{id}");
        if let Ok(resp) = client.get(&embed_url).send().await {
            if let Ok(html) = resp.text().await {
                let items = extract_spotify_embed_tracks(&html, url);
                if !items.is_empty() {
                    return Ok(ResolvedMediaResult {
                        items,
                        resolved_via: "spotify-playlist".to_string(),
                    });
                }
            }
        }

        if let Some(cloud_result) = fetch_cloud_playlist(url).await {
            return Ok(cloud_result);
        }
    }

    // Yandex Music playlist / album -> HTML track extraction returning lazy:ytsearch1 items
    if is_yandex_music_collection(url) {
        if let Ok(resp) = client.get(url).send().await {
            if let Ok(html) = resp.text().await {
                let items = extract_yandex_tracks(&html, url);
                if !items.is_empty() {
                    return Ok(ResolvedMediaResult {
                        items,
                        resolved_via: "yandex-playlist".to_string(),
                    });
                }
            }
        }

        if let Some(cloud_result) = fetch_cloud_playlist(url).await {
            return Ok(cloud_result);
        }
    }

    let (mut query_title, mut artist, mut thumbnail) = (None, None, None);

    if url.to_ascii_lowercase().contains("open.spotify.com") {
        let oembed_url = format!(
            "https://open.spotify.com/oembed?url={}",
            percent_encode(url)
        );
        if let Ok(resp) = client.get(&oembed_url).send().await {
            if let Ok(meta) = resp.json::<SpotifyOEmbed>().await {
                query_title = meta.title;
                artist = meta.author_name;
                thumbnail = meta.thumbnail_url;
            }
        }
    }

    if query_title.is_none() {
        if let Ok(resp) = client.get(url).send().await {
            if let Ok(html) = resp.text().await {
                query_title = extract_meta_content(&html, "og:title")
                    .or_else(|| extract_html_title(&html));
                if artist.is_none() {
                    artist = extract_meta_content(&html, "og:description");
                }
                if thumbnail.is_none() {
                    thumbnail = extract_meta_content(&html, "og:image");
                }
            }
        }
    }

    let search_title = query_title
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Could not extract track metadata".to_string())?;

    let search_query = match artist.as_deref().filter(|a| !a.trim().is_empty()) {
        Some(a) if !search_title.to_ascii_lowercase().contains(&a.to_ascii_lowercase()) => {
            format!("ytsearch1:{search_title} {a}")
        }
        _ => format!("ytsearch1:{search_title}"),
    };

    if let Ok(mut items) = resolve_via_yt_dlp(&search_query, true).await {
        for item in &mut items {
            item.original_url = url.to_string();
            if item.title.is_empty() {
                item.title = search_title.clone();
            }
            if item.artist.is_none() {
                item.artist = artist.clone();
            }
            if item.thumbnail.is_none() {
                item.thumbnail = thumbnail.clone();
            }
        }
        if !items.is_empty() {
            return Ok(ResolvedMediaResult {
                items,
                resolved_via: "music-search".to_string(),
            });
        }
    }

    Ok(ResolvedMediaResult {
        items: vec![MediaItem {
            id: Uuid::new_v4().to_string(),
            url: build_cloud_audio_stream_url(&search_query),
            original_url: url.to_string(),
            title: search_title,
            artist,
            thumbnail,
            duration_sec: None,
            source_type: MediaSourceType::Direct,
            qualities: Vec::new(),
            needs_proxy: false,
        }],
        resolved_via: "cloud-audio-stream".to_string(),
    })
}

async fn fetch_cloud_playlist(url: &str) -> Option<ResolvedMediaResult> {
    let cloud_client = reqwest::Client::builder()
        .user_agent(DESKTOP_USER_AGENT)
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .ok()?;
    let endpoint = format!("{CLOUD_PLAYLIST_API}?url={}", percent_encode(url));
    let resp = cloud_client.get(&endpoint).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let parsed = resp.json::<ResolvedMediaResult>().await.ok()?;
    if parsed.items.is_empty() {
        return None;
    }
    Some(parsed)
}

async fn resolve_flat_playlist_via_yt_dlp(url: &str) -> Result<Vec<MediaItem>, String> {
    let yt_dlp_bin =
        find_yt_dlp_bin().ok_or_else(|| "yt-dlp binary not found".to_string())?;

    let mut cmd = new_hidden_command(yt_dlp_bin);
    cmd.arg("--flat-playlist")
        .arg("--dump-single-json")
        .arg("--no-warnings")
        .arg("--no-check-certificate")
        .arg("--playlist-end")
        .arg("50")
        .arg(url);

    let output = tokio::time::timeout(std::time::Duration::from_secs(12), cmd.output())
        .await
        .map_err(|_| "yt-dlp playlist timed out after 12s".to_string())?
        .map_err(|e| format!("Failed to execute yt-dlp: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("yt-dlp playlist failed: {}", stderr.trim()));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let root: YtDlpEntry = serde_json::from_str(&stdout)
        .map_err(|e| format!("Failed to parse yt-dlp playlist JSON: {e}"))?;

    let mut items = Vec::new();
    let Some(entries) = root.entries else {
        return Ok(items);
    };

    for raw_entry in entries.into_iter().take(50) {
        let Ok(entry) = serde_json::from_value::<YtDlpEntry>(raw_entry) else {
            continue;
        };
        let title = entry
            .title
            .filter(|t| !t.trim().is_empty() && t != "[Deleted video]" && t != "[Private video]")
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let artist = entry.artist.or(entry.uploader).or(entry.channel);
        let raw_id = entry.id.clone();
        let track_target = entry
            .webpage_url
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
            .or_else(|| {
                entry
                    .url
                    .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
            })
            .or_else(|| {
                raw_id.as_deref().and_then(|id| {
                    if id.len() == 11 {
                        Some(format!("https://www.youtube.com/watch?v={id}"))
                    } else {
                        None
                    }
                })
            })
            .unwrap_or_else(|| match artist.as_deref() {
                Some(a) if !a.trim().is_empty() => format!("ytsearch1:{title} {a}"),
                _ => format!("ytsearch1:{title}"),
            });

        let thumbnail = entry.thumbnail.or_else(|| {
            raw_id.as_deref().and_then(|id| {
                if id.len() == 11 {
                    Some(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"))
                } else {
                    None
                }
            })
        });

        items.push(MediaItem {
            id: raw_id.unwrap_or_else(|| Uuid::new_v4().to_string()),
            url: format!("lazy:{track_target}"),
            original_url: track_target,
            title,
            artist,
            thumbnail,
            duration_sec: entry.duration,
            source_type: MediaSourceType::Direct,
            qualities: Vec::new(),
            needs_proxy: false,
        });
    }

    Ok(items)
}

pub fn extract_spotify_embed_tracks(html: &str, original_url: &str) -> Vec<MediaItem> {
    let mut items = Vec::new();
    let cover = extract_meta_content(html, "og:image");

    // Try structured __NEXT_DATA__ JSON first
    if let Ok(re) =
        Regex::new(r#"(?is)<script[^>]+id=["']__NEXT_DATA__["'][^>]*>(.*?)</script>"#)
    {
        if let Some(caps) = re.captures(html) {
            if let Some(raw_json) = caps.get(1) {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(raw_json.as_str()) {
                    if let Some(track_list) = find_json_array_by_key(&value, "trackList") {
                        for track in track_list.iter().take(50) {
                            let Some(title) = track
                                .get("title")
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                            else {
                                continue;
                            };
                            let artist = track
                                .get("subtitle")
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string);
                            let duration_sec = track
                                .get("duration")
                                .and_then(|v| v.as_f64())
                                .map(|ms| if ms > 1000.0 { ms / 1000.0 } else { ms });
                            let search_query = match artist.as_deref() {
                                Some(a) => format!("ytsearch1:{title} {a}"),
                                None => format!("ytsearch1:{title}"),
                            };
                            items.push(MediaItem {
                                id: Uuid::new_v4().to_string(),
                                url: format!("lazy:{search_query}"),
                                original_url: original_url.to_string(),
                                title: title.to_string(),
                                artist,
                                thumbnail: cover.clone(),
                                duration_sec,
                                source_type: MediaSourceType::Direct,
                                qualities: Vec::new(),
                                needs_proxy: false,
                            });
                        }
                        if !items.is_empty() {
                            return items;
                        }
                    }
                }
            }
        }
    }

    // Regex fallback for embedded "title":"...","subtitle":"..." pairs
    if let Ok(re) = Regex::new(
        r#""title"\s*:\s*"([^"\\]{1,160})"\s*,\s*"subtitle"\s*:\s*"([^"\\]{1,160})""#,
    ) {
        for caps in re.captures_iter(html).take(50) {
            let title = caps[1].trim();
            let artist = caps[2].trim();
            if title.is_empty() {
                continue;
            }
            let search_query = if artist.is_empty() {
                format!("ytsearch1:{title}")
            } else {
                format!("ytsearch1:{title} {artist}")
            };
            items.push(MediaItem {
                id: Uuid::new_v4().to_string(),
                url: format!("lazy:{search_query}"),
                original_url: original_url.to_string(),
                title: title.to_string(),
                artist: if artist.is_empty() {
                    None
                } else {
                    Some(artist.to_string())
                },
                thumbnail: cover.clone(),
                duration_sec: None,
                source_type: MediaSourceType::Direct,
                qualities: Vec::new(),
                needs_proxy: false,
            });
        }
    }

    items
}

fn find_json_array_by_key<'a>(
    value: &'a serde_json::Value,
    target_key: &str,
) -> Option<&'a Vec<serde_json::Value>> {
    match value {
        serde_json::Value::Object(map) => {
            if let Some(serde_json::Value::Array(arr)) = map.get(target_key) {
                if !arr.is_empty() {
                    return Some(arr);
                }
            }
            for child in map.values() {
                if let Some(found) = find_json_array_by_key(child, target_key) {
                    return Some(found);
                }
            }
            None
        }
        serde_json::Value::Array(arr) => {
            for child in arr {
                if let Some(found) = find_json_array_by_key(child, target_key) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

pub fn extract_yandex_tracks(html: &str, original_url: &str) -> Vec<MediaItem> {
    let mut items = Vec::new();
    let cover = extract_meta_content(html, "og:image");

    // Extract from JSON-LD MusicRecording / ItemList if present
    if let Ok(re) = Regex::new(
        r#"(?is)<script[^>]+type=["']application/ld\+json["'][^>]*>(.*?)</script>"#,
    ) {
        for caps in re.captures_iter(html) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&caps[1]) {
                if let Some(tracks) = find_json_array_by_key(&val, "track")
                    .or_else(|| find_json_array_by_key(&val, "itemListElement"))
                {
                    for entry in tracks.iter().take(50) {
                        let node = entry.get("item").unwrap_or(entry);
                        let Some(title) = node
                            .get("name")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        else {
                            continue;
                        };
                        let artist = node
                            .get("byArtist")
                            .and_then(|a| {
                                a.get("name")
                                    .and_then(|n| n.as_str())
                                    .or_else(|| {
                                        a.as_array()
                                            .and_then(|arr| arr.first())
                                            .and_then(|first| first.get("name"))
                                            .and_then(|n| n.as_str())
                                    })
                            })
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty());
                        let search_query = match artist.as_deref() {
                            Some(a) => format!("ytsearch1:{title} {a}"),
                            None => format!("ytsearch1:{title}"),
                        };
                        items.push(MediaItem {
                            id: Uuid::new_v4().to_string(),
                            url: format!("lazy:{search_query}"),
                            original_url: original_url.to_string(),
                            title: title.to_string(),
                            artist,
                            thumbnail: cover.clone(),
                            duration_sec: None,
                            source_type: MediaSourceType::Direct,
                            qualities: Vec::new(),
                            needs_proxy: false,
                        });
                    }
                    if !items.is_empty() {
                        return items;
                    }
                }
            }
        }
    }

    items
}

async fn resolve_via_yt_dlp(target: &str, is_music: bool) -> Result<Vec<MediaItem>, String> {
    let yt_dlp_bin =
        find_yt_dlp_bin().ok_or_else(|| "yt-dlp binary not found".to_string())?;

    let mut cmd = new_hidden_command(yt_dlp_bin);
    cmd.arg("--dump-single-json")
        .arg("--no-warnings")
        .arg("--no-check-certificate");

    if is_music {
        cmd.arg("-f").arg("bestaudio/best");
    } else if is_vk_video_url(target) {
        cmd.arg("-f").arg("best[ext=mp4]/best");
    }

    cmd.arg(target);

    let output = tokio::time::timeout(std::time::Duration::from_secs(12), cmd.output())
        .await
        .map_err(|_| "yt-dlp timed out after 12s".to_string())?
        .map_err(|e| format!("Failed to execute yt-dlp: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("yt-dlp failed: {}", stderr.trim()));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let root: YtDlpEntry = serde_json::from_str(&stdout)
        .map_err(|e| format!("Failed to parse yt-dlp JSON: {e}"))?;

    let mut results = Vec::new();

    if let Some(entries) = root.entries {
        for raw_entry in entries {
            if let Ok(entry) = serde_json::from_value::<YtDlpEntry>(raw_entry) {
                if let Some(item) = ytdlp_entry_to_media_item(entry, target, is_music) {
                    results.push(item);
                }
            }
        }
    } else if let Some(item) = ytdlp_entry_to_media_item(root, target, is_music) {
        results.push(item);
    }

    Ok(results)
}

fn ytdlp_entry_to_media_item(
    entry: YtDlpEntry,
    fallback_original_url: &str,
    is_music: bool,
) -> Option<MediaItem> {
    let original_url = entry
        .webpage_url
        .or(entry.original_url)
        .unwrap_or_else(|| fallback_original_url.to_string());
    let title = entry
        .title
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| title_from_url(&original_url));
    let artist = entry.artist.or(entry.uploader).or(entry.channel);
    let id = entry.id.unwrap_or_else(|| Uuid::new_v4().to_string());

    if is_music {
        let stream_url = entry.url.or_else(|| {
            entry
                .formats
                .iter()
                .filter(|f| {
                    f.url.is_some()
                        && f.acodec.as_deref().unwrap_or("none") != "none"
                })
                .max_by(|a, b| {
                    a.tbr
                        .unwrap_or(0.0)
                        .partial_cmp(&b.tbr.unwrap_or(0.0))
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .and_then(|f| f.url.clone())
        })?;

        let source_type = infer_stream_type(&stream_url, entry.protocol.as_deref());
        return Some(MediaItem {
            id,
            url: stream_url,
            original_url,
            title,
            artist,
            thumbnail: entry.thumbnail,
            duration_sec: entry.duration,
            source_type,
            qualities: Vec::new(),
            needs_proxy: source_type == MediaSourceType::Hls,
        });
    }

    // Video mode: collect playable combined (video+audio) or HLS formats deduplicated by height
    let mut by_height: BTreeMap<u32, (f64, MediaQuality)> = BTreeMap::new();

    for fmt in &entry.formats {
        let Some(fmt_url) = fmt.url.as_deref() else {
            continue;
        };
        let proto = fmt.protocol.as_deref().unwrap_or("");
        let is_hls = proto.contains("m3u8") || fmt_url.to_ascii_lowercase().contains(".m3u8");
        let has_video = fmt.vcodec.as_deref().unwrap_or("none") != "none";
        let has_audio = fmt.acodec.as_deref().unwrap_or("none") != "none";

        // Keep progressive video+audio streams or HLS streams (HLS manifests include audio)
        if !(is_hls || (has_video && has_audio)) {
            continue;
        }

        // Skip non-HTTP protocols
        if !fmt_url.starts_with("http://") && !fmt_url.starts_with("https://") {
            continue;
        }

        let ext_ok = is_hls
            || matches!(
                fmt.ext.as_deref(),
                Some("mp4") | Some("webm") | Some("m4v") | None
            );
        if !ext_ok {
            continue;
        }

        let height = fmt.height.unwrap_or(0);
        let source_type = if is_hls {
            MediaSourceType::Hls
        } else {
            MediaSourceType::Direct
        };
        let label = if height > 0 {
            format!("{height}p")
        } else {
            fmt.format_note
                .clone()
                .unwrap_or_else(|| "Auto".to_string())
        };

        // Prefer direct progressive mp4 slightly over HLS at identical height if tbr is comparable
        let score = fmt.tbr.unwrap_or(0.0) + if !is_hls { 50.0 } else { 0.0 };
        let candidate = MediaQuality {
            label,
            url: fmt_url.to_string(),
            source_type,
            height: if height > 0 { Some(height) } else { None },
        };

        match by_height.get(&height) {
            Some((existing_score, _)) if *existing_score >= score => {}
            _ => {
                by_height.insert(height, (score, candidate));
            }
        }
    }

    let mut qualities: Vec<MediaQuality> = by_height
        .into_iter()
        .rev()
        .map(|(_, (_, q))| q)
        .collect();

    // Choose primary stream URL: prefer highest quality <= 1080p, else highest available, else entry.url
    let primary = qualities
        .iter()
        .find(|q| q.height.map(|h| h <= 1080).unwrap_or(true))
        .or_else(|| qualities.first())
        .cloned();

    let (primary_url, source_type) = if let Some(q) = primary {
        (q.url, q.source_type)
    } else if let Some(u) = entry.url {
        let st = infer_stream_type(&u, entry.protocol.as_deref());
        if qualities.is_empty() {
            qualities.push(MediaQuality {
                label: "Auto".to_string(),
                url: u.clone(),
                source_type: st,
                height: None,
            });
        }
        (u, st)
    } else {
        return None;
    };

    Some(MediaItem {
        id,
        url: primary_url,
        original_url,
        title,
        artist,
        thumbnail: entry.thumbnail,
        duration_sec: entry.duration,
        source_type,
        qualities,
        needs_proxy: source_type == MediaSourceType::Hls,
    })
}

fn infer_stream_type(url: &str, protocol: Option<&str>) -> MediaSourceType {
    if protocol.unwrap_or("").contains("m3u8") || url.to_ascii_lowercase().contains(".m3u8") {
        MediaSourceType::Hls
    } else {
        MediaSourceType::Direct
    }
}

async fn resolve_via_html_fallback(page_url: &str) -> Result<ResolvedMediaResult, String> {
    let client = build_http_client()?;
    let html = match client.get(page_url).send().await {
        Ok(resp) => resp.text().await.unwrap_or_default(),
        Err(_) => String::new(),
    };

    let page_title = extract_meta_content(&html, "og:title")
        .or_else(|| extract_html_title(&html))
        .unwrap_or_else(|| title_from_url(page_url));
    let thumbnail = extract_meta_content(&html, "og:image");

    if let Some((stream_url, source_type)) = extract_stream_from_html(&html, page_url) {
        let item = MediaItem {
            id: Uuid::new_v4().to_string(),
            url: stream_url,
            original_url: page_url.to_string(),
            title: page_title,
            artist: None,
            thumbnail,
            duration_sec: None,
            source_type,
            qualities: Vec::new(),
            needs_proxy: true,
        };
        return Ok(ResolvedMediaResult {
            items: vec![item],
            resolved_via: "html-extract".to_string(),
        });
    }

    let embed_url = extract_iframe_from_html(&html, page_url).unwrap_or_else(|| page_url.to_string());
    let item = MediaItem {
        id: Uuid::new_v4().to_string(),
        url: embed_url,
        original_url: page_url.to_string(),
        title: page_title,
        artist: None,
        thumbnail,
        duration_sec: None,
        source_type: MediaSourceType::Embed,
        qualities: Vec::new(),
        needs_proxy: false,
    };

    Ok(ResolvedMediaResult {
        items: vec![item],
        resolved_via: "embed".to_string(),
    })
}

pub fn extract_stream_from_html(html: &str, base_url: &str) -> Option<(String, MediaSourceType)> {
    let unescaped = html.replace("\\/", "/");

    let m3u8_re = Regex::new(r#"https?://[^\s"'<>\\]+\.m3u8(?:\?[^\s"'<>\\]*)?"#).ok()?;
    if let Some(m) = m3u8_re.find(&unescaped) {
        return Some((m.as_str().to_string(), MediaSourceType::Hls));
    }

    let mp4_re = Regex::new(r#"https?://[^\s"'<>\\]+\.mp4(?:\?[^\s"'<>\\]*)?"#).ok()?;
    if let Some(m) = mp4_re.find(&unescaped) {
        return Some((m.as_str().to_string(), MediaSourceType::Direct));
    }

    // Check relative .m3u8 inside src="..." or file:"..."
    let rel_m3u8_re = Regex::new(r#"["'](/[^"'\s<>]+\.m3u8(?:\?[^"'\s<>]*)?)["']"#).ok()?;
    if let Some(caps) = rel_m3u8_re.captures(&unescaped) {
        if let Some(rel) = caps.get(1) {
            if let Ok(base) = Url::parse(base_url) {
                if let Ok(joined) = base.join(rel.as_str()) {
                    return Some((joined.to_string(), MediaSourceType::Hls));
                }
            }
        }
    }

    None
}

pub fn extract_iframe_from_html(html: &str, base_url: &str) -> Option<String> {
    let iframe_re = Regex::new(r#"(?i)<iframe[^>]+src=["']([^"']+)["']"#).ok()?;
    let known_players = [
        "kodik", "alloha", "videocdn", "hdvb", "collaps", "bazon", "ashdi", "cdnmovies",
        "vk.com/video_ext", "vk.ru/video_ext", "rutube.ru/play/embed", "player",
    ];

    let mut fallback: Option<String> = None;
    let base = Url::parse(base_url).ok();

    for caps in iframe_re.captures_iter(html) {
        let Some(raw_src) = caps.get(1).map(|m| m.as_str().trim()) else {
            continue;
        };
        if raw_src.is_empty() || raw_src.starts_with("about:") || raw_src.starts_with("javascript:") {
            continue;
        }

        let resolved = if raw_src.starts_with("//") {
            format!("https:{raw_src}")
        } else if raw_src.starts_with("http://") || raw_src.starts_with("https://") {
            raw_src.to_string()
        } else if let Some(ref b) = base {
            match b.join(raw_src) {
                Ok(u) => u.to_string(),
                Err(_) => continue,
            }
        } else {
            continue;
        };

        let lower = resolved.to_ascii_lowercase();
        if known_players.iter().any(|k| lower.contains(k)) {
            return Some(resolved);
        }

        if fallback.is_none() {
            fallback = Some(resolved);
        }
    }

    fallback
}

pub fn extract_meta_content(html: &str, property: &str) -> Option<String> {
    let escaped = regex::escape(property);
    let pattern1 = format!(
        r#"(?i)<meta[^>]+(?:property|name)=["']{escaped}["'][^>]+content=["']([^"']+)["']"#
    );
    if let Ok(re) = Regex::new(&pattern1) {
        if let Some(caps) = re.captures(html) {
            if let Some(val) = caps.get(1) {
                let text = val.as_str().trim();
                if !text.is_empty() {
                    return Some(text.to_string());
                }
            }
        }
    }

    let pattern2 = format!(
        r#"(?i)<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']{escaped}["']"#
    );
    if let Ok(re) = Regex::new(&pattern2) {
        if let Some(caps) = re.captures(html) {
            if let Some(val) = caps.get(1) {
                let text = val.as_str().trim();
                if !text.is_empty() {
                    return Some(text.to_string());
                }
            }
        }
    }

    None
}

fn extract_html_title(html: &str) -> Option<String> {
    let re = Regex::new(r"(?is)<title[^>]*>(.*?)</title>").ok()?;
    let caps = re.captures(html)?;
    let title = caps.get(1)?.as_str().trim();
    if title.is_empty() {
        None
    } else {
        Some(title.to_string())
    }
}

fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(DESKTOP_USER_AGENT)
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            _ => {
                out.push('%');
                out.push_str(&format!("{byte:02X}"));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_direct_and_hls_urls() {
        assert_eq!(
            detect_direct_source_type("https://cdn.example.com/movies/film.mp4?token=abc"),
            Some(MediaSourceType::Direct)
        );
        assert_eq!(
            detect_direct_source_type("https://cdn.example.com/audio/track.mp3"),
            Some(MediaSourceType::Direct)
        );
        assert_eq!(
            detect_direct_source_type("https://stream.example.com/live/master.m3u8?exp=999"),
            Some(MediaSourceType::Hls)
        );
        assert_eq!(
            detect_direct_source_type("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
            None
        );
    }

    #[test]
    fn detects_spotify_and_yandex_music() {
        assert!(is_spotify_or_yandex_music(
            "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT"
        ));
        assert!(is_spotify_or_yandex_music(
            "https://music.yandex.ru/album/12345/track/67890"
        ));
        assert!(!is_spotify_or_yandex_music(
            "https://www.youtube.com/watch?v=12345"
        ));
    }

    #[test]
    fn extracts_m3u8_from_cinema_html() {
        let html = r#"
            <html>
                <head>
                    <meta property="og:title" content="Interstellar (2014)">
                </head>
                <body>
                    <script>
                        var player = new Playerjs({file:"https:\/\/cdn.lordfilm.example\/hls\/movie_1080\/index.m3u8?hash=xyz"});
                    </script>
                </body>
            </html>
        "#;

        let extracted = extract_stream_from_html(html, "https://lordfilm.example/film/1");
        assert_eq!(
            extracted,
            Some((
                "https://cdn.lordfilm.example/hls/movie_1080/index.m3u8?hash=xyz".to_string(),
                MediaSourceType::Hls
            ))
        );
        assert_eq!(
            extract_meta_content(html, "og:title"),
            Some("Interstellar (2014)".to_string())
        );
    }

    #[test]
    fn extracts_known_iframe_player_from_html() {
        let html = r#"
            <html>
                <body>
                    <iframe src="https://ads.example.com/banner"></iframe>
                    <iframe src="//kodik.info/serial/12345/abcdef/720p"></iframe>
                </body>
            </html>
        "#;

        let iframe = extract_iframe_from_html(html, "https://cinema.example/watch/1");
        assert_eq!(
            iframe,
            Some("https://kodik.info/serial/12345/abcdef/720p".to_string())
        );
    }

    #[test]
    fn extracts_youtube_video_ids() {
        assert_eq!(
            extract_youtube_video_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=12"),
            Some("dQw4w9WgXcQ".to_string())
        );
        assert_eq!(
            extract_youtube_video_id("https://youtu.be/dQw4w9WgXcQ?si=abc"),
            Some("dQw4w9WgXcQ".to_string())
        );
        assert_eq!(
            extract_youtube_video_id("https://www.youtube.com/shorts/dQw4w9WgXcQ"),
            Some("dQw4w9WgXcQ".to_string())
        );
        assert_eq!(
            extract_youtube_video_id("https://example.com/watch?v=dQw4w9WgXcQ"),
            None
        );
    }

    #[test]
    fn detects_vk_video_urls() {
        assert!(is_vk_video_url("https://vk.com/video-12345_67890"));
        assert!(is_vk_video_url("https://m.vk.com/video-12345_67890"));
        assert!(is_vk_video_url("https://vk.ru/video-12345_67890"));
        assert!(is_vk_video_url("https://m.vk.ru/video-12345_67890"));
        assert!(is_vk_video_url("https://vkvideo.ru/video-12345_67890"));
        assert!(!is_vk_video_url("https://vk.com/feed"));
        assert!(!is_vk_video_url("https://vk.ru/feed"));
    }

    #[test]
    fn detects_music_playlists_and_spotify_collections() {
        assert!(is_music_playlist_url(
            "https://www.youtube.com/playlist?list=PL1234567890"
        ));
        assert!(is_music_playlist_url(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ"
        ));
        assert!(is_music_playlist_url(
            "https://soundcloud.com/artist/sets/night-drive"
        ));
        assert!(is_vk_music_playlist_url(
            "https://vk.com/music/playlist/-12345_67890"
        ));
        assert!(is_vk_music_playlist_url(
            "https://vk.ru/music/playlist/-12345_67890_abcdef"
        ));
        assert!(is_vk_music_playlist_url(
            "https://m.vk.ru/music/album/-200012345_12345"
        ));
        assert!(is_music_playlist_url(
            "https://vk.ru/music/playlist/-12345_67890"
        ));
        assert!(!is_music_playlist_url(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
        ));

        assert_eq!(
            parse_spotify_collection("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=123"),
            Some(("playlist", "37i9dQZF1DXcBWIGoYBM5M".to_string()))
        );
        assert_eq!(
            parse_spotify_collection("https://open.spotify.com/intl-ru/album/4aawyAB9vmqN3uQ7FjRGTy"),
            Some(("album", "4aawyAB9vmqN3uQ7FjRGTy".to_string()))
        );
        assert_eq!(
            parse_spotify_collection("https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT"),
            None
        );
    }

    #[test]
    fn extracts_tracks_from_spotify_embed_next_data() {
        let html = r#"
            <html>
                <head><meta property="og:image" content="https://i.scdn.co/image/cover.jpg"></head>
                <body>
                    <script id="__NEXT_DATA__" type="application/json">
                    {
                        "props": {
                            "pageProps": {
                                "state": {
                                    "data": {
                                        "entity": {
                                            "trackList": [
                                                {"title": "Blinding Lights", "subtitle": "The Weeknd", "duration": 200040},
                                                {"title": "Starboy", "subtitle": "The Weeknd, Daft Punk", "duration": 230453}
                                            ]
                                        }
                                    }
                                }
                            }
                        }
                    }
                    </script>
                </body>
            </html>
        "#;

        let tracks = extract_spotify_embed_tracks(html, "https://open.spotify.com/playlist/123");
        assert_eq!(tracks.len(), 2);
        assert_eq!(tracks[0].title, "Blinding Lights");
        assert_eq!(tracks[0].artist.as_deref(), Some("The Weeknd"));
        assert_eq!(tracks[0].url, "lazy:ytsearch1:Blinding Lights The Weeknd");
        assert!((tracks[0].duration_sec.unwrap() - 200.04).abs() < 0.01);
        assert_eq!(tracks[1].title, "Starboy");
    }

    #[test]
    fn builds_cloud_audio_stream_url() {
        assert_eq!(
            build_cloud_audio_stream_url("ytsearch1:D'Angello & Francis Blade"),
            "https://velvetsync-server.onrender.com/api/audio-stream?q=ytsearch1%3AD%27Angello%20%26%20Francis%20Blade"
        );
        assert_eq!(
            build_cloud_audio_stream_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
            "https://velvetsync-server.onrender.com/api/audio-stream?q=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ"
        );
    }
}
