import path from 'node:path';
import sharp from 'sharp';
import {
  AutoModel,
  AutoProcessor,
  env,
  RawImage,
  SamModel,
} from '@huggingface/transformers';
import { clamp } from './depthPipeline';
import {
  estimateDepthBuffer,
  getDepthModelStatus,
  resolveImageBuffer,
  type PanelCropInput,
} from './depthService';
import {
  analyzeImageColorStats,
  buildDepthProbeGrid,
  buildProbeGridSvg,
  fuseDepthWithSubjectMatte,
  type DepthProbeGrid,
  type ImageColorStats,
} from './visionAnalysis';
import { getNeuralToolkitStatus } from './neuralToolkit';

export type VisionModelState = 'idle' | 'loading' | 'ready' | 'error';

export interface SamPromptPoint {
  /** Normalized horizontal coordinate [0..1] (left = 0, right = 1) */
  x: number;
  /** Normalized vertical coordinate [0..1] (top = 0, bottom = 1) */
  y: number;
  /** 1 = foreground include point, 0 = background exclude point */
  label: 0 | 1;
}

export interface AnalyzePhotoOptions {
  cols?: number;
  rows?: number;
  panels?: ReadonlyArray<PanelCropInput>;
  title?: string;
  allowFilePath?: boolean;
}

export interface AnalyzePhotoResult {
  width: number;
  height: number;
  aspectRatio: number;
  depthWidth: number;
  depthHeight: number;
  durationMs: number;
  model: string;
  panelCount: number;
  colorStats: ImageColorStats;
  probeGrid: DepthProbeGrid;
  depthPngBuffer: Buffer;
  probeGridPngBuffer: Buffer;
  depthDataUrl: string;
  probeGridDataUrl: string;
}

export interface ExtractSamMaskOptions {
  points?: ReadonlyArray<SamPromptPoint>;
  /** Optional normalized bounding box [x0, y0, x1, y1] in [0..1] */
  box?: readonly [number, number, number, number];
  /** Optional specific candidate mask index (0..2); defaults to highest IoU */
  maskIndex?: number;
  /** Optional slight edge feather radius in pixels (0 = crisp binary, default 0.6) */
  featherPx?: number;
  allowFilePath?: boolean;
}

export interface ExtractSamMaskResult {
  width: number;
  height: number;
  iouScore: number;
  allIouScores: number[];
  selectedMaskIndex: number;
  maskCoverage: number;
  durationMs: number;
  model: string;
  maskPngBuffer: Buffer;
  previewPngBuffer: Buffer;
  maskDataUrl: string;
  previewDataUrl: string;
}

export interface ExtractSubjectMatteOptions {
  /**
   * Optional depth map to fuse with the crisp subject alpha matte:
   * - 'auto': runs Depth Anything V2 automatically
   * - string path/dataUrl: loads existing grayscale depth map
   */
  fuseDepth?: string;
  edgeHaloWidthPx?: number;
  /** Matting model engine: fast 'rmbg' (BRIA RMBG-1.4 q8) or high-precision 'birefnet' (BiRefNet_lite fp16) */
  engine?: 'rmbg' | 'birefnet';
  allowFilePath?: boolean;
}

export interface ExtractSubjectMatteResult {
  width: number;
  height: number;
  matteCoverage: number;
  durationMs: number;
  model: string;
  mattePngBuffer: Buffer;
  previewPngBuffer: Buffer;
  matteDataUrl: string;
  previewDataUrl: string;
  fusedDepthPngBuffer?: Buffer;
  fusedDepthDataUrl?: string;
}

const SLIMSAM_MODEL_ID = 'Xenova/slimsam-77-uniform';
const SLIMSAM_LABEL = 'SlimSAM-77 Uniform (ONNX q8)';
const RMBG_MODEL_ID = 'briaai/RMBG-1.4';
const RMBG_LABEL = 'BRIA RMBG-1.4 (ONNX q8)';
const BIREFNET_MODEL_ID = 'onnx-community/BiRefNet_lite-ONNX';
const BIREFNET_LABEL = 'BiRefNet-Lite (ONNX fp16 Pro Matting)';
const MODNET_FALLBACK_ID = 'Xenova/modnet';
const MODNET_LABEL = 'MODNet (ONNX q8 fallback)';

const MAX_PROBE_GRID_EDGE = 900;
const MAX_MASK_OUTPUT_EDGE = 1024;

interface SamBundle {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  model: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  processor: any;
  label: string;
}

interface MattingBundle {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  model: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  processor: any;
  label: string;
}

let samPromise: Promise<SamBundle> | null = null;
let samStatus: VisionModelState = 'idle';
let samError: string | null = null;

let rmbgPromise: Promise<MattingBundle> | null = null;
let rmbgStatus: VisionModelState = 'idle';
let rmbgError: string | null = null;
let rmbgActiveLabel = RMBG_LABEL;

let birefnetPromise: Promise<MattingBundle> | null = null;
let birefnetStatus: VisionModelState = 'idle';
let birefnetError: string | null = null;

function configureCacheDir() {
  env.cacheDir = path.resolve(process.cwd(), '.cache/huggingface');
}

export function getVisionModelsStatus() {
  return {
    cacheDir: '.cache/huggingface',
    depth: getDepthModelStatus(),
    slimsam: {
      status: samStatus,
      model: SLIMSAM_LABEL,
      error: samError,
    },
    matting: {
      status: rmbgStatus,
      model: rmbgActiveLabel,
      error: rmbgError,
    },
    birefnet: {
      status: birefnetStatus,
      model: BIREFNET_LABEL,
      error: birefnetError,
    },
    neuralToolkit: getNeuralToolkitStatus(),
  };
}

/**
 * Channel-stride-safe 1-channel resize via sharp (prevents horizontal scanline striping).
 */
async function resizeSingleChannelBuffer(
  src: Buffer,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Promise<Buffer> {
  if (srcW === dstW && srcH === dstH && src.length === dstW * dstH) {
    return Buffer.from(src);
  }
  const { data, info } = await sharp(src, {
    raw: { width: srcW, height: srcH, channels: 1 },
  })
    .resize(dstW, dstH, { fit: 'fill' })
    .toColourspace('b-w')
    .raw()
    .toBuffer({ resolveWithObject: true });

  const ch = Math.max(1, info.channels || 1);
  if (ch === 1 && data.length === dstW * dstH) {
    return data;
  }
  const out = Buffer.allocUnsafe(dstW * dstH);
  for (let i = 0; i < dstW * dstH; i++) {
    out[i] = data[i * ch] ?? 0;
  }
  return out;
}

async function getSlimSamBundle(): Promise<SamBundle> {
  if (samPromise) return samPromise;
  samStatus = 'loading';
  samError = null;
  configureCacheDir();

  const pending: Promise<SamBundle> = (async () => {
    try {
      const [processor, model] = await Promise.all([
        AutoProcessor.from_pretrained(SLIMSAM_MODEL_ID),
        SamModel.from_pretrained(SLIMSAM_MODEL_ID, { dtype: 'q8' }),
      ]);
      samStatus = 'ready';
      return { model, processor, label: SLIMSAM_LABEL };
    } catch (err) {
      samStatus = 'error';
      samError = err instanceof Error ? err.message : 'Не удалось загрузить модель SlimSAM';
      samPromise = null;
      throw err;
    }
  })();

  samPromise = pending;
  return pending;
}

async function getMattingBundle(): Promise<MattingBundle> {
  if (rmbgPromise) return rmbgPromise;
  rmbgStatus = 'loading';
  rmbgError = null;
  configureCacheDir();

  const pending: Promise<MattingBundle> = (async () => {
    try {
      const [processor, model] = await Promise.all([
        AutoProcessor.from_pretrained(RMBG_MODEL_ID),
        AutoModel.from_pretrained(RMBG_MODEL_ID, { dtype: 'q8' }),
      ]);
      rmbgActiveLabel = RMBG_LABEL;
      rmbgStatus = 'ready';
      return { model, processor, label: RMBG_LABEL };
    } catch (primaryErr) {
      try {
        const [processor, model] = await Promise.all([
          AutoProcessor.from_pretrained(MODNET_FALLBACK_ID),
          AutoModel.from_pretrained(MODNET_FALLBACK_ID, { dtype: 'q8' }),
        ]);
        rmbgActiveLabel = MODNET_LABEL;
        rmbgStatus = 'ready';
        return { model, processor, label: MODNET_LABEL };
      } catch (fallbackErr) {
        rmbgStatus = 'error';
        const pMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
        const fMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
        rmbgError = `RMBG-1.4 (${pMsg}) и fallback MODNet (${fMsg}) не загрузились`;
        rmbgPromise = null;
        throw new Error(rmbgError);
      }
    }
  })();

  rmbgPromise = pending;
  return pending;
}

async function getBiRefNetBundle(): Promise<MattingBundle> {
  if (birefnetPromise) return birefnetPromise;
  birefnetStatus = 'loading';
  birefnetError = null;
  configureCacheDir();

  const pending: Promise<MattingBundle> = (async () => {
    try {
      const [processor, model] = await Promise.all([
        AutoProcessor.from_pretrained(BIREFNET_MODEL_ID),
        AutoModel.from_pretrained(BIREFNET_MODEL_ID, { dtype: 'fp16' }),
      ]);
      birefnetStatus = 'ready';
      return { model, processor, label: BIREFNET_LABEL };
    } catch (err) {
      birefnetStatus = 'error';
      birefnetError = err instanceof Error ? err.message : 'Не удалось загрузить BiRefNet-Lite';
      birefnetPromise = null;
      throw err;
    }
  })();

  birefnetPromise = pending;
  return pending;
}

/**
 * Full agent photo analysis pass:
 * 1) Runs local Depth Anything V2 Small (q8)
 * 2) Extracts dominant palette, black-level floor, and bright light-source candidates
 * 3) Builds a per-cell depth probe grid with FG/MID/BG cut recommendations
 * 4) Renders both a clean 1-channel depth PNG and a diagnostic coordinate+depth probe grid PNG
 */
export async function analyzePhoto(
  imageInput: string,
  options?: AnalyzePhotoOptions,
): Promise<AnalyzePhotoResult> {
  const started = Date.now();
  const allowFilePath = options?.allowFilePath ?? false;
  const rawBuffer = resolveImageBuffer(imageInput, allowFilePath);

  const rotated = sharp(rawBuffer).rotate();
  const meta = await rotated.metadata();
  const srcW = Math.max(1, meta.width || 1);
  const srcH = Math.max(1, meta.height || 1);

  // Extract RGB pixels at a fast analysis resolution (<= 512px) for color telemetry
  const { data: analysisRgb, info: analysisInfo } = await rotated
    .clone()
    .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const colorStats = analyzeImageColorStats(
    analysisRgb,
    analysisInfo.width,
    analysisInfo.height,
    3,
  );

  // Run local Depth Anything V2 Small (q8) via shared depthService
  const depthRes = await estimateDepthBuffer(imageInput, options?.panels, { allowFilePath });
  const probeGrid = buildDepthProbeGrid(
    depthRes.normalized,
    depthRes.width,
    depthRes.height,
    options?.cols,
    options?.rows,
  );

  // Render crisp diagnostic coordinate + depth probe grid PNG for agent view_file inspection
  const resizedPhoto = await rotated
    .clone()
    .resize({
      width: MAX_PROBE_GRID_EDGE,
      height: MAX_PROBE_GRID_EDGE,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .removeAlpha()
    .png()
    .toBuffer({ resolveWithObject: true });

  const photoW = resizedPhoto.info.width;
  const photoH = resizedPhoto.info.height;
  const { svg, layout } = buildProbeGridSvg({
    width: photoW,
    height: photoH,
    probeGrid,
    colorStats,
    title: options?.title || 'Parallaxia Analyze-Photo',
  });

  const probeGridPngBuffer = await sharp({
    create: {
      width: layout.totalWidth,
      height: layout.totalHeight,
      channels: 4,
      background: { r: 13, g: 16, b: 22, alpha: 1 },
    },
  })
    .composite([
      { input: resizedPhoto.data, left: layout.padLeft, top: layout.padTop },
      { input: Buffer.from(svg, 'utf8'), left: 0, top: 0 },
    ])
    .png({ compressionLevel: 6 })
    .toBuffer();

  return {
    width: srcW,
    height: srcH,
    aspectRatio: Math.round((srcW / srcH) * 10000) / 10000,
    depthWidth: depthRes.width,
    depthHeight: depthRes.height,
    durationMs: Date.now() - started,
    model: depthRes.model,
    panelCount: depthRes.panelCount,
    colorStats,
    probeGrid,
    depthPngBuffer: depthRes.pngBuffer,
    probeGridPngBuffer,
    depthDataUrl: `data:image/png;base64,${depthRes.pngBuffer.toString('base64')}`,
    probeGridDataUrl: `data:image/png;base64,${probeGridPngBuffer.toString('base64')}`,
  };
}

/**
 * Renders a visual verification PNG showing the extracted mask tinted over the photo
 * plus optional prompt markers (green + points, red - points, dashed amber box).
 */
async function renderMaskPreviewPng(params: {
  rgbData: Buffer;
  width: number;
  height: number;
  maskGray: Buffer;
  tintRgb: readonly [number, number, number];
  points?: ReadonlyArray<SamPromptPoint>;
  box?: readonly [number, number, number, number];
}): Promise<Buffer> {
  const { rgbData, width, height, maskGray, tintRgb, points, box } = params;
  const rgba = Buffer.allocUnsafe(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const m = (maskGray[i] ?? 0) / 255;
      const r0 = rgbData[i * 3] ?? 0;
      const g0 = rgbData[i * 3 + 1] ?? 0;
      const b0 = rgbData[i * 3 + 2] ?? 0;

      // Simple 4-neighbor gradient to draw a razor-crisp rim along mask contour
      const mL = (maskGray[y * width + Math.max(0, x - 1)] ?? 0) / 255;
      const mR = (maskGray[y * width + Math.min(width - 1, x + 1)] ?? 0) / 255;
      const mU = (maskGray[Math.max(0, y - 1) * width + x] ?? 0) / 255;
      const mD = (maskGray[Math.min(height - 1, y + 1) * width + x] ?? 0) / 255;
      const edge = clamp((Math.abs(mR - mL) + Math.abs(mD - mU)) * 1.8, 0, 1);

      // Outside mask: dim to 34% so selected object pops; inside mask: tint softly
      const bgScale = 0.34 + 0.66 * m;
      let r = r0 * bgScale * (1 - m * 0.32) + tintRgb[0] * (m * 0.32);
      let g = g0 * bgScale * (1 - m * 0.32) + tintRgb[1] * (m * 0.32);
      let b = b0 * bgScale * (1 - m * 0.32) + tintRgb[2] * (m * 0.32);

      if (edge > 0.12) {
        r = r * (1 - edge) + 255 * edge;
        g = g * (1 - edge) + 215 * edge;
        b = b * (1 - edge) + 90 * edge;
      }

      const o = i * 4;
      rgba[o] = clamp(Math.round(r), 0, 255);
      rgba[o + 1] = clamp(Math.round(g), 0, 255);
      rgba[o + 2] = clamp(Math.round(b), 0, 255);
      rgba[o + 3] = 255;
    }
  }

  let pipeline = sharp(rgba, { raw: { width, height, channels: 4 } });

  if ((points && points.length > 0) || box) {
    const svgParts: string[] = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    ];
    if (box) {
      const bx = box[0] * width;
      const by = box[1] * height;
      const bw = Math.max(2, (box[2] - box[0]) * width);
      const bh = Math.max(2, (box[3] - box[1]) * height);
      svgParts.push(
        `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="none" stroke="#F4B867" stroke-width="2" stroke-dasharray="6 4"/>`,
      );
    }
    if (points) {
      for (const pt of points) {
        const px = pt.x * width;
        const py = pt.y * height;
        const fill = pt.label === 1 ? '#34D399' : '#F87171';
        svgParts.push(
          `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="7" fill="${fill}" stroke="#0B0D10" stroke-width="2"/>`,
        );
        svgParts.push(
          `<text x="${px.toFixed(1)}" y="${(py + 3.5).toFixed(1)}" text-anchor="middle" fill="#0B0D10" font-family="monospace" font-size="10" font-weight="900">${pt.label === 1 ? '+' : '-'}</text>`,
        );
      }
    }
    svgParts.push('</svg>');
    pipeline = pipeline.composite([{ input: Buffer.from(svgParts.join(''), 'utf8'), left: 0, top: 0 }]);
  }

  return pipeline.png({ compressionLevel: 6 }).toBuffer();
}

/**
 * Extracts a pixel-accurate object mask from a photograph using local SlimSAM (ONNX q8)
 * given normalized [0..1] positive/negative point prompts and/or a bounding box.
 */
export async function extractObjectMaskSlimSam(
  imageInput: string,
  options: ExtractSamMaskOptions,
): Promise<ExtractSamMaskResult> {
  const started = Date.now();
  const points = (options.points ?? []).filter(
    (p) => Number.isFinite(p.x) && Number.isFinite(p.y) && (p.label === 0 || p.label === 1),
  );
  const box = options.box;
  if (points.length === 0 && !box) {
    throw new Error('Для SlimSAM необходимо указать хотя бы одну точку (--point) или рамку (--box).');
  }

  const rawBuffer = resolveImageBuffer(imageInput, options.allowFilePath ?? false);
  const { data: rgbBuffer, info } = await sharp(rawBuffer)
    .rotate()
    .resize({
      width: MAX_MASK_OUTPUT_EDGE,
      height: MAX_MASK_OUTPUT_EDGE,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const rawImg = new RawImage(
    new Uint8ClampedArray(rgbBuffer.buffer, rgbBuffer.byteOffset, rgbBuffer.byteLength),
    width,
    height,
    3,
  );

  const { model, processor, label } = await getSlimSamBundle();

  // Build prompt tensors in exact SlimSAM processor format
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const promptArgs: Record<string, any> = {};
  if (points.length > 0) {
    promptArgs.input_points = [
      [points.map((p) => [clamp(p.x, 0, 1) * width, clamp(p.y, 0, 1) * height])],
    ];
    promptArgs.input_labels = [[points.map((p) => p.label)]];
  }
  if (box) {
    const x0 = clamp(Math.min(box[0], box[2]), 0, 1) * width;
    const y0 = clamp(Math.min(box[1], box[3]), 0, 1) * height;
    const x1 = clamp(Math.max(box[0], box[2]), 0, 1) * width;
    const y1 = clamp(Math.max(box[1], box[3]), 0, 1) * height;
    promptArgs.input_boxes = [[[x0, y0, x1, y1]]];
  }

  const inputs = await processor(rawImg, promptArgs);
  const outputs = await model(inputs);

  const iouRaw = outputs.iou_scores?.data
    ? Array.from(outputs.iou_scores.data as Float32Array).map((v) => Math.round(v * 10000) / 10000)
    : [1];

  let bestIdx = 0;
  if (
    typeof options.maskIndex === 'number' &&
    options.maskIndex >= 0 &&
    options.maskIndex < iouRaw.length
  ) {
    bestIdx = Math.floor(options.maskIndex);
  } else {
    for (let i = 1; i < iouRaw.length; i++) {
      if (iouRaw[i] > iouRaw[bestIdx]) bestIdx = i;
    }
  }

  const postMasks = await processor.post_process_masks(
    outputs.pred_masks,
    inputs.original_sizes,
    inputs.reshaped_input_sizes,
  );
  const maskTensor = postMasks[0];
  const dims: number[] = maskTensor.dims; // [num_objects, 3, H, W]
  const maskH = dims[dims.length - 2];
  const maskW = dims[dims.length - 1];
  const planeSize = maskH * maskW;
  const offset = bestIdx * planeSize;
  const rawMaskData = maskTensor.data as Uint8Array | boolean[];

  const rawGray = Buffer.allocUnsafe(planeSize);
  let activeCount = 0;
  for (let i = 0; i < planeSize; i++) {
    const on = Boolean(rawMaskData[offset + i]);
    rawGray[i] = on ? 255 : 0;
    if (on) activeCount++;
  }

  let maskGray = await resizeSingleChannelBuffer(rawGray, maskW, maskH, width, height);
  const feather = options.featherPx ?? 0.6;
  if (feather > 0.3) {
    const blurred = await sharp(maskGray, { raw: { width, height, channels: 1 } })
      .blur(clamp(feather, 0.3, 8))
      .toColourspace('b-w')
      .raw()
      .toBuffer({ resolveWithObject: true });
    const ch = Math.max(1, blurred.info.channels || 1);
    if (ch === 1 && blurred.data.length === width * height) {
      maskGray = blurred.data;
    } else {
      const cleaned = Buffer.allocUnsafe(width * height);
      for (let i = 0; i < width * height; i++) cleaned[i] = blurred.data[i * ch] ?? 0;
      maskGray = cleaned;
    }
  }

  const maskPngBuffer = await sharp(maskGray, {
    raw: { width, height, channels: 1 },
  })
    .png({ compressionLevel: 6 })
    .toBuffer();

  const previewPngBuffer = await renderMaskPreviewPng({
    rgbData: rgbBuffer,
    width,
    height,
    maskGray,
    tintRgb: [56, 189, 248],
    points,
    box,
  });

  return {
    width,
    height,
    iouScore: iouRaw[bestIdx] ?? 1,
    allIouScores: iouRaw,
    selectedMaskIndex: bestIdx,
    maskCoverage: Math.round((activeCount / Math.max(1, planeSize)) * 10000) / 10000,
    durationMs: Date.now() - started,
    model: label,
    maskPngBuffer,
    previewPngBuffer,
    maskDataUrl: `data:image/png;base64,${maskPngBuffer.toString('base64')}`,
    previewDataUrl: `data:image/png;base64,${previewPngBuffer.toString('base64')}`,
  };
}

/**
 * Extracts a fine-edge foreground subject alpha matte via local briaai/RMBG-1.4 (q8)
 * (with automatic fallback to Xenova/modnet) and optionally fuses it with a neural
 * depth map to snap blurry hair/shoulder silhouettes and eliminate parallax halos.
 */
export async function extractSubjectMatte(
  imageInput: string,
  options?: ExtractSubjectMatteOptions,
): Promise<ExtractSubjectMatteResult> {
  const started = Date.now();
  const allowFilePath = options?.allowFilePath ?? false;
  const rawBuffer = resolveImageBuffer(imageInput, allowFilePath);

  const { data: rgbBuffer, info } = await sharp(rawBuffer)
    .rotate()
    .resize({
      width: MAX_MASK_OUTPUT_EDGE,
      height: MAX_MASK_OUTPUT_EDGE,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const rawImg = new RawImage(
    new Uint8ClampedArray(rgbBuffer.buffer, rgbBuffer.byteOffset, rgbBuffer.byteLength),
    width,
    height,
    3,
  );

  const useBiRefNet = options?.engine === 'birefnet';
  const { model, processor, label } = useBiRefNet
    ? await getBiRefNetBundle().catch(() => getMattingBundle())
    : await getMattingBundle();
  const procOut = await processor(rawImg);
  const pixelValues = procOut.pixel_values;

  // RMBG-1.4 expects { input }; BiRefNet_lite accepts { input_image } or { pixel_values }
  let modelOut;
  try {
    modelOut = useBiRefNet
      ? await model({ input_image: pixelValues })
      : await model({ input: pixelValues });
  } catch {
    try {
      modelOut = await model({ pixel_values: pixelValues });
    } catch {
      modelOut = await model({ input: pixelValues });
    }
  }

  const outTensor =
    modelOut.output_image ??
    modelOut.output ??
    modelOut.alphas ??
    modelOut.logits ??
    Object.values(modelOut)[0];
  if (!outTensor || !outTensor.data) {
    throw new Error('Модель матирования вернула пустой тензор.');
  }

  const dims: number[] = outTensor.dims;
  const outH = dims[dims.length - 2];
  const outW = dims[dims.length - 1];
  const outData = outTensor.data as Float32Array | number[];
  const planeSize = outW * outH;

  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < planeSize; i++) {
    const v = outData[i];
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const isLogits = minV < -0.25 || maxV > 1.5;
  const needsRescale = !isLogits && (maxV > 1.05 || minV < -0.05);
  const span = Math.max(1e-5, maxV - minV);

  const rawAlpha = Buffer.allocUnsafe(planeSize);
  for (let i = 0; i < planeSize; i++) {
    let v = outData[i];
    if (isLogits) {
      v = 1 / (1 + Math.exp(-v));
    } else if (needsRescale) {
      v = (v - minV) / span;
    }
    rawAlpha[i] = clamp(Math.round(v * 255), 0, 255);
  }

  const matteGray = await resizeSingleChannelBuffer(rawAlpha, outW, outH, width, height);
  let coverageSum = 0;
  for (let i = 0; i < matteGray.length; i++) coverageSum += matteGray[i] / 255;

  const mattePngBuffer = await sharp(matteGray, {
    raw: { width, height, channels: 1 },
  })
    .png({ compressionLevel: 6 })
    .toBuffer();

  const previewPngBuffer = await renderMaskPreviewPng({
    rgbData: rgbBuffer,
    width,
    height,
    maskGray: matteGray,
    tintRgb: [229, 152, 56],
  });

  // Optional depth-edge fusion to eliminate hair/silhouette halos on neural depth maps
  let fusedDepthPngBuffer: Buffer | undefined;
  let fusedDepthDataUrl: string | undefined;

  if (options?.fuseDepth) {
    let depthGray: Buffer;
    let depthW: number;
    let depthH: number;

    if (options.fuseDepth === 'auto') {
      const depthRes = await estimateDepthBuffer(imageInput, undefined, { allowFilePath });
      depthGray = depthRes.gray;
      depthW = depthRes.width;
      depthH = depthRes.height;
    } else {
      const depthFileBuf = resolveImageBuffer(options.fuseDepth, allowFilePath);
      const loaded = await sharp(depthFileBuf)
        .toColourspace('b-w')
        .raw()
        .toBuffer({ resolveWithObject: true });
      depthW = loaded.info.width;
      depthH = loaded.info.height;
      const ch = Math.max(1, loaded.info.channels || 1);
      if (ch === 1 && loaded.data.length === depthW * depthH) {
        depthGray = loaded.data;
      } else {
        depthGray = Buffer.allocUnsafe(depthW * depthH);
        for (let i = 0; i < depthW * depthH; i++) depthGray[i] = loaded.data[i * ch] ?? 0;
      }
    }

    // Align matte to exact depth map resolution (channel-stride-safe!)
    const alignedMatteGray = await resizeSingleChannelBuffer(matteGray, width, height, depthW, depthH);
    const depthFloat = new Float32Array(depthW * depthH);
    const matteFloat = new Float32Array(depthW * depthH);
    for (let i = 0; i < depthFloat.length; i++) {
      depthFloat[i] = depthGray[i] / 255;
      matteFloat[i] = alignedMatteGray[i] / 255;
    }

    const fusedFloat = fuseDepthWithSubjectMatte({
      depth: depthFloat,
      matte: matteFloat,
      width: depthW,
      height: depthH,
      edgeHaloWidthPx: options.edgeHaloWidthPx,
    });

    const fusedGray = Buffer.allocUnsafe(depthW * depthH);
    for (let i = 0; i < fusedFloat.length; i++) {
      fusedGray[i] = clamp(Math.round(fusedFloat[i] * 255), 0, 255);
    }

    fusedDepthPngBuffer = await sharp(fusedGray, {
      raw: { width: depthW, height: depthH, channels: 1 },
    })
      .png({ compressionLevel: 6 })
      .toBuffer();
    fusedDepthDataUrl = `data:image/png;base64,${fusedDepthPngBuffer.toString('base64')}`;
  }

  return {
    width,
    height,
    matteCoverage: Math.round((coverageSum / Math.max(1, width * height)) * 10000) / 10000,
    durationMs: Date.now() - started,
    model: label,
    mattePngBuffer,
    previewPngBuffer,
    matteDataUrl: `data:image/png;base64,${mattePngBuffer.toString('base64')}`,
    previewDataUrl: `data:image/png;base64,${previewPngBuffer.toString('base64')}`,
    ...(fusedDepthPngBuffer ? { fusedDepthPngBuffer, fusedDepthDataUrl } : {}),
  };
}
