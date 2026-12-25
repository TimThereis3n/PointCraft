---
name: pointcraft-dev
description: Build, test, and run PointCraft (Rust/WebAssembly 3D point cloud engine + Vite React Three.js workbench). Use when developing or verifying PointCraft.
---

# PointCraft Development Workflow

## Project Structure

- `./` — Frontend root (Vite + React + TypeScript + Three.js)
  - `src/` — React UI workbench, Three.js WebGL viewport, and prebuilt Wasm glue in `src/wasm-pkg/`
  - `index.html` — App entry HTML
  - `package.json` — Scripts (`dev`, `build`, `build:wasm`, `lint`, `preview`)
- `crates/pointcloud-wasm/` — Rust/Wasm 3D point cloud processing engine (`pointcloud-wasm`)
  - `Cargo.toml` — Crate manifest (`wasm-bindgen = "=0.2.131"`)
  - `src/lib.rs` — Core algorithms (KD-Tree, Voxel Grid, SOR, PCA Normals & Curvature, RANSAC Plane Segmentation, Horn Quaternion ICP, PLY/PCD/XYZ parser)

## Commands

```bash
# Run Rust unit tests
cargo test --manifest-path crates/pointcloud-wasm/Cargo.toml

# Rebuild WebAssembly package into src/wasm-pkg/
npm run build:wasm

# Start Vite dev server
npm run dev

# Type-check and build production bundle
npm run build

# Lint
npm run lint
```
