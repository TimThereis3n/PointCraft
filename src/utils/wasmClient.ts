import init, {
  compute_bounds,
  estimate_normals_and_curvature,
  filter_by_mask,
  generate_icp_demo_pair,
  generate_preset_cloud,
  icp_step,
  parse_point_cloud_bytes,
  ransac_plane_segmentation,
  statistical_outlier_removal,
  voxel_downsample,
} from '../wasm-pkg/pointcloud_wasm.js';

export interface CloudBounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  cx: number;
  cy: number;
  cz: number;
  diag: number;
}

export interface TimedResult<T> {
  value: T;
  elapsedMs: number;
}

export interface RansacData {
  planeParams: [number, number, number, number];
  inlierMask: Uint8Array;
  inlierCount: number;
}

export interface IcpStepData {
  transformedSource: Float32Array;
  rmse: number;
  matchedCount: number;
  deltaAngleDeg: number;
  deltaTrans: number;
}

export interface IcpPairData {
  target: Float32Array;
  source: Float32Array;
}

export interface ParsedCloudData {
  points: Float32Array;
  colors: Float32Array | null;
  hasColors: boolean;
}

let initPromise: Promise<void> | null = null;

export async function ensureWasmInitialized(): Promise<number> {
  if (!initPromise) {
    const t0 = performance.now();
    initPromise = init().then(() => undefined);
    await initPromise;
    return performance.now() - t0;
  }
  await initPromise;
  return 0;
}

export function computeCloudBounds(points: Float32Array): CloudBounds {
  const b = compute_bounds(points);
  return {
    minX: b[0],
    minY: b[1],
    minZ: b[2],
    maxX: b[3],
    maxY: b[4],
    maxZ: b[5],
    cx: b[6],
    cy: b[7],
    cz: b[8],
    diag: b[9],
  };
}

export function runGeneratePreset(
  presetId: number,
  pointCount: number,
  noiseStd: number,
  outlierRatio: number,
): TimedResult<Float32Array> {
  const t0 = performance.now();
  const value = generate_preset_cloud(presetId, pointCount, noiseStd, outlierRatio);
  return { value, elapsedMs: performance.now() - t0 };
}

export function runGenerateIcpPair(pointCount: number): TimedResult<IcpPairData> {
  const t0 = performance.now();
  const pair = generate_icp_demo_pair(pointCount);
  try {
    const value: IcpPairData = {
      target: pair.target(),
      source: pair.source(),
    };
    return { value, elapsedMs: performance.now() - t0 };
  } finally {
    pair.free();
  }
}

export function runVoxelDownsample(
  points: Float32Array,
  voxelSize: number,
): TimedResult<Float32Array> {
  const t0 = performance.now();
  const value = voxel_downsample(points, voxelSize);
  return { value, elapsedMs: performance.now() - t0 };
}

export function runSorFilter(
  points: Float32Array,
  kNeighbors: number,
  stdRatio: number,
): TimedResult<Float32Array> {
  const t0 = performance.now();
  const value = statistical_outlier_removal(points, kNeighbors, stdRatio);
  return { value, elapsedMs: performance.now() - t0 };
}

export function runEstimateNormals(
  points: Float32Array,
  kNeighbors: number,
): TimedResult<Float32Array> {
  const t0 = performance.now();
  const value = estimate_normals_and_curvature(points, kNeighbors);
  return { value, elapsedMs: performance.now() - t0 };
}

export function runRansacPlane(
  points: Float32Array,
  distanceThreshold: number,
  iterations: number,
): TimedResult<RansacData> {
  const t0 = performance.now();
  const res = ransac_plane_segmentation(points, distanceThreshold, iterations);
  try {
    const params = res.plane_params();
    const value: RansacData = {
      planeParams: [params[0], params[1], params[2], params[3]],
      inlierMask: res.inlier_mask(),
      inlierCount: res.inlier_count(),
    };
    return { value, elapsedMs: performance.now() - t0 };
  } finally {
    res.free();
  }
}

export function runFilterByMask(
  points: Float32Array,
  mask: Uint8Array,
  keepValue: number,
): TimedResult<Float32Array> {
  const t0 = performance.now();
  const value = filter_by_mask(points, mask, keepValue);
  return { value, elapsedMs: performance.now() - t0 };
}

export function runIcpStep(
  source: Float32Array,
  target: Float32Array,
  maxCorrespondenceDist: number,
  maxSamples: number,
): TimedResult<IcpStepData> {
  const t0 = performance.now();
  const res = icp_step(source, target, maxCorrespondenceDist, maxSamples);
  try {
    const value: IcpStepData = {
      transformedSource: res.transformed_source(),
      rmse: res.rmse(),
      matchedCount: res.matched_count(),
      deltaAngleDeg: res.delta_angle_deg(),
      deltaTrans: res.delta_trans(),
    };
    return { value, elapsedMs: performance.now() - t0 };
  } finally {
    res.free();
  }
}

export function runParsePointCloudBytes(bytes: Uint8Array): TimedResult<ParsedCloudData> {
  const t0 = performance.now();
  const parsed = parse_point_cloud_bytes(bytes);
  try {
    const hasColors = parsed.has_colors();
    const rawColors = hasColors ? parsed.colors() : null;
    const value: ParsedCloudData = {
      points: parsed.points(),
      colors: rawColors && rawColors.length > 0 ? rawColors : null,
      hasColors: Boolean(hasColors && rawColors && rawColors.length > 0),
    };
    return { value, elapsedMs: performance.now() - t0 };
  } finally {
    parsed.free();
  }
}
