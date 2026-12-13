use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, OnceLock,
};

use serde::{Deserialize, Serialize};
use tauri::Emitter;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureSource {
    pub id: String,
    pub source_type: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub thumbnail_b64: String,
}

#[derive(Debug, Clone, Serialize)]
struct NativeScreenFrameEvent {
    data_b64: String,
    width: u32,
    height: u32,
}

#[derive(Debug, Clone, Serialize)]
struct NativeScreenAudioEvent {
    pcm_b64: String,
    sample_rate: u32,
}

static ACTIVE_CAPTURE: OnceLock<Mutex<Option<Arc<AtomicBool>>>> = OnceLock::new();

fn capture_slot() -> &'static Mutex<Option<Arc<AtomicBool>>> {
    ACTIVE_CAPTURE.get_or_init(|| Mutex::new(None))
}

fn replace_active_capture(next: Option<Arc<AtomicBool>>) {
    if let Ok(mut guard) = capture_slot().lock() {
        if let Some(prev) = guard.take() {
            prev.store(false, Ordering::SeqCst);
        }
        *guard = next;
    }
}

pub fn stop_native_screen_share_impl() -> Result<(), String> {
    replace_active_capture(None);
    Ok(())
}

#[cfg(target_os = "windows")]
mod win {
    use super::*;
    use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use std::ffi::c_void;
    use std::ptr;
    use std::time::{Duration, Instant};

    type HWND = *mut c_void;
    type HDC = *mut c_void;
    type HBITMAP = *mut c_void;
    type HGDIOBJ = *mut c_void;
    type HMONITOR = *mut c_void;
    type LPARAM = isize;
    type BOOL = i32;

    const SRCCOPY: u32 = 0x00CC_0020;
    const DIB_RGB_COLORS: u32 = 0;
    const BI_RGB: u32 = 0;
    const PW_RENDERFULLCONTENT: u32 = 2;
    const TARGET_AUDIO_SAMPLE_RATE: u32 = 32_000;
    const TARGET_AUDIO_CHUNK_SAMPLES: usize = 1280; // 40ms @ 32kHz

    #[repr(C)]
    #[derive(Debug, Clone, Copy, Default)]
    struct RECT {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MONITORINFOEXW {
        cb_size: u32,
        rc_monitor: RECT,
        rc_work: RECT,
        dw_flags: u32,
        sz_device: [u16; 32],
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct BITMAPINFOHEADER {
        bi_size: u32,
        bi_width: i32,
        bi_height: i32,
        bi_planes: u16,
        bi_bit_count: u16,
        bi_compression: u32,
        bi_size_image: u32,
        bi_x_pels_per_meter: i32,
        bi_y_pels_per_meter: i32,
        bi_clr_used: u32,
        bi_clr_important: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct RGBQUAD {
        rgb_blue: u8,
        rgb_green: u8,
        rgb_red: u8,
        rgb_reserved: u8,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct BITMAPINFO {
        bmi_header: BITMAPINFOHEADER,
        bmi_colors: [RGBQUAD; 1],
    }

    type MonitorEnumProc =
        unsafe extern "system" fn(HMONITOR, HDC, *mut RECT, LPARAM) -> BOOL;
    type WndEnumProc = unsafe extern "system" fn(HWND, LPARAM) -> BOOL;

    #[link(name = "user32")]
    extern "system" {
        fn EnumDisplayMonitors(
            hdc: HDC,
            lprc_clip: *const RECT,
            lpfn_enum: MonitorEnumProc,
            dw_data: LPARAM,
        ) -> BOOL;
        fn GetMonitorInfoW(hmonitor: HMONITOR, lpmi: *mut MONITORINFOEXW) -> BOOL;
        fn EnumWindows(lp_enum_func: WndEnumProc, lparam: LPARAM) -> BOOL;
        fn IsWindowVisible(hwnd: HWND) -> BOOL;
        fn IsIconic(hwnd: HWND) -> BOOL;
        fn GetWindowTextW(hwnd: HWND, lp_string: *mut u16, n_max_count: i32) -> i32;
        fn GetWindowRect(hwnd: HWND, lp_rect: *mut RECT) -> BOOL;
        fn GetDC(hwnd: HWND) -> HDC;
        fn ReleaseDC(hwnd: HWND, hdc: HDC) -> i32;
        fn PrintWindow(hwnd: HWND, hdc_blt: HDC, n_flags: u32) -> BOOL;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn CreateCompatibleDC(hdc: HDC) -> HDC;
        fn DeleteDC(hdc: HDC) -> BOOL;
        fn CreateCompatibleBitmap(hdc: HDC, cx: i32, cy: i32) -> HBITMAP;
        fn SelectObject(hdc: HDC, h: HGDIOBJ) -> HGDIOBJ;
        fn DeleteObject(ho: HGDIOBJ) -> BOOL;
        fn BitBlt(
            hdc: HDC,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            hdc_src: HDC,
            x1: i32,
            y1: i32,
            rop: u32,
        ) -> BOOL;
        fn GetDIBits(
            hdc: HDC,
            hbm: HBITMAP,
            start: u32,
            c_lines: u32,
            lpv_bits: *mut c_void,
            lpbmi: *mut BITMAPINFO,
            usage: u32,
        ) -> i32;
    }

    #[derive(Debug, Clone, Copy)]
    struct MonitorEntry {
        rect: RECT,
    }

    #[derive(Debug, Clone)]
    struct WindowEntry {
        hwnd: usize,
        title: String,
        rect: RECT,
    }

    unsafe extern "system" fn enum_monitors_cb(
        hmonitor: HMONITOR,
        _hdc: HDC,
        _lprc: *mut RECT,
        lparam: LPARAM,
    ) -> BOOL {
        let monitors = &mut *(lparam as *mut Vec<MonitorEntry>);
        let mut info = MONITORINFOEXW {
            cb_size: std::mem::size_of::<MONITORINFOEXW>() as u32,
            rc_monitor: RECT::default(),
            rc_work: RECT::default(),
            dw_flags: 0,
            sz_device: [0u16; 32],
        };
        if GetMonitorInfoW(hmonitor, &mut info) != 0 {
            monitors.push(MonitorEntry {
                rect: info.rc_monitor,
            });
        }
        1
    }

    fn is_system_overlay_title(title: &str) -> bool {
        matches!(
            title,
            "Program Manager"
                | "Windows Input Experience"
                | "MSCTFIME UI"
                | "Default IME"
                | "Microsoft Text Input Application"
                | "PopupHost"
                | "Task Switching"
        )
    }

    unsafe extern "system" fn enum_windows_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let windows = &mut *(lparam as *mut Vec<WindowEntry>);
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return 1;
        }
        let mut title_buf = [0u16; 256];
        let len = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
        if len <= 0 {
            return 1;
        }
        let title = String::from_utf16_lossy(&title_buf[..len as usize])
            .trim()
            .to_string();
        if title.is_empty() || is_system_overlay_title(&title) {
            return 1;
        }
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect) == 0 {
            return 1;
        }
        let w = rect.right - rect.left;
        let h = rect.bottom - rect.top;
        if w < 160 || h < 100 {
            return 1;
        }
        windows.push(WindowEntry {
            hwnd: hwnd as usize,
            title,
            rect,
        });
        1
    }

    fn enumerate_monitors() -> Vec<MonitorEntry> {
        let mut monitors: Vec<MonitorEntry> = Vec::new();
        unsafe {
            EnumDisplayMonitors(
                ptr::null_mut(),
                ptr::null(),
                enum_monitors_cb,
                (&mut monitors as *mut Vec<MonitorEntry>) as LPARAM,
            );
        }
        monitors
    }

    fn enumerate_windows() -> Vec<WindowEntry> {
        let mut windows: Vec<WindowEntry> = Vec::new();
        unsafe {
            EnumWindows(
                enum_windows_cb,
                (&mut windows as *mut Vec<WindowEntry>) as LPARAM,
            );
        }
        windows
    }

    fn capture_bgra_region(x: i32, y: i32, w: i32, h: i32) -> Option<Vec<u8>> {
        if w <= 0 || h <= 0 {
            return None;
        }
        unsafe {
            let screen_dc = GetDC(ptr::null_mut());
            if screen_dc.is_null() {
                return None;
            }
            let mem_dc = CreateCompatibleDC(screen_dc);
            if mem_dc.is_null() {
                ReleaseDC(ptr::null_mut(), screen_dc);
                return None;
            }
            let hbm = CreateCompatibleBitmap(screen_dc, w, h);
            if hbm.is_null() {
                DeleteDC(mem_dc);
                ReleaseDC(ptr::null_mut(), screen_dc);
                return None;
            }
            let old_obj = SelectObject(mem_dc, hbm as HGDIOBJ);
            let ok = BitBlt(mem_dc, 0, 0, w, h, screen_dc, x, y, SRCCOPY) != 0;

            let mut bgra = if ok {
                extract_dib_bgra(mem_dc, hbm, w, h)
            } else {
                None
            };

            SelectObject(mem_dc, old_obj);
            DeleteObject(hbm as HGDIOBJ);
            DeleteDC(mem_dc);
            ReleaseDC(ptr::null_mut(), screen_dc);

            bgra.take()
        }
    }

    fn capture_bgra_window(hwnd_val: usize) -> Option<(Vec<u8>, u32, u32)> {
        let hwnd = hwnd_val as HWND;
        unsafe {
            if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                return None;
            }
            let mut rect = RECT::default();
            if GetWindowRect(hwnd, &mut rect) == 0 {
                return None;
            }
            let w = rect.right - rect.left;
            let h = rect.bottom - rect.top;
            if w < 2 || h < 2 {
                return None;
            }

            let screen_dc = GetDC(ptr::null_mut());
            if screen_dc.is_null() {
                return None;
            }
            let mem_dc = CreateCompatibleDC(screen_dc);
            if mem_dc.is_null() {
                ReleaseDC(ptr::null_mut(), screen_dc);
                return None;
            }
            let hbm = CreateCompatibleBitmap(screen_dc, w, h);
            if hbm.is_null() {
                DeleteDC(mem_dc);
                ReleaseDC(ptr::null_mut(), screen_dc);
                return None;
            }
            let old_obj = SelectObject(mem_dc, hbm as HGDIOBJ);

            let mut captured = PrintWindow(hwnd, mem_dc, PW_RENDERFULLCONTENT) != 0;
            if !captured {
                captured = BitBlt(mem_dc, 0, 0, w, h, screen_dc, rect.left, rect.top, SRCCOPY) != 0;
            }

            let bgra = if captured {
                extract_dib_bgra(mem_dc, hbm, w, h)
            } else {
                None
            };

            SelectObject(mem_dc, old_obj);
            DeleteObject(hbm as HGDIOBJ);
            DeleteDC(mem_dc);
            ReleaseDC(ptr::null_mut(), screen_dc);

            bgra.map(|buf| (buf, w as u32, h as u32))
        }
    }

    unsafe fn extract_dib_bgra(mem_dc: HDC, hbm: HBITMAP, w: i32, h: i32) -> Option<Vec<u8>> {
        let mut bmi = BITMAPINFO {
            bmi_header: BITMAPINFOHEADER {
                bi_size: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                bi_width: w,
                bi_height: -h, // top-down DIB
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_RGB,
                bi_size_image: 0,
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            bmi_colors: [RGBQUAD {
                rgb_blue: 0,
                rgb_green: 0,
                rgb_red: 0,
                rgb_reserved: 0,
            }],
        };

        let byte_len = (w as usize).checked_mul(h as usize)?.checked_mul(4)?;
        let mut buf = vec![0u8; byte_len];
        let lines = GetDIBits(
            mem_dc,
            hbm,
            0,
            h as u32,
            buf.as_mut_ptr() as *mut c_void,
            &mut bmi,
            DIB_RGB_COLORS,
        );
        if lines == 0 {
            None
        } else {
            Some(buf)
        }
    }

    fn downscale_bgra_to_rgb(
        bgra: &[u8],
        src_w: u32,
        src_h: u32,
        max_width: u32,
    ) -> (Vec<u8>, u32, u32) {
        let src_w_usize = src_w as usize;
        let src_h_usize = src_h as usize;

        if src_w <= max_width {
            let mut rgb = Vec::with_capacity(src_w_usize * src_h_usize * 3);
            for px in bgra.chunks_exact(4) {
                rgb.push(px[2]); // R
                rgb.push(px[1]); // G
                rgb.push(px[0]); // B
            }
            return (rgb, src_w, src_h);
        }

        let dst_w = max_width.max(1);
        let dst_h = ((src_h as u64 * dst_w as u64) / src_w as u64).max(1) as u32;
        let dst_w_usize = dst_w as usize;
        let dst_h_usize = dst_h as usize;

        let mut rgb = vec![0u8; dst_w_usize * dst_h_usize * 3];
        let x_ratio = (src_w as f32) / (dst_w as f32);
        let y_ratio = (src_h as f32) / (dst_h as f32);

        for dy in 0..dst_h_usize {
            let sy_f = (dy as f32 + 0.5) * y_ratio - 0.5;
            let sy0 = (sy_f.floor().max(0.0) as usize).min(src_h_usize - 1);
            let sy1 = (sy0 + 1).min(src_h_usize - 1);
            let wy = (sy_f - sy0 as f32).clamp(0.0, 1.0);
            let inv_wy = 1.0 - wy;

            let row0 = sy0 * src_w_usize * 4;
            let row1 = sy1 * src_w_usize * 4;
            let dst_row = dy * dst_w_usize * 3;

            for dx in 0..dst_w_usize {
                let sx_f = (dx as f32 + 0.5) * x_ratio - 0.5;
                let sx0 = (sx_f.floor().max(0.0) as usize).min(src_w_usize - 1);
                let sx1 = (sx0 + 1).min(src_w_usize - 1);
                let wx = (sx_f - sx0 as f32).clamp(0.0, 1.0);
                let inv_wx = 1.0 - wx;

                let p00 = row0 + sx0 * 4;
                let p10 = row0 + sx1 * 4;
                let p01 = row1 + sx0 * 4;
                let p11 = row1 + sx1 * 4;

                let w00 = inv_wx * inv_wy;
                let w10 = wx * inv_wy;
                let w01 = inv_wx * wy;
                let w11 = wx * wy;

                let r = bgra[p00 + 2] as f32 * w00
                    + bgra[p10 + 2] as f32 * w10
                    + bgra[p01 + 2] as f32 * w01
                    + bgra[p11 + 2] as f32 * w11;
                let g = bgra[p00 + 1] as f32 * w00
                    + bgra[p10 + 1] as f32 * w10
                    + bgra[p01 + 1] as f32 * w01
                    + bgra[p11 + 1] as f32 * w11;
                let b = bgra[p00] as f32 * w00
                    + bgra[p10] as f32 * w10
                    + bgra[p01] as f32 * w01
                    + bgra[p11] as f32 * w11;

                let di = dst_row + dx * 3;
                rgb[di] = r.round().clamp(0.0, 255.0) as u8;
                rgb[di + 1] = g.round().clamp(0.0, 255.0) as u8;
                rgb[di + 2] = b.round().clamp(0.0, 255.0) as u8;
            }
        }

        (rgb, dst_w, dst_h)
    }

    fn encode_bgra_jpeg_b64(
        bgra: &[u8],
        src_w: u32,
        src_h: u32,
        max_width: u32,
        quality: u8,
    ) -> Result<(String, u32, u32), String> {
        let (rgb, dst_w, dst_h) = downscale_bgra_to_rgb(bgra, src_w, src_h, max_width);
        let mut jpeg_buf = Vec::with_capacity((dst_w * dst_h / 4) as usize);
        let encoder = jpeg_encoder::Encoder::new(&mut jpeg_buf, quality.clamp(30, 95));
        encoder
            .encode(&rgb, dst_w as u16, dst_h as u16, jpeg_encoder::ColorType::Rgb)
            .map_err(|e| format!("JPEG encode failed: {e}"))?;
        Ok((B64.encode(&jpeg_buf), dst_w, dst_h))
    }

    pub fn list_capture_sources_impl() -> Result<Vec<CaptureSource>, String> {
        let mut sources = Vec::new();

        let monitors = enumerate_monitors();
        for (idx, mon) in monitors.iter().enumerate() {
            let w = (mon.rect.right - mon.rect.left).max(0) as u32;
            let h = (mon.rect.bottom - mon.rect.top).max(0) as u32;
            if w == 0 || h == 0 {
                continue;
            }
            let thumb = capture_bgra_region(mon.rect.left, mon.rect.top, w as i32, h as i32)
                .and_then(|bgra| encode_bgra_jpeg_b64(&bgra, w, h, 320, 65).ok())
                .map(|(b64, _, _)| b64)
                .unwrap_or_default();

            sources.push(CaptureSource {
                id: format!("monitor:{idx}"),
                source_type: "monitor".to_string(),
                name: format!("Экран {} ({w}×{h})", idx + 1),
                width: w,
                height: h,
                thumbnail_b64: thumb,
            });
        }

        let windows = enumerate_windows();
        for win in windows.into_iter().take(24) {
            let w = (win.rect.right - win.rect.left).max(0) as u32;
            let h = (win.rect.bottom - win.rect.top).max(0) as u32;
            let thumb = capture_bgra_window(win.hwnd)
                .and_then(|(bgra, cw, ch)| encode_bgra_jpeg_b64(&bgra, cw, ch, 320, 65).ok())
                .map(|(b64, _, _)| b64)
                .unwrap_or_default();

            sources.push(CaptureSource {
                id: format!("window:{}", win.hwnd),
                source_type: "window".to_string(),
                name: win.title,
                width: w,
                height: h,
                thumbnail_b64: thumb,
            });
        }

        Ok(sources)
    }

    struct AudioResampler {
        src_rate: f64,
        dst_rate: f64,
        phase: f64,
        last_sample: f32,
        out_pcm: Vec<i16>,
    }

    impl AudioResampler {
        fn new(src_rate: u32, dst_rate: u32) -> Self {
            Self {
                src_rate: src_rate as f64,
                dst_rate: dst_rate as f64,
                phase: 0.0,
                last_sample: 0.0,
                out_pcm: Vec::with_capacity(TARGET_AUDIO_CHUNK_SAMPLES * 2),
            }
        }

        fn push_interleaved_f32(&mut self, data: &[f32], channels: usize, app: &tauri::AppHandle) {
            if channels == 0 || data.is_empty() {
                return;
            }
            let step = self.src_rate / self.dst_rate;
            for frame in data.chunks_exact(channels) {
                let mut sum = 0.0f32;
                for &s in frame {
                    sum += s;
                }
                let mono = (sum / channels as f32).clamp(-1.0, 1.0);
                while self.phase < 1.0 {
                    let t = self.phase as f32;
                    let interp = self.last_sample + (mono - self.last_sample) * t;
                    let pcm = (interp.clamp(-1.0, 1.0) * 32767.0) as i16;
                    self.out_pcm.push(pcm);
                    self.phase += step;
                }
                self.phase -= 1.0;
                self.last_sample = mono;
            }

            while self.out_pcm.len() >= TARGET_AUDIO_CHUNK_SAMPLES {
                let chunk: Vec<i16> = self.out_pcm.drain(..TARGET_AUDIO_CHUNK_SAMPLES).collect();
                let mut bytes = Vec::with_capacity(chunk.len() * 2);
                for sample in chunk {
                    bytes.extend_from_slice(&sample.to_le_bytes());
                }
                let _ = app.emit(
                    "native-screen-audio",
                    NativeScreenAudioEvent {
                        pcm_b64: B64.encode(&bytes),
                        sample_rate: TARGET_AUDIO_SAMPLE_RATE,
                    },
                );
            }
        }
    }

    fn run_wasapi_loopback(app: tauri::AppHandle, running: Arc<AtomicBool>) {
        let host = cpal::default_host();
        let Some(device) = host.default_output_device() else {
            let _ = app.emit(
                "native-screen-error",
                "Не найдено аудиоустройство вывода для захвата системного звука",
            );
            return;
        };

        let supported_config = match device.default_output_config() {
            Ok(cfg) => cfg,
            Err(err) => {
                let _ = app.emit(
                    "native-screen-error",
                    format!("Не удалось получить конфигурацию аудиовыхода: {err}"),
                );
                return;
            }
        };

        let sample_rate = supported_config.sample_rate().0;
        let channels = supported_config.channels() as usize;
        let sample_format = supported_config.sample_format();
        let config: cpal::StreamConfig = supported_config.into();

        let resampler = Arc::new(Mutex::new(AudioResampler::new(
            sample_rate,
            TARGET_AUDIO_SAMPLE_RATE,
        )));

        let err_app = app.clone();
        let err_fn = move |err: cpal::StreamError| {
            let _ = err_app.emit(
                "native-screen-error",
                format!("Ошибка потока системного звука: {err}"),
            );
        };

        let stream_result = match sample_format {
            cpal::SampleFormat::F32 => {
                let cb_app = app.clone();
                let cb_resampler = Arc::clone(&resampler);
                let cb_running = Arc::clone(&running);
                device.build_input_stream(
                    &config,
                    move |data: &[f32], _: &cpal::InputCallbackInfo| {
                        if !cb_running.load(Ordering::Relaxed) {
                            return;
                        }
                        if let Ok(mut guard) = cb_resampler.lock() {
                            guard.push_interleaved_f32(data, channels, &cb_app);
                        }
                    },
                    err_fn,
                    None,
                )
            }
            cpal::SampleFormat::I16 => {
                let cb_app = app.clone();
                let cb_resampler = Arc::clone(&resampler);
                let cb_running = Arc::clone(&running);
                device.build_input_stream(
                    &config,
                    move |data: &[i16], _: &cpal::InputCallbackInfo| {
                        if !cb_running.load(Ordering::Relaxed) {
                            return;
                        }
                        let floats: Vec<f32> =
                            data.iter().map(|&s| s as f32 / 32768.0).collect();
                        if let Ok(mut guard) = cb_resampler.lock() {
                            guard.push_interleaved_f32(&floats, channels, &cb_app);
                        }
                    },
                    err_fn,
                    None,
                )
            }
            cpal::SampleFormat::U16 => {
                let cb_app = app.clone();
                let cb_resampler = Arc::clone(&resampler);
                let cb_running = Arc::clone(&running);
                device.build_input_stream(
                    &config,
                    move |data: &[u16], _: &cpal::InputCallbackInfo| {
                        if !cb_running.load(Ordering::Relaxed) {
                            return;
                        }
                        let floats: Vec<f32> = data
                            .iter()
                            .map(|&s| (s as f32 / 32768.0) - 1.0)
                            .collect();
                        if let Ok(mut guard) = cb_resampler.lock() {
                            guard.push_interleaved_f32(&floats, channels, &cb_app);
                        }
                    },
                    err_fn,
                    None,
                )
            }
            other => {
                let _ = app.emit(
                    "native-screen-error",
                    format!("Неподдерживаемый формат системного звука: {other:?}"),
                );
                return;
            }
        };

        let stream = match stream_result {
            Ok(s) => s,
            Err(err) => {
                let _ = app.emit(
                    "native-screen-error",
                    format!("Захват системного звука недоступен: {err}"),
                );
                return;
            }
        };

        if let Err(err) = stream.play() {
            let _ = app.emit(
                "native-screen-error",
                format!("Не удалось запустить поток системного звука: {err}"),
            );
            return;
        }

        while running.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(50));
        }

        drop(stream);
    }

    pub fn start_native_screen_share_impl(
        app: tauri::AppHandle,
        source_id: String,
        source_type: String,
        max_width: u32,
        fps: u32,
        quality: u8,
        include_audio: bool,
    ) -> Result<(), String> {
        let clamped_fps = fps.clamp(5, 60);
        let clamped_quality = quality.clamp(40, 92);
        let clamped_width = max_width.clamp(320, 3840);

        enum Target {
            Monitor(usize),
            Window(usize),
        }

        let target = if source_type.eq_ignore_ascii_case("window")
            || source_id.starts_with("window:")
        {
            let raw = source_id.strip_prefix("window:").unwrap_or(&source_id);
            let hwnd = raw
                .parse::<usize>()
                .map_err(|_| format!("Некорректный ID окна: {source_id}"))?;
            Target::Window(hwnd)
        } else {
            let raw = source_id.strip_prefix("monitor:").unwrap_or(&source_id);
            let idx = raw.parse::<usize>().unwrap_or(0);
            Target::Monitor(idx)
        };

        let running = Arc::new(AtomicBool::new(true));
        replace_active_capture(Some(Arc::clone(&running)));

        // Video capture thread
        let video_running = Arc::clone(&running);
        let video_app = app.clone();
        std::thread::spawn(move || {
            let frame_interval = Duration::from_micros(1_000_000 / clamped_fps as u64);
            let monitors = enumerate_monitors();

            while video_running.load(Ordering::Relaxed) {
                let started = Instant::now();

                let captured = match target {
                    Target::Monitor(idx) => {
                        let mon = monitors.get(idx).or_else(|| monitors.first()).copied();
                        mon.and_then(|m| {
                            let w = (m.rect.right - m.rect.left).max(0) as u32;
                            let h = (m.rect.bottom - m.rect.top).max(0) as u32;
                            capture_bgra_region(m.rect.left, m.rect.top, w as i32, h as i32)
                                .map(|buf| (buf, w, h))
                        })
                    }
                    Target::Window(hwnd) => capture_bgra_window(hwnd),
                };

                if let Some((bgra, src_w, src_h)) = captured {
                    if let Ok((data_b64, width, height)) =
                        encode_bgra_jpeg_b64(&bgra, src_w, src_h, clamped_width, clamped_quality)
                    {
                        let _ = video_app.emit(
                            "native-screen-frame",
                            NativeScreenFrameEvent {
                                data_b64,
                                width,
                                height,
                            },
                        );
                    }
                }

                let elapsed = started.elapsed();
                if elapsed < frame_interval {
                    std::thread::sleep(frame_interval - elapsed);
                }
            }
        });

        // System audio loopback thread
        if include_audio {
            let audio_running = Arc::clone(&running);
            let audio_app = app;
            std::thread::spawn(move || {
                run_wasapi_loopback(audio_app, audio_running);
            });
        }

        Ok(())
    }
}

#[cfg(not(target_os = "windows"))]
mod non_win {
    use super::*;

    pub fn list_capture_sources_impl() -> Result<Vec<CaptureSource>, String> {
        Err("Нативный захват экрана поддерживается только в Windows".to_string())
    }

    pub fn start_native_screen_share_impl(
        _app: tauri::AppHandle,
        _source_id: String,
        _source_type: String,
        _max_width: u32,
        _fps: u32,
        _quality: u8,
        _include_audio: bool,
    ) -> Result<(), String> {
        Err("Нативный захват экрана поддерживается только в Windows".to_string())
    }
}

#[tauri::command]
pub async fn list_capture_sources() -> Result<Vec<CaptureSource>, String> {
    tokio::task::spawn_blocking(|| {
        #[cfg(target_os = "windows")]
        {
            win::list_capture_sources_impl()
        }
        #[cfg(not(target_os = "windows"))]
        {
            non_win::list_capture_sources_impl()
        }
    })
    .await
    .map_err(|e| format!("Ошибка получения списка источников: {e}"))?
}

#[tauri::command]
pub async fn start_native_screen_share(
    app: tauri::AppHandle,
    source_id: String,
    source_type: String,
    max_width: u32,
    fps: u32,
    quality: u8,
    include_audio: bool,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        win::start_native_screen_share_impl(
            app,
            source_id,
            source_type,
            max_width,
            fps,
            quality,
            include_audio,
        )
    }
    #[cfg(not(target_os = "windows"))]
    {
        non_win::start_native_screen_share_impl(
            app,
            source_id,
            source_type,
            max_width,
            fps,
            quality,
            include_audio,
        )
    }
}

#[tauri::command]
pub async fn stop_native_screen_share() -> Result<(), String> {
    stop_native_screen_share_impl()
}
