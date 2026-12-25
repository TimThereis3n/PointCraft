# PointCraft

**基于 Rust + WebAssembly + Three.js 的浏览器端 3D 点云在线工作台**  
*Browser-based 3D Point Cloud Processing & Metrology Workbench powered by Rust, WebAssembly, and Three.js*

PointCraft 将高性能 3D 点云几何计算内核（Rust 编译为 WebAssembly）与实时交互式 WebGL 渲染引擎（Three.js + React + TypeScript）深度结合，无需安装桌面客户端或上传数据至后端服务器，即可在浏览器本地完成百万级点云的滤波、法线估计、平面分割、动态 ICP 配准与三维测量。

---

## 核心功能 (Core Capabilities)

- **KD-Tree 空间索引**：针对三维点云构建高效 KD-Tree，支撑最近邻（NN）与 K 近邻（k-NN）快速查询。
- **Voxel Grid 体素下采样**：基于三维体素网格对点云进行空间重采样，在保留几何结构的同时显著降低点数与渲染负载。
- **SOR 统计离群点滤波 (Statistical Outlier Removal)**：基于邻域平均距离的均值与标准差动态剔除噪点与离群飞点。
- **PCA 法线与曲率估计**：通过邻域协方差矩阵特征分析（PCA）计算每点法向量与局部曲率，支持几何特征着色与可视化。
- **RANSAC 平面分割**：随机采样一致性算法自动检测并分离主导平面，输出平面方程参数、内点掩码与内点统计。
- **Horn 闭式四元数动态 ICP 配准**：基于 Horn 四元数闭式最优旋转求解实现源点云到目标点云的迭代最近点（ICP）配准，实时展示 RMSE、匹配点数、旋转角增量与平移量。
- **3D 测量标尺 (3D Metrology Ruler)**：支持在三维视口中拾取点位，进行点到点距离测量与空间几何核查。
- **PLY / PCD / XYZ 多格式 I/O**：纯浏览器端解析常见点云格式字节流（支持颜色属性提取），并支持内置预设点云与 ICP 配准演示点云对一键生成。

---

## 技术栈与架构 (Architecture)

```text
pointcraft/
├── crates/
│   └── pointcloud-wasm/       # Rust 3D 点云算法内核 (cdylib + rlib, wasm-bindgen = 0.2.131)
│       ├── Cargo.toml
│       └── src/lib.rs         # KD-Tree / Voxel / SOR / PCA / RANSAC / Horn-ICP / Parser
├── src/
│   ├── wasm-pkg/              # wasm-pack 生成的 JS/TS 绑定与 .wasm 二进制
│   └── ...                    # React 19 + TypeScript + Three.js 交互式工作台 UI
├── index.html
├── package.json               # Vite 8 + React 19 + Three.js + lucide-react
└── README.md
```

| 层级 | 技术选型 | 职责 |
| :--- | :--- | :--- |
| 计算内核 | Rust + `wasm-bindgen` + `wasm-opt` | 几何索引、滤波、特征估计、分割、ICP 配准与文件解析 |
| 渲染视口 | Three.js + WebGL | 大规模点云实时渲染、着色模式切换、相机控制与 3D 标尺 |
| 应用界面 | React 19 + TypeScript + Vite | 参数控制面板、配准流程控制、指标监控与文件导入交互 |

---

## 快速开始 (Quickstart)

### 1. 初始化开发环境

在项目根目录的上级目录运行幂等环境初始化脚本（自动检查并配置 `PATH`、`wasm32-unknown-unknown`、`wasm-pack`、`wasm-bindgen`、`wasm-opt` 及前端依赖）：

```bash
bash /home/antigravity/env-setup.sh
```

### 2. 运行 Rust 内核单元测试

```bash
cd /home/antigravity/pointcraft/crates/pointcloud-wasm
cargo test
```

### 3. 构建 WebAssembly 模块

```bash
cd /home/antigravity/pointcraft/crates/pointcloud-wasm
wasm-pack build --target web --release --out-dir ../../src/wasm-pkg
```

构建产物将输出至 `src/wasm-pkg/`（包含 `pointcloud_wasm.js`、`pointcloud_wasm.d.ts` 和 `pointcloud_wasm_bg.wasm`）。

### 4. 启动 / 构建前端工作台

```bash
cd /home/antigravity/pointcraft

# 开发模式（本地热更新）
npm run dev

# 类型检查与生产构建
npm run build

# 预览生产构建产物
npm run preview
```

---

## 常用脚本说明

| 命令 | 目录 | 说明 |
| :--- | :--- | :--- |
| `cargo test` | `crates/pointcloud-wasm` | 运行点云解析、KD-Tree、滤波、PCA/RANSAC 与 Horn-ICP 单元测试 |
| `wasm-pack build --target web --release --out-dir ../../src/wasm-pkg` | `crates/pointcloud-wasm` | 编译优化版 Release Wasm 并生成 TypeScript 类型声明 |
| `npm run dev` | `pointcraft` | 启动 Vite 开发服务器 |
| `npm run build` | `pointcraft` | 执行 `tsc -b` 类型检查与 `vite build` 打包 |
| `npm run lint` | `pointcraft` | 运行 `oxlint` 代码检查 |
