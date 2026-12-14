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
    pub is_cinema_window: bool,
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
    const TARGET_AUDIO_SAMPLE_RATE: u32 = 44_100;
    const TARGET_AUDIO_CHUNK_SAMPLES: usize = 1764; // 40ms @ 44.1kHz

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
        fn GetWindowThreadProcessId(hwnd: HWND, lpdw_process_id: *mut u32) -> u32;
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

    fn is_cinema_window_title(title: &str) -> bool {
        let lower = title.to_lowercase();
        title.contains("VelvetSync Кино")
            || title.contains("Кинобраузер")
            || lower.contains("velvetsync кино")
            || lower.contains("кинобраузер")
            || lower.contains("кино-браузер")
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

    struct GdiCaptureSurface {
        screen_dc: HDC,
        mem_dc: HDC,
        hbm: HBITMAP,
        old_obj: HGDIOBJ,
        width: i32,
        height: i32,
    }

    impl GdiCaptureSurface {
        fn new() -> Option<Self> {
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
                Some(Self {
                    screen_dc,
                    mem_dc,
                    hbm: ptr::null_mut(),
                    old_obj: ptr::null_mut(),
                    width: 0,
                    height: 0,
                })
            }
        }

        fn ensure_size(&mut self, w: i32, h: i32) -> bool {
            if w <= 0 || h <= 0 {
                return false;
            }
            if !self.hbm.is_null() && self.width == w && self.height == h {
                return true;
            }
            unsafe {
                if !self.hbm.is_null() {
                    SelectObject(self.mem_dc, self.old_obj);
                    DeleteObject(self.hbm as HGDIOBJ);
                    self.hbm = ptr::null_mut();
                    self.old_obj = ptr::null_mut();
                    self.width = 0;
                    self.height = 0;
                }
                let hbm = CreateCompatibleBitmap(self.screen_dc, w, h);
                if hbm.is_null() {
                    return false;
                }
                let old_obj = SelectObject(self.mem_dc, hbm as HGDIOBJ);
                self.hbm = hbm;
                self.old_obj = old_obj;
                self.width = w;
                self.height = h;
                true
            }
        }

        fn capture_region_into(
            &mut self,
            x: i32,
            y: i32,
            w: i32,
            h: i32,
            bgra_buf: &mut Vec<u8>,
        ) -> bool {
            if !self.ensure_size(w, h) {
                return false;
            }
            unsafe {
                BitBlt(self.mem_dc, 0, 0, w, h, self.screen_dc, x, y, SRCCOPY) != 0
                    && extract_dib_bgra_into(self.mem_dc, self.hbm, w, h, bgra_buf)
            }
        }

        fn capture_window_into(
            &mut self,
            hwnd_val: usize,
            bgra_buf: &mut Vec<u8>,
        ) -> Option<(u32, u32)> {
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
                if !self.ensure_size(w, h) {
                    return None;
                }

                let mut captured = PrintWindow(hwnd, self.mem_dc, PW_RENDERFULLCONTENT) != 0;
                if !captured {
                    captured = BitBlt(
                        self.mem_dc,
                        0,
                        0,
                        w,
                        h,
                        self.screen_dc,
                        rect.left,
                        rect.top,
                        SRCCOPY,
                    ) != 0;
                }

                let ok = captured && extract_dib_bgra_into(self.mem_dc, self.hbm, w, h, bgra_buf);
                if ok {
                    Some((w as u32, h as u32))
                } else {
                    None
                }
            }
        }
    }

    impl Drop for GdiCaptureSurface {
        fn drop(&mut self) {
            unsafe {
                if !self.hbm.is_null() {
                    SelectObject(self.mem_dc, self.old_obj);
                    DeleteObject(self.hbm as HGDIOBJ);
                    self.hbm = ptr::null_mut();
                    self.old_obj = ptr::null_mut();
                }
                if !self.mem_dc.is_null() {
                    DeleteDC(self.mem_dc);
                    self.mem_dc = ptr::null_mut();
                }
                if !self.screen_dc.is_null() {
                    ReleaseDC(ptr::null_mut(), self.screen_dc);
                    self.screen_dc = ptr::null_mut();
                }
            }
        }
    }

    struct CapturedMonitor {
        rect: RECT,
        width: u32,
        height: u32,
        bgra: Vec<u8>,
    }

    fn crop_window_from_monitors_into(
        win_rect: RECT,
        monitors: &[CapturedMonitor],
        out_bgra: &mut Vec<u8>,
    ) -> Option<(u32, u32)> {
        let mut best: Option<(&CapturedMonitor, i32, i32, i32, i32, i64)> = None;
        for mon in monitors {
            if mon.bgra.is_empty() || mon.width == 0 || mon.height == 0 {
                continue;
            }
            let ix0 = win_rect.left.max(mon.rect.left);
            let iy0 = win_rect.top.max(mon.rect.top);
            let ix1 = win_rect.right.min(mon.rect.right);
            let iy1 = win_rect.bottom.min(mon.rect.bottom);
            if ix1 <= ix0 || iy1 <= iy0 {
                continue;
            }
            let area = (ix1 - ix0) as i64 * (iy1 - iy0) as i64;
            if best.map_or(true, |(_, _, _, _, _, best_area)| area > best_area) {
                best = Some((mon, ix0, iy0, ix1, iy1, area));
            }
        }

        let (mon, ix0, iy0, ix1, iy1, _) = best?;
        let rel_x = (ix0 - mon.rect.left) as usize;
        let rel_y = (iy0 - mon.rect.top) as usize;
        let crop_w = (ix1 - ix0) as usize;
        let crop_h = (iy1 - iy0) as usize;
        let mon_w = mon.width as usize;
        let mon_h = mon.height as usize;

        if rel_x + crop_w > mon_w || rel_y + crop_h > mon_h {
            return None;
        }

        let src_stride = mon_w * 4;
        let dst_stride = crop_w * 4;
        let total_bytes = dst_stride.checked_mul(crop_h)?;
        if out_bgra.len() != total_bytes {
            out_bgra.resize(total_bytes, 0);
        }

        for row in 0..crop_h {
            let src_start = (rel_y + row) * src_stride + rel_x * 4;
            let dst_start = row * dst_stride;
            out_bgra[dst_start..dst_start + dst_stride]
                .copy_from_slice(&mon.bgra[src_start..src_start + dst_stride]);
        }

        Some((crop_w as u32, crop_h as u32))
    }

    unsafe fn extract_dib_bgra_into(
        mem_dc: HDC,
        hbm: HBITMAP,
        w: i32,
        h: i32,
        buf: &mut Vec<u8>,
    ) -> bool {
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

        let Some(byte_len) = (w as usize).checked_mul(h as usize).and_then(|v| v.checked_mul(4))
        else {
            return false;
        };
        if buf.len() != byte_len {
            buf.resize(byte_len, 0);
        }
        let lines = GetDIBits(
            mem_dc,
            hbm,
            0,
            h as u32,
            buf.as_mut_ptr() as *mut c_void,
            &mut bmi,
            DIB_RGB_COLORS,
        );
        lines != 0
    }

    fn downscale_bgra_to_rgb_into(
        bgra: &[u8],
        src_w: u32,
        src_h: u32,
        max_width: u32,
        rgb: &mut Vec<u8>,
    ) -> (u32, u32) {
        let src_w_usize = src_w as usize;
        let src_h_usize = src_h as usize;
        if src_w_usize == 0 || src_h_usize == 0 {
            rgb.clear();
            return (0, 0);
        }

        let dst_w = if src_w <= max_width {
            src_w
        } else {
            max_width.max(1)
        };
        let dst_h = if dst_w == src_w {
            src_h
        } else {
            ((src_h as u64 * dst_w as u64) / src_w as u64).max(1) as u32
        };

        // Fast path: 1:1 resolution — copy BGRA -> RGB directly without interpolation math
        if src_w == dst_w && src_h == dst_h {
            let pixel_count = src_w_usize * src_h_usize;
            let needed = pixel_count * 3;
            rgb.clear();
            if rgb.capacity() < needed {
                rgb.reserve(needed - rgb.capacity());
            }
            for px in bgra.chunks_exact(4).take(pixel_count) {
                rgb.push(px[2]); // R
                rgb.push(px[1]); // G
                rgb.push(px[0]); // B
            }
            return (src_w, src_h);
        }

        let dst_w_usize = dst_w as usize;
        let dst_h_usize = dst_h as usize;
        let needed = dst_w_usize * dst_h_usize * 3;
        if rgb.len() != needed {
            rgb.resize(needed, 0);
        }

        // Fast fixed-point (8-bit fractional, 16-bit combined weight) 2x2 bilinear interpolation.
        // Precompute horizontal sampling table once per frame to keep the inner loop branchless
        // and free of divisions or floating-point arithmetic.
        let src_w_i64 = src_w as i64;
        let src_h_i64 = src_h as i64;
        let dst_w_i64 = dst_w as i64;
        let dst_h_i64 = dst_h as i64;
        let max_x_fp = (src_w_i64 - 1) << 8;
        let max_y_fp = (src_h_i64 - 1) << 8;
        let x_den = 2 * dst_w_i64;
        let y_den = 2 * dst_h_i64;

        let mut x_table: Vec<(usize, usize, u32, u32)> = Vec::with_capacity(dst_w_usize);
        for dx in 0..dst_w_usize {
            let mut sx_fp = (((2 * dx as i64 + 1) * src_w_i64) << 8) / x_den - 128;
            if sx_fp < 0 {
                sx_fp = 0;
            } else if sx_fp > max_x_fp {
                sx_fp = max_x_fp;
            }
            let sx0 = (sx_fp >> 8) as usize;
            let sx1 = (sx0 + 1).min(src_w_usize - 1);
            let wx = (sx_fp & 0xFF) as u32;
            let inv_wx = 256 - wx;
            x_table.push((sx0 * 4, sx1 * 4, wx, inv_wx));
        }

        let row_stride = src_w_usize * 4;
        for dy in 0..dst_h_usize {
            let mut sy_fp = (((2 * dy as i64 + 1) * src_h_i64) << 8) / y_den - 128;
            if sy_fp < 0 {
                sy_fp = 0;
            } else if sy_fp > max_y_fp {
                sy_fp = max_y_fp;
            }
            let sy0 = (sy_fp >> 8) as usize;
            let sy1 = (sy0 + 1).min(src_h_usize - 1);
            let wy = (sy_fp & 0xFF) as u32;
            let inv_wy = 256 - wy;

            let row0 = sy0 * row_stride;
            let row1 = sy1 * row_stride;
            let dst_row = dy * dst_w_usize * 3;

            for (dx, &(sx0_off, sx1_off, wx, inv_wx)) in x_table.iter().enumerate() {
                let p00 = row0 + sx0_off;
                let p10 = row0 + sx1_off;
                let p01 = row1 + sx0_off;
                let p11 = row1 + sx1_off;

                let w00 = inv_wx * inv_wy;
                let w10 = wx * inv_wy;
                let w01 = inv_wx * wy;
                let w11 = wx * wy;

                let r = (bgra[p00 + 2] as u32 * w00
                    + bgra[p10 + 2] as u32 * w10
                    + bgra[p01 + 2] as u32 * w01
                    + bgra[p11 + 2] as u32 * w11
                    + 32_768)
                    >> 16;
                let g = (bgra[p00 + 1] as u32 * w00
                    + bgra[p10 + 1] as u32 * w10
                    + bgra[p01 + 1] as u32 * w01
                    + bgra[p11 + 1] as u32 * w11
                    + 32_768)
                    >> 16;
                let b = (bgra[p00] as u32 * w00
                    + bgra[p10] as u32 * w10
                    + bgra[p01] as u32 * w01
                    + bgra[p11] as u32 * w11
                    + 32_768)
                    >> 16;

                let di = dst_row + dx * 3;
                rgb[di] = r as u8;
                rgb[di + 1] = g as u8;
                rgb[di + 2] = b as u8;
            }
        }

        (dst_w, dst_h)
    }

    fn encode_bgra_jpeg_b64_into(
        bgra: &[u8],
        src_w: u32,
        src_h: u32,
        max_width: u32,
        quality: u8,
        rgb_buf: &mut Vec<u8>,
        jpeg_buf: &mut Vec<u8>,
    ) -> Result<(String, u32, u32), String> {
        let (dst_w, dst_h) = downscale_bgra_to_rgb_into(bgra, src_w, src_h, max_width, rgb_buf);
        jpeg_buf.clear();
        let encoder = jpeg_encoder::Encoder::new(&mut *jpeg_buf, quality.clamp(30, 95));
        encoder
            .encode(rgb_buf, dst_w as u16, dst_h as u16, jpeg_encoder::ColorType::Rgb)
            .map_err(|e| format!("JPEG encode failed: {e}"))?;
        Ok((B64.encode(&jpeg_buf), dst_w, dst_h))
    }

    pub fn list_capture_sources_impl() -> Result<Vec<CaptureSource>, String> {
        let mut sources = Vec::new();
        let mut captured_monitors: Vec<CapturedMonitor> = Vec::new();
        let mut crop_buf = Vec::new();
        let mut rgb_buf = Vec::new();
        let mut jpeg_buf = Vec::new();
        let mut surface = GdiCaptureSurface::new();

        let monitors = enumerate_monitors();
        for (idx, mon) in monitors.iter().enumerate() {
            let w = (mon.rect.right - mon.rect.left).max(0) as u32;
            let h = (mon.rect.bottom - mon.rect.top).max(0) as u32;
            if w == 0 || h == 0 {
                continue;
            }
            let mut mon_bgra = Vec::new();
            let captured = surface.as_mut().map_or(false, |s| {
                s.capture_region_into(
                    mon.rect.left,
                    mon.rect.top,
                    w as i32,
                    h as i32,
                    &mut mon_bgra,
                )
            });

            let thumb = if captured {
                encode_bgra_jpeg_b64_into(
                    &mon_bgra,
                    w,
                    h,
                    320,
                    65,
                    &mut rgb_buf,
                    &mut jpeg_buf,
                )
                .ok()
                .map(|(b64, _, _)| b64)
                .unwrap_or_default()
            } else {
                String::new()
            };

            if captured {
                captured_monitors.push(CapturedMonitor {
                    rect: mon.rect,
                    width: w,
                    height: h,
                    bgra: mon_bgra,
                });
            }

            sources.push(CaptureSource {
                id: format!("monitor:{idx}"),
                source_type: "monitor".to_string(),
                name: format!("Экран {} ({w}×{h})", idx + 1),
                width: w,
                height: h,
                thumbnail_b64: thumb,
                is_cinema_window: false,
            });
        }

        // Fast window thumbnails: crop directly from captured monitor buffers in RAM
        // (zero PrintWindow / DWM calls so the mouse and desktop never freeze).
        let windows = enumerate_windows();
        for win in windows.into_iter().take(16) {
            let w = (win.rect.right - win.rect.left).max(0) as u32;
            let h = (win.rect.bottom - win.rect.top).max(0) as u32;
            let thumb = crop_window_from_monitors_into(win.rect, &captured_monitors, &mut crop_buf)
                .and_then(|(cw, ch)| {
                    encode_bgra_jpeg_b64_into(
                        &crop_buf,
                        cw,
                        ch,
                        320,
                        65,
                        &mut rgb_buf,
                        &mut jpeg_buf,
                    )
                    .ok()
                })
                .map(|(b64, _, _)| b64)
                .unwrap_or_default();

            let is_cinema = is_cinema_window_title(&win.title);
            sources.push(CaptureSource {
                id: format!("window:{}", win.hwnd),
                source_type: "window".to_string(),
                name: win.title,
                width: w,
                height: h,
                thumbnail_b64: thumb,
                is_cinema_window: is_cinema,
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
                let mono = sum / channels as f32;
                while self.phase < 1.0 {
                    let t = self.phase as f32;
                    let interp = self.last_sample + (mono - self.last_sample) * t;
                    let limited = if interp.is_finite() {
                        (interp * 0.94).tanh()
                    } else {
                        0.0
                    };
                    let pcm = (limited * 32767.0) as i16;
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

    mod process_loopback {
        use super::*;
        use std::sync::atomic::{AtomicI32, AtomicPtr, AtomicU32};

        type HRESULT = i32;
        type HANDLE = *mut c_void;
        type HMODULE = *mut c_void;

        const S_OK: HRESULT = 0;
        const S_FALSE: HRESULT = 1;
        const E_NOINTERFACE: HRESULT = 0x8000_4002u32 as i32;
        const RPC_E_CHANGED_MODE: HRESULT = 0x8001_0106u32 as i32;
        const COINIT_MULTITHREADED: u32 = 0x0;
        const WAIT_OBJECT_0: u32 = 0;
        const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
        const INVALID_HANDLE_VALUE: HANDLE = -1isize as HANDLE;

        const VT_BLOB: u16 = 65;
        const AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK: u32 = 1;
        const PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE: u32 = 0;
        const PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE: u32 = 1;
        const AUDCLNT_SHAREMODE_SHARED: u32 = 0;
        const AUDCLNT_STREAMFLAGS_LOOPBACK: u32 = 0x0002_0000;
        const AUDCLNT_STREAMFLAGS_EVENTCALLBACK: u32 = 0x0004_0000;
        const AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM: u32 = 0x8000_0000;
        const AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY: u32 = 0x0800_0000;
        const AUDCLNT_BUFFERFLAGS_SILENT: u32 = 0x2;
        const WAVE_FORMAT_PCM: u16 = 1;
        const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;

        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        enum CaptureSampleFormat {
            Float32,
            Pcm16,
        }

        #[repr(C)]
        #[derive(Clone, Copy, PartialEq, Eq)]
        struct GUID {
            data1: u32,
            data2: u16,
            data3: u16,
            data4: [u8; 8],
        }

        const IID_IUNKNOWN: GUID = GUID {
            data1: 0x0000_0000,
            data2: 0x0000,
            data3: 0x0000,
            data4: [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
        };

        const IID_IAGILE_OBJECT: GUID = GUID {
            data1: 0x94EA_2B94,
            data2: 0xE9CC,
            data3: 0x49E0,
            data4: [0xC0, 0xFF, 0xEE, 0x64, 0xCA, 0x8F, 0x5B, 0x90],
        };

        const IID_IACTIVATE_AUDIO_INTERFACE_COMPLETION_HANDLER: GUID = GUID {
            data1: 0x41D9_49AB,
            data2: 0x9862,
            data3: 0x444A,
            data4: [0x80, 0xF6, 0xC2, 0x61, 0x33, 0x4D, 0xA5, 0xEB],
        };

        const IID_IAUDIO_CLIENT: GUID = GUID {
            data1: 0x1CB9_AD4C,
            data2: 0xDBFA,
            data3: 0x4C32,
            data4: [0xB1, 0x78, 0xC2, 0xF5, 0x68, 0xA7, 0x03, 0xB2],
        };

        const IID_IAUDIO_CAPTURE_CLIENT: GUID = GUID {
            data1: 0xC8AD_BD64,
            data2: 0xE71E,
            data3: 0x48A0,
            data4: [0xA4, 0xDE, 0x18, 0x5C, 0x39, 0x5C, 0xD3, 0x17],
        };

        #[repr(C)]
        struct AudioClientProcessLoopbackParams {
            target_process_id: u32,
            process_loopback_mode: u32,
        }

        #[repr(C)]
        struct AudioClientActivationParams {
            activation_type: u32,
            process_loopback_params: AudioClientProcessLoopbackParams,
        }

        #[repr(C)]
        struct PropVariantBlob {
            vt: u16,
            w_reserved1: u16,
            w_reserved2: u16,
            w_reserved3: u16,
            cb_size: u32,
            _pad: u32,
            p_blob_data: *mut u8,
        }

        #[repr(C)]
        struct WAVEFORMATEX {
            w_format_tag: u16,
            n_channels: u16,
            n_samples_per_sec: u32,
            n_avg_bytes_per_sec: u32,
            n_block_align: u16,
            w_bits_per_sample: u16,
            cb_size: u16,
        }

        #[repr(C)]
        struct IUnknownVtbl {
            query_interface:
                unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
            add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
            release: unsafe extern "system" fn(*mut c_void) -> u32,
        }

        #[repr(C)]
        struct IActivateAudioInterfaceAsyncOperationVtbl {
            base: IUnknownVtbl,
            get_activate_result:
                unsafe extern "system" fn(*mut c_void, *mut HRESULT, *mut *mut c_void) -> HRESULT,
        }

        #[repr(C)]
        struct IAudioClientVtbl {
            base: IUnknownVtbl,
            initialize: unsafe extern "system" fn(
                *mut c_void,
                u32,
                u32,
                i64,
                i64,
                *const WAVEFORMATEX,
                *const GUID,
            ) -> HRESULT,
            get_buffer_size: unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT,
            get_stream_latency: unsafe extern "system" fn(*mut c_void, *mut i64) -> HRESULT,
            get_current_padding: unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT,
            is_format_supported: unsafe extern "system" fn(
                *mut c_void,
                u32,
                *const WAVEFORMATEX,
                *mut *mut WAVEFORMATEX,
            ) -> HRESULT,
            get_mix_format:
                unsafe extern "system" fn(*mut c_void, *mut *mut WAVEFORMATEX) -> HRESULT,
            get_device_period:
                unsafe extern "system" fn(*mut c_void, *mut i64, *mut i64) -> HRESULT,
            start: unsafe extern "system" fn(*mut c_void) -> HRESULT,
            stop: unsafe extern "system" fn(*mut c_void) -> HRESULT,
            reset: unsafe extern "system" fn(*mut c_void) -> HRESULT,
            set_event_handle: unsafe extern "system" fn(*mut c_void, HANDLE) -> HRESULT,
            get_service:
                unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
        }

        #[repr(C)]
        struct IAudioCaptureClientVtbl {
            base: IUnknownVtbl,
            get_buffer: unsafe extern "system" fn(
                *mut c_void,
                *mut *mut u8,
                *mut u32,
                *mut u32,
                *mut u64,
                *mut u64,
            ) -> HRESULT,
            release_buffer: unsafe extern "system" fn(*mut c_void, u32) -> HRESULT,
            get_next_packet_size: unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT,
        }

        #[repr(C)]
        struct CompletionHandlerVtbl {
            query_interface:
                unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
            add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
            release: unsafe extern "system" fn(*mut c_void) -> u32,
            activate_completed: unsafe extern "system" fn(*mut c_void, *mut c_void) -> HRESULT,
        }

        #[repr(C)]
        struct CompletionHandler {
            vtbl: *const CompletionHandlerVtbl,
            ref_count: AtomicU32,
            event: HANDLE,
            activate_hr: AtomicI32,
            audio_client: AtomicPtr<c_void>,
        }

        static COMPLETION_HANDLER_VTBL: CompletionHandlerVtbl = CompletionHandlerVtbl {
            query_interface: handler_qi,
            add_ref: handler_add_ref,
            release: handler_release,
            activate_completed: handler_activate_completed,
        };

        unsafe extern "system" fn handler_qi(
            this: *mut c_void,
            riid: *const GUID,
            ppv: *mut *mut c_void,
        ) -> HRESULT {
            if ppv.is_null() || riid.is_null() {
                return E_NOINTERFACE;
            }
            let id = *riid;
            if id == IID_IUNKNOWN
                || id == IID_IACTIVATE_AUDIO_INTERFACE_COMPLETION_HANDLER
                || id == IID_IAGILE_OBJECT
            {
                handler_add_ref(this);
                *ppv = this;
                S_OK
            } else {
                *ppv = ptr::null_mut();
                E_NOINTERFACE
            }
        }

        unsafe extern "system" fn handler_add_ref(this: *mut c_void) -> u32 {
            let obj = &*(this as *const CompletionHandler);
            obj.ref_count.fetch_add(1, Ordering::Relaxed) + 1
        }

        unsafe extern "system" fn handler_release(this: *mut c_void) -> u32 {
            let obj = &*(this as *const CompletionHandler);
            let prev = obj.ref_count.fetch_sub(1, Ordering::AcqRel);
            if prev == 1 {
                let _ = Box::from_raw(this as *mut CompletionHandler);
                0
            } else {
                prev - 1
            }
        }

        unsafe extern "system" fn handler_activate_completed(
            this: *mut c_void,
            operation: *mut c_void,
        ) -> HRESULT {
            let obj = &*(this as *const CompletionHandler);
            if !operation.is_null() {
                let op_vtbl = *(operation as *const *const IActivateAudioInterfaceAsyncOperationVtbl);
                let mut hr: HRESULT = -1;
                let mut activated: *mut c_void = ptr::null_mut();
                let res = ((*op_vtbl).get_activate_result)(operation, &mut hr, &mut activated);
                if res >= 0 && hr >= 0 && !activated.is_null() {
                    obj.activate_hr.store(hr, Ordering::Release);
                    obj.audio_client.store(activated, Ordering::Release);
                } else {
                    obj.activate_hr
                        .store(if res < 0 { res } else { hr }, Ordering::Release);
                }
            }
            SetEvent(obj.event);
            S_OK
        }

        type ActivateAudioInterfaceAsyncFn = unsafe extern "system" fn(
            *const u16,
            *const GUID,
            *mut PropVariantBlob,
            *mut c_void,
            *mut *mut c_void,
        ) -> HRESULT;

        #[link(name = "ole32")]
        extern "system" {
            fn CoInitializeEx(pv_reserved: *mut c_void, dw_co_init: u32) -> HRESULT;
            fn CoUninitialize();
        }

        #[repr(C)]
        struct PROCESSENTRY32W {
            dw_size: u32,
            cnt_usage: u32,
            th32_process_id: u32,
            th32_default_heap_id: usize,
            th32_module_id: u32,
            cnt_threads: u32,
            th32_parent_process_id: u32,
            pc_pri_class_base: i32,
            dw_flags: u32,
            sz_exe_file: [u16; 260],
        }

        #[link(name = "kernel32")]
        extern "system" {
            fn GetCurrentProcessId() -> u32;
            fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> HANDLE;
            fn Process32FirstW(h_snapshot: HANDLE, lppe: *mut PROCESSENTRY32W) -> BOOL;
            fn Process32NextW(h_snapshot: HANDLE, lppe: *mut PROCESSENTRY32W) -> BOOL;
            fn CreateEventW(
                lp_event_attributes: *mut c_void,
                b_manual_reset: BOOL,
                b_initial_state: BOOL,
                lp_name: *const u16,
            ) -> HANDLE;
            fn SetEvent(h_event: HANDLE) -> BOOL;
            fn WaitForSingleObject(h_handle: HANDLE, dw_milliseconds: u32) -> u32;
            fn CloseHandle(h_object: HANDLE) -> BOOL;
            fn LoadLibraryW(lp_lib_file_name: *const u16) -> HMODULE;
            fn GetProcAddress(h_module: HMODULE, lp_proc_name: *const u8) -> *const c_void;
        }

        pub fn find_own_webview2_pid() -> Option<u32> {
            unsafe {
                let current_pid = GetCurrentProcessId();
                let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
                if snapshot.is_null() || snapshot == INVALID_HANDLE_VALUE {
                    return None;
                }

                let mut entry = PROCESSENTRY32W {
                    dw_size: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                    cnt_usage: 0,
                    th32_process_id: 0,
                    th32_default_heap_id: 0,
                    th32_module_id: 0,
                    cnt_threads: 0,
                    th32_parent_process_id: 0,
                    pc_pri_class_base: 0,
                    dw_flags: 0,
                    sz_exe_file: [0u16; 260],
                };

                let mut found: Option<u32> = None;
                if Process32FirstW(snapshot, &mut entry) != 0 {
                    loop {
                        if entry.th32_parent_process_id == current_pid {
                            let nul_pos = entry
                                .sz_exe_file
                                .iter()
                                .position(|&c| c == 0)
                                .unwrap_or(entry.sz_exe_file.len());
                            let exe_name = String::from_utf16_lossy(&entry.sz_exe_file[..nul_pos]);
                            if exe_name.eq_ignore_ascii_case("msedgewebview2.exe") {
                                found = Some(entry.th32_process_id);
                                break;
                            }
                        }
                        if Process32NextW(snapshot, &mut entry) == 0 {
                            break;
                        }
                    }
                }

                CloseHandle(snapshot);
                found
            }
        }

        unsafe fn com_release(ptr: *mut c_void) {
            if !ptr.is_null() {
                let vtbl = *(ptr as *const *const IUnknownVtbl);
                ((*vtbl).release)(ptr);
            }
        }

        pub fn is_unsupported_os_error(err: &str) -> bool {
            err.contains("Mmdevapi.dll unavailable")
                || err.contains("ActivateAudioInterfaceAsync unavailable")
                || err.contains("0x80004001") // E_NOTIMPL
                || err.contains("0x80070032") // ERROR_NOT_SUPPORTED
        }

        unsafe fn load_activate_fn() -> Result<ActivateAudioInterfaceAsyncFn, String> {
            let mmdevapi_name: Vec<u16> = "Mmdevapi.dll\0".encode_utf16().collect();
            let module = LoadLibraryW(mmdevapi_name.as_ptr());
            if module.is_null() {
                return Err("Mmdevapi.dll unavailable".to_string());
            }
            let proc_ptr = GetProcAddress(module, b"ActivateAudioInterfaceAsync\0".as_ptr());
            if proc_ptr.is_null() {
                return Err("ActivateAudioInterfaceAsync unavailable".to_string());
            }
            Ok(std::mem::transmute(proc_ptr))
        }

        pub fn try_run_excluded_loopback(
            app: &tauri::AppHandle,
            running: &Arc<AtomicBool>,
            target_window_pid: Option<u32>,
        ) -> Result<(), String> {
            unsafe {
                let activate_fn = load_activate_fn()?;

                let co_hr = CoInitializeEx(ptr::null_mut(), COINIT_MULTITHREADED);
                let should_uninit = co_hr == S_OK || co_hr == S_FALSE;
                if co_hr < 0 && co_hr != RPC_E_CHANGED_MODE {
                    return Err(format!("CoInitializeEx failed: 0x{:08x}", co_hr as u32));
                }

                let current_pid = GetCurrentProcessId();
                let own_webview_pid = find_own_webview2_pid();
                let (target_pid, mode) = match target_window_pid {
                    Some(pid) if pid != 0 && pid != current_pid && Some(pid) != own_webview_pid => {
                        (pid, PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE)
                    }
                    _ => (
                        own_webview_pid.unwrap_or(current_pid),
                        PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
                    ),
                };

                let result = run_com_loopback(activate_fn, target_pid, mode, app, running);

                if should_uninit {
                    CoUninitialize();
                }

                result
            }
        }

        #[cfg(test)]
        pub fn probe_process_loopback_initialize() -> Result<(), String> {
            unsafe {
                let activate_fn = load_activate_fn()?;

                let co_hr = CoInitializeEx(ptr::null_mut(), COINIT_MULTITHREADED);
                let should_uninit = co_hr == S_OK || co_hr == S_FALSE;
                if co_hr < 0 && co_hr != RPC_E_CHANGED_MODE {
                    return Err(format!("CoInitializeEx failed: 0x{:08x}", co_hr as u32));
                }

                let result = (|| {
                    let audio_client = activate_process_loopback_client(
                        activate_fn,
                        GetCurrentProcessId(),
                        PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
                    )?;
                    let init_res = initialize_audio_client(audio_client).map(|_| ());
                    com_release(audio_client);
                    init_res
                })();

                if should_uninit {
                    CoUninitialize();
                }

                result
            }
        }

        unsafe fn activate_process_loopback_client(
            activate_fn: ActivateAudioInterfaceAsyncFn,
            target_pid: u32,
            mode: u32,
        ) -> Result<*mut c_void, String> {
            let activate_event = CreateEventW(ptr::null_mut(), 0, 0, ptr::null());
            if activate_event.is_null() {
                return Err("CreateEventW (activate) failed".to_string());
            }

            let handler = Box::into_raw(Box::new(CompletionHandler {
                vtbl: &COMPLETION_HANDLER_VTBL,
                ref_count: AtomicU32::new(1),
                event: activate_event,
                activate_hr: AtomicI32::new(-1),
                audio_client: AtomicPtr::new(ptr::null_mut()),
            }));

            let mut params = AudioClientActivationParams {
                activation_type: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
                process_loopback_params: AudioClientProcessLoopbackParams {
                    target_process_id: target_pid,
                    process_loopback_mode: mode,
                },
            };

            let mut prop = PropVariantBlob {
                vt: VT_BLOB,
                w_reserved1: 0,
                w_reserved2: 0,
                w_reserved3: 0,
                cb_size: std::mem::size_of::<AudioClientActivationParams>() as u32,
                _pad: 0,
                p_blob_data: (&mut params as *mut AudioClientActivationParams) as *mut u8,
            };

            let device_id: Vec<u16> = "VAD\\Process_Loopback\0".encode_utf16().collect();
            let mut op_ptr: *mut c_void = ptr::null_mut();

            let hr = activate_fn(
                device_id.as_ptr(),
                &IID_IAUDIO_CLIENT,
                &mut prop,
                handler as *mut c_void,
                &mut op_ptr,
            );
            if hr < 0 {
                com_release(handler as *mut c_void);
                CloseHandle(activate_event);
                return Err(format!(
                    "ActivateAudioInterfaceAsync failed: 0x{:08x}",
                    hr as u32
                ));
            }

            let wait_res = WaitForSingleObject(activate_event, 3000);
            com_release(op_ptr);

            let (activate_hr, audio_client) = if wait_res == WAIT_OBJECT_0 {
                let obj = &*handler;
                (
                    obj.activate_hr.load(Ordering::Acquire),
                    obj.audio_client.swap(ptr::null_mut(), Ordering::AcqRel),
                )
            } else {
                (-1, ptr::null_mut())
            };

            com_release(handler as *mut c_void);
            CloseHandle(activate_event);

            if activate_hr < 0 || audio_client.is_null() {
                com_release(audio_client);
                return Err(format!(
                    "Process loopback activation failed: 0x{:08x}",
                    activate_hr as u32
                ));
            }

            Ok(audio_client)
        }

        unsafe fn initialize_audio_client(
            audio_client: *mut c_void,
        ) -> Result<(u32, u16, CaptureSampleFormat), String> {
            let client_vtbl = *(audio_client as *const *const IAudioClientVtbl);
            let stream_flags = AUDCLNT_STREAMFLAGS_LOOPBACK
                | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
                | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
            let buffer_duration_hns: i64 = 200_000; // 20 ms
            let sample_rate = 48_000u32;
            let channels = 2u16;

            let float_bits = 32u16;
            let float_block_align = channels * (float_bits / 8);
            let wfx_float = WAVEFORMATEX {
                w_format_tag: WAVE_FORMAT_IEEE_FLOAT,
                n_channels: channels,
                n_samples_per_sec: sample_rate,
                n_avg_bytes_per_sec: sample_rate * float_block_align as u32,
                n_block_align: float_block_align,
                w_bits_per_sample: float_bits,
                cb_size: 0,
            };

            let hr_float = ((*client_vtbl).initialize)(
                audio_client,
                AUDCLNT_SHAREMODE_SHARED,
                stream_flags,
                buffer_duration_hns,
                0,
                &wfx_float,
                ptr::null(),
            );
            if hr_float >= 0 {
                return Ok((sample_rate, channels, CaptureSampleFormat::Float32));
            }

            let pcm_bits = 16u16;
            let pcm_block_align = channels * (pcm_bits / 8);
            let wfx_pcm = WAVEFORMATEX {
                w_format_tag: WAVE_FORMAT_PCM,
                n_channels: channels,
                n_samples_per_sec: sample_rate,
                n_avg_bytes_per_sec: sample_rate * pcm_block_align as u32,
                n_block_align: pcm_block_align,
                w_bits_per_sample: pcm_bits,
                cb_size: 0,
            };

            let hr_pcm = ((*client_vtbl).initialize)(
                audio_client,
                AUDCLNT_SHAREMODE_SHARED,
                stream_flags,
                buffer_duration_hns,
                0,
                &wfx_pcm,
                ptr::null(),
            );
            if hr_pcm >= 0 {
                return Ok((sample_rate, channels, CaptureSampleFormat::Pcm16));
            }

            Err(format!(
                "IAudioClient::Initialize failed: float=0x{:08x}, pcm16=0x{:08x}",
                hr_float as u32, hr_pcm as u32
            ))
        }

        unsafe fn run_com_loopback(
            activate_fn: ActivateAudioInterfaceAsyncFn,
            target_pid: u32,
            mode: u32,
            app: &tauri::AppHandle,
            running: &Arc<AtomicBool>,
        ) -> Result<(), String> {
            let audio_client = activate_process_loopback_client(activate_fn, target_pid, mode)?;
            let capture_res = run_audio_client_capture(audio_client, app, running);
            com_release(audio_client);
            capture_res
        }

        unsafe fn run_audio_client_capture(
            audio_client: *mut c_void,
            app: &tauri::AppHandle,
            running: &Arc<AtomicBool>,
        ) -> Result<(), String> {
            let client_vtbl = *(audio_client as *const *const IAudioClientVtbl);
            let (sample_rate, channels, sample_format) = initialize_audio_client(audio_client)?;

            let sample_ready = CreateEventW(ptr::null_mut(), 0, 0, ptr::null());
            if sample_ready.is_null() {
                return Err("CreateEventW (sample_ready) failed".to_string());
            }

            let hr = ((*client_vtbl).set_event_handle)(audio_client, sample_ready);
            if hr < 0 {
                CloseHandle(sample_ready);
                return Err(format!(
                    "IAudioClient::SetEventHandle failed: 0x{:08x}",
                    hr as u32
                ));
            }

            let mut capture_client: *mut c_void = ptr::null_mut();
            let hr = ((*client_vtbl).get_service)(
                audio_client,
                &IID_IAUDIO_CAPTURE_CLIENT,
                &mut capture_client,
            );
            if hr < 0 || capture_client.is_null() {
                CloseHandle(sample_ready);
                return Err(format!(
                    "IAudioClient::GetService(IAudioCaptureClient) failed: 0x{:08x}",
                    hr as u32
                ));
            }

            let hr = ((*client_vtbl).start)(audio_client);
            if hr < 0 {
                com_release(capture_client);
                CloseHandle(sample_ready);
                return Err(format!("IAudioClient::Start failed: 0x{:08x}", hr as u32));
            }

            let capture_vtbl = *(capture_client as *const *const IAudioCaptureClientVtbl);
            let mut resampler = AudioResampler::new(sample_rate, TARGET_AUDIO_SAMPLE_RATE);
            let mut pcm16_scratch: Vec<f32> = Vec::new();

            while running.load(Ordering::Relaxed) {
                WaitForSingleObject(sample_ready, 50);

                loop {
                    if !running.load(Ordering::Relaxed) {
                        break;
                    }
                    let mut packet_frames: u32 = 0;
                    let hr = ((*capture_vtbl).get_next_packet_size)(
                        capture_client,
                        &mut packet_frames,
                    );
                    if hr < 0 || packet_frames == 0 {
                        break;
                    }

                    let mut data_ptr: *mut u8 = ptr::null_mut();
                    let mut num_frames: u32 = 0;
                    let mut flags: u32 = 0;
                    let mut dev_pos: u64 = 0;
                    let mut qpc_pos: u64 = 0;

                    let hr = ((*capture_vtbl).get_buffer)(
                        capture_client,
                        &mut data_ptr,
                        &mut num_frames,
                        &mut flags,
                        &mut dev_pos,
                        &mut qpc_pos,
                    );
                    if hr < 0 {
                        break;
                    }

                    if num_frames > 0
                        && (flags & AUDCLNT_BUFFERFLAGS_SILENT) == 0
                        && !data_ptr.is_null()
                    {
                        let sample_count = (num_frames as usize) * (channels as usize);
                        match sample_format {
                            CaptureSampleFormat::Float32 => {
                                let samples = std::slice::from_raw_parts(
                                    data_ptr as *const f32,
                                    sample_count,
                                );
                                resampler.push_interleaved_f32(samples, channels as usize, app);
                            }
                            CaptureSampleFormat::Pcm16 => {
                                let samples_i16 = std::slice::from_raw_parts(
                                    data_ptr as *const i16,
                                    sample_count,
                                );
                                pcm16_scratch.clear();
                                pcm16_scratch.extend(
                                    samples_i16.iter().map(|&s| s as f32 / 32768.0),
                                );
                                resampler.push_interleaved_f32(
                                    &pcm16_scratch,
                                    channels as usize,
                                    app,
                                );
                            }
                        }
                    }

                    let _ = ((*capture_vtbl).release_buffer)(capture_client, num_frames);
                }
            }

            let _ = ((*client_vtbl).stop)(audio_client);
            com_release(capture_client);
            CloseHandle(sample_ready);
            Ok(())
        }
    }

    fn run_wasapi_loopback(
        app: tauri::AppHandle,
        running: Arc<AtomicBool>,
        target_window_pid: Option<u32>,
    ) {
        // Use Windows 10 20348+ / Windows 11 Process Loopback (include target window PID
        // or exclude VelvetSync's own process tree) so voice chat audio never echoes.
        match process_loopback::try_run_excluded_loopback(&app, &running, target_window_pid) {
            Ok(()) => return,
            Err(err) => {
                if !running.load(Ordering::Relaxed) {
                    return;
                }
                let _ = app.emit(
                    "native-screen-error",
                    format!("WASAPI анти-эхо захват звука не запустился: {err}"),
                );
                // Only fall back to full cpal loopback if the OS predates Win10 20348
                if process_loopback::is_unsupported_os_error(&err) {
                    run_cpal_wasapi_loopback(app, running);
                }
            }
        }
    }

    fn run_cpal_wasapi_loopback(app: tauri::AppHandle, running: Arc<AtomicBool>) {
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
        let clamped_quality = quality.clamp(50, 92);
        let clamped_width = max_width.clamp(320, 2560);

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

        let target_window_pid = match target {
            Target::Window(hwnd) => {
                let mut pid: u32 = 0;
                unsafe {
                    GetWindowThreadProcessId(hwnd as HWND, &mut pid);
                }
                if pid != 0 {
                    Some(pid)
                } else {
                    None
                }
            }
            Target::Monitor(_) => None,
        };

        let running = Arc::new(AtomicBool::new(true));
        replace_active_capture(Some(Arc::clone(&running)));

        // Video capture thread (cached GDI surface + drift-free Instant pacing + buffer reuse)
        let video_running = Arc::clone(&running);
        let video_app = app.clone();
        std::thread::spawn(move || {
            let frame_interval = Duration::from_nanos(1_000_000_000 / clamped_fps as u64);
            let monitors = enumerate_monitors();

            let mut surface = match GdiCaptureSurface::new() {
                Some(s) => s,
                None => return,
            };
            let mut bgra_buf: Vec<u8> = Vec::new();
            let mut rgb_buf: Vec<u8> = Vec::new();
            let mut jpeg_buf: Vec<u8> = Vec::with_capacity(512 * 1024);
            let mut next_frame_at = Instant::now();

            while video_running.load(Ordering::Relaxed) {
                let captured_dims = match target {
                    Target::Monitor(idx) => {
                        let mon = monitors.get(idx).or_else(|| monitors.first()).copied();
                        mon.and_then(|m| {
                            let w = (m.rect.right - m.rect.left).max(0) as u32;
                            let h = (m.rect.bottom - m.rect.top).max(0) as u32;
                            if surface.capture_region_into(
                                m.rect.left,
                                m.rect.top,
                                w as i32,
                                h as i32,
                                &mut bgra_buf,
                            ) {
                                Some((w, h))
                            } else {
                                None
                            }
                        })
                    }
                    Target::Window(hwnd) => surface.capture_window_into(hwnd, &mut bgra_buf),
                };

                if let Some((src_w, src_h)) = captured_dims {
                    if let Ok((data_b64, width, height)) = encode_bgra_jpeg_b64_into(
                        &bgra_buf,
                        src_w,
                        src_h,
                        clamped_width,
                        clamped_quality,
                        &mut rgb_buf,
                        &mut jpeg_buf,
                    ) {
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

                next_frame_at += frame_interval;
                let now = Instant::now();
                if next_frame_at > now {
                    std::thread::sleep(next_frame_at - now);
                } else {
                    if now.duration_since(next_frame_at) > frame_interval * 2 {
                        next_frame_at = now;
                    }
                    // Yield briefly when falling behind so capture never starves CPU or mouse input
                    std::thread::sleep(Duration::from_millis(2));
                }
            }
        });

        // System audio loopback thread
        if include_audio {
            let audio_running = Arc::clone(&running);
            let audio_app = app;
            std::thread::spawn(move || {
                run_wasapi_loopback(audio_app, audio_running, target_window_pid);
            });
        }

        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn test_wasapi_process_loopback_initializes_on_windows() {
            let res = process_loopback::probe_process_loopback_initialize();
            assert!(
                res.is_ok(),
                "WASAPI Process Loopback activation + IAudioClient::Initialize must succeed (S_OK): {res:?}"
            );
        }

        #[test]
        fn test_downscale_bgra_to_rgb_direct_copy_and_bilinear() {
            // 2x2 BGRA image:
            // (0,0)=R200,G100,B0   (1,0)=R0,G100,B200
            // (0,1)=R0,G200,B100   (1,1)=R200,G0,B100
            let bgra: Vec<u8> = vec![
                0, 100, 200, 255,   200, 100, 0, 255,
                100, 200, 0, 255,   100, 0, 200, 255,
            ];
            let mut rgb = Vec::new();

            // 1:1 fast path (src_w <= max_width)
            let (w1, h1) = downscale_bgra_to_rgb_into(&bgra, 2, 2, 2, &mut rgb);
            assert_eq!((w1, h1), (2, 2));
            assert_eq!(rgb, vec![200, 100, 0, 0, 100, 200, 0, 200, 100, 200, 0, 100]);

            // 2x2 -> 1x1 integer bilinear average: R=100, G=100, B=100
            let (w2, h2) = downscale_bgra_to_rgb_into(&bgra, 2, 2, 1, &mut rgb);
            assert_eq!((w2, h2), (1, 1));
            assert_eq!(rgb, vec![100, 100, 100]);
        }

        #[test]
        fn test_crop_window_from_monitors_into_fast_ram_crop() {
            // 4x2 monitor at (0, 0) with distinct BGRA pixels per (x, y)
            let mut mon_bgra = Vec::new();
            for y in 0..2u8 {
                for x in 0..4u8 {
                    mon_bgra.extend_from_slice(&[x * 10, y * 50, 200, 255]);
                }
            }
            let monitors = vec![CapturedMonitor {
                rect: RECT {
                    left: 0,
                    top: 0,
                    right: 4,
                    bottom: 2,
                },
                width: 4,
                height: 2,
                bgra: mon_bgra,
            }];

            let mut out = Vec::new();
            // Window at (1, 0)..(3, 2) -> 2x2 crop
            let res = crop_window_from_monitors_into(
                RECT {
                    left: 1,
                    top: 0,
                    right: 3,
                    bottom: 2,
                },
                &monitors,
                &mut out,
            );
            assert_eq!(res, Some((2, 2)));
            assert_eq!(
                out,
                vec![
                    10, 0, 200, 255, 20, 0, 200, 255,
                    10, 50, 200, 255, 20, 50, 200, 255,
                ]
            );

            // Window completely outside monitors -> None
            let outside = crop_window_from_monitors_into(
                RECT {
                    left: 100,
                    top: 100,
                    right: 300,
                    bottom: 300,
                },
                &monitors,
                &mut out,
            );
            assert_eq!(outside, None);
        }

        #[test]
        fn test_gdi_capture_surface_caches_bitmap_and_audio_cd_constants() {
            assert_eq!(TARGET_AUDIO_SAMPLE_RATE, 44_100);
            assert_eq!(TARGET_AUDIO_CHUNK_SAMPLES, 1764);

            let mut surface = GdiCaptureSurface::new().expect("GdiCaptureSurface::new must succeed");
            assert!(surface.ensure_size(64, 64));
            let first_hbm = surface.hbm;
            assert!(!first_hbm.is_null());
            // Same size must reuse the exact same HBITMAP without reallocating
            assert!(surface.ensure_size(64, 64));
            assert_eq!(surface.hbm, first_hbm);
            // Different size recreates HBITMAP
            assert!(surface.ensure_size(128, 64));
            assert!(!surface.hbm.is_null());
            assert_eq!((surface.width, surface.height), (128, 64));
        }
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
