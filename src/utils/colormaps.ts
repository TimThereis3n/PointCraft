export type ColorMode = 'height' | 'normal' | 'curvature' | 'ransac' | 'rgb';

// Perceptually crisp height colormap (slate-blue -> cyan -> sea-mint -> amber -> coral)
// Zero purple/violet hues for precision optical metrology aesthetics.
const HEIGHT_STOPS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0.0, 0.11, 0.29, 0.41],
  [0.25, 0.13, 0.62, 0.74],
  [0.5, 0.18, 0.77, 0.71],
  [0.74, 0.9, 0.66, 0.24],
  [0.9, 0.96, 0.52, 0.21],
  [1.0, 0.88, 0.35, 0.28],
];

// Surface curvature heatmap (cool steel -> bright teal -> amber -> crimson)
const CURVATURE_STOPS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0.0, 0.14, 0.29, 0.37],
  [0.3, 0.18, 0.58, 0.64],
  [0.58, 0.35, 0.82, 0.78],
  [0.8, 0.9, 0.66, 0.24],
  [1.0, 0.94, 0.34, 0.28],
];

export const HEIGHT_GRADIENT_CSS =
  'linear-gradient(90deg, #1c4a69 0%, #219ebd 25%, #2ec4b6 50%, #e5a93c 74%, #f48436 90%, #e05a47 100%)';

export const CURVATURE_GRADIENT_CSS =
  'linear-gradient(90deg, #244a5e 0%, #2e94a3 30%, #59d1c7 58%, #e5a93c 80%, #f05747 100%)';

function sampleStops(
  stops: ReadonlyArray<readonly [number, number, number, number]>,
  tRaw: number,
): [number, number, number] {
  const t = tRaw < 0 ? 0 : tRaw > 1 ? 1 : tRaw;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (t >= a[0] && t <= b[0]) {
      const f = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
      return [
        a[1] + (b[1] - a[1]) * f,
        a[2] + (b[2] - a[2]) * f,
        a[3] + (b[3] - a[3]) * f,
      ];
    }
  }
  const last = stops[stops.length - 1];
  return [last[1], last[2], last[3]];
}

export function buildHeightColors(
  points: Float32Array,
  minY: number,
  maxY: number,
): Float32Array {
  const count = Math.floor(points.length / 3);
  const colors = new Float32Array(count * 3);
  const span = Math.max(1e-5, maxY - minY);
  for (let i = 0; i < count; i++) {
    const t = (points[i * 3 + 1] - minY) / span;
    const [r, g, b] = sampleStops(HEIGHT_STOPS, t);
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  return colors;
}

export function buildNormalColors(normalsAndCurv: Float32Array): Float32Array {
  const count = Math.floor(normalsAndCurv.length / 4);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const nx = normalsAndCurv[i * 4];
    const ny = normalsAndCurv[i * 4 + 1];
    const nz = normalsAndCurv[i * 4 + 2];
    colors[i * 3] = Math.min(1, Math.max(0, nx * 0.5 + 0.5));
    colors[i * 3 + 1] = Math.min(1, Math.max(0, ny * 0.5 + 0.5));
    colors[i * 3 + 2] = Math.min(1, Math.max(0, nz * 0.5 + 0.5));
  }
  return colors;
}

export function buildCurvatureColors(normalsAndCurv: Float32Array): {
  colors: Float32Array;
  maxScale: number;
} {
  const count = Math.floor(normalsAndCurv.length / 4);
  const colors = new Float32Array(count * 3);
  if (count === 0) {
    return { colors, maxScale: 0.05 };
  }

  // Subsample to estimate a robust 96th-percentile scale so edges/grooves pop cleanly.
  const step = Math.max(1, Math.floor(count / 2048));
  const samples: number[] = [];
  for (let i = 0; i < count; i += step) {
    samples.push(normalsAndCurv[i * 4 + 3]);
  }
  samples.sort((a, b) => a - b);
  const p96 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.96))] ?? 0.05;
  const maxScale = Math.max(0.015, p96);

  for (let i = 0; i < count; i++) {
    const curv = normalsAndCurv[i * 4 + 3];
    // Gamma curve brings out subtle phase ripples & chamfer edges.
    const t = Math.pow(Math.min(1, Math.max(0, curv / maxScale)), 0.72);
    const [r, g, b] = sampleStops(CURVATURE_STOPS, t);
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  return { colors, maxScale };
}

export function buildRansacColors(mask: Uint8Array): Float32Array {
  const count = mask.length;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    if (mask[i] === 1) {
      // Plane inliers -> warm amber (#e5a93c)
      colors[i * 3] = 0.898;
      colors[i * 3 + 1] = 0.663;
      colors[i * 3 + 2] = 0.235;
    } else {
      // Workpiece / non-plane -> cyan-teal (#38bdf8)
      colors[i * 3] = 0.22;
      colors[i * 3 + 1] = 0.741;
      colors[i * 3 + 2] = 0.973;
    }
  }
  return colors;
}

export function buildSolidColors(
  count: number,
  r: number,
  g: number,
  b: number,
): Float32Array {
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  return colors;
}

export function serializeAsciiPly(
  points: Float32Array,
  colors?: Float32Array | null,
): Blob {
  const count = Math.floor(points.length / 3);
  const withColors = Boolean(colors && colors.length >= count * 3);
  const lines: string[] = [
    'ply',
    'format ascii 1.0',
    'comment Exported by PointCraft WebAssembly Studio',
    `element vertex ${count}`,
    'property float x',
    'property float y',
    'property float z',
  ];
  if (withColors) {
    lines.push('property uchar red', 'property uchar green', 'property uchar blue');
  }
  lines.push('end_header');

  for (let i = 0; i < count; i++) {
    const x = points[i * 3].toFixed(6);
    const y = points[i * 3 + 1].toFixed(6);
    const z = points[i * 3 + 2].toFixed(6);
    if (withColors && colors) {
      const r = Math.min(255, Math.max(0, Math.round(colors[i * 3] * 255)));
      const g = Math.min(255, Math.max(0, Math.round(colors[i * 3 + 1] * 255)));
      const b = Math.min(255, Math.max(0, Math.round(colors[i * 3 + 2] * 255)));
      lines.push(`${x} ${y} ${z} ${r} ${g} ${b}`);
    } else {
      lines.push(`${x} ${y} ${z}`);
    }
  }
  return new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
}
