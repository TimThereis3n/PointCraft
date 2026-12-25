/* tslint:disable */
/* eslint-disable */

export class IcpPair {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    source(): Float32Array;
    target(): Float32Array;
}

export class IcpStepResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    delta_angle_deg(): number;
    delta_trans(): number;
    matched_count(): number;
    rmse(): number;
    transformed_source(): Float32Array;
}

export class ParsedPointCloud {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    colors(): Float32Array;
    has_colors(): boolean;
    points(): Float32Array;
}

export class RansacPlaneResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    inlier_count(): number;
    inlier_mask(): Uint8Array;
    plane_params(): Float32Array;
}

export function compute_bounds(points: Float32Array | number[]): Float32Array;

export function estimate_normals_and_curvature(points: Float32Array | number[], k_neighbors: number): Float32Array;

export function filter_by_mask(points: Float32Array | number[], mask: Uint8Array | number[], keep_value: number): Float32Array;

export function generate_icp_demo_pair(point_count: number): IcpPair;

export function generate_preset_cloud(preset_id: number, point_count: number, noise_std: number, outlier_ratio: number): Float32Array;

export function icp_step(source: Float32Array | number[], target: Float32Array | number[], max_correspondence_dist: number, max_samples: number): IcpStepResult;

export function parse_point_cloud_bytes(bytes: Uint8Array | number[]): ParsedPointCloud;

export function ransac_plane_segmentation(points: Float32Array | number[], distance_threshold: number, iterations: number): RansacPlaneResult;

export function statistical_outlier_removal(points: Float32Array | number[], k_neighbors: number, std_ratio: number): Float32Array;

export function voxel_downsample(points: Float32Array | number[], voxel_size: number): Float32Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_icppair_free: (a: number, b: number) => void;
    readonly __wbg_icpstepresult_free: (a: number, b: number) => void;
    readonly __wbg_parsedpointcloud_free: (a: number, b: number) => void;
    readonly __wbg_ransacplaneresult_free: (a: number, b: number) => void;
    readonly compute_bounds: (a: number, b: number) => [number, number];
    readonly estimate_normals_and_curvature: (a: number, b: number, c: number) => [number, number];
    readonly filter_by_mask: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly generate_icp_demo_pair: (a: number) => number;
    readonly generate_preset_cloud: (a: number, b: number, c: number, d: number) => [number, number];
    readonly icp_step: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly icppair_source: (a: number) => [number, number];
    readonly icppair_target: (a: number) => [number, number];
    readonly icpstepresult_delta_angle_deg: (a: number) => number;
    readonly icpstepresult_delta_trans: (a: number) => number;
    readonly icpstepresult_matched_count: (a: number) => number;
    readonly icpstepresult_rmse: (a: number) => number;
    readonly icpstepresult_transformed_source: (a: number) => [number, number];
    readonly parse_point_cloud_bytes: (a: number, b: number) => [number, number, number];
    readonly parsedpointcloud_colors: (a: number) => [number, number];
    readonly parsedpointcloud_has_colors: (a: number) => number;
    readonly parsedpointcloud_points: (a: number) => [number, number];
    readonly ransac_plane_segmentation: (a: number, b: number, c: number, d: number) => number;
    readonly ransacplaneresult_inlier_count: (a: number) => number;
    readonly ransacplaneresult_inlier_mask: (a: number) => [number, number];
    readonly ransacplaneresult_plane_params: (a: number) => [number, number];
    readonly statistical_outlier_removal: (a: number, b: number, c: number, d: number) => [number, number];
    readonly voxel_downsample: (a: number, b: number, c: number) => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
