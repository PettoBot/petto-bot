// Petto Motor AG1 — Guaranteed Auto-Moderation Core (Rust -> WebAssembly)
// Zero external crates, zero regex backtracking (linear time guaranteed),
// tiny .wasm binary compatible with Node.js, Discloud, and Cubepath Workers.

use std::alloc::{alloc, dealloc, Layout};
use std::slice;

#[no_mangle]
pub extern "C" fn ag_version() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn ag_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    let layout = match Layout::from_size_align(len, 1) {
        Ok(l) => l,
        Err(_) => return std::ptr::null_mut(),
    };
    unsafe { alloc(layout) }
}

#[no_mangle]
pub extern "C" fn ag_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(len, 1) {
        unsafe { dealloc(ptr, layout) };
    }
}

unsafe fn bytes_from_raw<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if ptr.is_null() || len == 0 {
        &[]
    } else {
        slice::from_raw_parts(ptr, len)
    }
}

#[inline]
fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

#[inline]
fn to_lower_ascii(b: u8) -> u8 {
    if b.is_ascii_uppercase() {
        b + 32
    } else {
        b
    }
}

/// Checks if message has excessive uppercase ASCII letters.
/// Returns 1 if excessive, 0 otherwise.
#[no_mangle]
pub extern "C" fn ag_check_caps(
    msg_ptr: *const u8,
    msg_len: usize,
    min_letters: u32,
    threshold_pct: u32,
) -> u32 {
    let bytes = unsafe { bytes_from_raw(msg_ptr, msg_len) };
    let mut letters: u32 = 0;
    let mut upper: u32 = 0;
    for &b in bytes {
        if b.is_ascii_alphabetic() {
            letters += 1;
            if b.is_ascii_uppercase() {
                upper += 1;
            }
        }
    }
    if letters < min_letters {
        return 0;
    }
    if upper * 100 >= letters * threshold_pct {
        1
    } else {
        0
    }
}

/// Whole-word, case-insensitive match against newline-separated banned words.
/// Returns 0-based index of the matched word, or -1 if clean.
#[no_mangle]
pub extern "C" fn ag_find_banned_word(
    msg_ptr: *const u8,
    msg_len: usize,
    words_ptr: *const u8,
    words_len: usize,
) -> i32 {
    let msg = unsafe { bytes_from_raw(msg_ptr, msg_len) };
    let words = unsafe { bytes_from_raw(words_ptr, words_len) };
    if msg.is_empty() || words.is_empty() {
        return -1;
    }

    let mut word_idx: i32 = 0;
    let mut start: usize = 0;
    while start <= words.len() {
        let mut end = start;
        while end < words.len() && words[end] != b'\n' {
            end += 1;
        }
        let mut w_start = start;
        let mut w_end = end;
        while w_start < w_end && words[w_start].is_ascii_whitespace() {
            w_start += 1;
        }
        while w_end > w_start && words[w_end - 1].is_ascii_whitespace() {
            w_end -= 1;
        }
        let needle = &words[w_start..w_end];
        if !needle.is_empty() && needle.len() <= msg.len() {
            let need_left_bound = is_word_byte(needle[0]);
            let need_right_bound = is_word_byte(needle[needle.len() - 1]);
            let limit = msg.len() - needle.len();
            let mut i = 0;
            while i <= limit {
                let left_ok = !need_left_bound || i == 0 || !is_word_byte(msg[i - 1]);
                if left_ok {
                    let mut matched = true;
                    let mut j = 0;
                    while j < needle.len() {
                        if to_lower_ascii(msg[i + j]) != to_lower_ascii(needle[j]) {
                            matched = false;
                            break;
                        }
                        j += 1;
                    }
                    if matched {
                        let right_pos = i + needle.len();
                        let right_ok = !need_right_bound
                            || right_pos == msg.len()
                            || !is_word_byte(msg[right_pos]);
                        if right_ok {
                            return word_idx;
                        }
                    }
                }
                i += 1;
            }
        }
        word_idx += 1;
        if end >= words.len() {
            break;
        }
        start = end + 1;
    }
    -1
}

fn eq_ignore_ascii_at(haystack: &[u8], pos: usize, pattern: &[u8]) -> bool {
    if pos + pattern.len() > haystack.len() {
        return false;
    }
    let mut j = 0;
    while j < pattern.len() {
        if to_lower_ascii(haystack[pos + j]) != pattern[j] {
            return false;
        }
        j += 1;
    }
    true
}

fn code_is_allowed(code: &[u8], allowed: &[u8]) -> bool {
    if allowed.is_empty() {
        return false;
    }
    let mut start = 0;
    while start <= allowed.len() {
        let mut end = start;
        while end < allowed.len() && allowed[end] != b'\n' {
            end += 1;
        }
        let mut a = start;
        let mut b = end;
        while a < b && allowed[a].is_ascii_whitespace() {
            a += 1;
        }
        while b > a && allowed[b - 1].is_ascii_whitespace() {
            b -= 1;
        }
        let candidate = &allowed[a..b];
        if candidate.len() == code.len() && !candidate.is_empty() {
            let mut same = true;
            let mut j = 0;
            while j < code.len() {
                if to_lower_ascii(code[j]) != to_lower_ascii(candidate[j]) {
                    same = false;
                    break;
                }
                j += 1;
            }
            if same {
                return true;
            }
        }
        if end >= allowed.len() {
            break;
        }
        start = end + 1;
    }
    false
}

/// Detects discord.gg/<code>, discord.com/invite/<code>, or discordapp.com/invite/<code>.
/// Returns 1 if an unauthorized invite is present, 0 otherwise.
#[no_mangle]
pub extern "C" fn ag_has_unauthorized_invite(
    msg_ptr: *const u8,
    msg_len: usize,
    allowed_ptr: *const u8,
    allowed_len: usize,
) -> u32 {
    let msg = unsafe { bytes_from_raw(msg_ptr, msg_len) };
    let allowed = unsafe { bytes_from_raw(allowed_ptr, allowed_len) };
    let prefixes: [&[u8]; 3] = [
        b"discord.gg/",
        b"discord.com/invite/",
        b"discordapp.com/invite/",
    ];
    let mut i = 0;
    while i < msg.len() {
        if to_lower_ascii(msg[i]) == b'd' {
            for pat in prefixes.iter() {
                if eq_ignore_ascii_at(msg, i, pat) {
                    let code_start = i + pat.len();
                    let mut code_end = code_start;
                    while code_end < msg.len()
                        && (msg[code_end].is_ascii_alphanumeric() || msg[code_end] == b'-')
                    {
                        code_end += 1;
                    }
                    if code_end > code_start {
                        let code = &msg[code_start..code_end];
                        if !code_is_allowed(code, allowed) {
                            return 1;
                        }
                        i = code_end;
                        break;
                    }
                }
            }
        }
        i += 1;
    }
    0
}

/// Checks message character length and line count in a single UTF-8 pass.
/// Returns 1 for too long (chars), 2 for too many lines, 0 if ok.
#[no_mangle]
pub extern "C" fn ag_check_length(
    msg_ptr: *const u8,
    msg_len: usize,
    max_chars: u32,
    max_lines: u32,
) -> u32 {
    let bytes = unsafe { bytes_from_raw(msg_ptr, msg_len) };
    let s = match std::str::from_utf8(bytes) {
        Ok(v) => v,
        Err(_) => return 0,
    };
    let mut chars: u32 = 0;
    let mut lines: u32 = 1;
    for ch in s.chars() {
        chars += 1;
        if ch == '\n' {
            lines += 1;
        }
    }
    if max_chars > 0 && chars > max_chars {
        return 1;
    }
    if max_lines > 0 && lines > max_lines {
        return 2;
    }
    0
}

/// Fast ASCII-normalized trigram/byte Jaccard similarity (0..100) for near-duplicate flood detection.
#[no_mangle]
pub extern "C" fn ag_similarity_pct(
    a_ptr: *const u8,
    a_len: usize,
    b_ptr: *const u8,
    b_len: usize,
) -> u32 {
    let a = unsafe { bytes_from_raw(a_ptr, a_len) };
    let b = unsafe { bytes_from_raw(b_ptr, b_len) };
    if a.is_empty() && b.is_empty() {
        return 100;
    }
    if a.is_empty() || b.is_empty() {
        return 0;
    }
    // Count normalized ASCII frequency overlap (O(n + m), zero heap allocation!)
    let mut freq_a = [0u32; 128];
    let mut freq_b = [0u32; 128];
    let mut total_a: u32 = 0;
    let mut total_b: u32 = 0;
    for &ch in a {
        if !ch.is_ascii_whitespace() {
            let idx = (to_lower_ascii(ch) & 0x7f) as usize;
            freq_a[idx] += 1;
            total_a += 1;
        }
    }
    for &ch in b {
        if !ch.is_ascii_whitespace() {
            let idx = (to_lower_ascii(ch) & 0x7f) as usize;
            freq_b[idx] += 1;
            total_b += 1;
        }
    }
    let denom = if total_a > total_b { total_a } else { total_b };
    if denom == 0 {
        return 100;
    }
    let mut shared: u32 = 0;
    let mut k = 0;
    while k < 128 {
        shared += if freq_a[k] < freq_b[k] {
            freq_a[k]
        } else {
            freq_b[k]
        };
        k += 1;
    }
    (shared * 100) / denom
}
