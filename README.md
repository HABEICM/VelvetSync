<div align="center">
  <img src="src/assets/velvetsync-logo.png" alt="VelvetSync" width="112" />
  <h1>VelvetSync</h1>
  <p><strong>Быстрое десктопное приложение на Rust для совместного просмотра видео, прослушивания музыки, голосового чата и демонстрации экрана.</strong></p>

  <p>
    <a href="https://github.com/HABEICM/VelvetSync/releases/latest">
      <img src="https://img.shields.io/github/v/release/HABEICM/VelvetSync?style=for-the-badge&color=ff4d4d&label=Download" alt="Latest Release" />
    </a>
    <img src="https://img.shields.io/badge/Rust-Tauri%20v2-14161b?style=for-the-badge&logo=rust&logoColor=ff6b4a" alt="Rust Tauri v2" />
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-14161b?style=for-the-badge&logo=windows&logoColor=f5a623" alt="Windows x64" />
    <a href="https://habeicm.rf.gd/portfolio/#velvetsync">
      <img src="https://img.shields.io/badge/HABEICM-Lab-c8ff00?style=for-the-badge&labelColor=050507" alt="HABEICM" />
    </a>
  </p>

  <p>
    <a href="https://github.com/HABEICM/VelvetSync/releases/latest"><strong>Скачать последнюю версию для Windows</strong></a>
    &nbsp;·&nbsp;
    <a href="https://habeicm.rf.gd/portfolio/#velvetsync">Страница проекта</a>
  </p>
</div>

---

<div align="center">
  <img src="src/assets/cinema-bg.png" alt="VelvetSync Cinema Mode" width="100%" />
</div>

## Основные возможности

| Модуль | Описание |
|---|---|
| **Кинозал** | Синхронный просмотр YouTube, VK Видео, прямых потоков MP4 / HLS (`.m3u8`) и встроенный дочерний WebView для сайтов вроде Zona, LordFilm, Kinogo — всё внутри одного окна. |
| **Голосовой чат** | P2P WebRTC с шумоподавлением, индикатором речи, выбором микрофона и динамиков (`setSinkId`), и индивидуальной громкостью каждого участника `0–200%` по ПКМ. |
| **Демонстрация экрана** | Выбор разрешения (`720p`–`4K`), частоты кадров (`15 / 30 / 60 FPS`), битрейта и передача системного звука. |
| **Музыкальные комнаты** | Импорт целых плейлистов (YouTube, VK, SoundCloud, Spotify, Яндекс Музыка), автоматическое перелистывание треков, Shuffle/Repeat и визуализатор. |
| **Комнаты и приватность** | Закрытые комнаты (вход только по коду) и открытые комнаты, удаление комнаты хостом, регистрация и вход с солёным SHA-256 хешированием. |
| **Реакции и мини-игра** | Летящие реакции поверх видео, пресеты паузы («Отошёл за попкорном»), смайлик-пикер в чате, кино-рулетка и встроенная 60 FPS аркада **Popcorn Rush**. |
| **Автообновление** | Автоматическая проверка новых релизов на GitHub и обновление в 1 клик прямо из приложения. |

## Установка (для пользователей)

1. Откройте [последний релиз](https://github.com/HABEICM/VelvetSync/releases/latest).
2. Скачайте **`VelvetSync-Windows-x64.zip`** (полная портативная сборка с `VelvetSync.exe`, `WebView2Loader.dll` и `yt-dlp.exe`) — или отдельный **`VelvetSync.exe`**.
3. Распакуйте и запустите `VelvetSync.exe`.

## Сборка из исходников

```bash
npm install
npm run build
cargo test --workspace
cargo build --release -p velvetsync -p sync-server
```

## Деплой сервера комнат

Сервер комнат (`crates/sync-server`) собирается в отдельный лёгкий Docker-образ (`Dockerfile` + `render.yaml` в корне репозитория) с защитой от SSRF, лимитами WebSocket-фреймов и rate-limiting авторизации.

---

<div align="center">
  Разработано в <a href="https://habeicm.rf.gd/"><strong>HABEICM</strong></a>
</div>
