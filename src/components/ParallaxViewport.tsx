import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  computeCameraRig,
  computeComicTourCamera,
  computeCoverCropTransform,
  computeExportDimensions,
  encodeDepthBufferToHalfFloat,
  panelRectToWebGlUv,
  resolveTargetAspect,
} from '../engine/depthPipeline';
import {
  buildPackedEffectMaskAtlas,
  createEmptyMaskTexture,
  type PackedEffectMaskAtlas,
} from '../engine/effects/maskAtlas';
import {
  blendModeToCode,
  buildDepthOccludedFallbackEffects,
  computeEffectCentroid,
  computeEffectMaskSignature,
  computeSyncedSimTime,
  hasSpatialConfinement,
  layoutMaskOverlayLabels,
  MAX_CUSTOM_CANVAS_LAYERS,
  MAX_PARTICLE_LAYERS,
  MAX_SCENE_LIGHT_SOURCES,
  MAX_SHADER_EFFECTS,
  packShaderEffectUniforms,
  parseHexToRgb01,
  particlePresetToCode,
} from '../engine/effects/schema';
import type { ComputedLdiAssets, LoadedImageAssets } from '../engine/imageProcessor';
import {
  DEPTH_PARTICLE_FRAGMENT_SHADER,
  DEPTH_PARTICLE_VERTEX_SHADER,
  LDI_FRAGMENT_SHADER,
  LDI_VERTEX_SHADER,
  POM_FRAGMENT_SHADER,
  POM_VERTEX_SHADER,
} from '../engine/shaders';
import type {
  CustomCanvasEffect,
  DepthParticlesEffect,
  SceneDepthBlueprint,
  SceneEffectLayer,
  StudioState,
} from '../engine/types';
import { exportCanvasSequenceToMp4, type Mp4ExportResult } from '../engine/videoExporter';
import { getCustomCanvasScript } from '../scenes/scripts/registry';

export interface ParallaxViewportHandle {
  getCurrentTimeSec: () => number;
  captureFrameDataUrl: () => string | null;
  recordLoopWebm: (
    durationSec: number,
    onProgress: (ratio: number) => void,
  ) => Promise<Blob>;
  recordLoopMp4: (
    durationSec: number,
    onProgress: (ratio: number) => void,
  ) => Promise<Mp4ExportResult>;
}

interface ParallaxViewportProps {
  state: StudioState;
  blueprint: SceneDepthBlueprint;
  dockCollapsed: boolean;
  imageAssets: LoadedImageAssets | null;
  ldiAssets: ComputedLdiAssets | null;
  normalMapCanvas: HTMLCanvasElement | null;
  fallbackImageUrl: string;
  cropFocusX: number | null;
  onBrushPaint: (point: { nx: number; ny: number } | null, commit: boolean) => void;
}

interface LiveMatteRect {
  x: number;
  yFromTop: number;
  width: number;
  height: number;
  targetAspect: number;
  sourceAspect: number;
}

function detectSoftwareGl(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export const ParallaxViewport = forwardRef<ParallaxViewportHandle, ParallaxViewportProps>(
  function ParallaxViewport(
    {
      state,
      blueprint,
      dockCollapsed,
      imageAssets,
      ldiAssets,
      normalMapCanvas,
      fallbackImageUrl,
      cropFocusX,
      onBrushPaint,
    },
    ref,
  ) {
    const mountRef = useRef<HTMLDivElement | null>(null);
    const stateRef = useRef<StudioState>(state);
    stateRef.current = state;
    // Keep diagnostics, brush coordinates and WebGL sampling on the same transform.
    // Cinema-tour and comic panels keep their authored framing.
    const activeCropFocusX = state.frameAspect === '9:16' && state.comicMode === 'off'
      ? cropFocusX
      : null;
    const cropFocusRef = useRef(activeCropFocusX);
    cropFocusRef.current = activeCropFocusX;
    const dockCollapsedRef = useRef<boolean>(dockCollapsed);
    dockCollapsedRef.current = dockCollapsed;

    const onBrushPaintRef = useRef(onBrushPaint);
    onBrushPaintRef.current = onBrushPaint;

    const pointerRef = useRef({ x: 0, y: 0, targetX: 0, targetY: 0 });
    const paintingRef = useRef(false);
    const matteRectRef = useRef<LiveMatteRect>({
      x: 0,
      yFromTop: 0,
      width: 640,
      height: 360,
      targetAspect: 9 / 16,
      sourceAspect: 9 / 16,
    });
    const [brushCursor, setBrushCursor] = useState<{ x: number; y: number; visible: boolean }>({
      x: 0,
      y: 0,
      visible: false,
    });
    const [contextLost, setContextLost] = useState(false);
    const [webglUnavailable, setWebglUnavailable] = useState(false);
    const guideOverlayRef = useRef<HTMLDivElement | null>(null);
    const lastGuideBoxRef = useRef({ x: -1, y: -1, w: -1, h: -1 });
    const maskOverlayRef = useRef<HTMLDivElement | null>(null);
    const lastMaskBoxRef = useRef({ x: -1, y: -1, w: -1, h: -1 });
    const exportingRef = useRef(false);

    const effectiveEffects = useMemo<SceneEffectLayer[]>(() => {
      if (state.effectsBypass) return [];
      if (state.effects.length > 0) return state.effects;
      return buildDepthOccludedFallbackEffects({
        atmosphere: state.atmosphere,
        lightRays: state.lightRays,
        ambientSway: state.ambientSway,
        foregroundCut: state.foregroundCut,
        midgroundCut: state.midgroundCut,
      });
    }, [
      state.effectsBypass,
      state.effects,
      state.atmosphere,
      state.lightRays,
      state.ambientSway,
      state.foregroundCut,
      state.midgroundCut,
    ]);

    const packedFx = useMemo(() => packShaderEffectUniforms(effectiveEffects), [effectiveEffects]);
    const particleLayers = useMemo<DepthParticlesEffect[]>(
      () =>
        effectiveEffects
          .filter(
            (fx): fx is DepthParticlesEffect =>
              fx.type === 'depth-particles' && fx.enabled !== false,
          )
          .slice(0, MAX_PARTICLE_LAYERS),
      [effectiveEffects],
    );
    const customCanvasLayers = useMemo<CustomCanvasEffect[]>(
      () =>
        effectiveEffects
          .filter(
            (fx): fx is CustomCanvasEffect =>
              fx.type === 'custom-canvas' && fx.enabled !== false,
          )
          .slice(0, MAX_CUSTOM_CANVAS_LAYERS),
      [effectiveEffects],
    );

    const packedFxRef = useRef(packedFx);
    packedFxRef.current = packedFx;
    const particleLayersRef = useRef(particleLayers);
    particleLayersRef.current = particleLayers;
    const customCanvasLayersRef = useRef(customCanvasLayers);
    customCanvasLayersRef.current = customCanvasLayers;
    const effectMaskSignature = useMemo(
      () => computeEffectMaskSignature(packedFx.shaderLayers, particleLayers, customCanvasLayers),
      [packedFx.shaderLayers, particleLayers, customCanvasLayers],
    );
    const maskAtlasRef = useRef<PackedEffectMaskAtlas | null>(null);
    const normalTexRef = useRef<THREE.Texture | null>(null);
    const liveTimelineSecRef = useRef(0);

    // Three.js persistent engine objects stored in a ref so React updates never rebuild the WebGL context
    const engineRef = useRef<{
      renderer: THREE.WebGLRenderer;
      scene: THREE.Scene;
      camera: THREE.PerspectiveCamera;
      pomMesh: THREE.Mesh;
      pomMaterial: THREE.ShaderMaterial;
      ldiGroup: THREE.Group;
      bgMesh: THREE.Mesh;
      midMesh: THREE.Mesh;
      fgMesh: THREE.Mesh;
      bgMat: THREE.ShaderMaterial;
      midMat: THREE.ShaderMaterial;
      fgMat: THREE.ShaderMaterial;
      stageGrid: THREE.LineSegments;
      particleSlots: Array<{
        points: THREE.Points;
        material: THREE.ShaderMaterial;
        geometry: THREE.BufferGeometry;
        maxCount: number;
      }>;
      customCanvasSlots: Array<{
        canvas: HTMLCanvasElement;
        ctx: CanvasRenderingContext2D | null;
        texture: THREE.CanvasTexture;
        lastScriptId: string;
        lastParamsKey: string;
        lastDrawnTime: number;
      }>;
      emptyMaskTex: THREE.DataTexture;
      flatNormalTex: THREE.DataTexture;
      textures: THREE.Texture[];
      aspectRatio: number;
      renderNow: () => void;
      renderDeterministicFrame: (timeSec: number) => void;
      resetCustomCanvasSlots: () => void;
    } | null>(null);

    /**
     * Draws strictly the active Cinema Matte rectangle (e.g. exact 9:16 vertical Reels frame)
     * from the WebGL canvas onto an export 2D canvas with zero black sidebars or UI overlap.
     */
    const drawCroppedFrameToCanvas = (
      sourceWebGlCanvas: HTMLCanvasElement,
      targetCtx: CanvasRenderingContext2D,
      outW: number,
      outH: number,
    ) => {
      const container = mountRef.current;
      const matte = matteRectRef.current;
      const cssW = Math.max(1, container?.clientWidth || sourceWebGlCanvas.width);
      const cssH = Math.max(1, container?.clientHeight || sourceWebGlCanvas.height);
      const scaleX = sourceWebGlCanvas.width / cssW;
      const scaleY = sourceWebGlCanvas.height / cssH;

      const isExploded =
        stateRef.current.pipelineMode === 'exploded' && stateRef.current.activeTab !== 'depth';

      targetCtx.fillStyle = '#0b0d10';
      targetCtx.fillRect(0, 0, outW, outH);
      targetCtx.imageSmoothingEnabled = true;
      targetCtx.imageSmoothingQuality = 'high';

      if (isExploded || matte.width < 16 || matte.height < 16) {
        targetCtx.drawImage(sourceWebGlCanvas, 0, 0, outW, outH);
        return;
      }

      const sx = Math.max(0, Math.round(matte.x * scaleX));
      const sy = Math.max(0, Math.round(matte.yFromTop * scaleY));
      const sw = Math.min(sourceWebGlCanvas.width - sx, Math.max(1, Math.round(matte.width * scaleX)));
      const sh = Math.min(sourceWebGlCanvas.height - sy, Math.max(1, Math.round(matte.height * scaleY)));
      targetCtx.drawImage(sourceWebGlCanvas, sx, sy, sw, sh, 0, 0, outW, outH);
    };

    useImperativeHandle(ref, () => ({
      getCurrentTimeSec() {
        return liveTimelineSecRef.current;
      },
      captureFrameDataUrl() {
        const eng = engineRef.current;
        if (!eng) return null;
        const lockedTime = stateRef.current.lockedTimeSec;
        // A scrub may be committed before the next viewport tick. Use the same
        // deterministic time path as MP4, rather than re-rendering stale uniforms.
        if (lockedTime !== null) eng.renderDeterministicFrame(lockedTime);
        else eng.renderNow();
        const matte = matteRectRef.current;
        const dims = computeExportDimensions(matte.targetAspect, 1280);
        const outCanvas = document.createElement('canvas');
        outCanvas.width = dims.width;
        outCanvas.height = dims.height;
        const ctx = outCanvas.getContext('2d');
        if (!ctx) return eng.renderer.domElement.toDataURL('image/png');
        drawCroppedFrameToCanvas(eng.renderer.domElement, ctx, dims.width, dims.height);
        return outCanvas.toDataURL('image/png');
      },
      recordLoopWebm(durationSec, onProgress) {
        return new Promise<Blob>((resolve, reject) => {
          const eng = engineRef.current;
          if (!eng) {
            reject(new Error('WebGL-рендерер не готов'));
            return;
          }
          const webglCanvas = eng.renderer.domElement;
          const matte = matteRectRef.current;
          const dims = computeExportDimensions(matte.targetAspect, 1280);
          const cropCanvas = document.createElement('canvas');
          cropCanvas.width = dims.width;
          cropCanvas.height = dims.height;
          const cropCtx = cropCanvas.getContext('2d');
          if (!cropCtx) {
            reject(new Error('Не удалось инициализировать 2D-буфер экспорта'));
            return;
          }

          if (typeof cropCanvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
            reject(new Error('Браузер не поддерживает запись WebM-видео через MediaRecorder'));
            return;
          }

          // Prime first frame before opening MediaRecorder stream
          eng.renderNow();
          drawCroppedFrameToCanvas(webglCanvas, cropCtx, dims.width, dims.height);

          const stream = cropCanvas.captureStream(30);
          const mimeCandidates = [
            'video/webm;codecs=vp9',
            'video/webm;codecs=vp8',
            'video/webm',
          ];
          const mimeType =
            mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';

          const chunks: Blob[] = [];
          const recorder = new MediaRecorder(stream, {
            mimeType,
            videoBitsPerSecond: 6_500_000,
          });

          let rafCopyId = 0;
          let stopped = false;
          const copyFrame = () => {
            if (stopped) return;
            drawCroppedFrameToCanvas(webglCanvas, cropCtx, dims.width, dims.height);
            rafCopyId = window.requestAnimationFrame(copyFrame);
          };

          recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) chunks.push(ev.data);
          };
          recorder.onerror = () => {
            stopped = true;
            window.cancelAnimationFrame(rafCopyId);
            reject(new Error('Ошибка записи видеопотока'));
          };
          recorder.onstop = () => {
            stopped = true;
            window.cancelAnimationFrame(rafCopyId);
            stream.getTracks().forEach((t) => t.stop());
            resolve(new Blob(chunks, { type: mimeType }));
          };

          const startTime = performance.now();
          const durationMs = Math.max(1000, durationSec * 1000);
          recorder.start(120);
          rafCopyId = window.requestAnimationFrame(copyFrame);

          const timer = window.setInterval(() => {
            const elapsed = performance.now() - startTime;
            onProgress(Math.min(1, elapsed / durationMs));
            if (elapsed >= durationMs) {
              window.clearInterval(timer);
              if (recorder.state !== 'inactive') recorder.stop();
            }
          }, 80);
        });
      },
      async recordLoopMp4(durationSec, onProgress) {
        const eng = engineRef.current;
        if (!eng) {
          throw new Error('WebGL-рендерер не готов');
        }
        const webglCanvas = eng.renderer.domElement;
        const matte = matteRectRef.current;
        const dims = computeExportDimensions(matte.targetAspect, 1280);
        const cropCanvas = document.createElement('canvas');
        cropCanvas.width = dims.width;
        cropCanvas.height = dims.height;
        const cropCtx = cropCanvas.getContext('2d', { alpha: false });
        if (!cropCtx) {
          throw new Error('Не удалось инициализировать 2D-буфер экспорта');
        }

        exportingRef.current = true;
        try {
          return await exportCanvasSequenceToMp4({
            canvas: cropCanvas,
            width: dims.width,
            height: dims.height,
            durationSec,
            fps: 30,
            renderFrame: (tSec) => {
              eng.renderDeterministicFrame(tSec);
              drawCroppedFrameToCanvas(webglCanvas, cropCtx, dims.width, dims.height);
            },
            onProgress,
          });
        } finally {
          exportingRef.current = false;
        }
      },
    }));

    // Mount WebGLRenderer & Three.js scene ONCE
    useEffect(() => {
      const container = mountRef.current;
      if (!container) return;

      const isSoftwareGl = detectSoftwareGl();
      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({
          antialias: !isSoftwareGl,
          alpha: false,
          powerPreference: 'high-performance',
          preserveDrawingBuffer: true,
        });
      } catch {
        setWebglUnavailable(true);
        return;
      }

      const pixelRatio = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(pixelRatio);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setClearColor(0x0b0d10, 1);

      const width = Math.max(320, container.clientWidth);
      const height = Math.max(240, container.clientHeight);
      renderer.setSize(width, height, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      renderer.domElement.style.display = 'block';
      container.innerHTML = '';
      container.appendChild(renderer.domElement);

      const handleContextLost = (e: Event) => {
        e.preventDefault();
        setContextLost(true);
      };
      const handleContextRestored = () => {
        setContextLost(false);
      };
      renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x0b0d10);

      const camera = new THREE.PerspectiveCamera(38, width / height, 0.1, 40);
      camera.position.set(0, 0, 3.2);

      // Placeholder 1x1 dark texture + 1x1 fail-closed empty mask + 1x1 flat OpenGL normal (+Z)
      const blankData = new Uint8Array([16, 19, 24, 255]);
      const blankTex = new THREE.DataTexture(blankData, 1, 1);
      blankTex.colorSpace = THREE.NoColorSpace;
      blankTex.needsUpdate = true;
      const flatNormalData = new Uint8Array([128, 128, 255, 255]);
      const flatNormalTex = new THREE.DataTexture(flatNormalData, 1, 1);
      flatNormalTex.colorSpace = THREE.NoColorSpace;
      flatNormalTex.needsUpdate = true;
      const emptyMaskTex = createEmptyMaskTexture();

      // Custom GLSL shaders handle exact IEC sRGB -> Linear HDR -> Filmic -> sRGB conversion,
      // so all sampled color/canvas textures remain raw sRGB bytes (NoColorSpace) to prevent double-gamma.
      const createCustomCanvasTexture = (canvas: HTMLCanvasElement) => {
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.NoColorSpace;
        tex.premultiplyAlpha = false;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.generateMipmaps = false;
        tex.needsUpdate = true;
        return tex;
      };

      const customCanvasSlots = Array.from({ length: MAX_CUSTOM_CANVAS_LAYERS }, () => {
        const canvas = document.createElement('canvas');
        canvas.width = 2;
        canvas.height = 2;
        const ctx = canvas.getContext('2d');
        ctx?.clearRect(0, 0, 2, 2);
        return {
          canvas,
          ctx,
          texture: createCustomCanvasTexture(canvas),
          lastScriptId: '',
          lastParamsKey: '',
          lastDrawnTime: Number.NaN,
        };
      });

      const planeGeo = new THREE.PlaneGeometry(1, 1, 1, 1);

      const makeVec4Array = (n: number, x = 0, y = 0, z = 0, w = 0) =>
        Array.from({ length: n }, () => new THREE.Vector4(x, y, z, w));

      // 1. Hybrid POM Raymarching + Disocclusion Inpaint + Modular Z-Depth VFX Compositing Stack
      const pomMaterial = new THREE.ShaderMaterial({
        uniforms: {
          uColorMap: { value: blankTex },
          uDepthMap: { value: blankTex },
          uInpaintedBgMap: { value: blankTex },
          uNormalMap: { value: flatNormalTex },
          uHasNormalMap: { value: 0 },
          uParallaxOffset: { value: new THREE.Vector2(0, 0) },
          uDepthScale: { value: 0.28 },
          uConvergence: { value: 0.65 },
          uDofAmount: { value: 0.18 },
          uChromatic: { value: 0.08 },
          uVignette: { value: 0.26 },
          uUseInpaintBlend: { value: 1 },
          uForegroundCut: { value: 0.72 },
          uMidgroundCut: { value: 0.36 },
          uOverlayMode: { value: 0 },
          uSplitX: { value: 0.5 },
          uSteps: { value: isSoftwareGl ? 10 : 18 },
          uTexelSize: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
          uCropScale: { value: new THREE.Vector2(1, 1) },
          uCropOffset: { value: new THREE.Vector2(0, 0) },
          uPanelCount: { value: 0 },
          uPanelRects: {
            value: [
              new THREE.Vector4(0, 0, 1, 1),
              new THREE.Vector4(0, 0, 1, 1),
              new THREE.Vector4(0, 0, 1, 1),
              new THREE.Vector4(0, 0, 1, 1),
            ],
          },
          uPanelOffsets: {
            value: [
              new THREE.Vector2(0, 0),
              new THREE.Vector2(0, 0),
              new THREE.Vector2(0, 0),
              new THREE.Vector2(0, 0),
            ],
          },
          uTime: { value: 0 },
          uEffectMaskTex0: { value: emptyMaskTex },
          uEffectMaskTex1: { value: emptyMaskTex },
          uFxCount: { value: 0 },
          uGodRaySamples: { value: isSoftwareGl ? 10 : 18 },
          uShadowSteps: { value: isSoftwareGl ? 10 : 14 },
          uFxMeta: { value: makeVec4Array(MAX_SHADER_EFFECTS, 0, 0, 0, 1) },
          uFxDepth: { value: makeVec4Array(MAX_SHADER_EFFECTS, 0, 1, 0.06, 0) },
          uFxColor: { value: makeVec4Array(MAX_SHADER_EFFECTS, 1, 1, 1, 0) },
          uFxParam1: { value: makeVec4Array(MAX_SHADER_EFFECTS) },
          uFxParam2: { value: makeVec4Array(MAX_SHADER_EFFECTS) },
          uFxParam3: { value: makeVec4Array(MAX_SHADER_EFFECTS) },
          uCustomCanvasTex0: { value: customCanvasSlots[0].texture },
          uCustomCanvasTex1: { value: customCanvasSlots[1].texture },
          uCustomCanvasMaskTex: { value: emptyMaskTex },
          uCustomCanvasCount: { value: 0 },
          uCustomCanvasMeta: { value: makeVec4Array(MAX_CUSTOM_CANVAS_LAYERS, 0, 0, 0, 0) },
          uCustomCanvasDepth: { value: makeVec4Array(MAX_CUSTOM_CANVAS_LAYERS, 0, 1, 0.06, 0) },
        },
        vertexShader: POM_VERTEX_SHADER,
        fragmentShader: POM_FRAGMENT_SHADER,
        depthWrite: true,
        depthTest: true,
      });
      const pomMesh = new THREE.Mesh(planeGeo, pomMaterial);
      scene.add(pomMesh);

      // 2. LDI 3-Plane Separated Stack (Background Inpainted, Midground, Foreground)
      const ldiGroup = new THREE.Group();
      const createLdiMat = (layerDepth: number) =>
        new THREE.ShaderMaterial({
          uniforms: {
            uLayerMap: { value: blankTex },
            uDepthMap: { value: blankTex },
            uLayerDepth: { value: layerDepth },
            uConvergence: { value: 0.52 },
            uDofAmount: { value: 0.2 },
            uChromatic: { value: 0.15 },
            uVignette: { value: 0.35 },
            uIsExploded: { value: 0 },
            uShowRawHoleChecker: { value: 0 },
            uTexelSize: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
            uCropScale: { value: new THREE.Vector2(1, 1) },
            uCropOffset: { value: new THREE.Vector2(0, 0) },
          },
          vertexShader: LDI_VERTEX_SHADER,
          fragmentShader: LDI_FRAGMENT_SHADER,
          transparent: true,
          depthWrite: false,
          depthTest: true,
          side: THREE.DoubleSide,
        });

      const bgMat = createLdiMat(0.15);
      const midMat = createLdiMat(0.5);
      const fgMat = createLdiMat(0.88);

      const bgMesh = new THREE.Mesh(planeGeo, bgMat);
      bgMesh.renderOrder = 1;
      const midMesh = new THREE.Mesh(planeGeo, midMat);
      midMesh.renderOrder = 2;
      const fgMesh = new THREE.Mesh(planeGeo, fgMat);
      fgMesh.renderOrder = 3;

      ldiGroup.add(bgMesh, midMesh, fgMesh);
      scene.add(ldiGroup);

      // Technical 3D Depth Stage Grid visible only during "3D Разбор слоёв" (Exploded view)
      const gridPoints: number[] = [];
      const gridY = -1.08;
      for (let i = -5; i <= 5; i++) {
        const x = i * 0.42;
        gridPoints.push(x, gridY, -1.2, x, gridY, 1.2);
      }
      for (let j = -4; j <= 4; j++) {
        const z = j * 0.3;
        gridPoints.push(-2.1, gridY, z, 2.1, gridY, z);
      }
      const gridGeo = new THREE.BufferGeometry();
      gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(gridPoints, 3));
      const gridMat = new THREE.LineBasicMaterial({
        color: 0xe59838,
        transparent: true,
        opacity: 0.22,
      });
      const stageGrid = new THREE.LineSegments(gridGeo, gridMat);
      stageGrid.visible = false;
      scene.add(stageGrid);

      // 3. Modular 3D Soft-Depth-Faded Particle Layer Pool (deterministic seeded PRNG for exact ?t= & MP4 parity)
      const maxParticlesPerSlot = isSoftwareGl ? 72 : 120;
      const particleSlots: Array<{
        points: THREE.Points;
        material: THREE.ShaderMaterial;
        geometry: THREE.BufferGeometry;
        maxCount: number;
      }> = [];

      const makeSeededRng = (seedInit: number) => {
        let s = seedInit >>> 0;
        return () => {
          s = (s * 1664525 + 1013904223) >>> 0;
          return s / 4294967296;
        };
      };

      for (let slot = 0; slot < MAX_PARTICLE_LAYERS; slot++) {
        const rng = makeSeededRng(104729 + slot * 7919);
        const pPositions = new Float32Array(maxParticlesPerSlot * 3);
        const pScales = new Float32Array(maxParticlesPerSlot);
        const pPhases = new Float32Array(maxParticlesPerSlot);
        const pDepthNorm = new Float32Array(maxParticlesPerSlot);
        for (let i = 0; i < maxParticlesPerSlot; i++) {
          pPositions[i * 3] = rng() - 0.5;
          pPositions[i * 3 + 1] = rng() - 0.5;
          pPositions[i * 3 + 2] = 0;
          pScales[i] = 0.65 + rng() * 0.95;
          pPhases[i] = rng() * Math.PI * 2;
          pDepthNorm[i] = (i + rng()) / maxParticlesPerSlot;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pPositions, 3));
        geo.setAttribute('aScale', new THREE.BufferAttribute(pScales, 1));
        geo.setAttribute('aPhase', new THREE.BufferAttribute(pPhases, 1));
        geo.setAttribute('aDepthNorm', new THREE.BufferAttribute(pDepthNorm, 1));

        const mat = new THREE.ShaderMaterial({
          uniforms: {
            uTime: { value: 0 },
            uPreset: { value: 0 },
            uPixelRatio: { value: pixelRatio },
            uBounds: { value: new THREE.Vector2(3.2, 1.8) },
            uDepthRange: { value: new THREE.Vector2(0.05, 0.55) },
            uVelocity: { value: new THREE.Vector2(0.02, -0.04) },
            uTurbulence: { value: 0.4 },
            uSizeScale: { value: 1.0 },
            uOpacity: { value: 0.7 },
            uEmitter: { value: new THREE.Vector4(0.5, 0.5, 0, 0) },
            uCropScale: { value: new THREE.Vector2(1, 1) },
            uCropOffset: { value: new THREE.Vector2(0, 0) },
            uParallaxOffset: { value: new THREE.Vector2(0, 0) },
            uDepthScale: { value: 0.28 },
            uConvergence: { value: 0.65 },
            uDepthMap: { value: blankTex },
            uParticleMaskTex: { value: emptyMaskTex },
            uMaskChannel: { value: slot },
            uHasSpatialMask: { value: 0 },
            uSoftDepthFade: { value: 0.08 },
            uPrimaryColor: { value: new THREE.Vector3(1, 0.9, 0.72) },
            uSecondaryColor: { value: new THREE.Vector3(1, 0.65, 0.35) },
            uLightBoost: { value: 1.0 },
            uLightCount: { value: 0 },
            uLightSources: {
              value: makeVec4Array(MAX_SCENE_LIGHT_SOURCES),
            },
            uLightColors: {
              value: Array.from(
                { length: MAX_SCENE_LIGHT_SOURCES },
                () => new THREE.Vector3(1, 0.85, 0.65),
              ),
            },
            uPanelCount: { value: 0 },
            uPanelRects: {
              value: [
                new THREE.Vector4(0, 0, 1, 1),
                new THREE.Vector4(0, 0, 1, 1),
                new THREE.Vector4(0, 0, 1, 1),
                new THREE.Vector4(0, 0, 1, 1),
              ],
            },
          },
          vertexShader: DEPTH_PARTICLE_VERTEX_SHADER,
          fragmentShader: DEPTH_PARTICLE_FRAGMENT_SHADER,
          transparent: true,
          depthWrite: false,
          depthTest: false,
          blending: THREE.AdditiveBlending,
        });
        const points = new THREE.Points(geo, mat);
        points.renderOrder = 4 + slot;
        points.visible = false;
        scene.add(points);
        particleSlots.push({ points, material: mat, geometry: geo, maxCount: maxParticlesPerSlot });
      }

      // Scratch camera state for silky exponential damping
      let simTime = 0;
      let lastPerf = performance.now();
      let smoothOffX = 0;
      let smoothOffY = 0;
      let smoothDollyZ = 0;
      let smoothFov = 38;
      let smoothYaw = 0;
      let smoothPitch = 0;
      let smoothExplode = 0;
      const initFrustumH = 2 * Math.tan((38 * Math.PI) / 360) * 3.2;
      const initDockOpen = !dockCollapsedRef.current;
      const initTab = stateRef.current.activeTab;
      const initIsMonitor = initTab === 'scene' || initTab === 'masks';
      let smoothFrameY = initDockOpen
        ? initFrustumH * (initTab === 'layers' ? 0.165 : initIsMonitor ? 0.192 : 0.145)
        : 0;

      const updateFrame = (dt: number, forcedSimTime?: number) => {
        const s = stateRef.current;
        const eng = engineRef.current;
        const srcAspect = eng ? eng.aspectRatio : 9 / 16;
        const targetAspect = resolveTargetAspect(s.frameAspect, srcAspect);
        const crop = computeCoverCropTransform(srcAspect, targetAspect, cropFocusRef.current);

        const isDepthEdit = s.activeTab === 'depth';
        const comicActive =
          !isDepthEdit && s.comicMode !== 'off' && s.comicPanels.length >= 2;
        const isExploded = s.pipelineMode === 'exploded' && !isDepthEdit && !comicActive;
        const usePom =
          isDepthEdit ||
          comicActive ||
          s.pipelineMode === 'pom' ||
          s.depthOverlay !== 'final';

        // Exact time-scaling parity between live playback, ?t=<sec> / scrubber inspection, and deterministic MP4 export
        const isDeterministicSnap = forcedSimTime !== undefined || s.lockedTimeSec !== null;
        if (forcedSimTime !== undefined) {
          simTime = computeSyncedSimTime(forcedSimTime, s.speed);
        } else if (s.lockedTimeSec !== null) {
          simTime = computeSyncedSimTime(s.lockedTimeSec, s.speed);
          liveTimelineSecRef.current = s.lockedTimeSec;
        } else if (s.isPlaying && !isDepthEdit) {
          simTime += dt * s.speed;
          liveTimelineSecRef.current = simTime / Math.max(0.1, s.speed);
        }

        // Smooth pointer tracking
        const ptr = pointerRef.current;
        const pLerp = isDeterministicSnap ? 1 : 1 - Math.exp(-8 * dt);
        ptr.x += (ptr.targetX - ptr.x) * pLerp;
        ptr.y += (ptr.targetY - ptr.y) * pLerp;

        const targetRig = isDepthEdit
          ? { offsetX: 0, offsetY: 0, dollyZ: 0, fov: 38, yaw: 0, pitch: 0, roll: 0 }
          : computeCameraRig({
              preset: s.motionPreset,
              timeSec: simTime,
              amplitude: s.parallaxStrength,
              pointerX: ptr.x,
              pointerY: ptr.y,
              exploded: isExploded,
              baseFovDeg: 38,
              baseDistance: 3.2,
            });

        const damp = isDeterministicSnap ? 1 : 1 - Math.exp(-6.5 * dt);
        smoothOffX += (targetRig.offsetX - smoothOffX) * damp;
        smoothOffY += (targetRig.offsetY - smoothOffY) * damp;
        smoothDollyZ += (targetRig.dollyZ - smoothDollyZ) * damp;
        smoothFov += (targetRig.fov - smoothFov) * damp;
        smoothYaw += (targetRig.yaw - smoothYaw) * damp;
        smoothPitch += (targetRig.pitch - smoothPitch) * damp;
        smoothExplode += ((isExploded ? 1 : 0) - smoothExplode) * damp;

        // Compute ideal plane size so both 9:16 vertical and 16:9 horizontal frames sit cleanly ABOVE the dock
        const viewAspect = camera.aspect;
        const baseDistance = 3.2;
        const frustumH = 2 * Math.tan((38 * Math.PI) / 360) * baseDistance;
        const frustumW = frustumH * viewAspect;

        const dockOpen = !dockCollapsedRef.current;
        const isLayersTab = s.activeTab === 'layers';
        const isMonitorTab = s.activeTab === 'scene' || s.activeTab === 'masks';
        const targetFrameY = dockOpen
          ? frustumH * (isLayersTab ? 0.165 : isMonitorTab ? 0.192 : 0.145)
          : 0;
        smoothFrameY += (targetFrameY - smoothFrameY) * damp;

        const marginH = isExploded
          ? 0.54
          : dockOpen
            ? isLayersTab
              ? 0.60
              : isMonitorTab
                ? 0.555
                : 0.64
            : 0.9;
        const marginW = isExploded ? 0.72 : 0.92;
        let planeH = frustumH * marginH;
        let planeW = planeH * targetAspect;
        if (planeW > frustumW * marginW) {
          planeW = frustumW * marginW;
          planeH = planeW / targetAspect;
        }

        pomMesh.visible = usePom;
        ldiGroup.visible = !usePom;
        stageGrid.visible = !usePom && smoothExplode > 0.12;
        stageGrid.position.y = 0;
        (stageGrid.material as THREE.LineBasicMaterial).opacity = smoothExplode * 0.24;

        if (usePom) {
          camera.position.set(0, -smoothFrameY, baseDistance + smoothDollyZ * 0.45);
          camera.fov = smoothFov;
          camera.lookAt(0, -smoothFrameY, 0);
          camera.updateProjectionMatrix();

          pomMesh.position.set(0, 0, 0);
          pomMesh.scale.set(planeW, planeH, 1);
          pomMaterial.uniforms.uParallaxOffset.value.set(smoothOffX * 2.0, smoothOffY * 2.0);
          pomMaterial.uniforms.uDepthScale.value = s.parallaxStrength;
          pomMaterial.uniforms.uConvergence.value = s.convergence;
          pomMaterial.uniforms.uDofAmount.value = isDepthEdit ? 0 : s.dofAmount;
          pomMaterial.uniforms.uChromatic.value = isDepthEdit ? 0 : s.chromaticAmount;
          pomMaterial.uniforms.uVignette.value = isDepthEdit ? 0.1 : s.vignetteAmount;
          pomMaterial.uniforms.uUseInpaintBlend.value = s.inpaintMode === 'none' ? 0 : 1;
          pomMaterial.uniforms.uForegroundCut.value = s.foregroundCut;
          pomMaterial.uniforms.uMidgroundCut.value = s.midgroundCut;
          pomMaterial.uniforms.uTime.value = simTime;

          // Upload packed modular Z-Depth VFX uniforms (zero allocation in render loop)
          const fxActive = !isDepthEdit && s.depthOverlay === 'final' && !s.effectsBypass;
          const packed = packedFxRef.current;
          pomMaterial.uniforms.uFxCount.value = fxActive ? packed.count : 0;
          if (fxActive && packed.count > 0) {
            const metaU = pomMaterial.uniforms.uFxMeta.value as THREE.Vector4[];
            const depthU = pomMaterial.uniforms.uFxDepth.value as THREE.Vector4[];
            const colorU = pomMaterial.uniforms.uFxColor.value as THREE.Vector4[];
            const p1U = pomMaterial.uniforms.uFxParam1.value as THREE.Vector4[];
            const p2U = pomMaterial.uniforms.uFxParam2.value as THREE.Vector4[];
            const p3U = pomMaterial.uniforms.uFxParam3.value as THREE.Vector4[];
            for (let i = 0; i < packed.count; i++) {
              const m = packed.meta[i];
              const d = packed.depth[i];
              const c = packed.color[i];
              const p1 = packed.param1[i];
              const p2 = packed.param2[i];
              const p3 = packed.param3[i];
              metaU[i].set(m[0], m[1], m[2], m[3]);
              depthU[i].set(d[0], d[1], d[2], d[3]);
              colorU[i].set(c[0], c[1], c[2], c[3]);
              p1U[i].set(p1[0], p1[1], p1[2], p1[3]);
              p2U[i].set(p2[0], p2[1], p2[2], p2[3]);
              p3U[i].set(p3[0], p3[1], p3[2], p3[3]);
            }
          }

          // Update Z-Occluded Scripted Canvas2D Actor Layers (<= 768px offscreen canvas uploaded only when simTime advances)
          const cLayers = customCanvasLayersRef.current;
          const activeCustomCount = fxActive ? Math.min(MAX_CUSTOM_CANVAS_LAYERS, cLayers.length) : 0;
          pomMaterial.uniforms.uCustomCanvasCount.value = activeCustomCount;
          if (activeCustomCount > 0) {
            const cMetaU = pomMaterial.uniforms.uCustomCanvasMeta.value as THREE.Vector4[];
            const cDepthU = pomMaterial.uniforms.uCustomCanvasDepth.value as THREE.Vector4[];
            for (let c = 0; c < activeCustomCount; c++) {
              const layer = cLayers[c];
              const slot = customCanvasSlots[c];
              const drawFn = getCustomCanvasScript(layer.scriptId);
              if (!drawFn || !slot.ctx) {
                cMetaU[c].set(0, 0, 0, 0);
                continue;
              }
              const maxEdge = Math.min(768, Math.max(128, Math.round(layer.resolution ?? 640)));
              const safeAspect = Math.max(0.25, Math.min(4.0, srcAspect));
              const cw = safeAspect >= 1 ? maxEdge : Math.max(64, Math.round(maxEdge * safeAspect));
              const ch = safeAspect >= 1 ? Math.max(64, Math.round(maxEdge / safeAspect)) : maxEdge;

              if (slot.canvas.width !== cw || slot.canvas.height !== ch) {
                slot.canvas.width = cw;
                slot.canvas.height = ch;
                const oldTex = slot.texture;
                slot.texture = createCustomCanvasTexture(slot.canvas);
                if (c === 0) pomMaterial.uniforms.uCustomCanvasTex0.value = slot.texture;
                else pomMaterial.uniforms.uCustomCanvasTex1.value = slot.texture;
                oldTex.dispose();
                slot.lastDrawnTime = Number.NaN;
              }

              const layerTime = simTime * (layer.speed ?? 1.0);
              const paramsKey = layer.params ? JSON.stringify(layer.params) : '';
              if (
                slot.lastScriptId !== layer.scriptId ||
                slot.lastParamsKey !== paramsKey ||
                Number.isNaN(slot.lastDrawnTime) ||
                Math.abs(slot.lastDrawnTime - layerTime) > 1e-4
              ) {
                drawFn(slot.ctx, cw, ch, layerTime, layer.params ?? {});
                slot.texture.needsUpdate = true;
                slot.lastScriptId = layer.scriptId;
                slot.lastParamsKey = paramsKey;
                slot.lastDrawnTime = layerTime;
              }

              cMetaU[c].set(
                1,
                layer.opacity ?? 0.9,
                blendModeToCode(layer.blendMode ?? 'normal'),
                hasSpatialConfinement(layer) ? 1 : 0,
              );
              cDepthU[c].set(
                layer.depthRange[0],
                layer.depthRange[1],
                layer.depthFeather ?? 0.05,
                0,
              );
            }
          }

          if (comicActive) {
            const count = Math.min(4, s.comicPanels.length);
            const rectsUniform = pomMaterial.uniforms.uPanelRects.value as THREE.Vector4[];
            const offsetsUniform = pomMaterial.uniforms.uPanelOffsets.value as THREE.Vector2[];

            for (let k = 0; k < count; k++) {
              const [uMin, vMin, uMax, vMax] = panelRectToWebGlUv(s.comicPanels[k]);
              rectsUniform[k].set(uMin, vMin, uMax, vMax);
              // Give each comic panel organic, slightly phase-offset 2.5D motion in living-page mode
              const panelRig =
                s.comicMode === 'living-page'
                  ? computeCameraRig({
                      preset: s.motionPreset,
                      timeSec: simTime + k * 1.65,
                      amplitude: s.parallaxStrength,
                      pointerX: ptr.x,
                      pointerY: ptr.y,
                      exploded: false,
                      baseFovDeg: 38,
                      baseDistance: 3.2,
                    })
                  : targetRig;
              const panelMultiplier =
                s.comicMode === 'living-page' &&
                s.comicActivePanel >= 0 &&
                s.comicActivePanel !== k
                  ? 0.25
                  : 1.0;
              offsetsUniform[k].set(
                panelRig.offsetX * 2.1 * panelMultiplier,
                panelRig.offsetY * 2.1 * panelMultiplier,
              );
            }
            pomMaterial.uniforms.uPanelCount.value = count;

            if (s.comicMode === 'cinema-tour') {
              const tour = computeComicTourCamera({
                panels: s.comicPanels,
                timeSec: simTime,
                holdSec: s.comicHoldSec,
                transitionSec: 0.85,
                sourceAspect: srcAspect,
                targetAspect,
                lockedPanelIndex: s.comicActivePanel,
              });
              pomMaterial.uniforms.uCropScale.value.set(tour.cropScaleX, tour.cropScaleY);
              pomMaterial.uniforms.uCropOffset.value.set(tour.cropOffsetX, tour.cropOffsetY);
            } else {
              pomMaterial.uniforms.uCropScale.value.set(crop.scaleX, crop.scaleY);
              pomMaterial.uniforms.uCropOffset.value.set(crop.offsetX, crop.offsetY);
            }
          } else {
            pomMaterial.uniforms.uPanelCount.value = 0;
            pomMaterial.uniforms.uCropScale.value.set(crop.scaleX, crop.scaleY);
            pomMaterial.uniforms.uCropOffset.value.set(crop.offsetX, crop.offsetY);
          }

          const overlayCode =
            s.depthOverlay === 'grayscale'
              ? 1
              : s.depthOverlay === 'heatmap'
                ? 2
                : s.depthOverlay === 'split'
                  ? 3
                  : s.depthOverlay === 'masks'
                    ? 4
                    : s.depthOverlay === 'normals'
                      ? 5
                      : 0;
          pomMaterial.uniforms.uOverlayMode.value = overlayCode;
          pomMaterial.uniforms.uSplitX.value = 0.5 + ptr.x * 0.38;
        } else {
          const camDist =
            baseDistance + smoothDollyZ * (0.55 + smoothExplode * 0.45) + smoothExplode * 0.7;
          const camX = smoothOffX * (0.68 + smoothExplode * 1.65);
          const camY = -smoothFrameY + smoothOffY * (0.48 + smoothExplode * 0.75);
          camera.position.set(camX, camY, camDist);
          camera.fov = smoothFov;
          const sep = (0.24 + s.layerSeparation * 0.38) * (1 + smoothExplode * 1.45);
          const zBg = -sep * 0.55;
          const zMid = 0.0;
          const zFg = sep * 0.55;
          const focusZ = THREE.MathUtils.lerp(zBg, zFg, s.convergence);
          camera.lookAt(0, -smoothFrameY, focusZ);
          camera.rotation.z += targetRig.roll;
          camera.updateProjectionMatrix();

          const scaleForZ = (z: number) => {
            const distFromCam = Math.max(0.5, baseDistance - z);
            const overscan = isExploded ? 1.0 : 1.14;
            return (distFromCam / baseDistance) * overscan;
          };

          const bgScale = scaleForZ(zBg);
          const midScale = scaleForZ(zMid);
          const fgScale = scaleForZ(zFg);

          bgMesh.position.set(0, 0, zBg);
          bgMesh.scale.set(planeW * bgScale, planeH * bgScale, 1);

          midMesh.position.set(0, 0, zMid);
          midMesh.scale.set(planeW * midScale, planeH * midScale, 1);

          fgMesh.position.set(0, 0, zFg);
          fgMesh.scale.set(planeW * fgScale, planeH * fgScale, 1);

          const rawHoleChecker = s.inpaintMode === 'none' ? 1 : 0;
          const updateLdiUniforms = (mat: THREE.ShaderMaterial, showChecker: number) => {
            mat.uniforms.uConvergence.value = s.convergence;
            mat.uniforms.uDofAmount.value = s.dofAmount;
            mat.uniforms.uChromatic.value = s.chromaticAmount;
            mat.uniforms.uVignette.value = s.vignetteAmount;
            mat.uniforms.uIsExploded.value = smoothExplode;
            mat.uniforms.uShowRawHoleChecker.value = showChecker;
            mat.uniforms.uCropScale.value.set(crop.scaleX, crop.scaleY);
            mat.uniforms.uCropOffset.value.set(crop.offsetX, crop.offsetY);
          };
          updateLdiUniforms(bgMat, rawHoleChecker);
          updateLdiUniforms(midMat, 0);
          updateLdiUniforms(fgMat, 0);
        }

        // Fixed Cinema Matte Scissor Crop in normal playback (eliminates floating skewed card borders!)
        const canvasW = Math.max(1, container.clientWidth);
        const canvasH = Math.max(1, container.clientHeight);
        const matteW = Math.round((planeW / frustumW) * canvasW);
        const matteH = Math.round((planeH / frustumH) * canvasH);
        const matteX = Math.round((canvasW - matteW) * 0.5);
        const centerYFromBottom = canvasH * 0.5 + (smoothFrameY / frustumH) * canvasH;
        const matteYBottom = Math.round(centerYFromBottom - matteH * 0.5);
        const matteYTop = Math.round(canvasH - (matteYBottom + matteH));

        matteRectRef.current = {
          x: Math.max(0, matteX),
          yFromTop: Math.max(0, matteYTop),
          width: Math.max(1, Math.min(canvasW, matteW)),
          height: Math.max(1, Math.min(canvasH, matteH)),
          targetAspect,
          sourceAspect: srcAspect,
        };

        // Imperatively lock HTML overlays (comic guides & mask zone inspector) to the exact live WebGL matte rect (zero React setState)
        const syncOverlayToMatte = (
          el: HTMLDivElement | null,
          cacheRef: React.MutableRefObject<{ x: number; y: number; w: number; h: number }>,
        ) => {
          if (!el) return;
          const m = matteRectRef.current;
          const prev = cacheRef.current;
          if (
            Math.abs(prev.x - m.x) >= 0.5 ||
            Math.abs(prev.y - m.yFromTop) >= 0.5 ||
            Math.abs(prev.w - m.width) >= 0.5 ||
            Math.abs(prev.h - m.height) >= 0.5
          ) {
            el.style.left = `${m.x}px`;
            el.style.top = `${m.yFromTop}px`;
            el.style.width = `${m.width}px`;
            el.style.height = `${m.height}px`;
            el.style.opacity = '1';
            cacheRef.current = { x: m.x, y: m.yFromTop, w: m.width, h: m.height };
          }
        };
        syncOverlayToMatte(guideOverlayRef.current, lastGuideBoxRef);
        syncOverlayToMatte(maskOverlayRef.current, lastMaskBoxRef);

        if (!isExploded && smoothExplode < 0.05) {
          renderer.setScissorTest(false);
          renderer.clear();
          renderer.setScissorTest(true);
          renderer.setScissor(
            Math.max(0, matteX),
            Math.max(0, matteYBottom),
            Math.max(1, Math.min(canvasW, matteW)),
            Math.max(1, Math.min(canvasH, matteH)),
          );
        } else {
          renderer.setScissorTest(false);
        }

        // Modular 3D Soft-Depth-Faded Particle Layers (Z-occluded, masked, comic-gutter safe, light-boosted)
        const pLayers = particleLayersRef.current;
        const showParticles =
          !isDepthEdit && s.depthOverlay === 'final' && !s.effectsBypass && !isExploded;
        const activeCropScale = usePom
          ? (pomMaterial.uniforms.uCropScale.value as THREE.Vector2)
          : new THREE.Vector2(crop.scaleX, crop.scaleY);
        const activeCropOffset = usePom
          ? (pomMaterial.uniforms.uCropOffset.value as THREE.Vector2)
          : new THREE.Vector2(crop.offsetX, crop.offsetY);
        const sceneLights = packedFxRef.current.lightSources;
        const activePanelCount = comicActive ? Math.min(4, s.comicPanels.length) : 0;
        const pomPanelRects = pomMaterial.uniforms.uPanelRects.value as THREE.Vector4[];

        for (let slot = 0; slot < MAX_PARTICLE_LAYERS; slot++) {
          const entry = particleSlots[slot];
          const layer = showParticles ? pLayers[slot] : undefined;
          if (!layer) {
            entry.points.visible = false;
            continue;
          }

          entry.points.visible = true;
          const desiredCount = Math.min(entry.maxCount, Math.max(6, layer.count ?? 36));
          entry.geometry.setDrawRange(0, desiredCount);

          const targetBlending =
            layer.preset === 'embers' || layer.preset === 'dust'
              ? THREE.AdditiveBlending
              : THREE.NormalBlending;
          if (entry.material.blending !== targetBlending) {
            entry.material.blending = targetBlending;
          }

          const u = entry.material.uniforms;
          u.uTime.value = simTime * (layer.speed ?? 1.0);
          u.uPreset.value = particlePresetToCode(layer.preset);
          u.uBounds.value.set(planeW, planeH);
          u.uDepthRange.value.set(layer.depthRange[0], layer.depthRange[1]);
          const vel = layer.velocity ?? [0.02, -0.04];
          u.uVelocity.value.set(vel[0], vel[1]);
          u.uTurbulence.value = layer.turbulence ?? 0.45;
          u.uSizeScale.value = layer.size ?? 1.0;
          u.uOpacity.value = layer.opacity ?? 0.72;
          if (layer.emitter) {
            u.uEmitter.value.set(
              layer.emitter.x,
              layer.emitter.y,
              layer.emitter.rx,
              layer.emitter.ry,
            );
          } else {
            u.uEmitter.value.set(0.5, 0.5, 0, 0);
          }
          u.uCropScale.value.copy(activeCropScale);
          u.uCropOffset.value.copy(activeCropOffset);
          u.uParallaxOffset.value.set(smoothOffX * 2.0, smoothOffY * 2.0);
          u.uDepthScale.value = s.parallaxStrength;
          u.uConvergence.value = s.convergence;
          u.uHasSpatialMask.value = hasSpatialConfinement(layer) ? 1 : 0;
          u.uSoftDepthFade.value = layer.softDepthFade ?? 0.08;
          const c1 = parseHexToRgb01(layer.color, [1, 0.92, 0.78]);
          const c2 = parseHexToRgb01(
            layer.secondaryColor,
            layer.preset === 'embers' ? [1, 0.45, 0.14] : [0.82, 0.9, 1.0],
          );
          u.uPrimaryColor.value.set(c1[0], c1[1], c1[2]);
          u.uSecondaryColor.value.set(c2[0], c2[1], c2[2]);
          u.uLightBoost.value = layer.lightBoost ?? 1.1;
          u.uLightCount.value = sceneLights.length;
          const lsArr = u.uLightSources.value as THREE.Vector4[];
          const lcArr = u.uLightColors.value as THREE.Vector3[];
          for (let li = 0; li < sceneLights.length; li++) {
            const ls = sceneLights[li];
            lsArr[li].set(ls.u, ls.v, ls.radius, ls.intensity);
            lcArr[li].set(ls.color[0], ls.color[1], ls.color[2]);
          }
          u.uPanelCount.value = activePanelCount;
          if (activePanelCount > 0) {
            const prArr = u.uPanelRects.value as THREE.Vector4[];
            for (let pi = 0; pi < activePanelCount; pi++) {
              prArr[pi].copy(pomPanelRects[pi]);
            }
          }
        }
      };

      const renderNow = () => {
        renderer.render(scene, camera);
      };

      const renderDeterministicFrame = (timeSec: number) => {
        const savedTime = simTime;
        updateFrame(0, timeSec);
        renderer.render(scene, camera);
        simTime = savedTime;
      };

      const resetCustomCanvasSlots = () => {
        customCanvasSlots.forEach((slot) => {
          slot.ctx?.clearRect(0, 0, slot.canvas.width, slot.canvas.height);
          slot.texture.needsUpdate = true;
          slot.lastScriptId = '';
          slot.lastParamsKey = '';
          slot.lastDrawnTime = Number.NaN;
        });
      };

      engineRef.current = {
        renderer,
        scene,
        camera,
        pomMesh,
        pomMaterial,
        ldiGroup,
        bgMesh,
        midMesh,
        fgMesh,
        bgMat,
        midMat,
        fgMat,
        stageGrid,
        particleSlots,
        customCanvasSlots,
        emptyMaskTex,
        flatNormalTex,
        textures: [blankTex],
        aspectRatio: 9 / 16,
        renderNow,
        renderDeterministicFrame,
        resetCustomCanvasSlots,
      };

      if (!isSoftwareGl) {
        renderer.compile(scene, camera);
      }

      // Software-WebGL-safe render loop using fenceSync afterDraw() per threejs skill
      let frameId = 0;
      let disposed = false;

      const afterDraw = (cb: () => void) => {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        if (typeof gl.fenceSync === 'function') {
          const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
          gl.flush();
          const poll = () => {
            if (disposed) return;
            const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
            if (status === gl.UNSIGNALED) {
              frameId = window.setTimeout(poll, 6);
            } else {
              if (sync) gl.deleteSync(sync);
              frameId = window.setTimeout(cb, 80);
            }
          };
          frameId = window.setTimeout(poll, 6);
        } else {
          frameId = window.setTimeout(cb, 90);
        }
      };

      const tick = () => {
        if (disposed) return;
        const now = performance.now();
        const dt = Math.min(0.06, Math.max(0.001, (now - lastPerf) / 1000));
        lastPerf = now;

        if (!exportingRef.current) {
          updateFrame(dt);
          renderer.render(scene, camera);
        }

        if (isSoftwareGl) {
          if (exportingRef.current) {
            frameId = window.setTimeout(tick, 120);
          } else {
            afterDraw(tick);
          }
        } else {
          frameId = window.requestAnimationFrame(tick);
        }
      };

      tick();

      const resizeObserver = new ResizeObserver(() => {
        if (!container || disposed) return;
        const w = Math.max(320, container.clientWidth);
        const h = Math.max(240, container.clientHeight);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h, false);
      });
      resizeObserver.observe(container);

      return () => {
        disposed = true;
        window.cancelAnimationFrame(frameId);
        window.clearTimeout(frameId);
        resizeObserver.disconnect();
        renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
        renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);

        engineRef.current?.textures.forEach((t) => t.dispose());
        maskAtlasRef.current?.dispose();
        maskAtlasRef.current = null;
        normalTexRef.current?.dispose();
        normalTexRef.current = null;
        emptyMaskTex.dispose();
        flatNormalTex.dispose();
        planeGeo.dispose();
        gridGeo.dispose();
        gridMat.dispose();
        particleSlots.forEach((slot) => {
          slot.geometry.dispose();
          slot.material.dispose();
        });
        customCanvasSlots.forEach((slot) => {
          slot.texture.dispose();
          slot.canvas.width = 0;
          slot.canvas.height = 0;
        });
        pomMaterial.dispose();
        bgMat.dispose();
        midMat.dispose();
        fgMat.dispose();
        renderer.dispose();
        engineRef.current = null;
      };
    }, []);

    // Upload updated HD photo + LDI + 16-bit R16F HalfFloat Depth texture into the live Three.js engine
    useEffect(() => {
      const eng = engineRef.current;
      if (!eng || !imageAssets || !ldiAssets) return;

      const maxAniso = eng.renderer.capabilities.getMaxAnisotropy();
      // Raw sRGB bytes (NoColorSpace): fragment shaders perform exact IEC sRGB->Linear->Filmic->sRGB
      const makeTex = (canvas: HTMLCanvasElement) => {
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.NoColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        tex.anisotropy = Math.min(4, maxAniso);
        tex.needsUpdate = true;
        return tex;
      };

      const makeHalfFloatDepthTex = (): THREE.Texture => {
        if (
          eng.renderer.capabilities.isWebGL2 &&
          ldiAssets.adjustedDepth.length === ldiAssets.depthWidth * ldiAssets.depthHeight
        ) {
          try {
            const halfBits = encodeDepthBufferToHalfFloat(
              ldiAssets.adjustedDepth,
              ldiAssets.depthWidth,
              ldiAssets.depthHeight,
              true,
            );
            const tex = new THREE.DataTexture(
              halfBits,
              ldiAssets.depthWidth,
              ldiAssets.depthHeight,
              THREE.RedFormat,
              THREE.HalfFloatType,
            );
            tex.colorSpace = THREE.NoColorSpace;
            tex.flipY = false;
            tex.minFilter = THREE.LinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.wrapS = THREE.ClampToEdgeWrapping;
            tex.wrapT = THREE.ClampToEdgeWrapping;
            tex.generateMipmaps = false;
            tex.needsUpdate = true;
            return tex;
          } catch {
            // Fall back to 8-bit CanvasTexture if driver rejects R16F upload
          }
        }
        return makeTex(ldiAssets.depthCanvas);
      };

      const colorTex = makeTex(imageAssets.sourceCanvas);
      const depthTex = makeHalfFloatDepthTex();
      const bgTex = makeTex(ldiAssets.backgroundCanvas);
      const midTex = makeTex(ldiAssets.midgroundCanvas);
      const fgTex = makeTex(ldiAssets.foregroundCanvas);

      const oldTextures = eng.textures;
      eng.textures = [colorTex, depthTex, bgTex, midTex, fgTex];
      eng.aspectRatio = imageAssets.aspectRatio;

      const texelX = 1 / Math.max(1, imageAssets.displayWidth);
      const texelY = 1 / Math.max(1, imageAssets.displayHeight);

      eng.pomMaterial.uniforms.uColorMap.value = colorTex;
      eng.pomMaterial.uniforms.uDepthMap.value = depthTex;
      eng.pomMaterial.uniforms.uInpaintedBgMap.value = bgTex;
      eng.pomMaterial.uniforms.uTexelSize.value.set(texelX, texelY);

      eng.bgMat.uniforms.uLayerMap.value = bgTex;
      eng.bgMat.uniforms.uDepthMap.value = depthTex;
      eng.bgMat.uniforms.uTexelSize.value.set(texelX, texelY);

      eng.midMat.uniforms.uLayerMap.value = midTex;
      eng.midMat.uniforms.uDepthMap.value = depthTex;
      eng.midMat.uniforms.uTexelSize.value.set(texelX, texelY);

      eng.fgMat.uniforms.uLayerMap.value = fgTex;
      eng.fgMat.uniforms.uDepthMap.value = depthTex;
      eng.fgMat.uniforms.uTexelSize.value.set(texelX, texelY);

      eng.particleSlots.forEach((slot) => {
        slot.material.uniforms.uDepthMap.value = depthTex;
      });

      oldTextures.forEach((t) => t.dispose());
    }, [imageAssets, ldiAssets]);

    // Upload optional MoGe-2 neural surface normal map independently of depth/LDI rebuilds
    useEffect(() => {
      const eng = engineRef.current;
      if (!eng) return;

      const prevNormal = normalTexRef.current;
      if (!normalMapCanvas) {
        normalTexRef.current = null;
        eng.pomMaterial.uniforms.uNormalMap.value = eng.flatNormalTex;
        eng.pomMaterial.uniforms.uHasNormalMap.value = 0;
        prevNormal?.dispose();
        return;
      }

      const tex = new THREE.CanvasTexture(normalMapCanvas);
      tex.colorSpace = THREE.NoColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;

      normalTexRef.current = tex;
      eng.pomMaterial.uniforms.uNormalMap.value = tex;
      eng.pomMaterial.uniforms.uHasNormalMap.value = 1;
      prevNormal?.dispose();
    }, [normalMapCanvas]);

    // Build & upload packed RGBA spatial mask atlas only when spatial mask geometry/URLs change
    // (scrubbing layer opacity/intensity updates shader uniforms directly without rebuilding textures)
    useEffect(() => {
      const eng = engineRef.current;
      if (!eng) return;
      let cancelled = false;
      // Fail-closed while async external maskUrl PNGs load so stale/all-white masks never warp the whole frame
      eng.pomMaterial.uniforms.uEffectMaskTex0.value = eng.emptyMaskTex;
      eng.pomMaterial.uniforms.uEffectMaskTex1.value = eng.emptyMaskTex;
      eng.pomMaterial.uniforms.uCustomCanvasMaskTex.value = eng.emptyMaskTex;
      eng.particleSlots.forEach((slot) => {
        slot.material.uniforms.uParticleMaskTex.value = eng.emptyMaskTex;
      });
      buildPackedEffectMaskAtlas(
        packedFxRef.current.shaderLayers,
        particleLayersRef.current,
        customCanvasLayersRef.current,
      ).then((atlas) => {
        if (cancelled) {
          atlas.dispose();
          return;
        }
        const prev = maskAtlasRef.current;
        maskAtlasRef.current = atlas;
        eng.pomMaterial.uniforms.uEffectMaskTex0.value = atlas.shaderMaskTex0;
        eng.pomMaterial.uniforms.uEffectMaskTex1.value = atlas.shaderMaskTex1;
        eng.pomMaterial.uniforms.uCustomCanvasMaskTex.value = atlas.customCanvasMaskTex;
        eng.particleSlots.forEach((slot) => {
          slot.material.uniforms.uParticleMaskTex.value = atlas.particleMaskTex;
        });
        prev?.dispose();
      });
      return () => {
        cancelled = true;
      };
    }, [effectMaskSignature]);

    // Clear stale custom-canvas buffers cleanly on scene switch (prevents cross-scene ghost frames)
    useEffect(() => {
      engineRef.current?.resetCustomCanvasSlots();
    }, [state.sceneId]);

    // Reset cached guide/mask box dimensions when toggling overlays or tabs so next frame re-syncs immediately
    useEffect(() => {
      lastGuideBoxRef.current = { x: -1, y: -1, w: -1, h: -1 };
      lastMaskBoxRef.current = { x: -1, y: -1, w: -1, h: -1 };
    }, [state.activeTab, state.depthOverlay, state.comicMode, state.frameAspect, state.sceneId, dockCollapsed]);

    // Convert viewport pointer coords to normalized source-image UV (accounting for active aspect crop & dock shift)
    const getNormalizedImageCoords = (clientX: number, clientY: number) => {
      const container = mountRef.current;
      if (!container) return null;
      const rect = container.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;

      const matte = matteRectRef.current;
      const u = (px - matte.x) / Math.max(1, matte.width);
      const v = (py - matte.yFromTop) / Math.max(1, matte.height);
      const crop = computeCoverCropTransform(matte.sourceAspect, matte.targetAspect, activeCropFocusX);

      // Map visible matte UV into underlying source texture UV
      const nx = crop.offsetX + u * crop.scaleX;
      const ny = crop.offsetY + v * crop.scaleY;
      const insideFrame = u >= 0 && u <= 1 && v >= 0 && v <= 1;
      return { nx, ny, px, py, insideFrame };
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const container = mountRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const normX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      const normY = -(((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
      pointerRef.current.targetX = normX;
      pointerRef.current.targetY = normY;

      if (state.activeTab === 'depth') {
        const coords = getNormalizedImageCoords(e.clientX, e.clientY);
        if (coords) {
          setBrushCursor({ x: coords.px, y: coords.py, visible: true });
          if (paintingRef.current && coords.insideFrame) {
            onBrushPaintRef.current(coords, false);
          }
        }
      }
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (state.activeTab !== 'depth') return;
      const coords = getNormalizedImageCoords(e.clientX, e.clientY);
      if (!coords) return;
      if (coords.insideFrame) {
        paintingRef.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        onBrushPaintRef.current(coords, false);
      }
    };

    const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!paintingRef.current) return;
      paintingRef.current = false;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const coords = getNormalizedImageCoords(e.clientX, e.clientY);
      // Commit the inside stroke even when capture delivers pointerup in the gutter.
      // An outside release contributes no additional brush dab.
      onBrushPaintRef.current(coords?.insideFrame ? coords : null, true);
    };

    const handlePointerLeave = () => {
      pointerRef.current.targetX = 0;
      pointerRef.current.targetY = 0;
      setBrushCursor((c) => (c.visible ? { ...c, visible: false } : c));
    };

    const brushDiameterPx = Math.max(18, Math.round(state.brushRadius * 420));

    return (
      <div
        className={`relative w-full h-full overflow-hidden bg-[#0B0D10] select-none ${
          state.activeTab === 'depth' ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'
        }`}
        data-testid="parallax-viewport"
        data-pipeline={state.pipelineMode}
        data-motion={state.motionPreset}
        data-scene={state.sceneId}
        data-aspect={state.frameAspect}
        data-overlay={state.depthOverlay}
        data-has-normals={normalMapCanvas ? '1' : '0'}
        data-time={state.lockedTimeSec !== null ? state.lockedTimeSec.toFixed(3) : 'live'}
        data-sim-time={
          state.lockedTimeSec !== null
            ? computeSyncedSimTime(state.lockedTimeSec, state.speed).toFixed(3)
            : 'live'
        }
        data-effects-count={effectiveEffects.filter((e) => e.enabled !== false).length}
        data-comic-mode={state.comicMode}
        data-comic-panels={state.comicPanels.length}
        onPointerMove={handlePointerMove}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerLeave}
      >
        {/* Dedicated empty WebGL mount container isolated from React overlays */}
        <div ref={mountRef} className="w-full h-full" />

        {/* Subtle comic panel frame guide overlay — pixel-locked to WebGL matte strictly in the Комикс tab */}
        {state.activeTab === 'comic' &&
          state.comicMode !== 'cinema-tour' &&
          state.comicPanels.length >= 2 && (
            <div
              ref={guideOverlayRef}
              aria-hidden="true"
              className="pointer-events-none absolute z-10 overflow-hidden"
              style={{
                left: `${matteRectRef.current.x}px`,
                top: `${matteRectRef.current.yFromTop}px`,
                width: `${matteRectRef.current.width}px`,
                height: `${matteRectRef.current.height}px`,
                opacity: matteRectRef.current.width > 40 ? 1 : 0,
              }}
            >
              {state.comicPanels.map((panel, idx) => {
                const srcAspect = imageAssets?.aspectRatio ?? matteRectRef.current.sourceAspect;
                const tgtAspect = resolveTargetAspect(state.frameAspect, srcAspect);
                const crop = computeCoverCropTransform(srcAspect, tgtAspect, activeCropFocusX);
                const leftPct = ((panel.x - crop.offsetX) / crop.scaleX) * 100;
                const topPct = ((panel.y - crop.offsetY) / crop.scaleY) * 100;
                const widthPct = (panel.w / crop.scaleX) * 100;
                const heightPct = (panel.h / crop.scaleY) * 100;
                const isFocused = state.comicActivePanel === idx;
                return (
                  <div
                    key={panel.id}
                    className={`absolute border transition-colors ${
                      isFocused
                        ? 'border-[#E59838] bg-[#E59838]/10'
                        : 'border-[#E59838]/65 border-dashed'
                    }`}
                    style={{
                      left: `${leftPct}%`,
                      top: `${topPct}%`,
                      width: `${widthPct}%`,
                      height: `${heightPct}%`,
                    }}
                  >
                    <span className="inline-block bg-[#0B0D10]/85 px-1.5 py-0.5 text-[10px] font-mono text-[#F4B867]">
                      {idx + 1} · {panel.label}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

        {/* Diagnostic Masks & Z-Slice Zone Overlay (?overlay=masks) — pixel-locked to WebGL matte */}
        {state.depthOverlay === 'masks' && (
          <div
            ref={maskOverlayRef}
            data-testid="masks-inspection-overlay"
            aria-hidden="true"
            className="pointer-events-none absolute z-10 overflow-hidden"
            style={{
              left: `${matteRectRef.current.x}px`,
              top: `${matteRectRef.current.yFromTop}px`,
              width: `${matteRectRef.current.width}px`,
              height: `${matteRectRef.current.height}px`,
              opacity: matteRectRef.current.width > 40 ? 1 : 0,
            }}
          >
            {(() => {
              const srcAspect = imageAssets?.aspectRatio ?? matteRectRef.current.sourceAspect;
              const tgtAspect = resolveTargetAspect(state.frameAspect, srcAspect);
              const crop = computeCoverCropTransform(srcAspect, tgtAspect, activeCropFocusX);
              const toMatteX = (nx: number) => ((nx - crop.offsetX) / crop.scaleX) * 1000;
              const toMatteY = (ny: number) => ((ny - crop.offsetY) / crop.scaleY) * 1000;
              const toMattePctX = (nx: number) => ((nx - crop.offsetX) / crop.scaleX) * 100;
              const toMattePctY = (ny: number) => ((ny - crop.offsetY) / crop.scaleY) * 100;
              const ticks = [0.2, 0.4, 0.6, 0.8];

              return (
                <>
                  <svg
                    viewBox="0 0 1000 1000"
                    preserveAspectRatio="none"
                    className="absolute inset-0 h-full w-full"
                  >
                    {/* Coordinate guide lines in source image [0..1] space */}
                    {ticks.map((t) => {
                      const gx = toMatteX(t);
                      const gy = toMatteY(t);
                      return (
                        <React.Fragment key={t}>
                          {gx >= 0 && gx <= 1000 && (
                            <line
                              x1={gx}
                              y1={0}
                              x2={gx}
                              y2={1000}
                              stroke="#FFFFFF"
                              strokeOpacity="0.22"
                              strokeWidth="1.2"
                              strokeDasharray="6 6"
                            />
                          )}
                          {gy >= 0 && gy <= 1000 && (
                            <line
                              x1={0}
                              y1={gy}
                              x2={1000}
                              y2={gy}
                              stroke="#FFFFFF"
                              strokeOpacity="0.22"
                              strokeWidth="1.2"
                              strokeDasharray="6 6"
                            />
                          )}
                        </React.Fragment>
                      );
                    })}

                    {/* Blueprint depth/effect regions */}
                    {blueprint.regions.map((reg, idx) => {
                      const stroke =
                        reg.layer === 'foreground'
                          ? '#F4B867'
                          : reg.layer === 'midground'
                            ? '#5EEAD4'
                            : '#93C5FD';
                      const fill =
                        reg.layer === 'foreground'
                          ? 'rgba(244, 184, 103, 0.14)'
                          : reg.layer === 'midground'
                            ? 'rgba(94, 234, 212, 0.12)'
                            : 'rgba(147, 197, 253, 0.10)';

                      if (reg.shape === 'polygon' && reg.points && reg.points.length >= 3) {
                        const pts = reg.points
                          .map(([px, py]) => `${toMatteX(px).toFixed(1)},${toMatteY(py).toFixed(1)}`)
                          .join(' ');
                        return (
                          <polygon
                            key={`${reg.label}-${idx}`}
                            points={pts}
                            fill={fill}
                            stroke={stroke}
                            strokeWidth="2.2"
                            strokeDasharray="8 5"
                          />
                        );
                      }

                      if (reg.shape === 'rect') {
                        const x0 = toMatteX(reg.cx - reg.rx);
                        const y0 = toMatteY(reg.cy - reg.ry);
                        const x1 = toMatteX(reg.cx + reg.rx);
                        const y1 = toMatteY(reg.cy + reg.ry);
                        return (
                          <rect
                            key={`${reg.label}-${idx}`}
                            x={x0}
                            y={y0}
                            width={Math.max(2, x1 - x0)}
                            height={Math.max(2, y1 - y0)}
                            fill={fill}
                            stroke={stroke}
                            strokeWidth="2.2"
                            strokeDasharray="8 5"
                          />
                        );
                      }

                      return (
                        <ellipse
                          key={`${reg.label}-${idx}`}
                          cx={toMatteX(reg.cx)}
                          cy={toMatteY(reg.cy)}
                          rx={Math.max(2, (reg.rx / crop.scaleX) * 1000)}
                          ry={Math.max(2, (reg.ry / crop.scaleY) * 1000)}
                          fill={fill}
                          stroke={stroke}
                          strokeWidth="2.2"
                          strokeDasharray="8 5"
                        />
                      );
                    })}
                    {/* Authored VFX effects[] zones, emitters, light origins & depth corridors */}
                    {effectiveEffects
                      .filter((fx) => fx.enabled !== false)
                      .map((fx, idx) => {
                        const stroke =
                          fx.type === 'volumetric-fog'
                            ? '#38BDF8'
                            : fx.type === 'god-rays'
                              ? '#FDE047'
                              : fx.type === 'point-light'
                                ? '#FB923C'
                                : fx.type === 'flow-motion'
                                  ? '#C084FC'
                                  : fx.type === 'custom-canvas'
                                    ? '#2DD4BF'
                                    : fx.type === 'puppet-sway'
                                      ? '#F472B6'
                                      : '#4ADE80';
                        const fill =
                          fx.type === 'volumetric-fog'
                            ? 'rgba(56, 189, 248, 0.12)'
                            : fx.type === 'god-rays'
                              ? 'rgba(253, 224, 71, 0.10)'
                              : fx.type === 'point-light'
                                ? 'rgba(251, 146, 60, 0.10)'
                                : fx.type === 'flow-motion'
                                  ? 'rgba(192, 132, 252, 0.14)'
                                  : fx.type === 'custom-canvas'
                                    ? 'rgba(45, 212, 191, 0.14)'
                                    : fx.type === 'puppet-sway'
                                      ? 'rgba(244, 114, 182, 0.14)'
                                      : 'rgba(74, 222, 128, 0.10)';

                        return (
                          <g key={`fx-shape-${fx.id}-${idx}`}>
                            {fx.polygon && fx.polygon.length >= 3 && (
                              <polygon
                                points={fx.polygon
                                  .map(
                                    ([px, py]) =>
                                      `${toMatteX(px).toFixed(1)},${toMatteY(py).toFixed(1)}`,
                                  )
                                  .join(' ')}
                                fill={fill}
                                stroke={stroke}
                                strokeWidth="2.4"
                              />
                            )}
                            {fx.rect && (
                              <rect
                                x={toMatteX(fx.rect.x)}
                                y={toMatteY(fx.rect.y)}
                                width={Math.max(
                                  2,
                                  toMatteX(fx.rect.x + fx.rect.w) - toMatteX(fx.rect.x),
                                )}
                                height={Math.max(
                                  2,
                                  toMatteY(fx.rect.y + fx.rect.h) - toMatteY(fx.rect.y),
                                )}
                                fill={fill}
                                stroke={stroke}
                                strokeWidth="2.2"
                                strokeDasharray="4 4"
                              />
                            )}
                            {fx.emitter && (
                              <>
                                <ellipse
                                  cx={toMatteX(fx.emitter.x)}
                                  cy={toMatteY(fx.emitter.y)}
                                  rx={Math.max(4, (fx.emitter.rx / crop.scaleX) * 1000)}
                                  ry={Math.max(4, (fx.emitter.ry / crop.scaleY) * 1000)}
                                  fill={fill}
                                  stroke={stroke}
                                  strokeWidth="2.2"
                                  strokeDasharray="6 4"
                                />
                                <circle
                                  cx={toMatteX(fx.emitter.x)}
                                  cy={toMatteY(fx.emitter.y)}
                                  r="5"
                                  fill={stroke}
                                />
                              </>
                            )}
                            {fx.type === 'puppet-sway' && (() => {
                              const px = toMatteX(fx.pivot[0]);
                              const py = toMatteY(fx.pivot[1]);
                              return (
                                <>
                                  <circle
                                    cx={px}
                                    cy={py}
                                    r="9"
                                    fill={fill}
                                    stroke={stroke}
                                    strokeWidth="2.4"
                                  />
                                  <line
                                    x1={px - 14}
                                    y1={py}
                                    x2={px + 14}
                                    y2={py}
                                    stroke={stroke}
                                    strokeWidth="1.8"
                                  />
                                  <line
                                    x1={px}
                                    y1={py - 14}
                                    x2={px}
                                    y2={py + 96}
                                    stroke={stroke}
                                    strokeWidth="1.8"
                                    strokeDasharray="4 4"
                                  />
                                  <circle cx={px} cy={py} r="3.5" fill="#FDF2F8" />
                                </>
                              );
                            })()}
                            {(fx.type === 'point-light' || fx.type === 'god-rays') && (() => {
                              const ox = toMatteX(fx.origin[0]);
                              const oy = toMatteY(fx.origin[1]);
                              const rad =
                                fx.type === 'point-light'
                                  ? Math.max(24, ((fx.radius ?? 0.34) / crop.scaleX) * 1000)
                                  : Math.max(36, ((fx.spread ?? 0.72) * 0.25 / crop.scaleX) * 1000);
                              return (
                                <>
                                  <circle
                                    cx={ox}
                                    cy={oy}
                                    r={rad}
                                    fill={fill}
                                    stroke={stroke}
                                    strokeOpacity="0.65"
                                    strokeWidth="1.8"
                                    strokeDasharray="6 6"
                                  />
                                  <circle
                                    cx={ox}
                                    cy={oy}
                                    r="11"
                                    fill="none"
                                    stroke={stroke}
                                    strokeWidth="2.4"
                                  />
                                  <circle cx={ox} cy={oy} r="3.5" fill="#FEF08A" />
                                  {fx.type === 'god-rays' &&
                                    [-0.55, -0.2, 0.15, 0.5].map((a) => (
                                      <line
                                        key={a}
                                        x1={ox}
                                        y1={oy}
                                        x2={ox + Math.cos(a + 1.8) * rad * 1.15}
                                        y2={oy + Math.sin(a + 1.8) * rad * 1.15}
                                        stroke={stroke}
                                        strokeOpacity="0.7"
                                        strokeWidth="1.8"
                                        strokeDasharray="5 5"
                                      />
                                    ))}
                                </>
                              );
                            })()}
                          </g>
                        );
                      })}
                  </svg>

                  {/* Crisp coordinate axis tick badges */}
                  {ticks.map((t) => {
                    const leftPct = toMattePctX(t);
                    const topPct = toMattePctY(t);
                    return (
                      <React.Fragment key={`tick-${t}`}>
                        {leftPct > 4 && leftPct < 96 && (
                          <span
                            className="absolute top-1 -translate-x-1/2 rounded bg-[#0B0D10]/80 px-1 py-0.5 font-mono text-[9px] text-[#B8C0CE]"
                            style={{ left: `${leftPct}%` }}
                          >
                            x={t.toFixed(1)}
                          </span>
                        )}
                        {topPct > 8 && topPct < 94 && (
                          <span
                            className="absolute left-1 -translate-y-1/2 rounded bg-[#0B0D10]/80 px-1 py-0.5 font-mono text-[9px] text-[#B8C0CE]"
                            style={{ top: `${topPct}%` }}
                          >
                            y={t.toFixed(1)}
                          </span>
                        )}
                      </React.Fragment>
                    );
                  })}

                  {/* Unified region + VFX labels with exact bounding-box collision staggering & edge clamping */}
                  {(() => {
                    interface LabelItem {
                      key: string;
                      text: string;
                      rawLeft: number;
                      rawTop: number;
                      colorCls: string;
                    }
                    const items: LabelItem[] = [];

                    blueprint.regions.forEach((reg, idx) => {
                      let cx = reg.cx;
                      let cy = reg.cy;
                      if (reg.shape === 'polygon' && reg.points && reg.points.length >= 3) {
                        cx = reg.points.reduce((s, p) => s + p[0], 0) / reg.points.length;
                        cy = reg.points.reduce((s, p) => s + p[1], 0) / reg.points.length;
                      }
                      const rawLeft = toMattePctX(cx);
                      const rawTop = toMattePctY(cy);
                      if (rawLeft < 1 || rawLeft > 99 || rawTop < 1 || rawTop > 99) return;
                      const colorCls =
                        reg.layer === 'foreground'
                          ? 'border-[#F4B867]/60 text-[#FCD394]'
                          : reg.layer === 'midground'
                            ? 'border-[#5EEAD4]/60 text-[#99F6E4]'
                            : 'border-[#93C5FD]/60 text-[#BFDBFE]';
                      items.push({
                        key: `reg-${reg.label}-${idx}`,
                        text: `${reg.label} · z=${reg.depth.toFixed(2)}`,
                        rawLeft,
                        rawTop,
                        colorCls,
                      });
                    });

                    effectiveEffects
                      .filter((fx) => fx.enabled !== false)
                      .forEach((fx, idx) => {
                        const [cx, cy] = computeEffectCentroid(fx);
                        const rawLeft = toMattePctX(cx);
                        const rawTop = toMattePctY(cy);
                        if (rawLeft < -5 || rawLeft > 105 || rawTop < -5 || rawTop > 105) return;
                        const tag =
                          fx.type === 'volumetric-fog'
                            ? 'FOG'
                            : fx.type === 'god-rays'
                              ? 'RAYS'
                              : fx.type === 'point-light'
                                ? 'LIGHT'
                                : fx.type === 'flow-motion'
                                  ? 'FLOW'
                                  : fx.type === 'custom-canvas'
                                    ? 'CANVAS'
                                    : fx.type === 'puppet-sway'
                                      ? 'SWAY'
                                      : `FX:${fx.preset.toUpperCase()}`;
                        const colorCls =
                          fx.type === 'volumetric-fog'
                            ? 'border-[#38BDF8]/75 text-[#7DD3FC]'
                            : fx.type === 'god-rays'
                              ? 'border-[#FDE047]/75 text-[#FEF08A]'
                              : fx.type === 'point-light'
                                ? 'border-[#FB923C]/75 text-[#FDBA74]'
                                : fx.type === 'flow-motion'
                                  ? 'border-[#C084FC]/75 text-[#E9D5FF]'
                                  : fx.type === 'custom-canvas'
                                    ? 'border-[#2DD4BF]/75 text-[#5EEAD4]'
                                    : fx.type === 'puppet-sway'
                                      ? 'border-[#F472B6]/75 text-[#F9A8D4]'
                                      : 'border-[#4ADE80]/75 text-[#86EFAC]';
                        items.push({
                          key: `fx-${fx.id}-${idx}`,
                          text: `[${tag}] ${fx.label} · z:${fx.depthRange[0].toFixed(2)}–${fx.depthRange[1].toFixed(2)}`,
                          rawLeft: Math.max(4, Math.min(96, rawLeft)),
                          rawTop: Math.max(9, Math.min(86, rawTop)),
                          colorCls,
                        });
                      });

                    const placedLabels = layoutMaskOverlayLabels(
                      items,
                      matteRectRef.current.width,
                      matteRectRef.current.height,
                      72,
                    );

                    const isDense = placedLabels.length >= 8;
                    return placedLabels.map((item) => (
                      <span
                        key={item.key}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 max-w-[72%] truncate rounded border bg-[#0B0D10]/92 px-1.5 ${
                          isDense ? 'py-[1px] text-[8.5px]' : 'py-0.5 text-[9px]'
                        } font-mono leading-tight ${item.colorCls}`}
                        style={{ left: `${item.cx}%`, top: `${item.cy}%` }}
                      >
                        {item.text}
                      </span>
                    ));
                  })()}

                  {/* Compact diagnostic legend badge inside bottom-left of matte */}
                  <div className="absolute bottom-2 left-2 flex flex-wrap items-center gap-2 rounded-md border border-white/15 bg-[#0B0D10]/90 px-2.5 py-1 font-mono text-[10px] text-[#DCE2EC]">
                    <span className="text-[#F4B867]">FG≥{state.foregroundCut.toFixed(2)}</span>
                    <span className="text-[#5EEAD4]">MID≥{state.midgroundCut.toFixed(2)}</span>
                    <span className="text-[#93C5FD]">BG&lt;{state.midgroundCut.toFixed(2)}</span>
                    <span className="text-[#9AA4B4]">Зон: {blueprint.regions.length}</span>
                    <span className="text-[#7DD3FC]">
                      FX: {effectiveEffects.filter((fx) => fx.enabled !== false).length}
                    </span>
                    {state.lockedTimeSec !== null && (
                      <span className="text-[#FDE047]">t={state.lockedTimeSec.toFixed(2)}s</span>
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        )}

        {/* Graceful fallback if WebGL is unavailable or context lost */}
        {(webglUnavailable || contextLost) && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0B0D10] p-8 text-center z-20">
            <img
              src={fallbackImageUrl}
              alt="Предпросмотр сцены"
              referrerPolicy="no-referrer"
              className="max-h-[60vh] max-w-[80vw] rounded-lg object-contain border border-white/10"
            />
            <p className="mt-4 text-sm text-[#A6AEBC]">
              {contextLost
                ? 'Контекст WebGL временно приостановлен. Восстанавливаем рендер...'
                : 'Аппаратный WebGL недоступен в этом браузере — показан статичный кадр.'}
            </p>
          </div>
        )}

        {/* Depth Brush Cursor Reticle (strictly during Depth Map sculpting tab) */}
        {state.activeTab === 'depth' && brushCursor.visible && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute z-20 rounded-full border-2"
            style={{
              width: `${brushDiameterPx}px`,
              height: `${brushDiameterPx}px`,
              left: `${brushCursor.x - brushDiameterPx / 2}px`,
              top: `${brushCursor.y - brushDiameterPx / 2}px`,
              borderColor:
                state.brushTool === 'near'
                  ? '#FFFFFF'
                  : state.brushTool === 'far'
                    ? '#60A5FA'
                    : '#E59838',
              boxShadow: '0 0 0 1px rgba(11, 13, 16, 0.85)',
            }}
          />
        )}
      </div>
    );
  },
);
