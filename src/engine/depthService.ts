import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { env, pipeline, RawImage } from '@huggingface/transformers';
import { clamp, computeBoundedDimensions, normalizeAiDepthBuffer } from './depthPipeline';

export type DepthModelStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface PanelCropInput {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DepthEstimateResponse {
  depthDataUrl: string;
  width: number;
  height: number;
  durationMs: number;
  model: string;
  panelCount: number;
}

const PRIMARY_MODEL_ID = 'onnx-community/depth-anything-v2-base';
const PRIMARY_MODEL_LABEL = 'Depth Anything V2 Base (ONNX q8)';
const FALLBACK_MODEL_ID = 'onnx-community/depth-anything-v2-small';
const FALLBACK_MODEL_LABEL = 'Depth Anything V2 Small (ONNX q8 fallback)';
const MAX_INFERENCE_EDGE = 768;
const MAX_PANEL_EDGE = 640;

type DepthPipelineFn = (input: RawImage) => Promise<{
  predicted_depth?: { data: Float32Array | number[]; dims: number[] };
  depth?: { data: Uint8Array | Uint8ClampedArray; width: number; height: number };
}>;

let estimatorPromise: Promise<DepthPipelineFn> | null = null;
let modelStatus: DepthModelStatus = 'idle';
let activeModelLabel = PRIMARY_MODEL_LABEL;
let lastError: string | null = null;

export function getDepthModelStatus() {
  return {
    status: modelStatus,
    model: activeModelLabel,
    error: lastError,
  };
}

async function getDepthEstimator(): Promise<DepthPipelineFn> {
  if (estimatorPromise) return estimatorPromise;

  modelStatus = 'loading';
  lastError = null;
  env.cacheDir = path.resolve(process.cwd(), '.cache/huggingface');

  estimatorPromise = (async () => {
    try {
      const pipe = await pipeline('depth-estimation', PRIMARY_MODEL_ID, {
        dtype: 'q8',
      });
      activeModelLabel = PRIMARY_MODEL_LABEL;
      modelStatus = 'ready';
      return pipe as unknown as DepthPipelineFn;
    } catch (primaryErr) {
      try {
        const pipe = await pipeline('depth-estimation', FALLBACK_MODEL_ID, {
          dtype: 'q8',
        });
        activeModelLabel = FALLBACK_MODEL_LABEL;
        modelStatus = 'ready';
        return pipe as unknown as DepthPipelineFn;
      } catch (fallbackErr) {
        modelStatus = 'error';
        const pMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
        const fMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
        lastError = `Depth Anything V2 Base (${pMsg}) и Small fallback (${fMsg}) не загрузились`;
        estimatorPromise = null;
        throw new Error(lastError);
      }
    }
  })();

  return estimatorPromise;
}

/**
 * Resolves a validated base64 image data URL, a safe local asset path under
 * /src/assets/images/, or (CLI-only when allowFilePath=true) a local filesystem path
 * inside the project workspace into an in-memory Buffer.
 */
export function resolveImageBuffer(input: string, allowFilePath = false): Buffer {
  const trimmed = input.trim();
  const dataUrlMatch = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
  if (dataUrlMatch) {
    return Buffer.from(dataUrlMatch[2], 'base64');
  }

  if (trimmed.startsWith('/src/assets/images/')) {
    const assetsRoot = path.resolve(process.cwd(), 'src/assets/images');
    const rel = trimmed.replace(/^\/src\/assets\/images\//, '');
    const candidate = path.resolve(assetsRoot, rel);
    if (!candidate.startsWith(assetsRoot + path.sep)) {
      throw new Error('Недопустимый путь к изображению.');
    }
    if (!fs.existsSync(candidate)) {
      throw new Error('Файл изображения не найден на сервере.');
    }
    return fs.readFileSync(candidate);
  }

  if (allowFilePath) {
    const workspaceRoot = path.resolve(process.cwd());
    const candidate = path.resolve(workspaceRoot, trimmed.replace(/^\/+/, ''));
    const directCandidate = path.isAbsolute(trimmed) ? path.resolve(trimmed) : candidate;
    const chosen = fs.existsSync(candidate) ? candidate : directCandidate;
    if (!chosen.startsWith(workspaceRoot + path.sep) && chosen !== workspaceRoot) {
      throw new Error('Недопустимый путь к изображению за пределами проекта.');
    }
    if (!fs.existsSync(chosen)) {
      throw new Error(`Файл изображения не найден: ${trimmed}`);
    }
    return fs.readFileSync(chosen);
  }

  throw new Error('Ожидается изображение в формате data URL (PNG/JPEG/WebP) или путь /src/assets/images/.');
}

function sanitizePanelInputs(panels?: ReadonlyArray<PanelCropInput>): PanelCropInput[] {
  if (!Array.isArray(panels)) return [];
  const valid: PanelCropInput[] = [];
  for (let i = 0; i < Math.min(4, panels.length); i++) {
    const p = panels[i];
    if (
      p &&
      typeof p.x === 'number' &&
      typeof p.y === 'number' &&
      typeof p.w === 'number' &&
      typeof p.h === 'number' &&
      Number.isFinite(p.x) &&
      Number.isFinite(p.y) &&
      Number.isFinite(p.w) &&
      Number.isFinite(p.h) &&
      p.w >= 0.08 &&
      p.h >= 0.08
    ) {
      const x = clamp(p.x, 0, 0.92);
      const y = clamp(p.y, 0, 0.92);
      valid.push({
        x,
        y,
        w: clamp(p.w, 0.08, 1 - x),
        h: clamp(p.h, 0.08, 1 - y),
      });
    }
  }
  return valid;
}

async function inferNormalizedGrayBuffer(
  estimator: DepthPipelineFn,
  rgbBuffer: Buffer,
  width: number,
  height: number,
): Promise<{ gray: Buffer; width: number; height: number }> {
  const rawImage = new RawImage(
    new Uint8ClampedArray(rgbBuffer.buffer, rgbBuffer.byteOffset, rgbBuffer.byteLength),
    width,
    height,
    3,
  );
  const result = await estimator(rawImage);

  let outWidth = width;
  let outHeight = height;
  let normalized: Float32Array;

  if (result.predicted_depth && result.predicted_depth.data && result.predicted_depth.dims.length >= 2) {
    const dims = result.predicted_depth.dims;
    outHeight = dims[dims.length - 2];
    outWidth = dims[dims.length - 1];
    normalized = normalizeAiDepthBuffer(result.predicted_depth.data, outWidth, outHeight);
  } else if (result.depth && result.depth.data) {
    outWidth = result.depth.width;
    outHeight = result.depth.height;
    normalized = normalizeAiDepthBuffer(result.depth.data, outWidth, outHeight);
  } else {
    throw new Error('Модель глубины вернула пустой результат.');
  }

  const gray = Buffer.allocUnsafe(outWidth * outHeight);
  for (let i = 0; i < normalized.length; i++) {
    gray[i] = Math.max(0, Math.min(255, Math.round(normalized[i] * 255)));
  }

  return { gray, width: outWidth, height: outHeight };
}

export interface DepthBufferResult {
  gray: Buffer;
  normalized: Float32Array;
  pngBuffer: Buffer;
  width: number;
  height: number;
  durationMs: number;
  model: string;
  panelCount: number;
}

export async function estimateDepthBuffer(
  imageInput: string,
  panels?: ReadonlyArray<PanelCropInput>,
  options?: { allowFilePath?: boolean },
): Promise<DepthBufferResult> {
  const started = Date.now();
  const rawBuffer = resolveImageBuffer(imageInput, options?.allowFilePath ?? false);
  const estimator = await getDepthEstimator();
  const validPanels = sanitizePanelInputs(panels);

  // Multi-panel comic mode: infer & normalize EACH panel independently so scenes never confuse each other,
  // while keeping gutters at flat neutral 128 (0.5 convergence) to eliminate border warping.
  if (validPanels.length >= 2) {
    const rotated = await sharp(rawBuffer).rotate().removeAlpha().png().toBuffer({ resolveWithObject: true });
    const srcW = Math.max(1, rotated.info.width);
    const srcH = Math.max(1, rotated.info.height);
    const outDims = computeBoundedDimensions(srcW, srcH, MAX_INFERENCE_EDGE, 64);
    const composite = Buffer.alloc(outDims.width * outDims.height, 128);

    for (const panel of validPanels) {
      const left = clamp(Math.floor(panel.x * srcW), 0, Math.max(0, srcW - 16));
      const top = clamp(Math.floor(panel.y * srcH), 0, Math.max(0, srcH - 16));
      const extractW = clamp(Math.round(panel.w * srcW), 16, srcW - left);
      const extractH = clamp(Math.round(panel.h * srcH), 16, srcH - top);

      const { data: panelRgb, info: panelInfo } = await sharp(rotated.data)
        .extract({ left, top, width: extractW, height: extractH })
        .resize({
          width: MAX_PANEL_EDGE,
          height: MAX_PANEL_EDGE,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

      const inferred = await inferNormalizedGrayBuffer(
        estimator,
        panelRgb,
        panelInfo.width,
        panelInfo.height,
      );

      const dstX = clamp(Math.round(panel.x * outDims.width), 0, outDims.width - 2);
      const dstY = clamp(Math.round(panel.y * outDims.height), 0, outDims.height - 2);
      const dstW = clamp(Math.round(panel.w * outDims.width), 2, outDims.width - dstX);
      const dstH = clamp(Math.round(panel.h * outDims.height), 2, outDims.height - dstY);

      const { data: resizedPanel, info: resizedInfo } = await sharp(inferred.gray, {
        raw: { width: inferred.width, height: inferred.height, channels: 1 },
      })
        .resize(dstW, dstH, { fit: 'fill' })
        .toColourspace('b-w')
        .raw()
        .toBuffer({ resolveWithObject: true });

      const ch = Math.max(1, resizedInfo.channels || 1);
      for (let py = 0; py < dstH; py++) {
        const dstRowStart = (dstY + py) * outDims.width + dstX;
        const srcRowStart = py * dstW * ch;
        if (ch === 1) {
          resizedPanel.copy(composite, dstRowStart, srcRowStart, srcRowStart + dstW);
        } else {
          for (let px = 0; px < dstW; px++) {
            composite[dstRowStart + px] = resizedPanel[srcRowStart + px * ch];
          }
        }
      }
    }

    const pngBuffer = await sharp(composite, {
      raw: { width: outDims.width, height: outDims.height, channels: 1 },
    })
      .png({ compressionLevel: 6 })
      .toBuffer();

    const normalized = new Float32Array(composite.length);
    for (let i = 0; i < composite.length; i++) normalized[i] = composite[i] / 255;

    return {
      gray: composite,
      normalized,
      pngBuffer,
      width: outDims.width,
      height: outDims.height,
      durationMs: Date.now() - started,
      model: activeModelLabel,
      panelCount: validPanels.length,
    };
  }

  // Standard single-scene inference (<= 640px longest edge)
  const { data: rgbBuffer, info } = await sharp(rawBuffer)
    .rotate()
    .resize({
      width: MAX_INFERENCE_EDGE,
      height: MAX_INFERENCE_EDGE,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const inferred = await inferNormalizedGrayBuffer(estimator, rgbBuffer, info.width, info.height);

  const pngBuffer = await sharp(inferred.gray, {
    raw: { width: inferred.width, height: inferred.height, channels: 1 },
  })
    .png({ compressionLevel: 6 })
    .toBuffer();

  const normalized = new Float32Array(inferred.gray.length);
  for (let i = 0; i < inferred.gray.length; i++) normalized[i] = inferred.gray[i] / 255;

  return {
    gray: inferred.gray,
    normalized,
    pngBuffer,
    width: inferred.width,
    height: inferred.height,
    durationMs: Date.now() - started,
    model: activeModelLabel,
    panelCount: 1,
  };
}

export async function estimateDepthMap(
  imageInput: string,
  panels?: ReadonlyArray<PanelCropInput>,
): Promise<DepthEstimateResponse> {
  const res = await estimateDepthBuffer(imageInput, panels, { allowFilePath: false });
  return {
    depthDataUrl: `data:image/png;base64,${res.pngBuffer.toString('base64')}`,
    width: res.width,
    height: res.height,
    durationMs: res.durationMs,
    model: res.model,
    panelCount: res.panelCount,
  };
}
