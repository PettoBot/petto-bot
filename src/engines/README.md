# Petto Engines

Carpeta dedicada a los motores propios de Petto (escritos en TypeScript + Rust WebAssembly):

- **`nx/`** — **Motor Nexus 3** (`NX3`, *motor central general*): núcleo en Rust (`rust/nx-core/` → `wasm/nx_core.wasm`) para contadores, plantillas `{var}`, expresiones matemáticas, hashing y lógica de comandos custom. Base para futuras variantes como `ND` (*Nexus Dedicated*).
- **`ne/`** — **Motor Nexus Economy 1** (`NE1`, *economía dedicada*): núcleo en Rust (`rust/ne-core/` → `wasm/ne_core.wasm`) para impuestos, cupones, conversión a Ceramos, tiradas de recompensas, límites de inflación y formateo de moneda.
- **`ag/`** — **Motor AG1** (*Automoderación Garantizada*): núcleo en Rust (`rust/ag-core/` → `wasm/ag_core.wasm`) con fallback en JS.
- **`fd/`** — **Motor FD1** (*Formularios Dinámicos*): lógica de subpreguntas condicionales y ramificación en TS/JS.
- **`gp/`** — **Motor GP1** (*Geometry Petto*): núcleo en Rust (`rust/gp-core/` → `wasm/gp_core.wasm`) para el sistema de Geometry Dash.
- **`wasm/`** — Binarios WebAssembly compilados listos para Discloud y Cubepath Workers.
