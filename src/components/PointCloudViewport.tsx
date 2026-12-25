import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CloudBounds } from '../utils/wasmClient';
import { buildSolidColors } from '../utils/colormaps';

export type CameraPreset = 'front' | 'top' | 'side' | 'iso';

export interface CameraCommand {
  preset: CameraPreset;
  nonce: number;
}

export type Vec3 = [number, number, number];

export interface PointCloudViewportProps {
  mode: 'single' | 'icp';
  primaryPoints: Float32Array | null;
  primaryColors: Float32Array | null;
  icpTarget: Float32Array | null;
  icpSource: Float32Array | null;
  bounds: CloudBounds | null;
  pointSize: number;
  showGrid: boolean;
  showAxes: boolean;
  clipEnabled: boolean;
  clipYMax: number;
  clipXMax: number;
  clipYActive: boolean;
  clipXActive: boolean;
  measureMode: boolean;
  measurePoints: Vec3[];
  onMeasurePick: (point: Vec3) => void;
  cameraCommand: CameraCommand;
}

function createCircularPointTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    const r = size * 0.5;
    const grad = ctx.createRadialGradient(r, r, r * 0.55, r, r, r * 0.96);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.75, 'rgba(255,255,255,0.95)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(r, r, r * 0.96, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createSliceFrame(color: number): THREE.LineSegments {
  const geom = new THREE.BufferGeometry();
  const positions = new Float32Array(8 * 3); // 4 edges
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity: 0.65,
    depthTest: true,
  });
  const segs = new THREE.LineSegments(geom, mat);
  segs.visible = false;
  return segs;
}

function updateYSliceFrame(frame: THREE.LineSegments, b: CloudBounds, y: number) {
  const pos = frame.geometry.getAttribute('position') as THREE.BufferAttribute;
  const pad = Math.max(0.08, b.diag * 0.03);
  const x0 = b.minX - pad;
  const x1 = b.maxX + pad;
  const z0 = b.minZ - pad;
  const z1 = b.maxZ + pad;
  pos.setXYZ(0, x0, y, z0);
  pos.setXYZ(1, x1, y, z0);
  pos.setXYZ(2, x1, y, z0);
  pos.setXYZ(3, x1, y, z1);
  pos.setXYZ(4, x1, y, z1);
  pos.setXYZ(5, x0, y, z1);
  pos.setXYZ(6, x0, y, z1);
  pos.setXYZ(7, x0, y, z0);
  pos.needsUpdate = true;
}

function updateXSliceFrame(frame: THREE.LineSegments, b: CloudBounds, x: number) {
  const pos = frame.geometry.getAttribute('position') as THREE.BufferAttribute;
  const pad = Math.max(0.08, b.diag * 0.03);
  const y0 = b.minY - pad;
  const y1 = b.maxY + pad;
  const z0 = b.minZ - pad;
  const z1 = b.maxZ + pad;
  pos.setXYZ(0, x, y0, z0);
  pos.setXYZ(1, x, y1, z0);
  pos.setXYZ(2, x, y1, z0);
  pos.setXYZ(3, x, y1, z1);
  pos.setXYZ(4, x, y1, z1);
  pos.setXYZ(5, x, y0, z1);
  pos.setXYZ(6, x, y0, z1);
  pos.setXYZ(7, x, y0, z0);
  pos.needsUpdate = true;
}

function computeCameraPose(
  preset: CameraPreset,
  bounds: CloudBounds | null,
): { pos: THREE.Vector3; target: THREE.Vector3 } {
  const cx = bounds?.cx ?? 0;
  const cy = bounds?.cy ?? 0;
  const cz = bounds?.cz ?? 0;
  const diag = Math.max(0.5, bounds?.diag ?? 3.6);
  const dist = diag * 0.92;
  const target = new THREE.Vector3(cx, cy, cz);

  switch (preset) {
    case 'front':
      return { pos: new THREE.Vector3(cx, cy + dist * 0.04, cz + dist), target };
    case 'top':
      return { pos: new THREE.Vector3(cx, cy + dist * 1.02, cz + dist * 0.02), target };
    case 'side':
      return { pos: new THREE.Vector3(cx + dist, cy + dist * 0.04, cz), target };
    case 'iso':
    default:
      return {
        pos: new THREE.Vector3(cx + dist * 0.66, cy + dist * 0.56, cz + dist * 0.72),
        target,
      };
  }
}

export function PointCloudViewport({
  mode,
  primaryPoints,
  primaryColors,
  icpTarget,
  icpSource,
  bounds,
  pointSize,
  showGrid,
  showAxes,
  clipEnabled,
  clipYMax,
  clipXMax,
  clipYActive,
  clipXActive,
  measureMode,
  measurePoints,
  onMeasurePick,
  cameraCommand,
}: PointCloudViewportProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const label1Ref = useRef<HTMLDivElement | null>(null);
  const label2Ref = useRef<HTMLDivElement | null>(null);

  // Refs holding mutable latest props for pointer picking & projection loop
  const latestRef = useRef({
    mode,
    bounds,
    measureMode,
    measurePoints,
    clipEnabled,
    clipYMax,
    clipXMax,
    clipYActive,
    clipXActive,
    onMeasurePick,
  });
  useEffect(() => {
    latestRef.current = {
      mode,
      bounds,
      measureMode,
      measurePoints,
      clipEnabled,
      clipYMax,
      clipXMax,
      clipYActive,
      clipXActive,
      onMeasurePick,
    };
  }, [
    mode,
    bounds,
    measureMode,
    measurePoints,
    clipEnabled,
    clipYMax,
    clipXMax,
    clipYActive,
    clipXActive,
    onMeasurePick,
  ]);

  // Three.js scene objects ref
  const sceneCtxRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    primaryCloud: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
    targetCloud: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
    sourceCloud: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
    grid: THREE.GridHelper;
    axes: THREE.AxesHelper;
    ySlicePlane: THREE.Plane;
    xSlicePlane: THREE.Plane;
    ySliceFrame: THREE.LineSegments;
    xSliceFrame: THREE.LineSegments;
    marker1: THREE.Mesh;
    marker2: THREE.Mesh;
    rulerLine: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
    animTargetPos: THREE.Vector3 | null;
    animTargetLook: THREE.Vector3 | null;
  } | null>(null);

  // Mount Three.js WebGL scene once
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0e1116');

    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.01, 500);
    camera.position.set(2.5, 2.0, 2.8);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.localClippingEnabled = true;
    host.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.rotateSpeed = 0.85;
    controls.zoomSpeed = 1.05;
    controls.panSpeed = 0.8;
    controls.minDistance = 0.05;
    controls.maxDistance = 200;

    // Reference Grid & Axes
    const grid = new THREE.GridHelper(5, 20, '#2a3748', '#1b222c');
    grid.position.y = -0.5;
    scene.add(grid);

    const axes = new THREE.AxesHelper(1.2);
    axes.position.set(0, -0.498, 0);
    scene.add(axes);

    // Clipping planes
    const ySlicePlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 10);
    const xSlicePlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 10);
    const ySliceFrame = createSliceFrame(0x38bdf8);
    const xSliceFrame = createSliceFrame(0xe5a93c);
    scene.add(ySliceFrame);
    scene.add(xSliceFrame);

    // Shared circular sprite texture
    const pointTex = createCircularPointTexture();

    const makePoints = (initialSize: number) => {
      const geom = new THREE.BufferGeometry();
      const mat = new THREE.PointsMaterial({
        size: initialSize,
        vertexColors: true,
        map: pointTex,
        alphaTest: 0.35,
        sizeAttenuation: true,
        clippingPlanes: [],
      });
      const pts = new THREE.Points(geom, mat);
      pts.frustumCulled = false;
      return pts;
    };

    const primaryCloud = makePoints(0.022);
    const targetCloud = makePoints(0.022);
    const sourceCloud = makePoints(0.022);
    targetCloud.visible = false;
    sourceCloud.visible = false;
    scene.add(primaryCloud);
    scene.add(targetCloud);
    scene.add(sourceCloud);

    // Metrology Ruler Markers & Segment
    const sphereGeo = new THREE.SphereGeometry(0.032, 16, 16);
    const markerMat1 = new THREE.MeshBasicMaterial({
      color: 0xe5a93c,
      depthTest: false,
      transparent: true,
    });
    const markerMat2 = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      depthTest: false,
      transparent: true,
    });
    const marker1 = new THREE.Mesh(sphereGeo, markerMat1);
    const marker2 = new THREE.Mesh(sphereGeo, markerMat2);
    marker1.visible = false;
    marker2.visible = false;
    marker1.renderOrder = 1000;
    marker2.renderOrder = 1000;
    scene.add(marker1);
    scene.add(marker2);

    const rulerGeom = new THREE.BufferGeometry();
    rulerGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const rulerMat = new THREE.LineBasicMaterial({
      color: 0xf4c465,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    const rulerLine = new THREE.Line(rulerGeom, rulerMat);
    rulerLine.visible = false;
    rulerLine.renderOrder = 999;
    scene.add(rulerLine);

    const ctxObj = {
      renderer,
      scene,
      camera,
      controls,
      primaryCloud,
      targetCloud,
      sourceCloud,
      grid,
      axes,
      ySlicePlane,
      xSlicePlane,
      ySliceFrame,
      xSliceFrame,
      marker1,
      marker2,
      rulerLine,
      animTargetPos: null as THREE.Vector3 | null,
      animTargetLook: null as THREE.Vector3 | null,
    };
    sceneCtxRef.current = ctxObj;

    // Cancel camera lerp whenever the user grabs OrbitControls
    const onControlStart = () => {
      ctxObj.animTargetPos = null;
      ctxObj.animTargetLook = null;
    };
    controls.addEventListener('start', onControlStart);

    // ResizeObserver for fluid split-pane resizing
    const resizeObs = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(1, entry.contentRect.width);
      const h = Math.max(1, entry.contentRect.height);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObs.observe(host);

    // Click-to-pick metrology raycaster (ignores orbit drags >= 5px)
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      downX = e.clientX;
      downY = e.clientY;
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const cur = latestRef.current;
      if (!cur.measureMode) return;
      const dragDist = Math.hypot(e.clientX - downX, e.clientY - downY);
      if (dragDist > 5) return;

      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      const diag = Math.max(0.2, cur.bounds?.diag ?? 3.5);
      raycaster.params.Points = { threshold: diag * 0.018 };
      raycaster.setFromCamera(pointerNdc, camera);

      const candidates: THREE.Object3D[] =
        cur.mode === 'single' ? [primaryCloud] : [targetCloud, sourceCloud];
      const hits = raycaster.intersectObjects(candidates, false);

      for (const hit of hits) {
        const pt = hit.point;
        if (cur.clipEnabled && cur.clipYActive && pt.y > cur.clipYMax) continue;
        if (cur.clipEnabled && cur.clipXActive && pt.x > cur.clipXMax) continue;

        // Snap exactly to the intersected vertex coordinate
        if (hit.index !== undefined && hit.object instanceof THREE.Points) {
          const posAttr = hit.object.geometry.getAttribute('position') as
            | THREE.BufferAttribute
            | undefined;
          if (posAttr && hit.index < posAttr.count) {
            cur.onMeasurePick([
              posAttr.getX(hit.index),
              posAttr.getY(hit.index),
              posAttr.getZ(hit.index),
            ]);
            return;
          }
        }
        cur.onMeasurePick([pt.x, pt.y, pt.z]);
        return;
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    // Reusable vector for 2D projection of P1 / P2 labels
    const projVec = new THREE.Vector3();
    let rafId = 0;

    const projectLabel = (
      el: HTMLDivElement | null,
      pt: Vec3 | undefined,
      w: number,
      h: number,
    ) => {
      if (!el) return;
      if (!pt) {
        el.style.display = 'none';
        return;
      }
      projVec.set(pt[0], pt[1], pt[2]).project(camera);
      if (projVec.z < -1 || projVec.z > 1) {
        el.style.display = 'none';
        return;
      }
      const x = (projVec.x * 0.5 + 0.5) * w;
      const y = (-projVec.y * 0.5 + 0.5) * h;
      el.style.display = 'block';
      el.style.left = `${x.toFixed(1)}px`;
      el.style.top = `${y.toFixed(1)}px`;
    };

    const animate = () => {
      rafId = requestAnimationFrame(animate);

      if (ctxObj.animTargetPos && ctxObj.animTargetLook) {
        camera.position.lerp(ctxObj.animTargetPos, 0.16);
        controls.target.lerp(ctxObj.animTargetLook, 0.16);
        if (
          camera.position.distanceTo(ctxObj.animTargetPos) < 0.008 &&
          controls.target.distanceTo(ctxObj.animTargetLook) < 0.008
        ) {
          camera.position.copy(ctxObj.animTargetPos);
          controls.target.copy(ctxObj.animTargetLook);
          ctxObj.animTargetPos = null;
          ctxObj.animTargetLook = null;
        }
      }

      controls.update();
      renderer.render(scene, camera);

      const mPts = latestRef.current.measurePoints;
      const cw = host.clientWidth;
      const ch = host.clientHeight;
      projectLabel(label1Ref.current, mPts[0], cw, ch);
      projectLabel(label2Ref.current, mPts[1], cw, ch);
    };

    animate();

    return () => {
      cancelAnimationFrame(rafId);
      resizeObs.disconnect();
      controls.removeEventListener('start', onControlStart);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      controls.dispose();

      primaryCloud.geometry.dispose();
      primaryCloud.material.dispose();
      targetCloud.geometry.dispose();
      targetCloud.material.dispose();
      sourceCloud.geometry.dispose();
      sourceCloud.material.dispose();
      ySliceFrame.geometry.dispose();
      (ySliceFrame.material as THREE.Material).dispose();
      xSliceFrame.geometry.dispose();
      (xSliceFrame.material as THREE.Material).dispose();
      sphereGeo.dispose();
      markerMat1.dispose();
      markerMat2.dispose();
      rulerGeom.dispose();
      rulerMat.dispose();
      pointTex.dispose();

      renderer.dispose();
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
      sceneCtxRef.current = null;
    };
  }, []);

  // Update primary point cloud geometry & colors
  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;
    const geom = ctx.primaryCloud.geometry;

    if (!primaryPoints || primaryPoints.length === 0) {
      geom.setDrawRange(0, 0);
      return;
    }

    const posAttr = geom.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (posAttr && posAttr.array.length === primaryPoints.length) {
      (posAttr.array as Float32Array).set(primaryPoints);
      posAttr.needsUpdate = true;
    } else {
      geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(primaryPoints), 3));
    }

    if (primaryColors && primaryColors.length === primaryPoints.length) {
      const colAttr = geom.getAttribute('color') as THREE.BufferAttribute | undefined;
      if (colAttr && colAttr.array.length === primaryColors.length) {
        (colAttr.array as Float32Array).set(primaryColors);
        colAttr.needsUpdate = true;
      } else {
        geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(primaryColors), 3));
      }
    }

    geom.setDrawRange(0, Math.floor(primaryPoints.length / 3));
    geom.computeBoundingSphere();
  }, [primaryPoints, primaryColors]);

  // Update ICP target cloud (cool cyan-teal #38bdf8)
  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;
    const geom = ctx.targetCloud.geometry;

    if (!icpTarget || icpTarget.length === 0) {
      geom.setDrawRange(0, 0);
      return;
    }
    const count = Math.floor(icpTarget.length / 3);
    const posAttr = geom.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (posAttr && posAttr.array.length === icpTarget.length) {
      (posAttr.array as Float32Array).set(icpTarget);
      posAttr.needsUpdate = true;
    } else {
      geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(icpTarget), 3));
      const targetCols = buildSolidColors(count, 0.22, 0.741, 0.973);
      geom.setAttribute('color', new THREE.BufferAttribute(targetCols, 3));
    }
    geom.setDrawRange(0, count);
    geom.computeBoundingSphere();
  }, [icpTarget]);

  // Update ICP source cloud (warm amber #e5a93c) in-place for smooth 60 FPS animation
  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;
    const geom = ctx.sourceCloud.geometry;

    if (!icpSource || icpSource.length === 0) {
      geom.setDrawRange(0, 0);
      return;
    }
    const count = Math.floor(icpSource.length / 3);
    const posAttr = geom.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (posAttr && posAttr.array.length === icpSource.length) {
      (posAttr.array as Float32Array).set(icpSource);
      posAttr.needsUpdate = true;
    } else {
      geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(icpSource), 3));
      const sourceCols = buildSolidColors(count, 0.898, 0.663, 0.235);
      geom.setAttribute('color', new THREE.BufferAttribute(sourceCols, 3));
    }
    geom.setDrawRange(0, count);
    geom.computeBoundingSphere();
  }, [icpSource]);

  // Sync mode visibility, point sizes, grid/axes, and clipping planes
  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;

    ctx.primaryCloud.visible = mode === 'single';
    ctx.targetCloud.visible = mode === 'icp';
    ctx.sourceCloud.visible = mode === 'icp';

    const diagScale = Math.max(0.25, (bounds?.diag ?? 3.5) / 3.5);
    const worldSize = pointSize * diagScale;
    ctx.primaryCloud.material.size = worldSize;
    ctx.targetCloud.material.size = worldSize;
    ctx.sourceCloud.material.size = worldSize;

    // Position grid flush under cloud bounds
    const floorY = bounds ? bounds.minY - Math.max(0.04, bounds.diag * 0.025) : -0.5;
    const gridScale = Math.max(0.6, diagScale);
    ctx.grid.visible = showGrid;
    ctx.grid.scale.set(gridScale, 1, gridScale);
    ctx.grid.position.set(bounds?.cx ?? 0, floorY, bounds?.cz ?? 0);

    ctx.axes.visible = showAxes;
    ctx.axes.scale.setScalar(Math.max(0.4, diagScale));
    ctx.axes.position.set(bounds?.cx ?? 0, floorY + 0.002, bounds?.cz ?? 0);

    const activePlanes: THREE.Plane[] = [];
    if (clipEnabled && clipYActive) {
      ctx.ySlicePlane.constant = clipYMax;
      activePlanes.push(ctx.ySlicePlane);
      if (bounds) {
        updateYSliceFrame(ctx.ySliceFrame, bounds, clipYMax);
        ctx.ySliceFrame.visible = true;
      }
    } else {
      ctx.ySliceFrame.visible = false;
    }

    if (clipEnabled && clipXActive) {
      ctx.xSlicePlane.constant = clipXMax;
      activePlanes.push(ctx.xSlicePlane);
      if (bounds) {
        updateXSliceFrame(ctx.xSliceFrame, bounds, clipXMax);
        ctx.xSliceFrame.visible = true;
      }
    } else {
      ctx.xSliceFrame.visible = false;
    }

    ctx.primaryCloud.material.clippingPlanes = activePlanes;
    ctx.targetCloud.material.clippingPlanes = activePlanes;
    ctx.sourceCloud.material.clippingPlanes = activePlanes;
    ctx.primaryCloud.material.needsUpdate = true;
    ctx.targetCloud.material.needsUpdate = true;
    ctx.sourceCloud.material.needsUpdate = true;
  }, [
    mode,
    bounds,
    pointSize,
    showGrid,
    showAxes,
    clipEnabled,
    clipYMax,
    clipXMax,
    clipYActive,
    clipXActive,
  ]);

  // Sync metrology markers and segment line
  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;
    const markerScale = Math.max(0.25, (bounds?.diag ?? 3.5) / 3.5);

    if (measurePoints[0]) {
      ctx.marker1.visible = true;
      ctx.marker1.position.set(measurePoints[0][0], measurePoints[0][1], measurePoints[0][2]);
      ctx.marker1.scale.setScalar(markerScale);
    } else {
      ctx.marker1.visible = false;
    }

    if (measurePoints[1]) {
      ctx.marker2.visible = true;
      ctx.marker2.position.set(measurePoints[1][0], measurePoints[1][1], measurePoints[1][2]);
      ctx.marker2.scale.setScalar(markerScale);
    } else {
      ctx.marker2.visible = false;
    }

    if (measurePoints[0] && measurePoints[1]) {
      const posAttr = ctx.rulerLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      posAttr.setXYZ(0, measurePoints[0][0], measurePoints[0][1], measurePoints[0][2]);
      posAttr.setXYZ(1, measurePoints[1][0], measurePoints[1][1], measurePoints[1][2]);
      posAttr.needsUpdate = true;
      ctx.rulerLine.visible = true;
    } else {
      ctx.rulerLine.visible = false;
    }
  }, [measurePoints, bounds]);

  // Respond to camera preset commands without re-triggering on filter bounds changes
  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx || cameraCommand.nonce === 0) return;
    const pose = computeCameraPose(cameraCommand.preset, latestRef.current.bounds);
    if (cameraCommand.nonce === 1) {
      // Snap cleanly on initial boot
      ctx.camera.position.copy(pose.pos);
      ctx.controls.target.copy(pose.target);
      ctx.controls.update();
    } else {
      ctx.animTargetPos = pose.pos;
      ctx.animTargetLook = pose.target;
    }
  }, [cameraCommand]);

  return (
    <div
      ref={hostRef}
      className={`viewport-canvas-host${measureMode ? ' is-measuring' : ''}`}
      id="pointcraft-webgl-viewport"
    >
      <div
        ref={label1Ref}
        className="measure-point-tag"
        style={{ display: 'none' }}
      >
        P1
      </div>
      <div
        ref={label2Ref}
        className="measure-point-tag"
        style={{ display: 'none', background: '#38bdf8' }}
      >
        P2
      </div>
    </div>
  );
}
