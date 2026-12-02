//! Petto Motor Geometry Petto 1 (GP1) — Rust → WebAssembly engine for Geometry Dash.
//!
//! Zero external crates; compiles to a tiny standalone `.wasm` binary for Discloud,
//! Cubepath Workers, and local Node.js.
//!
//! Hot-path capabilities in GP1:
//! - In-place RGBA pixel multiply tinting (`gp_multiply_tint`) for UHD GD icon atlases
//! - Tight alpha bounding-box scanner (`gp_crop_bounds`) for sprite trimming
//! - GD global rank trophy tier resolver (`gp_rank_tier`)
//! - GD glow color fallback resolver (`gp_glow_color`)
//! - Hardest List priority comparator (`gp_hardest_compare`)

use std::alloc::{alloc, dealloc, Layout};
use std::slice;

static mut BOUNDS_OUT: [u32; 4] = [0; 4];

#[no_mangle]
pub extern "C" fn gp_version() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn gp_alloc(size: usize) -> *mut u8 {
    if size == 0 {
        return std::ptr::null_mut();
    }
    let layout = match Layout::from_size_align(size, 4) {
        Ok(l) => l,
        Err(_) => return std::ptr::null_mut(),
    };
    unsafe { alloc(layout) }
}

#[no_mangle]
pub extern "C" fn gp_dealloc(ptr: *mut u8, size: usize) {
    if ptr.is_null() || size == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(size, 4) {
        unsafe { dealloc(ptr, layout) }
    }
}

#[no_mangle]
pub extern "C" fn gp_bounds_ptr() -> *const u32 {
    std::ptr::addr_of!(BOUNDS_OUT) as *const u32
}

// ---------------------------------------------------------------------------
// 1. UHD Sprite Multiply Tint (PIXI-equivalent pixel shader in Rust WASM)
// ---------------------------------------------------------------------------

/// Multiplies every visible pixel (alpha >= 10) in an RGBA buffer by `(r, g, b) / 255` in-place.
#[no_mangle]
pub extern "C" fn gp_multiply_tint(ptr: *mut u8, byte_len: usize, r: u32, g: u32, b: u32) {
    if ptr.is_null() || byte_len < 4 {
        return;
    }
    let data = unsafe { slice::from_raw_parts_mut(ptr, byte_len) };
    let rr = r.min(255);
    let gg = g.min(255);
    let bb = b.min(255);

    let mut i = 0;
    let end = byte_len - (byte_len % 4);
    while i < end {
        if data[i + 3] >= 10 {
            data[i] = ((data[i] as u32 * rr + 127) / 255) as u8;
            data[i + 1] = ((data[i + 1] as u32 * gg + 127) / 255) as u8;
            data[i + 2] = ((data[i + 2] as u32 * bb + 127) / 255) as u8;
        }
        i += 4;
    }
}

// ---------------------------------------------------------------------------
// 2. Tight Alpha Bounding-Box Scanner for Sprite Cropping
// ---------------------------------------------------------------------------

/// Scans an RGBA canvas of `width × height` for pixels with alpha > `alpha_thresh`,
/// expands by `padding`, writes `[x0, y0, cw, ch]` into `BOUNDS_OUT`, and returns `1`
/// if non-empty (or `0` if completely transparent).
#[no_mangle]
pub extern "C" fn gp_crop_bounds(
    ptr: *const u8,
    width: u32,
    height: u32,
    alpha_thresh: u32,
    padding: u32,
) -> u32 {
    let total = (width as usize).saturating_mul(height as usize).saturating_mul(4);
    if ptr.is_null() || width == 0 || height == 0 || total == 0 {
        return 0;
    }
    let data = unsafe { slice::from_raw_parts(ptr, total) };
    let thresh = alpha_thresh.min(255) as u8;

    let mut x0 = width;
    let mut y0 = height;
    let mut x1 = 0u32;
    let mut y1 = 0u32;
    let mut found = false;

    for y in 0..height {
        let row_off = (y as usize) * (width as usize) * 4;
        for x in 0..width {
            if data[row_off + (x as usize) * 4 + 3] > thresh {
                if x < x0 {
                    x0 = x;
                }
                if x > x1 {
                    x1 = x;
                }
                if y < y0 {
                    y0 = y;
                }
                if y > y1 {
                    y1 = y;
                }
                found = true;
            }
        }
    }

    if !found {
        return 0;
    }

    let rx0 = x0.saturating_sub(padding);
    let ry0 = y0.saturating_sub(padding);
    let rx1 = (x1 + padding).min(width - 1);
    let ry1 = (y1 + padding).min(height - 1);

    unsafe {
        let out = std::ptr::addr_of_mut!(BOUNDS_OUT);
        (*out)[0] = rx0;
        (*out)[1] = ry0;
        (*out)[2] = rx1 - rx0 + 1;
        (*out)[3] = ry1 - ry0 + 1;
    }
    1
}

// ---------------------------------------------------------------------------
// 3. GD Rank Trophy Tier, Glow Color & Hardest List Comparator
// ---------------------------------------------------------------------------

/// Maps a Geometry Dash global rank (`1..`) to its trophy tier index (`0..=10`), or `255` if unranked.
#[no_mangle]
pub extern "C" fn gp_rank_tier(rank: u32) -> u32 {
    if rank == 0 {
        return 255;
    }
    match rank {
        1 => 0,
        2..=10 => 1,
        11..=50 => 2,
        51..=100 => 3,
        101..=200 => 4,
        201..=500 => 5,
        501..=1000 => 6,
        1001..=5000 => 7,
        5001..=10000 => 8,
        10001..=50000 => 9,
        _ => 10,
    }
}

/// Resolves GD glow color: uses `col2` unless it is near-black (`< 8` per channel), else `col1`.
/// Returns `0x00RRGGBB`.
#[no_mangle]
pub extern "C" fn gp_glow_color(r1: u32, g1: u32, b1: u32, r2: u32, g2: u32, b2: u32) -> u32 {
    if r2 < 8 && g2 < 8 && b2 < 8 {
        ((r1 & 0xff) << 16) | ((g1 & 0xff) << 8) | (b1 & 0xff)
    } else {
        ((r2 & 0xff) << 16) | ((g2 & 0xff) << 8) | (b2 & 0xff)
    }
}

/// Compares two Hardest List entries (returns -1 if A ranks higher, +1 if B ranks higher, 0 if equal).
/// `diff`: 5=Extreme, 4=Insane, 3=Hard, 2=Medium, 1=Easy, 0=Other.
/// `aredl_rank`: 0 means unranked.
#[no_mangle]
pub extern "C" fn gp_hardest_compare(
    diff_a: u32,
    aredl_a: u32,
    level_a: u64,
    diff_b: u32,
    aredl_b: u32,
    level_b: u64,
) -> i32 {
    if diff_a != diff_b {
        return if diff_a > diff_b { -1 } else { 1 };
    }
    if diff_a == 5 {
        match (aredl_a > 0, aredl_b > 0) {
            (true, true) => {
                if aredl_a != aredl_b {
                    return if aredl_a < aredl_b { -1 } else { 1 };
                }
            }
            (true, false) => return -1,
            (false, true) => return 1,
            (false, false) => {}
        }
    }
    if level_a < level_b {
        -1
    } else if level_a > level_b {
        1
    } else {
        0
    }
}
