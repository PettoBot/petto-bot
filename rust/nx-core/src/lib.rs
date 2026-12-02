//! Petto Motor Nexus 3 (NX3) — Central general-purpose Rust → WebAssembly engine.
//!
//! Zero external crates; compiles to a tiny standalone `.wasm` binary for Discloud,
//! Cubepath Workers, and local Node.js.
//!
//! Capabilities in Nexus 3:
//! - Counter number formatting (`plain`, `grouped`, `compact`) & `next_goal`
//! - Linear-time single-pass `{key}` template interpolation (counters, custom code, embeds)
//! - Safe recursive-descent math expression evaluator (`+ - * / % ^ ( )`)
//! - Fast deterministic FNV-1a 32-bit hashing for cache keys & diffing
//! - General condition evaluator (string + numeric ops) for triggers & Petto Code

use std::alloc::{alloc, dealloc, Layout};
use std::slice;

static mut OUT_BUF: Vec<u8> = Vec::new();

#[no_mangle]
pub extern "C" fn nx_version() -> u32 {
    3
}

#[no_mangle]
pub extern "C" fn nx_alloc(size: usize) -> *mut u8 {
    if size == 0 {
        return std::ptr::null_mut();
    }
    let layout = match Layout::from_size_align(size, 1) {
        Ok(l) => l,
        Err(_) => return std::ptr::null_mut(),
    };
    unsafe { alloc(layout) }
}

#[no_mangle]
pub extern "C" fn nx_dealloc(ptr: *mut u8, size: usize) {
    if ptr.is_null() || size == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(size, 1) {
        unsafe { dealloc(ptr, layout) }
    }
}

#[no_mangle]
pub extern "C" fn nx_out_ptr() -> *const u8 {
    unsafe {
        let buf = std::ptr::addr_of!(OUT_BUF);
        (*buf).as_ptr()
    }
}

#[no_mangle]
pub extern "C" fn nx_out_len() -> usize {
    unsafe {
        let buf = std::ptr::addr_of!(OUT_BUF);
        (*buf).len()
    }
}

fn write_out(data: &[u8]) -> usize {
    unsafe {
        let buf = std::ptr::addr_of_mut!(OUT_BUF);
        (*buf).clear();
        (*buf).extend_from_slice(data);
        (*buf).len()
    }
}

unsafe fn read_bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if ptr.is_null() || len == 0 {
        &[]
    } else {
        slice::from_raw_parts(ptr, len)
    }
}

// ---------------------------------------------------------------------------
// 1. Counter Number Formatting & Next Goal
// ---------------------------------------------------------------------------

/// Formats an integer count for counter channels:
/// - `format = 0`: plain (`1234`)
/// - `format = 1`: grouped (`1,234` or `1.234`)
/// - `format = 2`: compact (`1.2k`, `12.5k`, `125k`, `2.4M`, `1.1B`)
#[no_mangle]
pub extern "C" fn nx_format_count(value: i64, format: u32, group_sep: u8, dec_sep: u8) -> usize {
    let neg = value < 0;
    let abs: u64 = value.unsigned_abs();
    let mut out = String::with_capacity(24);
    if neg {
        out.push('-');
    }

    if format == 1 {
        let digits = abs.to_string();
        let bytes = digits.as_bytes();
        let len = bytes.len();
        let sep = if group_sep == 0 { b',' } else { group_sep } as char;
        for (i, &b) in bytes.iter().enumerate() {
            if i > 0 && (len - i) % 3 == 0 {
                out.push(sep);
            }
            out.push(b as char);
        }
        return write_out(out.as_bytes());
    }

    if format == 2 && abs >= 1000 {
        let dec = if dec_sep == 0 { b'.' } else { dec_sep } as char;
        let units: [(u64, char); 3] = [(1_000_000_000, 'B'), (1_000_000, 'M'), (1_000, 'k')];
        for (size, unit) in units {
            if abs < size {
                continue;
            }
            let whole = abs / size;
            if whole < 100 {
                // One decimal place, floored (never rounded up past the real count)
                let tenths = ((abs % size) * 10) / size;
                out.push_str(&whole.to_string());
                if tenths > 0 {
                    out.push(dec);
                    out.push((b'0' + tenths as u8) as char);
                }
            } else {
                out.push_str(&whole.to_string());
            }
            out.push(unit);
            return write_out(out.as_bytes());
        }
    }

    out.push_str(&abs.to_string());
    write_out(out.as_bytes())
}

const NICE_STEPS: [i64; 16] = [
    10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000, 25_000, 50_000, 100_000, 250_000,
    500_000, 1_000_000,
];

/// Computes the next round goal for a goal counter channel.
#[no_mangle]
pub extern "C" fn nx_next_goal(count: i64, set_goal: i64) -> i64 {
    let n = if count < 0 { 0 } else { count };
    if set_goal > n {
        return set_goal;
    }
    let quarter = n / 4;
    let mut step = NICE_STEPS[0];
    for &candidate in &NICE_STEPS {
        if candidate <= quarter {
            step = candidate;
        }
    }
    ((n / step) + 1) * step
}

// ---------------------------------------------------------------------------
// 2. Single-Pass Linear `{key}` Template Renderer
// ---------------------------------------------------------------------------

/// Replaces `{key}` tokens in `tpl` using `pairs` encoded as `key\x1fvalue\x1e...`.
/// Unknown `{tokens}` are preserved intact. Linear-time, zero regex backtracking.
#[no_mangle]
pub extern "C" fn nx_render_template(
    tpl_ptr: *const u8,
    tpl_len: usize,
    pairs_ptr: *const u8,
    pairs_len: usize,
) -> usize {
    let tpl = unsafe { read_bytes(tpl_ptr, tpl_len) };
    let pairs_raw = unsafe { read_bytes(pairs_ptr, pairs_len) };

    let mut entries: Vec<(&[u8], &[u8])> = Vec::new();
    for record in pairs_raw.split(|&b| b == 0x1e) {
        if record.is_empty() {
            continue;
        }
        if let Some(sep) = record.iter().position(|&b| b == 0x1f) {
            let key = &record[..sep];
            let val = &record[sep + 1..];
            if !key.is_empty() {
                entries.push((key, val));
            }
        }
    }

    let mut out: Vec<u8> = Vec::with_capacity(tpl.len() + 32);
    let mut i = 0;
    while i < tpl.len() {
        if tpl[i] == b'{' {
            // Find matching '}' within reasonable key length (max 64 bytes, no nested '{')
            let mut end = None;
            let limit = (i + 66).min(tpl.len());
            let mut j = i + 1;
            while j < limit {
                if tpl[j] == b'}' {
                    end = Some(j);
                    break;
                }
                if tpl[j] == b'{' || tpl[j] == b'\n' {
                    break;
                }
                j += 1;
            }
            if let Some(close) = end {
                let key = &tpl[i + 1..close];
                if let Some((_, val)) = entries.iter().find(|(k, _)| k.eq_ignore_ascii_case(key)) {
                    out.extend_from_slice(val);
                    i = close + 1;
                    continue;
                }
            }
        }
        out.push(tpl[i]);
        i += 1;
    }

    write_out(&out)
}

// ---------------------------------------------------------------------------
// 3. Safe Recursive-Descent Math Expression Evaluator
// ---------------------------------------------------------------------------

struct MathParser<'a> {
    bytes: &'a [u8],
    pos: usize,
    depth: usize,
}

impl<'a> MathParser<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self {
            bytes,
            pos: 0,
            depth: 0,
        }
    }

    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_whitespace() {
            self.pos += 1;
        }
    }

    fn peek(&mut self) -> Option<u8> {
        self.skip_ws();
        self.bytes.get(self.pos).copied()
    }

    fn parse_expr(&mut self) -> Option<f64> {
        let mut left = self.parse_term()?;
        while let Some(op) = self.peek() {
            if op == b'+' || op == b'-' {
                self.pos += 1;
                let right = self.parse_term()?;
                left = if op == b'+' { left + right } else { left - right };
            } else {
                break;
            }
        }
        Some(left)
    }

    fn parse_term(&mut self) -> Option<f64> {
        let mut left = self.parse_power()?;
        while let Some(op) = self.peek() {
            if op == b'*' || op == b'/' || op == b'%' {
                self.pos += 1;
                let right = self.parse_power()?;
                if op == b'*' {
                    left *= right;
                } else {
                    if right == 0.0 {
                        return None;
                    }
                    left = if op == b'/' { left / right } else { left % right };
                }
            } else {
                break;
            }
        }
        Some(left)
    }

    fn parse_power(&mut self) -> Option<f64> {
        let base = self.parse_unary()?;
        if let Some(b'^') = self.peek() {
            self.pos += 1;
            let exp = self.parse_power()?;
            if exp.abs() > 1000.0 {
                return None;
            }
            let res = base.powf(exp);
            if !res.is_finite() {
                return None;
            }
            return Some(res);
        }
        Some(base)
    }

    fn parse_unary(&mut self) -> Option<f64> {
        self.depth += 1;
        if self.depth > 64 {
            return None;
        }
        let res = match self.peek()? {
            b'+' => {
                self.pos += 1;
                self.parse_unary()
            }
            b'-' => {
                self.pos += 1;
                self.parse_unary().map(|v| -v)
            }
            b'(' => {
                self.pos += 1;
                let val = self.parse_expr()?;
                if self.peek() != Some(b')') {
                    return None;
                }
                self.pos += 1;
                Some(val)
            }
            _ => self.parse_number(),
        };
        self.depth -= 1;
        res
    }

    fn parse_number(&mut self) -> Option<f64> {
        self.skip_ws();
        let start = self.pos;
        let mut has_digit = false;
        let mut has_dot = false;
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b.is_ascii_digit() {
                has_digit = true;
                self.pos += 1;
            } else if b == b'.' && !has_dot {
                has_dot = true;
                self.pos += 1;
            } else {
                break;
            }
        }
        if !has_digit {
            return None;
        }
        let s = std::str::from_utf8(&self.bytes[start..self.pos]).ok()?;
        let val = s.parse::<f64>().ok()?;
        if val.is_finite() {
            Some(val)
        } else {
            None
        }
    }
}

/// Safely evaluates a math expression (`+ - * / % ^ ( )`). Returns `NaN` on error.
#[no_mangle]
pub extern "C" fn nx_eval_math(expr_ptr: *const u8, expr_len: usize) -> f64 {
    let bytes = unsafe { read_bytes(expr_ptr, expr_len) };
    if bytes.is_empty() || bytes.len() > 2048 {
        return f64::NAN;
    }
    let mut parser = MathParser::new(bytes);
    match parser.parse_expr() {
        Some(v) => {
            parser.skip_ws();
            if parser.pos == bytes.len() && v.is_finite() {
                v
            } else {
                f64::NAN
            }
        }
        None => f64::NAN,
    }
}

// ---------------------------------------------------------------------------
// 4. Deterministic FNV-1a 32-bit Hash
// ---------------------------------------------------------------------------

#[no_mangle]
pub extern "C" fn nx_fnv1a_32(ptr: *const u8, len: usize) -> u32 {
    let bytes = unsafe { read_bytes(ptr, len) };
    let mut hash: u32 = 0x811c_9dc5;
    for &b in bytes {
        hash ^= b as u32;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

// ---------------------------------------------------------------------------
// 5. General Condition Evaluator (Petto Code / Triggers)
// ---------------------------------------------------------------------------

fn contains_ascii_ci(hay: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() {
        return true;
    }
    if needle.len() > hay.len() {
        return false;
    }
    hay.windows(needle.len())
        .any(|w| w.eq_ignore_ascii_case(needle))
}

fn parse_f64_bytes(bytes: &[u8]) -> Option<f64> {
    std::str::from_utf8(bytes).ok()?.trim().parse::<f64>().ok()
}

/// Evaluates a condition between `a` and `b`:
/// 0=eq, 1=neq, 2=eq_ci, 3=contains_ci, 4=starts_with_ci, 5=ends_with_ci,
/// 6=gt, 7=gte, 8=lt, 9=lte. Returns 1 for true, 0 for false.
#[no_mangle]
pub extern "C" fn nx_eval_condition(
    op: u32,
    a_ptr: *const u8,
    a_len: usize,
    b_ptr: *const u8,
    b_len: usize,
) -> i32 {
    let a = unsafe { read_bytes(a_ptr, a_len) };
    let b = unsafe { read_bytes(b_ptr, b_len) };

    let matched = match op {
        0 => a == b,
        1 => a != b,
        2 => a.eq_ignore_ascii_case(b),
        3 => contains_ascii_ci(a, b),
        4 => a.len() >= b.len() && a[..b.len()].eq_ignore_ascii_case(b),
        5 => a.len() >= b.len() && a[a.len() - b.len()..].eq_ignore_ascii_case(b),
        6 | 7 | 8 | 9 => match (parse_f64_bytes(a), parse_f64_bytes(b)) {
            (Some(na), Some(nb)) => match op {
                6 => na > nb,
                7 => na >= nb,
                8 => na < nb,
                9 => na <= nb,
                _ => false,
            },
            _ => false,
        },
        _ => false,
    };

    if matched { 1 } else { 0 }
}

// ---------------------------------------------------------------------------
// 6. Autoresponder & Reaction Trigger Matcher (Hot Path)
// ---------------------------------------------------------------------------

/// Case-insensitive trigger matching for Autoresponders & Reaction Triggers:
/// - `mode = 0`: contains
/// - `mode = 1`: startsWith
/// - `mode = 2`: endsWith
/// - `mode = 3`: exact
/// Returns the byte offset of the match in `content` (only for ASCII fast-path) or `>= 0` on match,
/// and `-1` if no match. For non-ASCII UTF-8 strings, returns `-2` to signal JS to use exact UTF-16 indices.
#[no_mangle]
pub extern "C" fn nx_match_trigger(
    mode: u32,
    content_ptr: *const u8,
    content_len: usize,
    trigger_ptr: *const u8,
    trigger_len: usize,
) -> i32 {
    let content = unsafe { read_bytes(content_ptr, content_len) };
    let trigger = unsafe { read_bytes(trigger_ptr, trigger_len) };
    if trigger.is_empty() {
        return 0;
    }
    if trigger.len() > content.len() {
        return -1;
    }
    // Fast zero-allocation ASCII path (byte index == JS UTF-16 index!)
    if content.is_ascii() && trigger.is_ascii() {
        return match mode {
            1 => {
                if content[..trigger.len()].eq_ignore_ascii_case(trigger) {
                    0
                } else {
                    -1
                }
            }
            2 => {
                let start = content.len() - trigger.len();
                if content[start..].eq_ignore_ascii_case(trigger) {
                    start as i32
                } else {
                    -1
                }
            }
            3 => {
                if content.len() == trigger.len() && content.eq_ignore_ascii_case(trigger) {
                    0
                } else {
                    -1
                }
            }
            _ => {
                for i in 0..=(content.len() - trigger.len()) {
                    if content[i..i + trigger.len()].eq_ignore_ascii_case(trigger) {
                        return i as i32;
                    }
                }
                -1
            }
        };
    }
    // Signal caller to use full Unicode UTF-16 indexing
    -2
}

// ---------------------------------------------------------------------------
// 7. Fair Weighted Giveaway Draw (Without Replacement)
// ---------------------------------------------------------------------------

struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self {
            state: if seed == 0 { 0x9e37_79b9_7f4a_7c15 } else { seed },
        }
    }

    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
}

/// Weighted random draw without replacement for Giveaways.
/// Reads `len` u32 weights from `weights_ptr`, draws up to `count` unique indices using
/// SplitMix64 seeded with `(seed_hi << 32) | seed_lo`, writes winner u32 indices (LE) into
/// `OUT_BUF`, and returns the number of winners drawn.
#[no_mangle]
pub extern "C" fn nx_weighted_draw(
    weights_ptr: *const u32,
    len: usize,
    count: usize,
    seed_lo: u32,
    seed_hi: u32,
) -> usize {
    if weights_ptr.is_null() || len == 0 || count == 0 {
        write_out(&[]);
        return 0;
    }
    let weights = unsafe { slice::from_raw_parts(weights_ptr, len) };
    let mut pool: Vec<(u32, u64)> = Vec::with_capacity(len);
    let mut total: u64 = 0;
    for (idx, &w) in weights.iter().enumerate() {
        let weight = if w == 0 { 1 } else { w as u64 };
        pool.push((idx as u32, weight));
        total = total.saturating_add(weight);
    }

    let seed = ((seed_hi as u64) << 32) | (seed_lo as u64);
    let mut rng = SplitMix64::new(seed);
    let target = count.min(pool.len());
    let mut winners: Vec<u8> = Vec::with_capacity(target * 4);

    for _ in 0..target {
        if pool.is_empty() || total == 0 {
            break;
        }
        let mut r = rng.next_u64() % total;
        let mut pick = pool.len() - 1;
        for (i, &(_, w)) in pool.iter().enumerate() {
            if r < w {
                pick = i;
                break;
            }
            r -= w;
        }
        let (winner_idx, w) = pool.swap_remove(pick);
        total = total.saturating_sub(w);
        winners.extend_from_slice(&winner_idx.to_le_bytes());
    }

    write_out(&winners);
    winners.len() / 4
}

// ---------------------------------------------------------------------------
// 8. Scheduler Interval Helper (Reminders, Auto-Messages, Autoclose)
// ---------------------------------------------------------------------------

/// Returns milliseconds remaining until the next scheduled run (0 if due now).
#[no_mangle]
pub extern "C" fn nx_next_interval_ms(now_ms: i64, last_run_ms: i64, interval_ms: i64) -> i64 {
    if interval_ms <= 0 {
        return 0;
    }
    let due_at = last_run_ms.saturating_add(interval_ms);
    if now_ms >= due_at {
        0
    } else {
        due_at - now_ms
    }
}

