// Backwards-compatible façade: all AG1 checks now live in `src/engines/ag` (Rust WASM + JS fallback).
module.exports = require('../engines/ag');
