use std::time::Duration;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use serde::{Deserialize, Serialize};

const GITHUB_REPO: &str = "HABEICM/VelvetSync";
const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
const MIN_UPDATE_EXE_BYTES: usize = 1_048_576;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_notes: String,
    pub download_url: Option<String>,
    pub release_page_url: String,
}

#[derive(Debug, Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    body: Option<String>,
    html_url: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

fn parse_semver(version: &str) -> Option<(u64, u64, u64)> {
    let trimmed = version.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next().unwrap_or("");
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts
        .next()
        .map(|p| p.parse::<u64>().ok())
        .unwrap_or(Some(0))?;
    let patch = parts
        .next()
        .map(|p| p.parse::<u64>().ok())
        .unwrap_or(Some(0))?;
    Some((major, minor, patch))
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver(current), parse_semver(latest)) {
        (Some(cur), Some(lat)) => lat > cur,
        _ => false,
    }
}

pub fn is_allowed_download_url(url: &str) -> bool {
    url.starts_with(&format!("https://github.com/{GITHUB_REPO}/"))
        || url.starts_with("https://objects.githubusercontent.com/")
}

pub async fn check_for_updates() -> Result<UpdateInfo, String> {
    let client = reqwest::Client::builder()
        .user_agent("VelvetSync-Updater")
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| format!("Не удалось создать HTTP-клиент: {e}"))?;

    let api_url = format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest");
    let resp = client
        .get(&api_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Не удалось проверить обновления: {e}"))?;

    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(UpdateInfo {
            current_version: CURRENT_VERSION.to_string(),
            latest_version: CURRENT_VERSION.to_string(),
            has_update: false,
            release_notes: String::new(),
            download_url: None,
            release_page_url: format!("https://github.com/{GITHUB_REPO}/releases"),
        });
    }

    if !resp.status().is_success() {
        return Err(format!(
            "GitHub API вернул статус {}",
            resp.status().as_u16()
        ));
    }

    let release: GitHubRelease = resp
        .json()
        .await
        .map_err(|e| format!("Не удалось разобрать ответ GitHub Releases: {e}"))?;

    let latest_version = release
        .tag_name
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    let has_update = is_newer_version(CURRENT_VERSION, &latest_version);

    let download_url = release
        .assets
        .iter()
        .find(|a| a.name.to_ascii_lowercase().ends_with(".zip"))
        .or_else(|| {
            release
                .assets
                .iter()
                .find(|a| a.name.to_ascii_lowercase().ends_with(".exe"))
        })
        .map(|a| a.browser_download_url.clone());

    let release_page_url = release
        .html_url
        .filter(|u| !u.trim().is_empty())
        .unwrap_or_else(|| format!("https://github.com/{GITHUB_REPO}/releases"));

    Ok(UpdateInfo {
        current_version: CURRENT_VERSION.to_string(),
        latest_version,
        has_update,
        release_notes: release.body.unwrap_or_default(),
        download_url,
        release_page_url,
    })
}

pub async fn install_update(download_url: String) -> Result<(), String> {
    let trimmed = download_url.trim();
    if !is_allowed_download_url(trimmed) {
        return Err("Недопустимый URL обновления (разрешён только официальный GitHub)".to_string());
    }

    let client = reqwest::Client::builder()
        .user_agent("VelvetSync-Updater")
        .timeout(Duration::from_secs(120))
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()
        .map_err(|e| format!("Не удалось создать HTTP-клиент: {e}"))?;

    let resp = client
        .get(trimmed)
        .send()
        .await
        .map_err(|e| format!("Ошибка загрузки обновления: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "Не удалось скачать обновление (HTTP {})",
            resp.status().as_u16()
        ));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Ошибка чтения файла обновления: {e}"))?;

    if bytes.len() <= MIN_UPDATE_EXE_BYTES {
        return Err(format!(
            "Файл обновления слишком мал ({} байт) — установка отменена",
            bytes.len()
        ));
    }

    let temp_dir = std::env::temp_dir();
    let is_zip = trimmed.to_ascii_lowercase().ends_with(".zip");
    let staged_file = temp_dir.join(if is_zip {
        "VelvetSync_update.zip"
    } else {
        "VelvetSync_update.exe"
    });
    std::fs::write(&staged_file, &bytes)
        .map_err(|e| format!("Не удалось сохранить файл обновления: {e}"))?;

    let current_exe = std::env::current_exe()
        .map_err(|e| format!("Не удалось определить путь к текущему exe: {e}"))?;
    let install_dir = current_exe
        .parent()
        .ok_or_else(|| "Не удалось определить папку установки".to_string())?;

    let script_path = temp_dir.join("velvetsync_apply_update.cmd");
    let staged_str = staged_file.to_string_lossy();
    let current_str = current_exe.to_string_lossy();
    let dir_str = install_dir.to_string_lossy();

    let apply_cmd = if is_zip {
        format!("tar -xf \"{staged_str}\" -C \"{dir_str}\" >nul 2>&1")
    } else {
        format!("copy /Y \"{staged_str}\" \"{current_str}\" >nul 2>&1")
    };

    let batch_content = format!(
        "@echo off\r\n\
         chcp 65001 >nul\r\n\
         ping 127.0.0.1 -n 3 >nul\r\n\
         set RETRIES=0\r\n\
         :copy_loop\r\n\
         {apply_cmd}\r\n\
         if %ERRORLEVEL% NEQ 0 (\r\n\
           set /a RETRIES+=1\r\n\
           if %RETRIES% LSS 6 (\r\n\
             ping 127.0.0.1 -n 2 >nul\r\n\
             goto copy_loop\r\n\
           )\r\n\
         )\r\n\
         del /F /Q \"{staged_str}\" >nul 2>&1\r\n\
         start \"\" \"{current_str}\"\r\n\
         del /F /Q \"%~f0\" >nul 2>&1\r\n"
    );

    std::fs::write(&script_path, batch_content.as_bytes())
        .map_err(|e| format!("Не удалось создать скрипт обновления: {e}"))?;

    let mut cmd = std::process::Command::new("cmd");
    cmd.arg("/C").arg(&script_path);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.spawn()
        .map_err(|e| format!("Не удалось запустить установку обновления: {e}"))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_correctly() {
        assert!(is_newer_version("0.5.0", "0.5.1"));
        assert!(is_newer_version("v0.5.0", "v0.5.1"));
        assert!(!is_newer_version("0.5.0", "0.5.0"));
        assert!(!is_newer_version("0.5.1", "0.5.0"));
        assert!(is_newer_version("0.9.0", "0.10.0"));
        assert!(is_newer_version("0.10.9", "1.0.0"));
        assert!(!is_newer_version("1.2.0", "0.99.99"));
    }

    #[test]
    fn validates_allowed_download_urls() {
        assert!(is_allowed_download_url(
            "https://github.com/HABEICM/VelvetSync/releases/download/v0.5.1/VelvetSync.exe"
        ));
        assert!(is_allowed_download_url(
            "https://objects.githubusercontent.com/github-production-release-asset-2e65be/VelvetSync.exe"
        ));
        assert!(!is_allowed_download_url(
            "https://evil.example.com/VelvetSync.exe"
        ));
        assert!(!is_allowed_download_url(
            "https://github.com/other/repo/releases/download/v1.0.0/app.exe"
        ));
    }
}
