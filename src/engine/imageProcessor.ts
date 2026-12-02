import {
  applyDepthContrast,
  buildLdiLayers,
  computeBoundedDimensions,
  depthBufferToGrayscaleRgba,
  depthBufferToHeatmapRgba,
  disocclusionMaskToRgba,
  guidedFilterDepth,
  inpaintBackgroundPlate,
  softenDepthCliffs,
  synthesizeDepthBuffer,
} from './depthPipeline';
import type { InpaintAlgorithm, SceneDepthBlueprint } from './types';

export interface LoadedImageAssets {
  sourceCanvas: HTMLCanvasElement;
  displayWidth: number;
  displayHeight: number;
  procWidth: number;
  procHeight: number;
  procRgba: Uint8ClampedArray;
  aspectRatio: number;
}

export interface ComputedLdiAssets {
  backgroundCanvas: HTMLCanvasElement;
  midgroundCanvas: HTMLCanvasElement;
  foregroundCanvas: HTMLCanvasElement;
  depthCanvas: HTMLCanvasElement;
  /** Full-precision [0..1] Float32 depth map for 16-bit HalfFloat (R16F) WebGL2 upload */
  adjustedDepth: Float32Array;
  depthWidth: number;
  depthHeight: number;
  foregroundPreviewUrl: string;
  holeMaskPreviewUrl: string;
  inpaintedPreviewUrl: string;
  holeCoveragePercent: number;
  filledPixels: number;
  iterations: number;
  usingCleanPlate: boolean;
}

export interface AiDepthResult {
  depthDataUrl: string;
  width: number;
  height: number;
  durationMs: number;
  model: string;
  panelCount: number;
}

export interface AiInpaintResult {
  cleanPlateDataUrl: string;
  maskDataUrl: string;
  width: number;
  height: number;
  maskCoverage: number;
  durationMs: number;
  model: string;
}

export interface AiNormalsResult {
  normalDataUrl: string;
  width: number;
  height: number;
  durationMs: number;
  model: string;
}

const MAX_DISPLAY_DIM = 1440;
const MAX_PROC_DIM = 480;

export function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Не удалось загрузить изображение: ${url}`));
    img.src = url;
  });
}

export async function prepareImageAssets(imageUrl: string): Promise<LoadedImageAssets> {
  const img = await loadImageElement(imageUrl);
  const naturalW = Math.max(1, img.naturalWidth || img.width);
  const naturalH = Math.max(1, img.naturalHeight || img.height);
  const aspectRatio = naturalW / naturalH;

  // Bound the LONGEST edge so both 9:16 vertical stories and 16:9 landscapes stay fast and sharp
  const displayDims = computeBoundedDimensions(naturalW, naturalH, MAX_DISPLAY_DIM, 64);
  const displayWidth = displayDims.width;
  const displayHeight = displayDims.height;

  const sourceCanvas = document.createElement('canvas');
  sourceCanvas.width = displayWidth;
  sourceCanvas.height = displayHeight;
  const sCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  if (!sCtx) throw new Error('2D Canvas context unavailable');
  sCtx.drawImage(img, 0, 0, displayWidth, displayHeight);

  const procDims = computeBoundedDimensions(naturalW, naturalH, MAX_PROC_DIM, 64);
  const procWidth = procDims.width;
  const procHeight = procDims.height;
  const procCanvas = document.createElement('canvas');
  procCanvas.width = procWidth;
  procCanvas.height = procHeight;
  const pCtx = procCanvas.getContext('2d', { willReadFrequently: true });
  if (!pCtx) throw new Error('2D Canvas context unavailable');
  pCtx.drawImage(img, 0, 0, procWidth, procHeight);
  const procRgba = pCtx.getImageData(0, 0, procWidth, procHeight).data;

  return {
    sourceCanvas,
    displayWidth,
    displayHeight,
    procWidth,
    procHeight,
    procRgba,
    aspectRatio,
  };
}

/**
 * Calls the local server-side Depth Anything V2 Small (ONNX) endpoint to estimate
 * an automatic grayscale depth map for any uploaded photo, illustration, or multi-panel comic.
 */
export async function requestAiDepthEstimation(
  imageInput: string,
  signal?: AbortSignal,
  panels?: ReadonlyArray<{ x: number; y: number; w: number; h: number }>,
): Promise<AiDepthResult> {
  const body: Record<string, unknown> = { image: imageInput };
  if (panels && panels.length >= 2) {
    body.panels = panels.map((p) => ({ x: p.x, y: p.y, w: p.w, h: p.h }));
  }

  const response = await fetch('/api/depth-estimate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  const payload = (await response.json().catch(() => ({}))) as Partial<AiDepthResult> & {
    error?: string;
  };
  if (!response.ok || !payload.depthDataUrl) {
    throw new Error(payload.error || 'Не удалось рассчитать AI-карту глубины.');
  }

  return {
    depthDataUrl: payload.depthDataUrl,
    width: payload.width ?? 0,
    height: payload.height ?? 0,
    durationMs: payload.durationMs ?? 0,
    model: payload.model ?? 'Depth Anything V2 Base',
    panelCount: payload.panelCount ?? 1,
  };
}

/**
 * Calls local server-side LaMa Big-Mask Inpainting ONNX to generate a neural HD Clean Plate.
 */
export async function requestLaMaInpaint(params: {
  image: string;
  depthMap?: string;
  mask?: string;
  foregroundCut?: number;
  dilationPx?: number;
  signal?: AbortSignal;
}): Promise<AiInpaintResult> {
  const response = await fetch('/api/inpaint-plate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image: params.image,
      depthMap: params.depthMap,
      mask: params.mask,
      foregroundCut: params.foregroundCut,
      dilationPx: params.dilationPx,
    }),
    signal: params.signal,
  });

  const payload = (await response.json().catch(() => ({}))) as Partial<AiInpaintResult> & {
    error?: string;
  };
  if (!response.ok || !payload.cleanPlateDataUrl) {
    throw new Error(payload.error || 'Не удалось выполнить нейросетевое заполнение фона (LaMa).');
  }
  return {
    cleanPlateDataUrl: payload.cleanPlateDataUrl,
    maskDataUrl: payload.maskDataUrl ?? '',
    width: payload.width ?? 0,
    height: payload.height ?? 0,
    maskCoverage: payload.maskCoverage ?? 0,
    durationMs: payload.durationMs ?? 0,
    model: payload.model ?? 'LaMa ONNX',
  };
}

/**
 * Calls local server-side MoGe-2 ViT-S Normal ONNX to estimate true camera-space surface normals.
 */
export async function requestNormalMapEstimation(
  image: string,
  signal?: AbortSignal,
): Promise<AiNormalsResult> {
  const response = await fetch('/api/estimate-normals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image }),
    signal,
  });

  const payload = (await response.json().catch(() => ({}))) as Partial<AiNormalsResult> & {
    error?: string;
  };
  if (!response.ok || !payload.normalDataUrl) {
    throw new Error(payload.error || 'Не удалось рассчитать карту нормалей (MoGe-2).');
  }
  return {
    normalDataUrl: payload.normalDataUrl,
    width: payload.width ?? 0,
    height: payload.height ?? 0,
    durationMs: payload.durationMs ?? 0,
    model: payload.model ?? 'MoGe-2 Normals ONNX',
  };
}

/**
 * Loads an RGB camera-space normal map PNG into a bounded HTMLCanvasElement for WebGL2 upload.
 */
export async function loadNormalMapCanvas(
  normalMapUrl: string,
  maxEdge = 768,
): Promise<HTMLCanvasElement> {
  const img = await loadImageElement(normalMapUrl);
  const dims = computeBoundedDimensions(
    img.naturalWidth || img.width,
    img.naturalHeight || img.height,
    maxEdge,
    64,
  );
  const canvas = document.createElement('canvas');
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D Canvas context unavailable');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, dims.width, dims.height);
  return canvas;
}

/**
 * Loads an external or AI-generated grayscale depth map PNG/JPG (bright = near, dark = far),
 * normalizes to [0..1] at processing resolution, optionally snaps edges via the 3-channel
 * RGB Guided Image Filter, and softly cushions extreme cliffs to eliminate rubber artifacts.
 */
export async function loadExternalDepthBuffer(params: {
  depthMapUrl: string;
  assets: LoadedImageAssets;
  applyGuidedSnap?: boolean;
  invert?: boolean;
  softenCliffs?: boolean;
}): Promise<Float32Array> {
  const {
    depthMapUrl,
    assets,
    applyGuidedSnap = true,
    invert = false,
    softenCliffs = true,
  } = params;
  const img = await loadImageElement(depthMapUrl);
  const canvas = document.createElement('canvas');
  canvas.width = assets.procWidth;
  canvas.height = assets.procHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D Canvas context unavailable');
  ctx.drawImage(img, 0, 0, assets.procWidth, assets.procHeight);
  const data = ctx.getImageData(0, 0, assets.procWidth, assets.procHeight).data;

  const total = assets.procWidth * assets.procHeight;
  const raw = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    const lum = (0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]) / 255;
    raw[i] = invert ? 1 - lum : lum;
  }

  const snapped = applyGuidedSnap
    ? guidedFilterDepth(raw, assets.procRgba, assets.procWidth, assets.procHeight, 5, 0.003)
    : raw;

  return softenCliffs
    ? softenDepthCliffs(snapped, assets.procWidth, assets.procHeight, 2)
    : snapped;
}

/**
 * Loads an external HD generative clean-plate background (foreground removed)
 * matching the display canvas dimensions.
 */
export async function loadCleanPlateCanvas(
  cleanPlateUrl: string,
  displayWidth: number,
  displayHeight: number,
): Promise<HTMLCanvasElement> {
  const img = await loadImageElement(cleanPlateUrl);
  const canvas = document.createElement('canvas');
  canvas.width = displayWidth;
  canvas.height = displayHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D Canvas context unavailable');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, displayWidth, displayHeight);
  return canvas;
}

export function generateInitialDepth(
  assets: LoadedImageAssets,
  blueprint?: SceneDepthBlueprint | null,
): Float32Array {
  return synthesizeDepthBuffer(assets.procRgba, assets.procWidth, assets.procHeight, blueprint);
}

function rgbaToCanvas(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const imgData = ctx.createImageData(width, height);
    imgData.data.set(rgba);
    ctx.putImageData(imgData, 0, 0);
  }
  return canvas;
}

/**
 * Composites a crisp HD display canvas using original full-res RGB pixels
 * masked by a smoothly upscaled alpha matte from the processing resolution.
 */
function buildHighResMaskedLayer(
  sourceCanvas: HTMLCanvasElement,
  lowResRgbaWithAlpha: Uint8ClampedArray,
  procWidth: number,
  procHeight: number,
): HTMLCanvasElement {
  const maskCanvas = rgbaToCanvas(lowResRgbaWithAlpha, procWidth, procHeight);
  const out = document.createElement('canvas');
  out.width = sourceCanvas.width;
  out.height = sourceCanvas.height;
  const ctx = out.getContext('2d');
  if (!ctx) return out;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(maskCanvas, 0, 0, out.width, out.height);
  ctx.globalCompositeOperation = 'source-in';
  ctx.drawImage(sourceCanvas, 0, 0, out.width, out.height);
  ctx.globalCompositeOperation = 'source-over';
  return out;
}

/**
 * Composites a crisp HD background plate: full-res original background pixels
 * outside the disocclusion zone, seamlessly filled inside the hole with either
 * a supplied HD generative Clean Plate or the multi-scale inpainted buffer.
 */
function buildHighResBackgroundPlate(
  sourceCanvas: HTMLCanvasElement,
  inpaintedLowResRgba: Uint8ClampedArray,
  disocclusionMask: Uint8Array,
  procWidth: number,
  procHeight: number,
  algorithm: InpaintAlgorithm,
  cleanPlateCanvas?: HTMLCanvasElement | null,
): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = sourceCanvas.width;
  out.height = sourceCanvas.height;
  const ctx = out.getContext('2d');
  if (!ctx) return out;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const validMaskRgba = new Uint8ClampedArray(procWidth * procHeight * 4);
  for (let i = 0; i < procWidth * procHeight; i++) {
    const idx = i * 4;
    validMaskRgba[idx] = 255;
    validMaskRgba[idx + 1] = 255;
    validMaskRgba[idx + 2] = 255;
    validMaskRgba[idx + 3] = disocclusionMask[i] === 1 ? 0 : 255;
  }

  if (algorithm !== 'none') {
    if (cleanPlateCanvas) {
      // A neural LaMa or studio HD Clean Plate already preserves full-res background pixels
      // and cleanly removes both foreground & midground occluders — never overwrite it with sourceCanvas.
      ctx.drawImage(cleanPlateCanvas, 0, 0, out.width, out.height);
      return out;
    }
    const inpaintedCanvas = rgbaToCanvas(inpaintedLowResRgba, procWidth, procHeight);
    ctx.drawImage(inpaintedCanvas, 0, 0, out.width, out.height);
  }

  const hdValid = buildHighResMaskedLayer(sourceCanvas, validMaskRgba, procWidth, procHeight);
  ctx.drawImage(hdValid, 0, 0, out.width, out.height);
  return out;
}

function makeThumbnailDataUrl(canvas: HTMLCanvasElement, maxW = 320): string {
  const scale = Math.min(1, maxW / canvas.width);
  const w = Math.max(1, Math.round(canvas.width * scale));
  const h = Math.max(1, Math.round(canvas.height * scale));
  const tmp = document.createElement('canvas');
  tmp.width = w;
  tmp.height = h;
  const ctx = tmp.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(canvas, 0, 0, w, h);
  return tmp.toDataURL('image/png');
}

export function computeLdiAndInpaintAssets(params: {
  assets: LoadedImageAssets;
  rawDepth: Float32Array;
  depthContrast: number;
  foregroundCut: number;
  midgroundCut: number;
  edgeFeather: number;
  inpaintMode: InpaintAlgorithm;
  cleanPlateCanvas?: HTMLCanvasElement | null;
}): ComputedLdiAssets {
  const {
    assets,
    rawDepth,
    depthContrast,
    foregroundCut,
    midgroundCut,
    edgeFeather,
    inpaintMode,
    cleanPlateCanvas,
  } = params;

  const adjustedDepth = applyDepthContrast(rawDepth, depthContrast);

  const ldi = buildLdiLayers({
    rgba: assets.procRgba,
    depth: adjustedDepth,
    width: assets.procWidth,
    height: assets.procHeight,
    foregroundCut,
    midgroundCut,
    feather: edgeFeather,
    dilationPx: 3,
  });

  const usingCleanPlate = Boolean(cleanPlateCanvas) && inpaintMode !== 'none';

  const inpaint = usingCleanPlate
    ? {
        inpaintedRgba: ldi.backgroundRgba,
        filledPixels: ldi.holePixelCount,
        iterations: 1,
      }
    : inpaintBackgroundPlate({
        backgroundRgba: ldi.backgroundRgba,
        disocclusionMask: ldi.disocclusionMask,
        width: assets.procWidth,
        height: assets.procHeight,
        algorithm: inpaintMode,
        maxIterations: 96,
      });

  const foregroundCanvas = buildHighResMaskedLayer(
    assets.sourceCanvas,
    ldi.foregroundRgba,
    assets.procWidth,
    assets.procHeight,
  );
  const midgroundCanvas = buildHighResMaskedLayer(
    assets.sourceCanvas,
    ldi.midgroundRgba,
    assets.procWidth,
    assets.procHeight,
  );
  const backgroundCanvas = buildHighResBackgroundPlate(
    assets.sourceCanvas,
    inpaint.inpaintedRgba,
    ldi.disocclusionMask,
    assets.procWidth,
    assets.procHeight,
    inpaintMode,
    cleanPlateCanvas,
  );

  const depthGray = depthBufferToGrayscaleRgba(adjustedDepth);
  const depthCanvas = rgbaToCanvas(depthGray, assets.procWidth, assets.procHeight);

  const fgThumbCanvas = rgbaToCanvas(ldi.foregroundRgba, assets.procWidth, assets.procHeight);
  const holeThumbCanvas = rgbaToCanvas(
    disocclusionMaskToRgba(ldi.disocclusionMask),
    assets.procWidth,
    assets.procHeight,
  );
  const inpaintedPreviewUrl = usingCleanPlate
    ? makeThumbnailDataUrl(backgroundCanvas, assets.procWidth)
    : rgbaToCanvas(inpaint.inpaintedRgba, assets.procWidth, assets.procHeight).toDataURL('image/png');

  return {
    backgroundCanvas,
    midgroundCanvas,
    foregroundCanvas,
    depthCanvas,
    adjustedDepth,
    depthWidth: assets.procWidth,
    depthHeight: assets.procHeight,
    foregroundPreviewUrl: fgThumbCanvas.toDataURL('image/png'),
    holeMaskPreviewUrl: holeThumbCanvas.toDataURL('image/png'),
    inpaintedPreviewUrl,
    holeCoveragePercent: Math.round(ldi.holeCoverageRatio * 1000) / 10,
    filledPixels: inpaint.filledPixels,
    iterations: inpaint.iterations,
    usingCleanPlate,
  };
}

export function exportDepthMapDataUrl(
  depth: Float32Array,
  width: number,
  height: number,
  heatmap: boolean,
): string {
  const rgba = heatmap ? depthBufferToHeatmapRgba(depth) : depthBufferToGrayscaleRgba(depth);
  return rgbaToCanvas(rgba, width, height).toDataURL('image/png');
}
