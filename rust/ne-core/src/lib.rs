//! Petto Motor Nexus Economy 1 (NE1) — Dedicated Rust → WebAssembly economy engine.
//!
//! Zero external crates; compiles to a tiny standalone `.wasm` binary for Discloud,
//! Cubepath Workers, and local Node.js.
//!
//! Capabilities in NE1:
//! - Overflow-safe tax calculations (`ne_tax_fee`, `ne_apply_tax`) for bank & transfers
//! - Coupon discount pricing (`ne_apply_discount`)
//! - Server coin → global Ceramos conversion (`ne_convert_to_ceramos`, `ne_convert_remainder`)
//! - CSPRNG-seeded payout/failure rolls (`ne_roll_payout`) for daily/work/crime/rob/passive/drops
//! - Per-period inflation cap (`ne_cap_earning`)
//! - Fast grouped currency formatter (`ne_format_currency`)

use std::alloc::{alloc, dealloc, Layout};

static mut OUT_BUF: Vec<u8> = Vec::new();

#[no_mangle]
pub extern "C" fn ne_version() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn ne_alloc(size: usize) -> *mut u8 {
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
pub extern "C" fn ne_dealloc(ptr: *mut u8, size: usize) {
    if ptr.is_null() || size == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(size, 1) {
        unsafe { dealloc(ptr, layout) }
    }
}

#[no_mangle]
pub extern "C" fn ne_out_ptr() -> *const u8 {
    unsafe { (*std::ptr::addr_of!(OUT_BUF)).as_ptr() }
}

#[no_mangle]
pub extern "C" fn ne_out_len() -> usize {
    unsafe { (*std::ptr::addr_of!(OUT_BUF)).len() }
}

fn write_out(data: &[u8]) -> usize {
    unsafe {
        let buf = std::ptr::addr_of_mut!(OUT_BUF);
        (*buf).clear();
        (*buf).extend_from_slice(data);
        (*buf).len()
    }
}

// ---------------------------------------------------------------------------
// 1. Overflow-safe Taxes & Discounts
// ---------------------------------------------------------------------------

/// Computes the integer tax fee (floored) for `amount` at `tax_pct` (0..=100).
#[no_mangle]
pub extern "C" fn ne_tax_fee(amount: i64, tax_pct: u32) -> i64 {
    if amount <= 0 || tax_pct == 0 {
        return 0;
    }
    let pct = tax_pct.min(100) as i128;
    let fee = ((amount as i128) * pct) / 100;
    fee.clamp(0, amount as i128) as i64
}

/// Returns net amount after subtracting `tax_pct` (0..=100).
#[no_mangle]
pub extern "C" fn ne_apply_tax(amount: i64, tax_pct: u32) -> i64 {
    if amount <= 0 {
        return 0;
    }
    amount.saturating_sub(ne_tax_fee(amount, tax_pct))
}

/// Applies a percentage coupon discount (0..=90) to `price`, keeping at least 1 coin.
#[no_mangle]
pub extern "C" fn ne_apply_discount(price: i64, discount_pct: u32) -> i64 {
    if price <= 1 || discount_pct == 0 {
        return price.max(0);
    }
    let pct = discount_pct.min(90) as i128;
    let off = ((price as i128) * pct) / 100;
    ((price as i128) - off).max(1) as i64
}

// ---------------------------------------------------------------------------
// 2. Coin → Ceramos Conversion & Earning Cap
// ---------------------------------------------------------------------------

/// Returns whole Ceramos earned from `wallet` coins at `coins_per_ceramo` (minimum 5,000).
#[no_mangle]
pub extern "C" fn ne_convert_to_ceramos(wallet: i64, coins_per_ceramo: i64) -> i64 {
    let rate = coins_per_ceramo.max(5_000);
    if wallet < rate {
        return 0;
    }
    wallet / rate
}

/// Returns leftover wallet coins after converting all whole Ceramos.
#[no_mangle]
pub extern "C" fn ne_convert_remainder(wallet: i64, coins_per_ceramo: i64) -> i64 {
    let rate = coins_per_ceramo.max(5_000);
    if wallet <= 0 {
        return 0;
    }
    wallet % rate
}

/// Caps `incoming` earnings against `max_limit` (0 = unlimited) given `earned_so_far`.
#[no_mangle]
pub extern "C" fn ne_cap_earning(earned_so_far: i64, incoming: i64, max_limit: i64) -> i64 {
    if incoming <= 0 {
        return 0;
    }
    if max_limit <= 0 {
        return incoming;
    }
    let remaining = max_limit.saturating_sub(earned_so_far.max(0));
    if remaining <= 0 {
        0
    } else {
        incoming.min(remaining)
    }
}

// ---------------------------------------------------------------------------
// 3. Fair Payout / Failure Roll (SplitMix64 seeded from CSPRNG)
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

    fn range_inclusive(&mut self, lo: i64, hi: i64) -> i64 {
        let a = lo.min(hi);
        let b = lo.max(hi);
        let span = (b as i128 - a as i128) as u64;
        if span == 0 {
            return a;
        }
        let offset = self.next_u64() % (span.saturating_add(1));
        (a as i128 + offset as i128) as i64
    }
}

/// Rolls an economy reward/action outcome:
/// - If roll < `success_chance` (0..=100), returns a positive payout in `[min, max]`.
/// - Otherwise returns a negative loss in `-[lose_min, lose_max]` (or `0` if both are 0).
#[no_mangle]
pub extern "C" fn ne_roll_payout(
    min: i64,
    max: i64,
    success_chance: u32,
    lose_min: i64,
    lose_max: i64,
    seed_lo: u32,
    seed_hi: u32,
) -> i64 {
    let seed = ((seed_hi as u64) << 32) | (seed_lo as u64);
    let mut rng = SplitMix64::new(seed);
    let chance = success_chance.min(100) as u64;
    let succeeded = chance >= 100 || (chance > 0 && (rng.next_u64() % 100) < chance);
    if succeeded {
        rng.range_inclusive(min.max(0), max.max(0))
    } else {
        let lmin = lose_min.max(0);
        let lmax = lose_max.max(0);
        if lmin == 0 && lmax == 0 {
            0
        } else {
            -rng.range_inclusive(lmin, lmax)
        }
    }
}

// ---------------------------------------------------------------------------
// 4. Fast Grouped Currency Formatter
// ---------------------------------------------------------------------------

#[no_mangle]
pub extern "C" fn ne_format_currency(amount: i64, group_sep: u8) -> usize {
    let neg = amount < 0;
    let abs = amount.unsigned_abs();
    let digits = abs.to_string();
    let bytes = digits.as_bytes();
    let len = bytes.len();
    let sep = if group_sep == 0 { b',' } else { group_sep } as char;
    let mut out = String::with_capacity(len + len / 3 + 2);
    if neg {
        out.push('-');
    }
    for (i, &b) in bytes.iter().enumerate() {
        if i > 0 && (len - i) % 3 == 0 {
            out.push(sep);
        }
        out.push(b as char);
    }
    write_out(out.as_bytes())
}

// ---------------------------------------------------------------------------
// 5. UnbelievaBoat-Style Random Reply Picker & Dynamic Robbery Engine
// ---------------------------------------------------------------------------

/// Fair CSPRNG-seeded index picker in `[0, count)` for random custom reply pools.
#[no_mangle]
pub extern "C" fn ne_pick_index(count: u32, seed_lo: u32, seed_hi: u32) -> u32 {
    if count <= 1 {
        return 0;
    }
    let seed = ((seed_hi as u64) << 32) | (seed_lo as u64);
    let mut rng = SplitMix64::new(seed);
    (rng.next_u64() % (count as u64)) as u32
}

/// UnbelievaBoat-style dynamic robbery roll:
/// Blends the guild's `base_success_pct` with the classic wealth ratio
/// `target_wallet / (robber_wallet + target_wallet)` (clamped to 10..=90%).
/// Returns positive stolen coins on success, or negative fine on failure.
#[no_mangle]
pub extern "C" fn ne_roll_robbery(
    robber_wallet: i64,
    target_wallet: i64,
    base_success_pct: u32,
    min_steal: i64,
    max_steal: i64,
    fine_min: i64,
    fine_max: i64,
    seed_lo: u32,
    seed_hi: u32,
) -> i64 {
    let rw = robber_wallet.max(0) as u128;
    let tw = target_wallet.max(0) as u128;
    let base = base_success_pct.min(100) as u128;
    let effective_pct: u64 = if rw + tw > 0 {
        let ratio_pct = (tw * 100) / (rw + tw);
        let blended = (base + ratio_pct) / 2;
        blended.clamp(10, 90) as u64
    } else {
        base as u64
    };

    let seed = ((seed_hi as u64) << 32) | (seed_lo as u64);
    let mut rng = SplitMix64::new(seed);
    let succeeded = effective_pct >= 100 || (effective_pct > 0 && (rng.next_u64() % 100) < effective_pct);
    if succeeded {
        let cap_max = max_steal.max(0).min(target_wallet.max(0));
        let cap_min = min_steal.max(0).min(cap_max);
        rng.range_inclusive(cap_min, cap_max)
    } else {
        let fmin = fine_min.max(0);
        let fmax = fine_max.max(fmin);
        if fmin == 0 && fmax == 0 {
            0
        } else {
            -rng.range_inclusive(fmin, fmax)
        }
    }
}

