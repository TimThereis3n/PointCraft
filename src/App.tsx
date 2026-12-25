import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ChangeEvent,
} from 'react';
import {
  Activity,
  Axis3d,
  Box,
  Cpu,
  Crosshair,
  Download,
  Filter,
  Grid3x3,
  Layers,
  Pause,
  Play,
  RotateCcw,
  Ruler,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  StepForward,
  Trash2,
  Undo2,
  Upload,
} from 'lucide-react';
import {
  PointCloudViewport,
  type CameraCommand,
  type CameraPreset,
  type Vec3,
} from './components/PointCloudViewport';
import { RmseSparkline } from './components/RmseSparkline';
import {
  buildCurvatureColors,
  buildHeightColors,
  buildNormalColors,
  buildRansacColors,
  CURVATURE_GRADIENT_CSS,
  HEIGHT_GRADIENT_CSS,
  serializeAsciiPly,
  type ColorMode,
} from './utils/colormaps';
import {
  computeCloudBounds,
  ensureWasmInitialized,
  runEstimateNormals,
  runFilterByMask,
  runGenerateIcpPair,
  runGeneratePreset,
  runIcpStep,
  runParsePointCloudBytes,
  runRansacPlane,
  runSorFilter,
  runVoxelDownsample,
  type CloudBounds,
  type RansacData,
} from './utils/wasmClient';

type AppMode = 'single' | 'icp';

interface CloudSnapshot {
  points: Float32Array;
  originalColors: Float32Array | null;
  sourceLabel: string;
}

interface ToastState {
  text: string;
  tone: 'info' | 'amber' | 'error';
}

interface IcpMetrics {
  iteration: number;
  rmse: number | null;
  matchedCount: number;
  deltaAngleDeg: number | null;
  deltaTrans: number | null;
  converged: boolean;
}

const PRESET_OPTIONS = [
  { id: 0, label: '非球面光学透镜组件（含参考底面）' },
  { id: 1, label: '环面纽结几何流形 T(3,2)' },
  { id: 2, label: '干涉自由曲面波前' },
] as const;

const COLOR_MODES: ReadonlyArray<{ id: ColorMode; label: string }> = [
  { id: 'height', label: '高程' },
  { id: 'normal', label: '法线' },
  { id: 'curvature', label: '曲率' },
  { id: 'ransac', label: '平面' },
  { id: 'rgb', label: '原色' },
];

export default function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Wasm runtime lifecycle & telemetry
  const [wasmReady, setWasmReady] = useState(false);
  const [wasmError, setWasmError] = useState<string | null>(null);
  const [lastOpLabel, setLastOpLabel] = useState('Wasm 初始化中');
  const [lastOpMs, setLastOpMs] = useState<number | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  // Studio mode & viewport options
  const [mode, setMode] = useState<AppMode>('single');
  const [pointSize, setPointSize] = useState(0.024);
  const [showGrid, setShowGrid] = useState(true);
  const [showAxes, setShowAxes] = useState(true);
  const [cameraCommand, setCameraCommand] = useState<CameraCommand>({
    preset: 'iso',
    nonce: 0,
  });
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  // Single-cloud data & history
  const [presetId, setPresetId] = useState<number>(0);
  const [genPointCount, setGenPointCount] = useState<number>(28000);
  const [genNoiseStd, setGenNoiseStd] = useState<number>(0.008);
  const [genOutlierRatio, setGenOutlierRatio] = useState<number>(0.03);

  const [points, setPoints] = useState<Float32Array | null>(null);
  const [originalColors, setOriginalColors] = useState<Float32Array | null>(null);
  const [sourceLabel, setSourceLabel] = useState<string>('非球面光学透镜组件');
  const [initialSnapshot, setInitialSnapshot] = useState<CloudSnapshot | null>(null);
  const [undoStack, setUndoStack] = useState<CloudSnapshot[]>([]);

  // Derived Wasm geometry attributes (normals, curvature, RANSAC mask)
  const [colorMode, setColorMode] = useState<ColorMode>('height');
  const [normalK, setNormalK] = useState<number>(16);
  const [normalsAndCurv, setNormalsAndCurv] = useState<Float32Array | null>(null);
  const [ransacResult, setRansacResult] = useState<RansacData | null>(null);

  // Operator parameters
  const [voxelSize, setVoxelSize] = useState<number>(0.045);
  const [sorK, setSorK] = useState<number>(14);
  const [sorStdRatio, setSorStdRatio] = useState<number>(1.35);
  const [ransacThresh, setRansacThresh] = useState<number>(0.032);
  const [ransacIters, setRansacIters] = useState<number>(240);

  // Cross-section clipping
  const [clipEnabled, setClipEnabled] = useState<boolean>(false);
  const [clipYRatio, setClipYRatio] = useState<number>(1.0);
  const [clipXRatio, setClipXRatio] = useState<number>(1.0);

  // 3D Point-to-Point Metrology Ruler
  const [measureMode, setMeasureMode] = useState<boolean>(false);
  const [measurePoints, setMeasurePoints] = useState<Vec3[]>([]);

  // Dynamic ICP Registration state
  const [icpPointCount, setIcpPointCount] = useState<number>(24000);
  const [icpTarget, setIcpTarget] = useState<Float32Array | null>(null);
  const [icpSource, setIcpSource] = useState<Float32Array | null>(null);
  const [icpInitialSource, setIcpInitialSource] = useState<Float32Array | null>(null);
  const [icpMaxDist, setIcpMaxDist] = useState<number>(0.65);
  const [icpMaxSamples, setIcpMaxSamples] = useState<number>(2800);
  const [icpRunning, setIcpRunning] = useState<boolean>(false);
  const [icpHistory, setIcpHistory] = useState<number[]>([]);
  const [icpMetrics, setIcpMetrics] = useState<IcpMetrics>({
    iteration: 0,
    rmse: null,
    matchedCount: 0,
    deltaAngleDeg: null,
    deltaTrans: null,
    converged: false,
  });

  // Mutable refs for rAF-driven live ICP animation
  const icpSourceRef = useRef<Float32Array | null>(null);
  const icpTargetRef = useRef<Float32Array | null>(null);
  const icpIterRef = useRef<number>(0);
  const icpParamsRef = useRef({ maxDist: icpMaxDist, maxSamples: icpMaxSamples });
  useEffect(() => {
    icpParamsRef.current = { maxDist: icpMaxDist, maxSamples: icpMaxSamples };
  }, [icpMaxDist, icpMaxSamples]);

  const showToast = useCallback(
    (text: string, tone: ToastState['tone'] = 'info', durationMs = 2800) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      setToast({ text, tone });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, durationMs);
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const triggerCamera = useCallback((preset: CameraPreset) => {
    setCameraCommand((prev) => ({ preset, nonce: prev.nonce + 1 }));
  }, []);

  // Compute bounds for active view via Rust Wasm
  const singleBounds = useMemo<CloudBounds | null>(() => {
    if (!wasmReady || !points || points.length === 0) return null;
    return computeCloudBounds(points);
  }, [wasmReady, points]);

  const icpBounds = useMemo<CloudBounds | null>(() => {
    if (!wasmReady || !icpTarget || icpTarget.length === 0) return null;
    return computeCloudBounds(icpTarget);
  }, [wasmReady, icpTarget]);

  const activeBounds = mode === 'single' ? singleBounds : icpBounds;

  // Derived color buffer & legend metadata for primary cloud
  const { primaryColors, curvMaxScale } = useMemo(() => {
    if (!points || points.length === 0 || !singleBounds) {
      return { primaryColors: null as Float32Array | null, curvMaxScale: 0.05 };
    }
    const count = Math.floor(points.length / 3);
    if (colorMode === 'rgb' && originalColors && originalColors.length === points.length) {
      return { primaryColors: originalColors, curvMaxScale: 0.05 };
    }
    if (
      colorMode === 'normal' &&
      normalsAndCurv &&
      normalsAndCurv.length === count * 4
    ) {
      return { primaryColors: buildNormalColors(normalsAndCurv), curvMaxScale: 0.05 };
    }
    if (
      colorMode === 'curvature' &&
      normalsAndCurv &&
      normalsAndCurv.length === count * 4
    ) {
      const { colors, maxScale } = buildCurvatureColors(normalsAndCurv);
      return { primaryColors: colors, curvMaxScale: maxScale };
    }
    if (
      colorMode === 'ransac' &&
      ransacResult &&
      ransacResult.inlierMask.length === count
    ) {
      return {
        primaryColors: buildRansacColors(ransacResult.inlierMask),
        curvMaxScale: 0.05,
      };
    }
    return {
      primaryColors: buildHeightColors(points, singleBounds.minY, singleBounds.maxY),
      curvMaxScale: 0.05,
    };
  }, [points, singleBounds, colorMode, originalColors, normalsAndCurv, ransacResult]);

  // Clear derived buffers when point coordinates change
  const clearDerivedAnalysis = useCallback(() => {
    setNormalsAndCurv(null);
    setRansacResult(null);
    setColorMode((prev) =>
      prev === 'normal' || prev === 'curvature' || prev === 'ransac' ? 'height' : prev,
    );
  }, []);

  // Load procedural preset cloud
  const loadPresetCloud = useCallback(
    (
      nextPresetId: number,
      count: number,
      noise: number,
      outliers: number,
      resetCam = true,
    ) => {
      const res = runGeneratePreset(nextPresetId, count, noise, outliers);
      const label =
        PRESET_OPTIONS.find((p) => p.id === nextPresetId)?.label ?? `预设 #${nextPresetId}`;
      const snap: CloudSnapshot = {
        points: res.value,
        originalColors: null,
        sourceLabel: label,
      };
      setPoints(res.value);
      setOriginalColors(null);
      setSourceLabel(label);
      setInitialSnapshot(snap);
      setUndoStack([]);
      setNormalsAndCurv(null);
      setRansacResult(null);
      setColorMode('height');
      setMeasurePoints([]);
      setClipYRatio(1.0);
      setClipXRatio(1.0);
      setLastOpLabel('生成预设点云');
      setLastOpMs(res.elapsedMs);
      if (resetCam) {
        triggerCamera('iso');
      }
    },
    [triggerCamera],
  );

  // Initialize Wasm and load initial Aspheric Optical Lens Assembly
  useEffect(() => {
    let cancelled = false;
    ensureWasmInitialized()
      .then((initMs) => {
        if (cancelled) return;
        setWasmReady(true);
        const res = runGeneratePreset(0, 28000, 0.008, 0.03);
        const snap: CloudSnapshot = {
          points: res.value,
          originalColors: null,
          sourceLabel: PRESET_OPTIONS[0].label,
        };
        setPoints(res.value);
        setOriginalColors(null);
        setSourceLabel(PRESET_OPTIONS[0].label);
        setInitialSnapshot(snap);
        setLastOpLabel('Rust Wasm 就绪');
        setLastOpMs(res.elapsedMs + initMs);
        setCameraCommand({ preset: 'iso', nonce: 1 });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setWasmError(`Wasm 模块加载失败: ${msg}`);
        setLastOpLabel('Wasm 加载失败');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load ICP Dual-View Demo Pair
  const loadIcpDemo = useCallback(
    (count = icpPointCount, switchMode = true) => {
      setIcpRunning(false);
      const res = runGenerateIcpPair(count);
      const targetCopy = res.value.target;
      const sourceCopy = res.value.source;
      const initialSrc = new Float32Array(sourceCopy);

      icpTargetRef.current = targetCopy;
      icpSourceRef.current = sourceCopy;
      icpIterRef.current = 0;

      setIcpTarget(targetCopy);
      setIcpSource(sourceCopy);
      setIcpInitialSource(initialSrc);
      setIcpHistory([]);
      setIcpMetrics({
        iteration: 0,
        rmse: null,
        matchedCount: 0,
        deltaAngleDeg: null,
        deltaTrans: null,
        converged: false,
      });
      setMeasurePoints([]);
      setLastOpLabel('加载双视角错位点云');
      setLastOpMs(res.elapsedMs);
      if (switchMode) {
        setMode('icp');
      }
      triggerCamera('iso');
      showToast(
        `已加载双视角错位扫描（${(count).toLocaleString()} 点/视角），点击播放观察实时收敛`,
        'amber',
      );
    },
    [icpPointCount, triggerCamera, showToast],
  );

  // Switch between Single Geometry & Live ICP mode
  const handleSwitchMode = useCallback(
    (nextMode: AppMode) => {
      if (nextMode === mode) return;
      if (nextMode === 'icp') {
        if (!icpTarget && wasmReady) {
          loadIcpDemo(icpPointCount, true);
          return;
        }
        setMode('icp');
        setMeasurePoints([]);
        triggerCamera('iso');
      } else {
        setIcpRunning(false);
        setMode('single');
        setMeasurePoints([]);
        triggerCamera('iso');
      }
    },
    [mode, icpTarget, wasmReady, icpPointCount, loadIcpDemo, triggerCamera],
  );

  // Perform a single Horn Closed-Form Quaternion ICP iteration
  const executeSingleIcpStep = useCallback((): boolean => {
    const src = icpSourceRef.current;
    const tgt = icpTargetRef.current;
    if (!src || !tgt) return false;

    const { maxDist, maxSamples } = icpParamsRef.current;
    const res = runIcpStep(src, tgt, maxDist, maxSamples);
    const step = res.value;

    icpSourceRef.current = step.transformedSource;
    icpIterRef.current += 1;
    const iter = icpIterRef.current;
    const converged = iter >= 6 && step.deltaAngleDeg < 0.02 && step.deltaTrans < 0.00025;

    setIcpSource(step.transformedSource);
    setIcpHistory((prev) => {
      const next = [...prev, step.rmse];
      return next.length > 140 ? next.slice(next.length - 140) : next;
    });
    setIcpMetrics({
      iteration: iter,
      rmse: step.rmse,
      matchedCount: step.matchedCount,
      deltaAngleDeg: step.deltaAngleDeg,
      deltaTrans: step.deltaTrans,
      converged,
    });
    setLastOpLabel(`ICP #${iter}`);
    setLastOpMs(res.elapsedMs);
    return converged;
  }, []);

  // Animation loop for continuous live ICP registration
  useEffect(() => {
    if (!icpRunning || mode !== 'icp') return;
    let rafId = 0;
    let cancelled = false;

    const tick = () => {
      if (cancelled) return;
      const converged = executeSingleIcpStep();
      if (converged || icpIterRef.current >= 90) {
        setIcpRunning(false);
        showToast(
          converged
            ? `ICP 已在第 ${icpIterRef.current} 步高精度收敛`
            : '已达到最大演示迭代步数（90 步）',
          'info',
        );
        return;
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [icpRunning, mode, executeSingleIcpStep, showToast]);

  const handleResetIcpPose = useCallback(() => {
    if (!icpInitialSource) return;
    setIcpRunning(false);
    const restored = new Float32Array(icpInitialSource);
    icpSourceRef.current = restored;
    icpIterRef.current = 0;
    setIcpSource(restored);
    setIcpHistory([]);
    setIcpMetrics({
      iteration: 0,
      rmse: null,
      matchedCount: 0,
      deltaAngleDeg: null,
      deltaTrans: null,
      converged: false,
    });
    showToast('已重置源点云初始错位姿态', 'info', 2000);
  }, [icpInitialSource, showToast]);

  // Undo & Reset helpers for Single-Cloud mode
  const pushUndo = useCallback(() => {
    if (!points) return;
    setUndoStack((prev) => [
      ...prev.slice(-11),
      { points, originalColors, sourceLabel },
    ]);
  }, [points, originalColors, sourceLabel]);

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setPoints(last.points);
      setOriginalColors(last.originalColors);
      setSourceLabel(last.sourceLabel);
      clearDerivedAnalysis();
      setMeasurePoints([]);
      showToast('已撤销上一步几何操作', 'info', 1800);
      return prev.slice(0, -1);
    });
  }, [clearDerivedAnalysis, showToast]);

  const handleResetCloud = useCallback(() => {
    if (!initialSnapshot) return;
    setPoints(initialSnapshot.points);
    setOriginalColors(initialSnapshot.originalColors);
    setSourceLabel(initialSnapshot.sourceLabel);
    setUndoStack([]);
    clearDerivedAnalysis();
    setMeasurePoints([]);
    setClipYRatio(1.0);
    setClipXRatio(1.0);
    triggerCamera('iso');
    showToast('已重置到原始点云', 'info', 1800);
  }, [initialSnapshot, clearDerivedAnalysis, triggerCamera, showToast]);

  // File Import (.ply / .pcd / .xyz)
  const importPointCloudFile = useCallback(
    async (file: File) => {
      if (!wasmReady) return;
      try {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const res = runParsePointCloudBytes(bytes);
        const parsed = res.value;
        const count = Math.floor(parsed.points.length / 3);
        if (count === 0) {
          showToast('文件中未解析到有效三维点坐标', 'error');
          return;
        }
        const snap: CloudSnapshot = {
          points: parsed.points,
          originalColors: parsed.hasColors ? parsed.colors : null,
          sourceLabel: file.name,
        };
        setMode('single');
        setIcpRunning(false);
        setPoints(parsed.points);
        setOriginalColors(parsed.hasColors ? parsed.colors : null);
        setSourceLabel(file.name);
        setInitialSnapshot(snap);
        setUndoStack([]);
        setNormalsAndCurv(null);
        setRansacResult(null);
        setColorMode(parsed.hasColors ? 'rgb' : 'height');
        setMeasurePoints([]);
        setClipYRatio(1.0);
        setClipXRatio(1.0);
        setLastOpLabel(`解析 ${file.name}`);
        setLastOpMs(res.elapsedMs);
        triggerCamera('iso');
        showToast(
          `成功导入 ${file.name}（${count.toLocaleString()} 点${parsed.hasColors ? '，含 RGB' : ''}）`,
          'info',
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`文件解析失败：${msg}`, 'error', 4200);
      }
    },
    [wasmReady, triggerCamera, showToast],
  );

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void importPointCloudFile(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void importPointCloudFile(file);
    }
  };

  // Export current cloud as ASCII .ply
  const handleExportPly = () => {
    const exportPts = mode === 'single' ? points : icpSource;
    if (!exportPts || exportPts.length === 0) return;
    const exportCols = mode === 'single' ? primaryColors : null;
    const blob = serializeAsciiPly(exportPts, exportCols);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeName =
      mode === 'single'
        ? `pointcraft_${Math.floor(exportPts.length / 3)}pts.ply`
        : `pointcraft_icp_iter${icpMetrics.iteration}.ply`;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${safeName}`, 'info', 2200);
  };

  // Switch Color Mode (auto-computing normals/RANSAC via Wasm when needed)
  const handleSelectColorMode = useCallback(
    (next: ColorMode) => {
      if (!points || points.length === 0) return;
      const count = Math.floor(points.length / 3);

      if (next === 'rgb') {
        if (!originalColors || originalColors.length !== points.length) {
          showToast('当前点云不包含原始 RGB 颜色通道', 'amber', 2200);
          return;
        }
        setColorMode('rgb');
        return;
      }

      if (next === 'normal' || next === 'curvature') {
        if (!normalsAndCurv || normalsAndCurv.length !== count * 4) {
          const res = runEstimateNormals(points, normalK);
          setNormalsAndCurv(res.value);
          setLastOpLabel(`PCA 法线/曲率 (k=${normalK})`);
          setLastOpMs(res.elapsedMs);
        }
        setColorMode(next);
        return;
      }

      if (next === 'ransac') {
        if (!ransacResult || ransacResult.inlierMask.length !== count) {
          const res = runRansacPlane(points, ransacThresh, ransacIters);
          setRansacResult(res.value);
          setLastOpLabel('RANSAC 平面拟合');
          setLastOpMs(res.elapsedMs);
        }
        setColorMode('ransac');
        return;
      }

      setColorMode('height');
    },
    [
      points,
      originalColors,
      normalsAndCurv,
      normalK,
      ransacResult,
      ransacThresh,
      ransacIters,
      showToast,
    ],
  );

  // Operator 1: Voxel Grid Downsampling
  const handleApplyVoxel = () => {
    if (!points || points.length === 0) return;
    const before = Math.floor(points.length / 3);
    pushUndo();
    const res = runVoxelDownsample(points, voxelSize);
    const after = Math.floor(res.value.length / 3);
    setPoints(res.value);
    setOriginalColors(null);
    clearDerivedAnalysis();
    setMeasurePoints([]);
    setLastOpLabel(`体素下采样 ${before.toLocaleString()}→${after.toLocaleString()}`);
    setLastOpMs(res.elapsedMs);
    const ratio = before > 0 ? ((1 - after / before) * 100).toFixed(1) : '0.0';
    showToast(
      `体素下采样完成：${before.toLocaleString()} → ${after.toLocaleString()} 点（精简 ${ratio}%）`,
      'info',
    );
  };

  // Operator 2: Statistical Outlier Removal (SOR)
  const handleApplySor = () => {
    if (!points || points.length === 0) return;
    const before = Math.floor(points.length / 3);
    pushUndo();
    const res = runSorFilter(points, sorK, sorStdRatio);
    const after = Math.floor(res.value.length / 3);
    const removed = before - after;
    setPoints(res.value);
    setOriginalColors(null);
    clearDerivedAnalysis();
    setMeasurePoints([]);
    setLastOpLabel(`SOR 滤波 -${removed.toLocaleString()} 点`);
    setLastOpMs(res.elapsedMs);
    showToast(
      `SOR 统计去噪完成：剔除 ${removed.toLocaleString()} 个离群噪点`,
      'info',
    );
  };

  // Operator 3: Estimate Normals & Curvature explicitly
  const handleComputeNormals = () => {
    if (!points || points.length === 0) return;
    const res = runEstimateNormals(points, normalK);
    setNormalsAndCurv(res.value);
    if (colorMode !== 'normal' && colorMode !== 'curvature') {
      setColorMode('normal');
    }
    setLastOpLabel(`PCA 法线估计 (k=${normalK})`);
    setLastOpMs(res.elapsedMs);
    showToast(`已完成 PCA 表面法线与曲率估计（k=${normalK}）`, 'info');
  };

  // Operator 4: RANSAC Plane Detection & Removal
  const handleDetectPlane = () => {
    if (!points || points.length === 0) return;
    const res = runRansacPlane(points, ransacThresh, ransacIters);
    setRansacResult(res.value);
    setColorMode('ransac');
    const total = Math.floor(points.length / 3);
    const pct = total > 0 ? ((res.value.inlierCount / total) * 100).toFixed(1) : '0.0';
    setLastOpLabel(`RANSAC 平面 (${pct}%)`);
    setLastOpMs(res.elapsedMs);
    showToast(
      `检测到主导平面：${res.value.inlierCount.toLocaleString()} 个内点（${pct}%）`,
      'amber',
    );
  };

  const handleRemovePlane = () => {
    if (!points || points.length === 0) return;
    const total = Math.floor(points.length / 3);
    let mask =
      ransacResult && ransacResult.inlierMask.length === total
        ? ransacResult.inlierMask
        : null;
    let totalMs = 0;

    if (!mask) {
      const detect = runRansacPlane(points, ransacThresh, ransacIters);
      mask = detect.value.inlierMask;
      totalMs += detect.elapsedMs;
    }

    pushUndo();
    const filtered = runFilterByMask(points, mask, 0);
    totalMs += filtered.elapsedMs;
    const after = Math.floor(filtered.value.length / 3);
    const removed = total - after;

    setPoints(filtered.value);
    setOriginalColors(null);
    clearDerivedAnalysis();
    setMeasurePoints([]);
    setLastOpLabel(`剔除底面 -${removed.toLocaleString()} 点`);
    setLastOpMs(totalMs);
    showToast(
      `已一键剔除平面 ${removed.toLocaleString()} 点，保留工件主体 ${after.toLocaleString()} 点`,
      'info',
    );
  };

  // Metrology point picking handler
  const handleMeasurePick = useCallback((pt: Vec3) => {
    setMeasurePoints((prev) => {
      if (prev.length >= 2) {
        return [pt];
      }
      return [...prev, pt];
    });
  }, []);

  // Computed metrology deltas
  const measureDelta = useMemo(() => {
    if (measurePoints.length < 2) return null;
    const a = measurePoints[0];
    const b = measurePoints[1];
    const dx = Math.abs(b[0] - a[0]);
    const dy = Math.abs(b[1] - a[1]);
    const dz = Math.abs(b[2] - a[2]);
    const dist = Math.hypot(dx, dy, dz);
    return { dx, dy, dz, dist };
  }, [measurePoints]);

  // Cross-section absolute thresholds
  const clipYMax = activeBounds
    ? activeBounds.minY + (activeBounds.maxY - activeBounds.minY) * clipYRatio
    : 10;
  const clipXMax = activeBounds
    ? activeBounds.minX + (activeBounds.maxX - activeBounds.minX) * clipXRatio
    : 10;
  const clipYActive = clipEnabled && clipYRatio < 0.999;
  const clipXActive = clipEnabled && clipXRatio < 0.999;

  const activePointCount =
    mode === 'single'
      ? Math.floor((points?.length ?? 0) / 3)
      : Math.floor((icpTarget?.length ?? 0) / 3) +
        Math.floor((icpSource?.length ?? 0) / 3);

  const hasRgb = Boolean(
    points && originalColors && originalColors.length === points.length,
  );

  return (
    <div className="workbench-shell">
      {/* ==================== TOP HEADER TOOLBAR ==================== */}
      <header className="workbench-header">
        <div className="brand-group">
          <div className="brand-mark" aria-hidden="true">
            <Box size={15} strokeWidth={2} />
          </div>
          <div className="brand-title-wrap">
            <h1 className="brand-title">PointCraft</h1>
            <span className="brand-subtitle">3D 点云在线工作台</span>
          </div>
        </div>

        <nav className="mode-switch" aria-label="工作模式切换">
          <button
            id="mode-single-btn"
            type="button"
            className={`mode-tab${mode === 'single' ? ' is-active' : ''}`}
            onClick={() => handleSwitchMode('single')}
          >
            <Layers size={13} />
            单云几何处理
          </button>
          <button
            id="mode-icp-btn"
            type="button"
            className={`mode-tab${mode === 'icp' ? ' is-active-icp' : ''}`}
            onClick={() => handleSwitchMode('icp')}
          >
            <Activity size={13} />
            动态 ICP 配准
          </button>
        </nav>

        <div className="header-actions">
          {/* Camera Presets */}
          <button
            id="cam-front-btn"
            type="button"
            className="tool-btn view-preset"
            onClick={() => triggerCamera('front')}
            title="正视图"
          >
            正视
          </button>
          <button
            id="cam-top-btn"
            type="button"
            className="tool-btn view-preset"
            onClick={() => triggerCamera('top')}
            title="俯视图"
          >
            俯视
          </button>
          <button
            id="cam-side-btn"
            type="button"
            className="tool-btn view-preset"
            onClick={() => triggerCamera('side')}
            title="侧视图"
          >
            侧视
          </button>
          <button
            id="cam-iso-btn"
            type="button"
            className="tool-btn view-preset"
            onClick={() => triggerCamera('iso')}
            title="等轴测重置视角"
          >
            <Crosshair size={12} />
            等轴
          </button>

          <span className="toolbar-divider" aria-hidden="true" />

          {/* Grid / Axes / Ruler toggles */}
          <button
            id="toggle-grid-btn"
            type="button"
            className={`tool-btn icon-only${showGrid ? ' is-active' : ''}`}
            onClick={() => setShowGrid((v) => !v)}
            title="切换参考网格"
            aria-label="切换参考网格"
          >
            <Grid3x3 size={14} />
          </button>
          <button
            id="toggle-axes-btn"
            type="button"
            className={`tool-btn icon-only${showAxes ? ' is-active' : ''}`}
            onClick={() => setShowAxes((v) => !v)}
            title="切换 XYZ 坐标轴"
            aria-label="切换 XYZ 坐标轴"
          >
            <Axis3d size={14} />
          </button>
          <button
            id="toggle-measure-btn"
            type="button"
            className={`tool-btn${measureMode ? ' is-active-amber' : ''}`}
            onClick={() => {
              setMeasureMode((v) => !v);
              if (measureMode) setMeasurePoints([]);
            }}
            title="三维点对点测距模式"
          >
            <Ruler size={13} />
            测距
          </button>

          <span className="toolbar-divider" aria-hidden="true" />

          {/* Undo / Reset / Export */}
          {mode === 'single' && (
            <>
              <button
                id="undo-btn"
                type="button"
                className="tool-btn icon-only"
                disabled={undoStack.length === 0}
                onClick={handleUndo}
                title="撤销上一步"
                aria-label="撤销上一步"
              >
                <Undo2 size={14} />
              </button>
              <button
                id="reset-cloud-btn"
                type="button"
                className="tool-btn icon-only"
                disabled={!initialSnapshot}
                onClick={handleResetCloud}
                title="重置为原始点云"
                aria-label="重置为原始点云"
              >
                <RotateCcw size={14} />
              </button>
            </>
          )}

          <button
            id="export-ply-btn"
            type="button"
            className="tool-btn"
            disabled={!wasmReady || activePointCount === 0}
            onClick={handleExportPly}
            title="导出当前点云为 ASCII .ply"
          >
            <Download size={13} />
            导出 PLY
          </button>

          <div
            id="wasm-telemetry-badge"
            className={`telemetry-badge${wasmError ? ' is-error' : ''}`}
            title={lastOpLabel}
          >
            <Cpu size={12} />
            <span>
              Rust Wasm · {lastOpMs !== null ? `${lastOpMs.toFixed(1)} ms` : '—'}
            </span>
          </div>
        </div>
      </header>

      {/* ==================== 3D VIEWPORT ==================== */}
      <main
        className="viewport-region"
        onDragOver={(e) => {
          e.preventDefault();
          if (!isDraggingFile) setIsDraggingFile(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setIsDraggingFile(false);
        }}
        onDrop={handleDrop}
      >
        <PointCloudViewport
          mode={mode}
          primaryPoints={points}
          primaryColors={primaryColors}
          icpTarget={icpTarget}
          icpSource={icpSource}
          bounds={activeBounds}
          pointSize={pointSize}
          showGrid={showGrid}
          showAxes={showAxes}
          clipEnabled={clipEnabled}
          clipYMax={clipYMax}
          clipXMax={clipXMax}
          clipYActive={clipYActive}
          clipXActive={clipXActive}
          measureMode={measureMode}
          measurePoints={measurePoints}
          onMeasurePick={handleMeasurePick}
          cameraCommand={cameraCommand}
        />

        {/* Loading / Fatal Wasm Error Overlay */}
        {(!wasmReady || wasmError) && (
          <div className="viewport-loading">
            <Cpu size={22} color={wasmError ? '#e05a47' : '#38bdf8'} />
            <span>{wasmError ?? '正在加载 Rust WebAssembly 几何核心…'}</span>
          </div>
        )}

        {/* Drag & Drop File Overlay */}
        {isDraggingFile && (
          <div className="drop-overlay">
            <Upload size={26} color="#38bdf8" />
            <div className="drop-overlay-title">释放以导入三维点云文件</div>
            <div className="drop-overlay-hint">
              支持 PLY（ASCII / Binary LE）、ASCII PCD 与 XYZ 格式
            </div>
          </div>
        )}

        {/* Minimal Top-Left Viewport HUD */}
        {wasmReady && activeBounds && (
          <div className="hud-top-left">
            <div className="hud-stats-line">
              <span className="hud-stat">
                <span>点数</span>
                <strong>{activePointCount.toLocaleString()}</strong>
              </span>
              <span className="hud-stat-sep" />
              <span className="hud-stat">
                <span>包络</span>
                <strong>
                  {(activeBounds.maxX - activeBounds.minX).toFixed(2)}×
                  {(activeBounds.maxY - activeBounds.minY).toFixed(2)}×
                  {(activeBounds.maxZ - activeBounds.minZ).toFixed(2)}
                </strong>
              </span>
              <span className="hud-stat-sep" />
              <span className="hud-stat">
                <span>{mode === 'single' ? sourceLabel : '双视角 ICP 配准'}</span>
              </span>
            </div>

            {mode === 'single' && colorMode === 'height' && (
              <div className="hud-legend-bar">
                <span>高程 Y</span>
                <span className="mono">{activeBounds.minY.toFixed(2)}</span>
                <span
                  className="legend-gradient"
                  style={{ background: HEIGHT_GRADIENT_CSS }}
                />
                <span className="mono">{activeBounds.maxY.toFixed(2)}</span>
              </div>
            )}

            {mode === 'single' && colorMode === 'curvature' && (
              <div className="hud-legend-bar">
                <span>表面曲率</span>
                <span className="mono">0.000</span>
                <span
                  className="legend-gradient"
                  style={{ background: CURVATURE_GRADIENT_CSS }}
                />
                <span className="mono">{curvMaxScale.toFixed(3)}</span>
              </div>
            )}

            {mode === 'single' && colorMode === 'normal' && (
              <div className="hud-legend-bar">
                <span>PCA 法线 RGB</span>
                <span className="mono" style={{ color: '#f07167' }}>
                  X
                </span>
                <span className="mono" style={{ color: '#59d1c7' }}>
                  Y
                </span>
                <span className="mono" style={{ color: '#38bdf8' }}>
                  Z
                </span>
              </div>
            )}

            {mode === 'single' && colorMode === 'ransac' && ransacResult && (
              <div className="hud-legend-bar">
                <span className="icp-legend-item">
                  <span
                    className="legend-swatch"
                    style={{ background: '#e5a93c' }}
                  />
                  平面内点 ({ransacResult.inlierCount.toLocaleString()})
                </span>
                <span className="icp-legend-item">
                  <span
                    className="legend-swatch"
                    style={{ background: '#38bdf8' }}
                  />
                  工件主体 (
                  {(
                    Math.floor((points?.length ?? 0) / 3) - ransacResult.inlierCount
                  ).toLocaleString()}
                  )
                </span>
              </div>
            )}

            {mode === 'icp' && (
              <div className="hud-legend-bar">
                <span className="icp-legend-item">
                  <span
                    className="legend-swatch"
                    style={{ background: '#38bdf8' }}
                  />
                  Target 参考点云
                </span>
                <span className="icp-legend-item">
                  <span
                    className="legend-swatch"
                    style={{ background: '#e5a93c' }}
                  />
                  Source 待配准点云
                </span>
              </div>
            )}
          </div>
        )}

        {/* Toast feedback */}
        {toast && (
          <div
            className={`viewport-toast${
              toast.tone === 'error'
                ? ' is-error'
                : toast.tone === 'amber'
                  ? ' is-amber'
                  : ''
            }`}
            role="status"
          >
            {toast.text}
          </div>
        )}

        {/* Bottom Metrology Ruler Bar */}
        {measureMode && (
          <div className="metrology-bar" id="metrology-readout-bar">
            <span className="metrology-tag">
              <Ruler size={13} />
              三维测距
            </span>
            {measurePoints.length === 0 && (
              <span className="metrology-readout">
                请在点云上点击选取起点 <strong>P1</strong>
              </span>
            )}
            {measurePoints.length === 1 && (
              <span className="metrology-readout">
                <span>
                  P1 ({measurePoints[0].map((v) => v.toFixed(3)).join(', ')})
                </span>
                <span>→ 点击选取终点 P2</span>
              </span>
            )}
            {measureDelta && (
              <div className="metrology-readout">
                <span>ΔX {measureDelta.dx.toFixed(4)}</span>
                <span>ΔY {measureDelta.dy.toFixed(4)}</span>
                <span>ΔZ {measureDelta.dz.toFixed(4)}</span>
                <span className="val-primary" style={{ color: '#e5a93c' }}>
                  3D 距离 {measureDelta.dist.toFixed(4)}
                </span>
              </div>
            )}
            {measurePoints.length > 0 && (
              <button
                id="measure-clear-btn"
                type="button"
                className="metrology-clear-btn"
                onClick={() => setMeasurePoints([])}
              >
                清除
              </button>
            )}
          </div>
        )}

        <div className="hud-hint-corner">左键旋转 · 滚轮缩放 · 右键平移</div>
      </main>

      {/* ==================== RIGHT INSPECTOR PANEL ==================== */}
      <aside className="inspector-panel" aria-label="点云参数与算子检查器">
        {mode === 'single' ? (
          <>
            {/* Section 1: Data Source */}
            <section className="inspector-section">
              <div className="section-header">
                <h2 className="section-title">
                  <Box size={13} />
                  数据源
                </h2>
                <span className="section-meta">PLY / PCD / XYZ</span>
              </div>

              <div className="control-field">
                <label className="control-label-row" htmlFor="preset-select">
                  <span>参数化测试模型</span>
                </label>
                <select
                  id="preset-select"
                  className="cad-select"
                  value={presetId}
                  onChange={(e) => {
                    const nextId = Number(e.target.value);
                    setPresetId(nextId);
                    if (wasmReady) {
                      loadPresetCloud(
                        nextId,
                        genPointCount,
                        genNoiseStd,
                        genOutlierRatio,
                        true,
                      );
                    }
                  }}
                >
                  {PRESET_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="control-field">
                <div className="control-label-row">
                  <label htmlFor="gen-count-slider">采样点数</label>
                  <span className="control-value">
                    {genPointCount.toLocaleString()}
                  </span>
                </div>
                <input
                  id="gen-count-slider"
                  type="range"
                  className="cad-slider"
                  min={4000}
                  max={80000}
                  step={2000}
                  value={genPointCount}
                  onChange={(e) => setGenPointCount(Number(e.target.value))}
                />
              </div>

              <div className="grid-2">
                <div className="control-field">
                  <div className="control-label-row">
                    <label htmlFor="gen-noise-slider">高斯噪声</label>
                    <span className="control-value">{genNoiseStd.toFixed(3)}</span>
                  </div>
                  <input
                    id="gen-noise-slider"
                    type="range"
                    className="cad-slider"
                    min={0}
                    max={0.04}
                    step={0.002}
                    value={genNoiseStd}
                    onChange={(e) => setGenNoiseStd(Number(e.target.value))}
                  />
                </div>
                <div className="control-field">
                  <div className="control-label-row">
                    <label htmlFor="gen-outlier-slider">离群率</label>
                    <span className="control-value">
                      {(genOutlierRatio * 100).toFixed(0)}%
                    </span>
                  </div>
                  <input
                    id="gen-outlier-slider"
                    type="range"
                    className="cad-slider"
                    min={0}
                    max={0.12}
                    step={0.01}
                    value={genOutlierRatio}
                    onChange={(e) => setGenOutlierRatio(Number(e.target.value))}
                  />
                </div>
              </div>

              <div className="btn-row">
                <button
                  id="regenerate-preset-btn"
                  type="button"
                  className="action-btn"
                  disabled={!wasmReady}
                  onClick={() =>
                    loadPresetCloud(
                      presetId,
                      genPointCount,
                      genNoiseStd,
                      genOutlierRatio,
                      false,
                    )
                  }
                >
                  <Sparkles size={13} />
                  重新生成
                </button>
                <button
                  id="upload-file-btn"
                  type="button"
                  className="action-btn primary-cyan"
                  disabled={!wasmReady}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={13} />
                  导入文件
                </button>
                <input
                  ref={fileInputRef}
                  id="cloud-file-input"
                  type="file"
                  accept=".ply,.pcd,.xyz,.txt,.asc"
                  className="visually-hidden"
                  onChange={handleFileChange}
                />
              </div>
            </section>

            {/* Section 2: Visualization & Cross-Section Clipping */}
            <section className="inspector-section">
              <div className="section-header">
                <h2 className="section-title">
                  <SlidersHorizontal size={13} />
                  着色与剖切
                </h2>
                <span className="section-meta">{colorMode.toUpperCase()}</span>
              </div>

              <div className="segmented-row" role="group" aria-label="着色模式">
                {COLOR_MODES.map((m) => (
                  <button
                    key={m.id}
                    id={`color-mode-${m.id}-btn`}
                    type="button"
                    className={`seg-btn${colorMode === m.id ? ' is-active' : ''}`}
                    disabled={!wasmReady || (m.id === 'rgb' && !hasRgb)}
                    onClick={() => handleSelectColorMode(m.id)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              <div className="control-field">
                <div className="control-label-row">
                  <label htmlFor="point-size-slider">渲染点大小</label>
                  <span className="control-value">{pointSize.toFixed(3)}</span>
                </div>
                <input
                  id="point-size-slider"
                  type="range"
                  className="cad-slider"
                  min={0.008}
                  max={0.065}
                  step={0.002}
                  value={pointSize}
                  onChange={(e) => setPointSize(Number(e.target.value))}
                />
              </div>

              <div className="op-block">
                <label className="toggle-line" htmlFor="clip-enable-checkbox">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Scissors size={12} />
                    启用截面剖切（Y / X 轴）
                  </span>
                  <input
                    id="clip-enable-checkbox"
                    type="checkbox"
                    checked={clipEnabled}
                    onChange={(e) => setClipEnabled(e.target.checked)}
                  />
                </label>

                {clipEnabled && (
                  <>
                    <div className="control-field">
                      <div className="control-label-row">
                        <label htmlFor="clip-y-slider">Y 高度剖面</label>
                        <span className="control-value">
                          {clipYMax.toFixed(2)} ({Math.round(clipYRatio * 100)}%)
                        </span>
                      </div>
                      <input
                        id="clip-y-slider"
                        type="range"
                        className="cad-slider"
                        min={0.05}
                        max={1}
                        step={0.01}
                        value={clipYRatio}
                        onChange={(e) => setClipYRatio(Number(e.target.value))}
                      />
                    </div>
                    <div className="control-field">
                      <div className="control-label-row">
                        <label htmlFor="clip-x-slider">X 纵切剖面</label>
                        <span className="control-value">
                          {clipXMax.toFixed(2)} ({Math.round(clipXRatio * 100)}%)
                        </span>
                      </div>
                      <input
                        id="clip-x-slider"
                        type="range"
                        className="cad-slider is-amber"
                        min={0.05}
                        max={1}
                        step={0.01}
                        value={clipXRatio}
                        onChange={(e) => setClipXRatio(Number(e.target.value))}
                      />
                    </div>
                  </>
                )}
              </div>
            </section>

            {/* Section 3: Wasm Geometry Operators */}
            <section className="inspector-section">
              <div className="section-header">
                <h2 className="section-title">
                  <Filter size={13} />
                  Wasm 几何算子
                </h2>
                <span className="section-meta">{lastOpLabel}</span>
              </div>

              {/* Voxel Grid */}
              <div className="op-block">
                <div className="op-title-row">
                  <span className="op-title">体素下采样 (Voxel Grid)</span>
                  <span className="op-badge">空间哈希</span>
                </div>
                <div className="control-field">
                  <div className="control-label-row">
                    <label htmlFor="voxel-size-slider">体素尺寸</label>
                    <span className="control-value">{voxelSize.toFixed(3)}</span>
                  </div>
                  <input
                    id="voxel-size-slider"
                    type="range"
                    className="cad-slider"
                    min={0.015}
                    max={0.18}
                    step={0.005}
                    value={voxelSize}
                    onChange={(e) => setVoxelSize(Number(e.target.value))}
                  />
                </div>
                <button
                  id="apply-voxel-btn"
                  type="button"
                  className="action-btn"
                  disabled={!wasmReady || !points}
                  onClick={handleApplyVoxel}
                >
                  执行体素下采样
                </button>
              </div>

              {/* SOR Filter */}
              <div className="op-block">
                <div className="op-title-row">
                  <span className="op-title">SOR 统计滤波去噪</span>
                  <span className="op-badge">KD-Tree</span>
                </div>
                <div className="grid-2">
                  <div className="control-field">
                    <div className="control-label-row">
                      <label htmlFor="sor-k-slider">邻域 k</label>
                      <span className="control-value">{sorK}</span>
                    </div>
                    <input
                      id="sor-k-slider"
                      type="range"
                      className="cad-slider"
                      min={6}
                      max={40}
                      step={2}
                      value={sorK}
                      onChange={(e) => setSorK(Number(e.target.value))}
                    />
                  </div>
                  <div className="control-field">
                    <div className="control-label-row">
                      <label htmlFor="sor-std-slider">σ 倍率</label>
                      <span className="control-value">{sorStdRatio.toFixed(2)}</span>
                    </div>
                    <input
                      id="sor-std-slider"
                      type="range"
                      className="cad-slider"
                      min={0.5}
                      max={3.0}
                      step={0.05}
                      value={sorStdRatio}
                      onChange={(e) => setSorStdRatio(Number(e.target.value))}
                    />
                  </div>
                </div>
                <button
                  id="apply-sor-btn"
                  type="button"
                  className="action-btn"
                  disabled={!wasmReady || !points}
                  onClick={handleApplySor}
                >
                  剔除离群噪点
                </button>
              </div>

              {/* PCA Normals */}
              <div className="op-block">
                <div className="op-title-row">
                  <span className="op-title">PCA 法线与曲率估计</span>
                  <span className="op-badge">3×3 Jacobi</span>
                </div>
                <div className="control-field">
                  <div className="control-label-row">
                    <label htmlFor="normal-k-slider">邻域 k</label>
                    <span className="control-value">{normalK}</span>
                  </div>
                  <input
                    id="normal-k-slider"
                    type="range"
                    className="cad-slider"
                    min={8}
                    max={36}
                    step={2}
                    value={normalK}
                    onChange={(e) => setNormalK(Number(e.target.value))}
                  />
                </div>
                <button
                  id="compute-normals-btn"
                  type="button"
                  className="action-btn"
                  disabled={!wasmReady || !points}
                  onClick={handleComputeNormals}
                >
                  计算法线与曲率
                </button>
              </div>

              {/* RANSAC Plane */}
              <div className="op-block">
                <div className="op-title-row">
                  <span className="op-title">RANSAC 平面拟合与剔除</span>
                  <span className="op-badge">随机采样</span>
                </div>
                <div className="grid-2">
                  <div className="control-field">
                    <div className="control-label-row">
                      <label htmlFor="ransac-thresh-slider">距离阈值</label>
                      <span className="control-value">{ransacThresh.toFixed(3)}</span>
                    </div>
                    <input
                      id="ransac-thresh-slider"
                      type="range"
                      className="cad-slider is-amber"
                      min={0.008}
                      max={0.1}
                      step={0.002}
                      value={ransacThresh}
                      onChange={(e) => setRansacThresh(Number(e.target.value))}
                    />
                  </div>
                  <div className="control-field">
                    <div className="control-label-row">
                      <label htmlFor="ransac-iters-slider">迭代次数</label>
                      <span className="control-value">{ransacIters}</span>
                    </div>
                    <input
                      id="ransac-iters-slider"
                      type="range"
                      className="cad-slider is-amber"
                      min={60}
                      max={600}
                      step={20}
                      value={ransacIters}
                      onChange={(e) => setRansacIters(Number(e.target.value))}
                    />
                  </div>
                </div>

                {ransacResult && (
                  <div className="plane-readout">
                    n=({ransacResult.planeParams[0].toFixed(2)},{' '}
                    {ransacResult.planeParams[1].toFixed(2)},{' '}
                    {ransacResult.planeParams[2].toFixed(2)}) · d=
                    {ransacResult.planeParams[3].toFixed(2)} · 内点{' '}
                    {ransacResult.inlierCount.toLocaleString()}
                  </div>
                )}

                <div className="btn-row">
                  <button
                    id="ransac-detect-btn"
                    type="button"
                    className="action-btn"
                    disabled={!wasmReady || !points}
                    onClick={handleDetectPlane}
                  >
                    检测平面高亮
                  </button>
                  <button
                    id="ransac-remove-btn"
                    type="button"
                    className="action-btn danger-outline"
                    disabled={!wasmReady || !points}
                    onClick={handleRemovePlane}
                  >
                    <Trash2 size={12} />
                    剔除底面
                  </button>
                </div>
              </div>
            </section>
          </>
        ) : (
          /* ==================== ICP REGISTRATION INSPECTOR ==================== */
          <>
            <section className="inspector-section">
              <div className="section-header">
                <h2 className="section-title">
                  <Activity size={13} />
                  双视角配准数据源
                </h2>
                <span className="section-meta">Horn 四元数</span>
              </div>

              <div className="icp-legend">
                <span className="icp-legend-item">
                  <span
                    className="legend-swatch"
                    style={{ background: '#38bdf8' }}
                  />
                  Target 参考视角
                </span>
                <span className="icp-legend-item">
                  <span
                    className="legend-swatch"
                    style={{ background: '#e5a93c' }}
                  />
                  Source 旋转扫描
                </span>
              </div>

              <div className="control-field">
                <div className="control-label-row">
                  <label htmlFor="icp-count-slider">单视角点数</label>
                  <span className="control-value">
                    {icpPointCount.toLocaleString()}
                  </span>
                </div>
                <input
                  id="icp-count-slider"
                  type="range"
                  className="cad-slider"
                  min={6000}
                  max={40000}
                  step={2000}
                  value={icpPointCount}
                  onChange={(e) => setIcpPointCount(Number(e.target.value))}
                />
              </div>

              <div className="btn-row">
                <button
                  id="icp-load-pair-btn"
                  type="button"
                  className="action-btn primary-cyan"
                  disabled={!wasmReady}
                  onClick={() => loadIcpDemo(icpPointCount, false)}
                >
                  <Sparkles size={13} />
                  加载错位扫描
                </button>
                <button
                  id="icp-reset-btn"
                  type="button"
                  className="action-btn"
                  disabled={!icpInitialSource}
                  onClick={handleResetIcpPose}
                >
                  <RotateCcw size={13} />
                  重置错位
                </button>
              </div>
            </section>

            <section className="inspector-section">
              <div className="section-header">
                <h2 className="section-title">
                  <SlidersHorizontal size={13} />
                  迭代控制与参数
                </h2>
                <span className="section-meta">
                  {icpMetrics.converged ? '已收敛' : icpRunning ? '运行中' : '就绪'}
                </span>
              </div>

              <div className="control-field">
                <div className="control-label-row">
                  <label htmlFor="icp-dist-slider">最大对应距离</label>
                  <span className="control-value">{icpMaxDist.toFixed(2)}</span>
                </div>
                <input
                  id="icp-dist-slider"
                  type="range"
                  className="cad-slider is-amber"
                  min={0.12}
                  max={1.4}
                  step={0.02}
                  value={icpMaxDist}
                  onChange={(e) => setIcpMaxDist(Number(e.target.value))}
                />
              </div>

              <div className="control-field">
                <div className="control-label-row">
                  <label htmlFor="icp-samples-slider">每帧采样点数</label>
                  <span className="control-value">
                    {icpMaxSamples.toLocaleString()}
                  </span>
                </div>
                <input
                  id="icp-samples-slider"
                  type="range"
                  className="cad-slider is-amber"
                  min={600}
                  max={6000}
                  step={200}
                  value={icpMaxSamples}
                  onChange={(e) => setIcpMaxSamples(Number(e.target.value))}
                />
              </div>

              <div className="control-field">
                <div className="control-label-row">
                  <label htmlFor="icp-point-size-slider">渲染点大小</label>
                  <span className="control-value">{pointSize.toFixed(3)}</span>
                </div>
                <input
                  id="icp-point-size-slider"
                  type="range"
                  className="cad-slider"
                  min={0.008}
                  max={0.065}
                  step={0.002}
                  value={pointSize}
                  onChange={(e) => setPointSize(Number(e.target.value))}
                />
              </div>

              <div className="btn-row">
                <button
                  id="icp-step-btn"
                  type="button"
                  className="action-btn"
                  disabled={!wasmReady || !icpSource || icpRunning}
                  onClick={() => executeSingleIcpStep()}
                >
                  <StepForward size={13} />
                  单步迭代
                </button>
                <button
                  id="icp-play-btn"
                  type="button"
                  className="action-btn primary-amber"
                  disabled={!wasmReady || !icpSource}
                  onClick={() => setIcpRunning((r) => !r)}
                >
                  {icpRunning ? <Pause size={13} /> : <Play size={13} />}
                  {icpRunning ? '暂停配准' : '播放动态配准'}
                </button>
              </div>
            </section>

            <section className="inspector-section">
              <div className="section-header">
                <h2 className="section-title">
                  <Activity size={13} />
                  实时收敛监控
                </h2>
                <span className="section-meta">
                  匹配 {icpMetrics.matchedCount.toLocaleString()} 对
                </span>
              </div>

              <div className="metric-grid">
                <div className="metric-cell">
                  <span className="metric-label">迭代次数 (Iter)</span>
                  <span className="metric-value" id="icp-iter-value">
                    {icpMetrics.iteration}
                  </span>
                </div>
                <div className="metric-cell">
                  <span className="metric-label">均方根误差 (RMSE)</span>
                  <span className="metric-value is-amber" id="icp-rmse-value">
                    {icpMetrics.rmse !== null ? icpMetrics.rmse.toFixed(5) : '—'}
                  </span>
                </div>
                <div className="metric-cell">
                  <span className="metric-label">单步旋转 Δθ</span>
                  <span className="metric-value is-cyan" id="icp-dtheta-value">
                    {icpMetrics.deltaAngleDeg !== null
                      ? `${icpMetrics.deltaAngleDeg.toFixed(3)}°`
                      : '—'}
                  </span>
                </div>
                <div className="metric-cell">
                  <span className="metric-label">单步平移 Δt</span>
                  <span className="metric-value" id="icp-dtrans-value">
                    {icpMetrics.deltaTrans !== null
                      ? icpMetrics.deltaTrans.toFixed(5)
                      : '—'}
                  </span>
                </div>
              </div>

              <RmseSparkline history={icpHistory} />
            </section>
          </>
        )}
      </aside>
    </div>
  );
}
