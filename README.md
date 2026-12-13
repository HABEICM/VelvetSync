<div align="center">
  <img src="src/assets/velvetsync-logo.png" alt="VelvetSync" width="112" />
  <h1>VelvetSync</h1>
  <p><strong>Быстрое десктопное приложение на Rust для совместного просмотра видео, прослушивания музыки, голосового чата, 60 FPS демонстрации экрана и общения с друзьями.</strong></p>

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
    <a href="https://github.com/HABEICM/VelvetSync/releases/latest"><strong>Скачать установщик для Windows (.exe)</strong></a>
    &nbsp;·&nbsp;
    <a href="https://habeicm.rf.gd/portfolio/#velvetsync">Официальная страница</a>
  </p>
</div>

---

## Интерфейс приложения

<div align="center">
  <img src="docs/screenshots/velvetsync-cinema.png" alt="VelvetSync — Кинозал и голосовой чат" width="100%" />
  <br /><br />
  <img src="docs/screenshots/velvetsync-music.png" alt="VelvetSync — Музыкальные комнаты и Liquid Glass" width="100%" />
</div>

---

## Основные возможности

| Модуль | Описание |
|---|---|
| **Кинозал и Кинобраузер** | Синхронный просмотр YouTube, VK Видео, прямых потоков MP4 / HLS (`.m3u8`) и встроенный Кинобраузер с запуском демонстрации окна в 1 клик. |
| **Фирменная демонстрация экрана (60 FPS)** | Нативный выбор мониторов и окон с живыми превью прямо внутри приложения, захват системного звука с **WASAPI анти-эхо** (голос друзей не дублируется), зум и стабильная доставка за любым NAT. |
| **Студийный голосовой чат** | Чистый 32–48 кГц голос с Voice Clarity EQ, шумовым гейтом, усилением микрофона, выбором устройств ввода/вывода и индивидуальной громкостью каждого участника `0–200%` по ПКМ. |
| **Музыкальные комнаты** | Импорт треков и целых плейлистов (YouTube, VK, SoundCloud, Spotify, Яндекс Музыка), стабильный облачный стриминг для всех участников, очередь, Shuffle/Repeat и визуализатор. |
| **Друзья, звонки и чат** | Удобный чат в стиле Telegram (ответы с цитатами, удаление, копирование, быстрые реакции), фоновые уведомления, всплывающий экран входящего звонка с рингтоном и переход в чаты без выхода из комнаты. |
| **Дизайн «Жидкое стекло» и профили** | Полная настройка прозрачности, размытия, свечения, скругления углов, масштаба, 10 анимированных фонов, интерактивные питомцы на экране, редактор аватара и карточки профилей пользователей. |
| **Мини-игры и таблица рекордов** | 4 встроенные аркады (**Popcorn Rush**, **Neon Brick Breaker**, **Flappy Popcorn**, **Cosmic Blaster**) с общей таблицей рекордов. |
| **Автообновление и сохранность данных** | Автоматическая проверка новых версий на GitHub — аккаунты, настройки, друзья, чаты и рекорды сохраняются при каждом обновлении. |

## Установка

1. Откройте [последний релиз](https://github.com/HABEICM/VelvetSync/releases/latest).
2. Скачайте и запустите **`VelvetSync-Setup-1.2.0.exe`** (установщик с выбором папки и ярлыком на рабочем столе) — или портативный архив **`VelvetSync-Windows-x64.zip`**.
3. Войдите или создайте аккаунт и пригласите друзей в комнату.

## Сборка из исходников

```bash
npm install
npm run build
cargo test --workspace
cargo build --release -p velvetsync -p sync-server
```

---

<div align="center">
  Разработано в <a href="https://habeicm.rf.gd/"><strong>HABEICM</strong></a>
</div>
