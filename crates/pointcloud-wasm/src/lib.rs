use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};
use wasm_bindgen::prelude::*;

// ============================================================================
//Deterministic PRNG (Xorshift64*) for reproducible presets & RANSAC in Wasm
// ============================================================================
struct Rng64 {
    state: u64,
}

impl Rng64 {
    fn new(seed: u64) -> Self {
        Self {
            state: if seed == 0 { 0x9E37_79B9_7F4A_7C15 } else { seed },
        }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    #[inline]
    fn next_f32(&mut self) -> f32 {
        ((self.next_u64() >> 40) as f32) * (1.0 / ((1u32 << 24) as f32))
    }

    #[inline]
    fn next_gaussian(&mut self) -> f32 {
        let u1 = self.next_f32().max(1e-7);
        let u2 = self.next_f32();
        (-2.0 * u1.ln()).sqrt() * (std::f32::consts::TAU * u2).cos()
    }

    #[inline]
    fn gen_index(&mut self, len: usize) -> usize {
        (self.next_u64() as usize) % len
    }
}

// ============================================================================
// 3D KD-Tree for Fast Spatial Nearest-Neighbor Queries
// ============================================================================
#[derive(Clone, Copy)]
struct KdNode {
    point_idx: usize,
    axis: u8,
    left: usize,
    right: usize,
}

const NIL: usize = usize::MAX;

#[derive(Clone, Copy)]
struct Neighbor {
    idx: usize,
    dist_sq: f32,
}

impl PartialEq for Neighbor {
    fn eq(&self, other: &Self) -> bool {
        self.dist_sq == other.dist_sq && self.idx == other.idx
    }
}
impl Eq for Neighbor {}

impl PartialOrd for Neighbor {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Neighbor {
    fn cmp(&self, other: &Self) -> Ordering {
        self.dist_sq.total_cmp(&other.dist_sq)
    }
}

pub struct KdTree3D<'a> {
    pts: &'a [f32],
    nodes: Vec<KdNode>,
    root: usize,
}

impl<'a> KdTree3D<'a> {
    pub fn build(pts: &'a [f32]) -> Self {
        let n = pts.len() / 3;
        let mut indices: Vec<usize> = (0..n).collect();
        let mut nodes = Vec::with_capacity(n);
        let root = if n == 0 {
            NIL
        } else {
            Self::build_rec(pts, &mut indices, &mut nodes)
        };
        Self { pts, nodes, root }
    }

    fn build_rec(pts: &[f32], indices: &mut [usize], nodes: &mut Vec<KdNode>) -> usize {
        if indices.is_empty() {
            return NIL;
        }
        let mut min = [f32::INFINITY; 3];
        let mut max = [f32::NEG_INFINITY; 3];
        for &idx in indices.iter() {
            let base = idx * 3;
            for a in 0..3 {
                let v = pts[base + a];
                if v < min[a] {
                    min[a] = v;
                }
                if v > max[a] {
                    max[a] = v;
                }
            }
        }
        let ext0 = max[0] - min[0];
        let ext1 = max[1] - min[1];
        let ext2 = max[2] - min[2];
        let axis = if ext0 >= ext1 && ext0 >= ext2 {
            0usize
        } else if ext1 >= ext2 {
            1usize
        } else {
            2usize
        };

        let mid = indices.len() / 2;
        indices.select_nth_unstable_by(mid, |&i, &j| {
            pts[i * 3 + axis].total_cmp(&pts[j * 3 + axis])
        });
        let point_idx = indices[mid];
        let node_id = nodes.len();
        nodes.push(KdNode {
            point_idx,
            axis: axis as u8,
            left: NIL,
            right: NIL,
        });

        let (left_slice, rest) = indices.split_at_mut(mid);
        let right_slice = &mut rest[1..];
        let left_id = Self::build_rec(pts, left_slice, nodes);
        let right_id = Self::build_rec(pts, right_slice, nodes);
        nodes[node_id].left = left_id;
        nodes[node_id].right = right_id;
        node_id
    }

    #[inline]
    pub fn nearest_one(&self, q: [f32; 3]) -> Option<(usize, f32)> {
        if self.root == NIL {
            return None;
        }
        let mut best_idx = 0usize;
        let mut best_dist_sq = f32::INFINITY;
        self.nearest_one_rec(self.root, q, &mut best_idx, &mut best_dist_sq);
        Some((best_idx, best_dist_sq))
    }

    fn nearest_one_rec(
        &self,
        node_id: usize,
        q: [f32; 3],
        best_idx: &mut usize,
        best_dist_sq: &mut f32,
    ) {
        if node_id == NIL {
            return;
        }
        let node = self.nodes[node_id];
        let base = node.point_idx * 3;
        let dx = q[0] - self.pts[base];
        let dy = q[1] - self.pts[base + 1];
        let dz = q[2] - self.pts[base + 2];
        let d2 = dx * dx + dy * dy + dz * dz;
        if d2 < *best_dist_sq {
            *best_dist_sq = d2;
            *best_idx = node.point_idx;
        }

        let axis = node.axis as usize;
        let diff = q[axis] - self.pts[base + axis];
        let (first, second) = if diff <= 0.0 {
            (node.left, node.right)
        } else {
            (node.right, node.left)
        };

        self.nearest_one_rec(first, q, best_idx, best_dist_sq);
        if diff * diff < *best_dist_sq {
            self.nearest_one_rec(second, q, best_idx, best_dist_sq);
        }
    }

    pub(crate) fn knn(&self, q: [f32; 3], k: usize, heap: &mut BinaryHeap<Neighbor>) {
        heap.clear();
        if self.root == NIL || k == 0 {
            return;
        }
        self.knn_rec(self.root, q, k, heap);
    }

    fn knn_rec(
        &self,
        node_id: usize,
        q: [f32; 3],
        k: usize,
        heap: &mut BinaryHeap<Neighbor>,
    ) {
        if node_id == NIL {
            return;
        }
        let node = self.nodes[node_id];
        let base = node.point_idx * 3;
        let dx = q[0] - self.pts[base];
        let dy = q[1] - self.pts[base + 1];
        let dz = q[2] - self.pts[base + 2];
        let d2 = dx * dx + dy * dy + dz * dz;

        if heap.len() < k {
            heap.push(Neighbor {
                idx: node.point_idx,
                dist_sq: d2,
            });
        } else if let Some(top) = heap.peek() {
            if d2 < top.dist_sq {
                heap.pop();
                heap.push(Neighbor {
                    idx: node.point_idx,
                    dist_sq: d2,
                });
            }
        }

        let axis = node.axis as usize;
        let diff = q[axis] - self.pts[base + axis];
        let (first, second) = if diff <= 0.0 {
            (node.left, node.right)
        } else {
            (node.right, node.left)
        };

        self.knn_rec(first, q, k, heap);
        let worst_sq = if heap.len() < k {
            f32::INFINITY
        } else {
            heap.peek().map_or(f32::INFINITY, |n| n.dist_sq)
        };
        if diff * diff < worst_sq {
            self.knn_rec(second, q, k, heap);
        }
    }
}

// ============================================================================
// Symmetric Jacobi Eigensolvers (3x3 for PCA Normals, 4x4 for Horn Quaternion ICP)
// ============================================================================
fn jacobi_eigen_3x3(mut a: [[f64; 3]; 3]) -> ([f64; 3], [[f64; 3]; 3]) {
    let mut v = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    for _ in 0..25 {
        let mut p = 0;
        let mut q = 1;
        let mut max_off = a[0][1].abs();
        if a[0][2].abs() > max_off {
            max_off = a[0][2].abs();
            p = 0;
            q = 2;
        }
        if a[1][2].abs() > max_off {
            max_off = a[1][2].abs();
            p = 1;
            q = 2;
        }
        if max_off < 1e-12 {
            break;
        }
        let app = a[p][p];
        let aqq = a[q][q];
        let apq = a[p][q];
        let tau = (aqq - app) / (2.0 * apq);
        let t = if tau >= 0.0 {
            1.0 / (tau + (1.0 + tau * tau).sqrt())
        } else {
            -1.0 / (-tau + (1.0 + tau * tau).sqrt())
        };
        let c = 1.0 / (1.0 + t * t).sqrt();
        let s = t * c;

        a[p][p] = app - t * apq;
        a[q][q] = aqq + t * apq;
        a[p][q] = 0.0;
        a[q][p] = 0.0;

        for r in 0..3 {
            if r != p && r != q {
                let arp = a[r][p];
                let arq = a[r][q];
                a[r][p] = c * arp - s * arq;
                a[p][r] = a[r][p];
                a[r][q] = s * arp + c * arq;
                a[q][r] = a[r][q];
            }
            let vrp = v[r][p];
            let vrq = v[r][q];
            v[r][p] = c * vrp - s * vrq;
            v[r][q] = s * vrp + c * vrq;
        }
    }
    let mut evals = [a[0][0], a[1][1], a[2][2]];
    let mut order = [0usize, 1, 2];
    order.sort_by(|&i, &j| evals[i].total_cmp(&evals[j]));
    let sorted_evals = [evals[order[0]], evals[order[1]], evals[order[2]]];
    evals = sorted_evals;
    let mut sorted_v = [[0.0; 3]; 3];
    for col in 0..3 {
        let src = order[col];
        for row in 0..3 {
            sorted_v[row][col] = v[row][src];
        }
    }
    (evals, sorted_v)
}

fn jacobi_eigen_4x4_max(mut a: [[f64; 4]; 4]) -> [f64; 4] {
    let mut v = [
        [1.0, 0.0, 0.0, 0.0],
        [0.0, 1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ];
    for _ in 0..35 {
        let mut p = 0;
        let mut q = 1;
        let mut max_off = 0.0;
        for i in 0..4 {
            for j in (i + 1)..4 {
                if a[i][j].abs() > max_off {
                    max_off = a[i][j].abs();
                    p = i;
                    q = j;
                }
            }
        }
        if max_off < 1e-12 {
            break;
        }
        let app = a[p][p];
        let aqq = a[q][q];
        let apq = a[p][q];
        let tau = (aqq - app) / (2.0 * apq);
        let t = if tau >= 0.0 {
            1.0 / (tau + (1.0 + tau * tau).sqrt())
        } else {
            -1.0 / (-tau + (1.0 + tau * tau).sqrt())
        };
        let c = 1.0 / (1.0 + t * t).sqrt();
        let s = t * c;

        a[p][p] = app - t * apq;
        a[q][q] = aqq + t * apq;
        a[p][q] = 0.0;
        a[q][p] = 0.0;

        for r in 0..4 {
            if r != p && r != q {
                let arp = a[r][p];
                let arq = a[r][q];
                a[r][p] = c * arp - s * arq;
                a[p][r] = a[r][p];
                a[r][q] = s * arp + c * arq;
                a[q][r] = a[r][q];
            }
            let vrp = v[r][p];
            let vrq = v[r][q];
            v[r][p] = c * vrp - s * vrq;
            v[r][q] = s * vrp + c * vrq;
        }
    }
    let mut best_col = 0;
    let mut best_val = a[0][0];
    for c in 1..4 {
        if a[c][c] > best_val {
            best_val = a[c][c];
            best_col = c;
        }
    }
    [v[0][best_col], v[1][best_col], v[2][best_col], v[3][best_col]]
}

// ============================================================================
// Procedural Optical / 3D Scanning Demo Point Cloud Generators
// ============================================================================
#[wasm_bindgen]
pub fn generate_preset_cloud(
    preset_id: u32,
    point_count: usize,
    noise_std: f32,
    outlier_ratio: f32,
) -> Vec<f32> {
    let n = point_count.clamp(100, 500_000);
    let mut rng = Rng64::new(0x2026_1225 ^ (preset_id as u64 * 7919));
    let mut out = Vec::with_capacity(n * 3);
    let outlier_count = ((n as f32) * outlier_ratio.clamp(0.0, 0.25)) as usize;
    let clean_count = n - outlier_count;

    match preset_id {
        // Preset 0: Structured-Light Scanned Optical Aspheric Lens Assembly on Reference Stage
        0 => {
            let plane_pts = (clean_count * 38) / 100;
            let dome_pts = (clean_count * 42) / 100;
            let flange_pts = clean_count - plane_pts - dome_pts;

            // Reference stage plane (slightly tilted z = 0.04*x - 0.03*y - 0.45) with circular cutout
            let mut generated = 0;
            while generated < plane_pts {
                let x = (rng.next_f32() * 2.0 - 1.0) * 1.65;
                let y = (rng.next_f32() * 2.0 - 1.0) * 1.65;
                let r = (x * x + y * y).sqrt();
                if r < 0.88 {
                    continue;
                }
                let z = 0.04 * x - 0.03 * y - 0.42 + rng.next_gaussian() * noise_std;
                out.extend_from_slice(&[x, z, y]); // Y-up convention for 3D viewer
                generated += 1;
            }

            // Aspheric optical lens dome with concentric phase-ripple micro-texture
            for _ in 0..dome_pts {
                let u = rng.next_f32().sqrt() * 0.72;
                let theta = rng.next_f32() * std::f32::consts::TAU;
                let x = u * theta.cos();
                let y = u * theta.sin();
                let r2 = u * u;
                // Conic + 4th-order aspheric sag profile
                let sag = 0.48 - (r2 / (1.15 + (1.0 - 0.65 * r2).max(0.05).sqrt())) - 0.08 * r2 * r2;
                let z = sag + rng.next_gaussian() * noise_std;
                out.extend_from_slice(&[x, z, y]);
            }

            // Stepped precision cylindrical mounting ring + alignment notches
            for _ in 0..flange_pts {
                let theta = rng.next_f32() * std::f32::consts::TAU;
                let band = rng.next_f32();
                let (r, mut h) = if band < 0.55 {
                    let r = 0.72 + rng.next_f32() * 0.18;
                    (r, -0.14)
                } else {
                    let r = 0.88 + rng.next_f32() * 0.03;
                    (r, -0.42 + rng.next_f32() * 0.28)
                };
                // 4 kinematic alignment fiducial grooves
                if (4.0 * theta).cos() > 0.88 && r > 0.76 {
                    h -= 0.07;
                }
                let x = r * theta.cos() + rng.next_gaussian() * noise_std;
                let y = r * theta.sin() + rng.next_gaussian() * noise_std;
                let z = h + rng.next_gaussian() * noise_std;
                out.extend_from_slice(&[x, z, y]);
            }
        }
        // Preset 1: Torus Knot T(3, 2) Parametric 3D Manifold
        1 => {
            for _ in 0..clean_count {
                let t = rng.next_f32() * std::f32::consts::TAU;
                let phi = rng.next_f32() * std::f32::consts::TAU;
                let p = 3.0f32;
                let q = 2.0f32;
                let r_core = 0.78 + 0.30 * (q * t).cos();
                let cx = r_core * (p * t).cos();
                let cy = 0.34 * (q * t).sin();
                let cz = r_core * (p * t).sin();

                // Approximate Frenet frame around curve
                let dt = 0.002f32;
                let r2 = 0.78 + 0.30 * (q * (t + dt)).cos();
                let tx = r2 * (p * (t + dt)).cos() - cx;
                let ty = 0.34 * (q * (t + dt)).sin() - cy;
                let tz = r2 * (p * (t + dt)).sin() - cz;
                let t_len = (tx * tx + ty * ty + tz * tz).sqrt().max(1e-6);
                let (tx, ty, tz) = (tx / t_len, ty / t_len, tz / t_len);

                // Orthonormal basis (n, b)
                let ux = if tx.abs() < 0.85 { 1.0 } else { 0.0 };
                let uy = if tx.abs() < 0.85 { 0.0 } else { 1.0 };
                let uz = 0.0f32;
                let mut nx = ty * uz - tz * uy;
                let mut ny = tz * ux - tx * uz;
                let mut nz = tx * uy - ty * ux;
                let n_len = (nx * nx + ny * ny + nz * nz).sqrt().max(1e-6);
                nx /= n_len;
                ny /= n_len;
                nz /= n_len;
                let bx = ty * nz - tz * ny;
                let by = tz * nx - tx * nz;
                let bz = tx * ny - ty * nx;

                let tube_r = 0.17;
                let c_phi = phi.cos() * tube_r;
                let s_phi = phi.sin() * tube_r;
                let x = cx + nx * c_phi + bx * s_phi + rng.next_gaussian() * noise_std;
                let y = cy + ny * c_phi + by * s_phi + rng.next_gaussian() * noise_std;
                let z = cz + nz * c_phi + bz * s_phi + rng.next_gaussian() * noise_std;
                out.extend_from_slice(&[x, y, z]);
            }
        }
        // Preset 2: High-Frequency Interferometric Freeform Wavefront Surface
        _ => {
            for _ in 0..clean_count {
                let x = (rng.next_f32() * 2.0 - 1.0) * 1.35;
                let z = (rng.next_f32() * 2.0 - 1.0) * 1.35;
                let r = (x * x + z * z).sqrt();
                let y = 0.36 * (3.4 * r).cos() * (-0.45 * r * r).exp()
                    + 0.12 * (2.5 * x).sin() * (2.5 * z).cos()
                    + rng.next_gaussian() * noise_std;
                out.extend_from_slice(&[x, y, z]);
            }
        }
    }

    // Inject realistic structured-light reflection spike outliers
    for _ in 0..outlier_count {
        let x = (rng.next_f32() * 2.0 - 1.0) * 1.85;
        let y = (rng.next_f32() * 2.0 - 1.0) * 1.35;
        let z = (rng.next_f32() * 2.0 - 1.0) * 1.85;
        out.extend_from_slice(&[x, y, z]);
    }
    out
}

#[wasm_bindgen]
pub struct IcpPair {
    target: Vec<f32>,
    source: Vec<f32>,
}

#[wasm_bindgen]
impl IcpPair {
    pub fn target(&self) -> Vec<f32> {
        self.target.clone()
    }
    pub fn source(&self) -> Vec<f32> {
        self.source.clone()
    }
}

#[wasm_bindgen]
pub fn generate_icp_demo_pair(point_count: usize) -> IcpPair {
    let base = generate_preset_cloud(1, point_count.clamp(1_000, 60_000), 0.003, 0.0);
    let n = base.len() / 3;
    let mut rng = Rng64::new(0xABCD_EF01);

    // Rotary stage misalignment: 26 deg around Y, 14 deg around X, translation [0.34, 0.19, -0.26]
    let ay = 26.0f32.to_radians();
    let ax = 14.0f32.to_radians();
    let (cy, sy) = (ay.cos(), ay.sin());
    let (cx, sx) = (ax.cos(), ax.sin());

    let mut source = Vec::with_capacity(n * 3);
    for i in 0..n {
        let x = base[i * 3];
        let y = base[i * 3 + 1];
        let z = base[i * 3 + 2];
        // Rotate around X then Y + add independent measurement noise
        let y1 = cx * y - sx * z;
        let z1 = sx * y + cx * z;
        let x2 = cy * x + sy * z1;
        let z2 = -sy * x + cy * z1;
        source.push(x2 + 0.34 + rng.next_gaussian() * 0.003);
        source.push(y1 + 0.19 + rng.next_gaussian() * 0.003);
        source.push(z2 - 0.26 + rng.next_gaussian() * 0.003);
    }

    IcpPair {
        target: base,
        source,
    }
}

// ============================================================================
// Bounds & Summary Metrics
// ============================================================================
#[wasm_bindgen]
pub fn compute_bounds(points: &[f32]) -> Vec<f32> {
    let n = points.len() / 3;
    if n == 0 {
        return vec![0.0; 10];
    }
    let mut min = [f32::INFINITY; 3];
    let mut max = [f32::NEG_INFINITY; 3];
    let mut sum = [0.0f64; 3];
    for i in 0..n {
        for a in 0..3 {
            let v = points[i * 3 + a];
            if v < min[a] {
                min[a] = v;
            }
            if v > max[a] {
                max[a] = v;
            }
            sum[a] += v as f64;
        }
    }
    let cx = (sum[0] / n as f64) as f32;
    let cy = (sum[1] / n as f64) as f32;
    let cz = (sum[2] / n as f64) as f32;
    let dx = max[0] - min[0];
    let dy = max[1] - min[1];
    let dz = max[2] - min[2];
    let diag = (dx * dx + dy * dy + dz * dz).sqrt();
    vec![min[0], min[1], min[2], max[0], max[1], max[2], cx, cy, cz, diag]
}

// ============================================================================
// 1. Voxel Grid Centroid Downsampling
// ============================================================================
#[wasm_bindgen]
pub fn voxel_downsample(points: &[f32], voxel_size: f32) -> Vec<f32> {
    let n = points.len() / 3;
    if n == 0 || voxel_size <= 1e-6 {
        return points.to_vec();
    }
    let inv = 1.0 / voxel_size;
    let mut map: HashMap<(i32, i32, i32), ([f64; 3], u32)> = HashMap::with_capacity(n / 2);
    for i in 0..n {
        let x = points[i * 3];
        let y = points[i * 3 + 1];
        let z = points[i * 3 + 2];
        let key = (
            (x * inv).floor() as i32,
            (y * inv).floor() as i32,
            (z * inv).floor() as i32,
        );
        let entry = map.entry(key).or_insert(([0.0; 3], 0));
        entry.0[0] += x as f64;
        entry.0[1] += y as f64;
        entry.0[2] += z as f64;
        entry.1 += 1;
    }
    let mut out = Vec::with_capacity(map.len() * 3);
    for (sum, count) in map.values() {
        let c = *count as f64;
        out.push((sum[0] / c) as f32);
        out.push((sum[1] / c) as f32);
        out.push((sum[2] / c) as f32);
    }
    out
}

// ============================================================================
// 2. Statistical Outlier Removal (SOR Filter)
// ============================================================================
#[wasm_bindgen]
pub fn statistical_outlier_removal(
    points: &[f32],
    k_neighbors: usize,
    std_ratio: f32,
) -> Vec<f32> {
    let n = points.len() / 3;
    let k = k_neighbors.clamp(2, 64).min(n.saturating_sub(1));
    if n <= 4 || k == 0 {
        return points.to_vec();
    }
    let tree = KdTree3D::build(points);
    let mut heap = BinaryHeap::with_capacity(k + 2);
    let mut mean_dists = Vec::with_capacity(n);

    let mut global_sum = 0.0f64;
    for i in 0..n {
        let q = [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
        tree.knn(q, k + 1, &mut heap);
        let mut d_sum = 0.0f32;
        let mut cnt = 0u32;
        for nb in heap.iter() {
            if nb.idx != i {
                d_sum += nb.dist_sq.sqrt();
                cnt += 1;
            }
        }
        let m = if cnt > 0 { d_sum / (cnt as f32) } else { 0.0 };
        mean_dists.push(m);
        global_sum += m as f64;
    }

    let mean = (global_sum / (n as f64)) as f32;
    let mut var_sum = 0.0f64;
    for &d in &mean_dists {
        let diff = (d - mean) as f64;
        var_sum += diff * diff;
    }
    let std_dev = (var_sum / (n as f64)).sqrt() as f32;
    let threshold = mean + std_ratio * std_dev;

    let mut out = Vec::with_capacity(n * 3);
    for (i, &d) in mean_dists.iter().enumerate() {
        if d <= threshold {
            out.extend_from_slice(&points[i * 3..i * 3 + 3]);
        }
    }
    out
}

// ============================================================================
// 3. PCA Surface Normal & Curvature Estimation
// Returns packed [nx0, ny0, nz0, curv0, nx1, ny1, nz1, curv1, ...]
// ============================================================================
#[wasm_bindgen]
pub fn estimate_normals_and_curvature(points: &[f32], k_neighbors: usize) -> Vec<f32> {
    let n = points.len() / 3;
    if n == 0 {
        return Vec::new();
    }
    let k = k_neighbors.clamp(4, 48).min(n);
    let bounds = compute_bounds(points);
    let center = [bounds[6], bounds[7], bounds[8]];

    let tree = KdTree3D::build(points);
    let mut heap = BinaryHeap::with_capacity(k + 1);
    let mut out = Vec::with_capacity(n * 4);

    for i in 0..n {
        let q = [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
        tree.knn(q, k, &mut heap);
        let m = heap.len().max(1) as f64;
        let mut mean = [0.0f64; 3];
        for nb in heap.iter() {
            let b = nb.idx * 3;
            mean[0] += points[b] as f64;
            mean[1] += points[b + 1] as f64;
            mean[2] += points[b + 2] as f64;
        }
        mean[0] /= m;
        mean[1] /= m;
        mean[2] /= m;

        let mut cov = [[0.0f64; 3]; 3];
        for nb in heap.iter() {
            let b = nb.idx * 3;
            let dx = points[b] as f64 - mean[0];
            let dy = points[b + 1] as f64 - mean[1];
            let dz = points[b + 2] as f64 - mean[2];
            cov[0][0] += dx * dx;
            cov[0][1] += dx * dy;
            cov[0][2] += dx * dz;
            cov[1][1] += dy * dy;
            cov[1][2] += dy * dz;
            cov[2][2] += dz * dz;
        }
        cov[1][0] = cov[0][1];
        cov[2][0] = cov[0][2];
        cov[2][1] = cov[1][2];

        let (evals, evecs) = jacobi_eigen_3x3(cov);
        let mut nx = evecs[0][0] as f32;
        let mut ny = evecs[1][0] as f32;
        let mut nz = evecs[2][0] as f32;

        // Orient normal consistently outward relative to cloud centroid
        let vx = q[0] - center[0];
        let vy = q[1] - center[1];
        let vz = q[2] - center[2];
        if nx * vx + ny * vy + nz * vz < 0.0 {
            nx = -nx;
            ny = -ny;
            nz = -nz;
        }

        let sum_e = (evals[0].max(0.0) + evals[1].max(0.0) + evals[2].max(0.0)).max(1e-12);
        let curvature = (evals[0].max(0.0) / sum_e) as f32;
        out.extend_from_slice(&[nx, ny, nz, curvature]);
    }
    out
}

// ============================================================================
// 4. RANSAC Plane Segmentation
// ============================================================================
#[wasm_bindgen]
pub struct RansacPlaneResult {
    plane: [f32; 4],
    inlier_mask: Vec<u8>,
    inlier_count: usize,
}

#[wasm_bindgen]
impl RansacPlaneResult {
    pub fn plane_params(&self) -> Vec<f32> {
        self.plane.to_vec()
    }
    pub fn inlier_mask(&self) -> Vec<u8> {
        self.inlier_mask.clone()
    }
    pub fn inlier_count(&self) -> usize {
        self.inlier_count
    }
}

#[wasm_bindgen]
pub fn ransac_plane_segmentation(
    points: &[f32],
    distance_threshold: f32,
    iterations: usize,
) -> RansacPlaneResult {
    let n = points.len() / 3;
    if n < 3 {
        return RansacPlaneResult {
            plane: [0.0, 1.0, 0.0, 0.0],
            inlier_mask: vec![0; n],
            inlier_count: 0,
        };
    }

    let mut rng = Rng64::new(0x517C_C1B7_2722_0A95);
    let mut best_plane = [0.0f32, 1.0, 0.0, 0.0];
    let mut best_count = 0usize;
    let iters = iterations.clamp(16, 1500);
    let thresh = distance_threshold.max(1e-5);

    for _ in 0..iters {
        let i0 = rng.gen_index(n);
        let i1 = rng.gen_index(n);
        let i2 = rng.gen_index(n);
        if i0 == i1 || i1 == i2 || i0 == i2 {
            continue;
        }
        let p0 = [points[i0 * 3], points[i0 * 3 + 1], points[i0 * 3 + 2]];
        let p1 = [points[i1 * 3], points[i1 * 3 + 1], points[i1 * 3 + 2]];
        let p2 = [points[i2 * 3], points[i2 * 3 + 1], points[i2 * 3 + 2]];

        let u = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
        let v = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
        let nx = u[1] * v[2] - u[2] * v[1];
        let ny = u[2] * v[0] - u[0] * v[2];
        let nz = u[0] * v[1] - u[1] * v[0];
        let norm = (nx * nx + ny * ny + nz * nz).sqrt();
        if norm < 1e-7 {
            continue;
        }
        let (a, b, c) = (nx / norm, ny / norm, nz / norm);
        let d = -(a * p0[0] + b * p0[1] + c * p0[2]);

        let mut count = 0usize;
        for i in 0..n {
            let dist = (a * points[i * 3] + b * points[i * 3 + 1] + c * points[i * 3 + 2] + d).abs();
            if dist <= thresh {
                count += 1;
            }
        }
        if count > best_count {
            best_count = count;
            best_plane = [a, b, c, d];
        }
    }

    let [a, b, c, d] = best_plane;
    let mut mask = vec![0u8; n];
    let mut final_count = 0usize;
    for i in 0..n {
        let dist = (a * points[i * 3] + b * points[i * 3 + 1] + c * points[i * 3 + 2] + d).abs();
        if dist <= thresh {
            mask[i] = 1;
            final_count += 1;
        }
    }

    RansacPlaneResult {
        plane: best_plane,
        inlier_mask: mask,
        inlier_count: final_count,
    }
}

#[wasm_bindgen]
pub fn filter_by_mask(points: &[f32], mask: &[u8], keep_value: u8) -> Vec<f32> {
    let n = (points.len() / 3).min(mask.len());
    let mut out = Vec::with_capacity(n * 3);
    for i in 0..n {
        if mask[i] == keep_value {
            out.extend_from_slice(&points[i * 3..i * 3 + 3]);
        }
    }
    out
}

// ============================================================================
// 5. Real-Time Horn Closed-Form Quaternion ICP Step
// ============================================================================
#[wasm_bindgen]
pub struct IcpStepResult {
    transformed_source: Vec<f32>,
    rmse: f32,
    matched_count: usize,
    delta_angle_deg: f32,
    delta_trans: f32,
}

#[wasm_bindgen]
impl IcpStepResult {
    pub fn transformed_source(&self) -> Vec<f32> {
        self.transformed_source.clone()
    }
    pub fn rmse(&self) -> f32 {
        self.rmse
    }
    pub fn matched_count(&self) -> usize {
        self.matched_count
    }
    pub fn delta_angle_deg(&self) -> f32 {
        self.delta_angle_deg
    }
    pub fn delta_trans(&self) -> f32 {
        self.delta_trans
    }
}

fn quat_to_rot(qw: f64, qx: f64, qy: f64, qz: f64) -> [[f64; 3]; 3] {
    [
        [
            1.0 - 2.0 * (qy * qy + qz * qz),
            2.0 * (qx * qy - qw * qz),
            2.0 * (qx * qz + qw * qy),
        ],
        [
            2.0 * (qx * qy + qw * qz),
            1.0 - 2.0 * (qx * qx + qz * qz),
            2.0 * (qy * qz - qw * qx),
        ],
        [
            2.0 * (qx * qz - qw * qy),
            2.0 * (qy * qz + qw * qx),
            1.0 - 2.0 * (qx * qx + qy * qy),
        ],
    ]
}

#[inline]
fn eval_rigid_cost(
    tree: &KdTree3D<'_>,
    samples: &[[f64; 3]],
    rot: &[[f64; 3]; 3],
    trans: &[f64; 3],
    max_d2: f32,
) -> (f64, f64, usize) {
    let mut trunc_sum = 0.0f64;
    let mut inlier_sq_sum = 0.0f64;
    let mut inlier_cnt = 0usize;
    for p in samples {
        let tx = (rot[0][0] * p[0] + rot[0][1] * p[1] + rot[0][2] * p[2] + trans[0]) as f32;
        let ty = (rot[1][0] * p[0] + rot[1][1] * p[1] + rot[1][2] * p[2] + trans[1]) as f32;
        let tz = (rot[2][0] * p[0] + rot[2][1] * p[1] + rot[2][2] * p[2] + trans[2]) as f32;
        if let Some((_, d2)) = tree.nearest_one([tx, ty, tz]) {
            if d2 <= max_d2 {
                trunc_sum += d2 as f64;
                inlier_sq_sum += d2 as f64;
                inlier_cnt += 1;
            } else {
                trunc_sum += max_d2 as f64;
            }
        }
    }
    (trunc_sum, inlier_sq_sum, inlier_cnt)
}

#[wasm_bindgen]
pub fn icp_step(
    source: &[f32],
    target: &[f32],
    max_correspondence_dist: f32,
    max_samples: usize,
) -> IcpStepResult {
    let ns = source.len() / 3;
    let nt = target.len() / 3;
    if ns == 0 || nt == 0 {
        return IcpStepResult {
            transformed_source: source.to_vec(),
            rmse: 0.0,
            matched_count: 0,
            delta_angle_deg: 0.0,
            delta_trans: 0.0,
        };
    }

    let tree = KdTree3D::build(target);
    let max_d2 = max_correspondence_dist * max_correspondence_dist;
    let stride = (ns / max_samples.max(200)).max(1);

    let mut samples: Vec<[f64; 3]> = Vec::with_capacity(ns / stride + 1);
    let mut pairs: Vec<([f64; 3], [f64; 3])> = Vec::with_capacity(ns / stride + 1);
    let mut sq_err_sum = 0.0f64;
    let mut p_mean = [0.0f64; 3];
    let mut q_mean = [0.0f64; 3];

    for i in (0..ns).step_by(stride) {
        let sp = [source[i * 3], source[i * 3 + 1], source[i * 3 + 2]];
        let p = [sp[0] as f64, sp[1] as f64, sp[2] as f64];
        samples.push(p);
        if let Some((t_idx, d2)) = tree.nearest_one(sp) {
            if d2 <= max_d2 {
                let q = [
                    target[t_idx * 3] as f64,
                    target[t_idx * 3 + 1] as f64,
                    target[t_idx * 3 + 2] as f64,
                ];
                p_mean[0] += p[0];
                p_mean[1] += p[1];
                p_mean[2] += p[2];
                q_mean[0] += q[0];
                q_mean[1] += q[1];
                q_mean[2] += q[2];
                sq_err_sum += d2 as f64;
                pairs.push((p, q));
            }
        }
    }

    let m = pairs.len();
    if m < 3 {
        return IcpStepResult {
            transformed_source: source.to_vec(),
            rmse: 0.0,
            matched_count: m,
            delta_angle_deg: 0.0,
            delta_trans: 0.0,
        };
    }

    let inv_m = 1.0 / (m as f64);
    for a in 0..3 {
        p_mean[a] *= inv_m;
        q_mean[a] *= inv_m;
    }

    // Cross-covariance S = sum (p - p_mean)(q - q_mean)^T
    let mut s = [[0.0f64; 3]; 3];
    for (p, q) in &pairs {
        let px = [p[0] - p_mean[0], p[1] - p_mean[1], p[2] - p_mean[2]];
        let qx = [q[0] - q_mean[0], q[1] - q_mean[1], q[2] - q_mean[2]];
        for r in 0..3 {
            for c in 0..3 {
                s[r][c] += px[r] * qx[c];
            }
        }
    }

    // Horn's 4x4 symmetric matrix N
    let (sxx, sxy, sxz) = (s[0][0], s[0][1], s[0][2]);
    let (syx, syy, syz) = (s[1][0], s[1][1], s[1][2]);
    let (szx, szy, szz) = (s[2][0], s[2][1], s[2][2]);

    let n_mat = [
        [sxx + syy + szz, syz - szy, szx - sxz, sxy - syx],
        [syz - szy, sxx - syy - szz, sxy + syx, szx + sxz],
        [szx - sxz, sxy + syx, -sxx + syy - szz, syz + szy],
        [sxy - syx, szx + sxz, syz + szy, -sxx - syy + szz],
    ];

    let mut quat = jacobi_eigen_4x4_max(n_mat);
    let q_norm = (quat[0] * quat[0] + quat[1] * quat[1] + quat[2] * quat[2] + quat[3] * quat[3])
        .sqrt()
        .max(1e-12);
    for v in &mut quat {
        *v /= q_norm;
    }
    if quat[0] < 0.0 {
        for v in &mut quat {
            *v = -*v;
        }
    }
    let (qw, qx, qy, qz) = (quat[0], quat[1], quat[2], quat[3]);
    let angle_rad = 2.0 * qw.clamp(-1.0, 1.0).acos();
    let sin_half = (qx * qx + qy * qy + qz * qz).sqrt();
    let axis = if sin_half > 1e-12 {
        [qx / sin_half, qy / sin_half, qz / sin_half]
    } else {
        [0.0, 0.0, 1.0]
    };
    let dp = [
        q_mean[0] - p_mean[0],
        q_mean[1] - p_mean[1],
        q_mean[2] - p_mean[2],
    ];
    let dp_norm = (dp[0] * dp[0] + dp[1] * dp[1] + dp[2] * dp[2]).sqrt();

    let make_step = |alpha: f64| -> ([[f64; 3]; 3], [f64; 3], f64) {
        let half = 0.5 * (alpha * angle_rad);
        let (cw, sw) = (half.cos(), half.sin());
        let r = quat_to_rot(cw, axis[0] * sw, axis[1] * sw, axis[2] * sw);
        let c_alpha = [
            p_mean[0] + alpha * dp[0],
            p_mean[1] + alpha * dp[1],
            p_mean[2] + alpha * dp[2],
        ];
        let t = [
            c_alpha[0] - (r[0][0] * p_mean[0] + r[0][1] * p_mean[1] + r[0][2] * p_mean[2]),
            c_alpha[1] - (r[1][0] * p_mean[0] + r[1][1] * p_mean[1] + r[1][2] * p_mean[2]),
            c_alpha[2] - (r[2][0] * p_mean[0] + r[2][1] * p_mean[1] + r[2][2] * p_mean[2]),
        ];
        let step_ang = 2.0 * cw.abs().clamp(-1.0, 1.0).acos();
        (r, t, step_ang)
    };

    // Exact Horn unit step (alpha = 1.0)
    let (mut best_rot, mut best_trans, mut best_angle_rad) = make_step(1.0);
    let mut best_inlier_cnt = m;
    let mut best_inlier_sq_sum = sq_err_sum;

    // Geodesic SO(3) x R^3 over-relaxation line search along the Horn descent direction.
    // Eliminates slow tangential sliding along curved manifolds while keeping RMSE strictly
    // non-increasing via truncated nearest-neighbor MSE.
    if angle_rad > 1e-4 || dp_norm > 1e-4 {
        let (mut best_cost, base_sq_sum, base_cnt) =
            eval_rigid_cost(&tree, &samples, &best_rot, &best_trans, max_d2);
        if base_cnt >= 3 {
            best_inlier_sq_sum = base_sq_sum;
            best_inlier_cnt = base_cnt;
        }
        for alpha in [1.6f64, 2.5, 3.8, 5.5] {
            let (cand_rot, cand_trans, cand_ang) = make_step(alpha);
            let (cand_cost, cand_sq_sum, cand_cnt) =
                eval_rigid_cost(&tree, &samples, &cand_rot, &cand_trans, max_d2);
            if cand_cnt >= 3 && cand_cost < best_cost {
                best_cost = cand_cost;
                best_rot = cand_rot;
                best_trans = cand_trans;
                best_angle_rad = cand_ang;
                best_inlier_sq_sum = cand_sq_sum;
                best_inlier_cnt = cand_cnt;
            } else {
                break;
            }
        }
    }

    let mut transformed = Vec::with_capacity(ns * 3);
    for i in 0..ns {
        let px = source[i * 3] as f64;
        let py = source[i * 3 + 1] as f64;
        let pz = source[i * 3 + 2] as f64;
        let nx = best_rot[0][0] * px + best_rot[0][1] * py + best_rot[0][2] * pz + best_trans[0];
        let ny = best_rot[1][0] * px + best_rot[1][1] * py + best_rot[1][2] * pz + best_trans[1];
        let nz = best_rot[2][0] * px + best_rot[2][1] * py + best_rot[2][2] * pz + best_trans[2];
        transformed.push(nx as f32);
        transformed.push(ny as f32);
        transformed.push(nz as f32);
    }

    let delta_angle_deg = (best_angle_rad as f32).to_degrees();
    let delta_trans = ((best_trans[0] * best_trans[0]
        + best_trans[1] * best_trans[1]
        + best_trans[2] * best_trans[2])
        .sqrt()) as f32;
    let rmse = (best_inlier_sq_sum / (best_inlier_cnt.max(1) as f64)).sqrt() as f32;

    IcpStepResult {
        transformed_source: transformed,
        rmse,
        matched_count: best_inlier_cnt,
        delta_angle_deg,
        delta_trans,
    }
}

// ============================================================================
// 6. Native PLY (ASCII + Binary Little-Endian), PCD (ASCII), and XYZ Parser
// ============================================================================
#[wasm_bindgen]
pub struct ParsedPointCloud {
    points: Vec<f32>,
    colors: Vec<f32>,
    has_colors: bool,
}

#[wasm_bindgen]
impl ParsedPointCloud {
    pub fn points(&self) -> Vec<f32> {
        self.points.clone()
    }
    pub fn colors(&self) -> Vec<f32> {
        self.colors.clone()
    }
    pub fn has_colors(&self) -> bool {
        self.has_colors
    }
}

#[derive(Clone, Copy)]
enum PlyScalar {
    I8,
    U8,
    I16,
    U16,
    I32,
    U32,
    F32,
    F64,
}

impl PlyScalar {
    fn from_name(s: &str) -> Option<Self> {
        match s {
            "char" | "int8" => Some(Self::I8),
            "uchar" | "uint8" => Some(Self::U8),
            "short" | "int16" => Some(Self::I16),
            "ushort" | "uint16" => Some(Self::U16),
            "int" | "int32" => Some(Self::I32),
            "uint" | "uint32" => Some(Self::U32),
            "float" | "float32" => Some(Self::F32),
            "double" | "float64" => Some(Self::F64),
            _ => None,
        }
    }

    fn byte_len(self) -> usize {
        match self {
            Self::I8 | Self::U8 => 1,
            Self::I16 | Self::U16 => 2,
            Self::I32 | Self::U32 | Self::F32 => 4,
            Self::F64 => 8,
        }
    }

    fn read_le_f32(self, buf: &[u8]) -> f32 {
        match self {
            Self::I8 => (buf[0] as i8) as f32,
            Self::U8 => buf[0] as f32,
            Self::I16 => i16::from_le_bytes([buf[0], buf[1]]) as f32,
            Self::U16 => u16::from_le_bytes([buf[0], buf[1]]) as f32,
            Self::I32 => i32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as f32,
            Self::U32 => u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as f32,
            Self::F32 => f32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]),
            Self::F64 => f64::from_le_bytes([
                buf[0], buf[1], buf[2], buf[3], buf[4], buf[5], buf[6], buf[7],
            ]) as f32,
        }
    }
}

#[wasm_bindgen]
pub fn parse_point_cloud_bytes(bytes: &[u8]) -> Result<ParsedPointCloud, String> {
    if bytes.starts_with(b"ply") {
        parse_ply(bytes)
    } else {
        let text = std::str::from_utf8(bytes)
            .map_err(|_| "Unsupported binary format (expected PLY, ASCII PCD, or XYZ)".to_string())?;
        parse_ascii_pcd_or_xyz(text)
    }
}

fn parse_ply(bytes: &[u8]) -> Result<ParsedPointCloud, String> {
    let header_end = bytes
        .windows(10)
        .position(|w| w == b"end_header")
        .ok_or_else(|| "Invalid PLY: missing end_header".to_string())?;
    let mut data_offset = header_end + 10;
    if data_offset < bytes.len() && bytes[data_offset] == b'\r' {
        data_offset += 1;
    }
    if data_offset < bytes.len() && bytes[data_offset] == b'\n' {
        data_offset += 1;
    }

    let header_str = std::str::from_utf8(&bytes[..header_end])
        .map_err(|_| "Invalid UTF-8 in PLY header".to_string())?;

    let mut is_binary_le = false;
    let mut vertex_count = 0usize;
    let mut in_vertex_element = false;
    let mut props: Vec<(String, PlyScalar)> = Vec::new();

    for line in header_str.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.is_empty() {
            continue;
        }
        match parts[0] {
            "format" if parts.len() >= 2 => {
                if parts[1] == "binary_little_endian" {
                    is_binary_le = true;
                } else if parts[1] != "ascii" {
                    return Err(format!("Unsupported PLY format: {}", parts[1]));
                }
            }
            "element" if parts.len() >= 3 => {
                if parts[1] == "vertex" {
                    in_vertex_element = true;
                    vertex_count = parts[2].parse().unwrap_or(0);
                } else {
                    in_vertex_element = false;
                }
            }
            "property" if in_vertex_element && parts.len() >= 3 => {
                if parts[1] == "list" {
                    continue;
                }
                let scalar = PlyScalar::from_name(parts[1])
                    .ok_or_else(|| format!("Unsupported PLY property type: {}", parts[1]))?;
                props.push((parts[2].to_lowercase(), scalar));
            }
            _ => {}
        }
    }

    if vertex_count == 0 {
        return Err("PLY contains 0 vertices".to_string());
    }

    let idx_x = props.iter().position(|(n, _)| n == "x");
    let idx_y = props.iter().position(|(n, _)| n == "y");
    let idx_z = props.iter().position(|(n, _)| n == "z");
    let (ix, iy, iz) = match (idx_x, idx_y, idx_z) {
        (Some(x), Some(y), Some(z)) => (x, y, z),
        _ => return Err("PLY vertex missing x/y/z properties".to_string()),
    };

    let idx_r = props.iter().position(|(n, _)| n == "red" || n == "r");
    let idx_g = props.iter().position(|(n, _)| n == "green" || n == "g");
    let idx_b = props.iter().position(|(n, _)| n == "blue" || n == "b");
    let has_colors = idx_r.is_some() && idx_g.is_some() && idx_b.is_some();

    let mut points = Vec::with_capacity(vertex_count * 3);
    let mut colors = if has_colors {
        Vec::with_capacity(vertex_count * 3)
    } else {
        Vec::new()
    };

    if is_binary_le {
        let mut offsets = Vec::with_capacity(props.len());
        let mut stride = 0usize;
        for (_, sc) in &props {
            offsets.push(stride);
            stride += sc.byte_len();
        }
        let body = &bytes[data_offset..];
        let avail = body.len() / stride.max(1);
        let count = vertex_count.min(avail);
        for i in 0..count {
            let row = &body[i * stride..(i + 1) * stride];
            let x = props[ix].1.read_le_f32(&row[offsets[ix]..]);
            let y = props[iy].1.read_le_f32(&row[offsets[iy]..]);
            let z = props[iz].1.read_le_f32(&row[offsets[iz]..]);
            if x.is_finite() && y.is_finite() && z.is_finite() {
                points.extend_from_slice(&[x, y, z]);
                if let (Some(ir), Some(ig), Some(ib)) = (idx_r, idx_g, idx_b) {
                    let mut r = props[ir].1.read_le_f32(&row[offsets[ir]..]);
                    let mut g = props[ig].1.read_le_f32(&row[offsets[ig]..]);
                    let mut b = props[ib].1.read_le_f32(&row[offsets[ib]..]);
                    if r > 1.0 || g > 1.0 || b > 1.0 {
                        r /= 255.0;
                        g /= 255.0;
                        b /= 255.0;
                    }
                    colors.extend_from_slice(&[r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0)]);
                }
            }
        }
    } else {
        let body_str = std::str::from_utf8(&bytes[data_offset..])
            .map_err(|_| "Invalid UTF-8 in ASCII PLY body".to_string())?;
        for line in body_str.lines().take(vertex_count) {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() < props.len() {
                continue;
            }
            let x: f32 = cols[ix].parse().unwrap_or(f32::NAN);
            let y: f32 = cols[iy].parse().unwrap_or(f32::NAN);
            let z: f32 = cols[iz].parse().unwrap_or(f32::NAN);
            if x.is_finite() && y.is_finite() && z.is_finite() {
                points.extend_from_slice(&[x, y, z]);
                if let (Some(ir), Some(ig), Some(ib)) = (idx_r, idx_g, idx_b) {
                    let mut r: f32 = cols[ir].parse().unwrap_or(1.0);
                    let mut g: f32 = cols[ig].parse().unwrap_or(1.0);
                    let mut b: f32 = cols[ib].parse().unwrap_or(1.0);
                    if r > 1.0 || g > 1.0 || b > 1.0 {
                        r /= 255.0;
                        g /= 255.0;
                        b /= 255.0;
                    }
                    colors.extend_from_slice(&[r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0)]);
                }
            }
        }
    }

    if points.is_empty() {
        return Err("No finite 3D points parsed from PLY".to_string());
    }
    Ok(ParsedPointCloud {
        points,
        colors,
        has_colors,
    })
}

fn parse_ascii_pcd_or_xyz(text: &str) -> Result<ParsedPointCloud, String> {
    let mut points = Vec::new();
    let mut colors = Vec::new();
    let mut in_pcd_header = text.lines().take(15).any(|l| l.starts_with("DATA "));

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with("//") {
            continue;
        }
        if in_pcd_header {
            if trimmed.starts_with("DATA ascii") {
                in_pcd_header = false;
            } else if trimmed.starts_with("DATA binary") {
                return Err("Binary PCD not supported; please use ASCII PCD or PLY".to_string());
            }
            continue;
        }
        let cols: Vec<&str> = trimmed
            .split(|c: char| c.is_whitespace() || c == ',' || c == ';')
            .filter(|s| !s.is_empty())
            .collect();
        if cols.len() < 3 {
            continue;
        }
        let (Ok(x), Ok(y), Ok(z)) = (
            cols[0].parse::<f32>(),
            cols[1].parse::<f32>(),
            cols[2].parse::<f32>(),
        ) else {
            continue;
        };
        if x.is_finite() && y.is_finite() && z.is_finite() {
            points.extend_from_slice(&[x, y, z]);
            if cols.len() >= 6 {
                if let (Ok(mut r), Ok(mut g), Ok(mut b)) = (
                    cols[3].parse::<f32>(),
                    cols[4].parse::<f32>(),
                    cols[5].parse::<f32>(),
                ) {
                    if r > 1.0 || g > 1.0 || b > 1.0 {
                        r /= 255.0;
                        g /= 255.0;
                        b /= 255.0;
                    }
                    colors.extend_from_slice(&[r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0)]);
                }
            }
        }
    }

    if points.is_empty() {
        return Err("No valid 3D coordinates found in file".to_string());
    }
    let has_colors = colors.len() == points.len();
    if !has_colors {
        colors.clear();
    }
    Ok(ParsedPointCloud {
        points,
        colors,
        has_colors,
    })
}

// ============================================================================
// Unit Tests
// ============================================================================
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_kdtree_exact_nearest() {
        let pts = generate_preset_cloud(0, 800, 0.002, 0.05);
        let tree = KdTree3D::build(&pts);
        let queries = [
            [0.15f32, 0.22, -0.1],
            [-0.6, -0.35, 0.45],
            [0.0, 0.48, 0.0],
        ];
        for q in queries {
            let (kd_idx, kd_d2) = tree.nearest_one(q).unwrap();
            let mut bf_idx = 0;
            let mut bf_d2 = f32::INFINITY;
            for i in 0..(pts.len() / 3) {
                let dx = q[0] - pts[i * 3];
                let dy = q[1] - pts[i * 3 + 1];
                let dz = q[2] - pts[i * 3 + 2];
                let d2 = dx * dx + dy * dy + dz * dz;
                if d2 < bf_d2 {
                    bf_d2 = d2;
                    bf_idx = i;
                }
            }
            assert_eq!(kd_idx, bf_idx);
            assert!((kd_d2 - bf_d2).abs() < 1e-6);
        }
    }

    #[test]
    fn test_voxel_and_sor_filters() {
        let mut pts = generate_preset_cloud(1, 2000, 0.002, 0.0);
        // Inject 5 extreme outliers
        pts.extend_from_slice(&[
            15.0, 15.0, 15.0, -12.0, 9.0, 8.0, 0.0, 20.0, -18.0, 11.0, -14.0, 7.0, -19.0, -19.0, 0.0,
        ]);
        let cleaned = statistical_outlier_removal(&pts, 12, 1.5);
        assert!(cleaned.len() <= 2000 * 3);
        let bounds = compute_bounds(&cleaned);
        assert!(bounds[3] < 5.0 && bounds[0] > -5.0);

        let down = voxel_downsample(&cleaned, 0.08);
        assert!(down.len() < cleaned.len());
        assert!(down.len() >= 90);
    }

    #[test]
    fn test_normals_and_ransac_plane() {
        let mut pts = Vec::new();
        // 300 planar points on y = 0.5
        for ix in -10..10 {
            for iz in -7..8 {
                pts.extend_from_slice(&[ix as f32 * 0.05, 0.5, iz as f32 * 0.05]);
            }
        }
        let nc = estimate_normals_and_curvature(&pts, 12);
        assert_eq!(nc.len(), (pts.len() / 3) * 4);
        // Normal on y=0.5 plane must be parallel to Y axis, curvature ~ 0
        assert!(nc[1].abs() > 0.99);
        assert!(nc[3] < 1e-4);

        // Add 40 non-planar clutter points
        for i in 0..40 {
            pts.extend_from_slice(&[0.1, 1.2 + i as f32 * 0.02, -0.2]);
        }
        let res = ransac_plane_segmentation(&pts, 0.01, 200);
        assert_eq!(res.inlier_count(), 300);
    }

    #[test]
    fn test_horn_icp_convergence() {
        let pair = generate_icp_demo_pair(1500);
        let target = pair.target();
        let mut source = pair.source();
        let mut last_rmse = f32::INFINITY;
        let mut prev_rmse = f32::INFINITY;
        for _ in 0..25 {
            let step = icp_step(&source, &target, 1.5, 1500);
            source = step.transformed_source();
            last_rmse = step.rmse();
            assert!(
                last_rmse <= prev_rmse + 1e-5,
                "ICP RMSE should be non-increasing: {} > {}",
                last_rmse,
                prev_rmse
            );
            prev_rmse = last_rmse;
        }
        assert!(
            last_rmse < 0.01,
            "ICP should converge tightly, got RMSE {}",
            last_rmse
        );
    }

    #[test]
    fn test_parse_ply_and_xyz() {
        let ply = b"ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n0.0 1.0 2.0 255 128 0\n-1.5 0.5 0.25 0 255 64\n2.0 -1.0 0.0 10 20 30\n";
        let parsed = parse_point_cloud_bytes(ply).unwrap();
        assert_eq!(parsed.points().len(), 9);
        assert!(parsed.has_colors());
        assert!((parsed.colors()[0] - 1.0).abs() < 1e-5);
    }
}
