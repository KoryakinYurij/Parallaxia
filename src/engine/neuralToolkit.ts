import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import * as ort from 'onnxruntime-node';
import { clamp, computeBoundedDimensions } from './depthPipeline';
import { estimateDepthBuffer, resolveImageBuffer } from './depthService';

export type NeuralToolkitState = 'idle' | 'loading' | 'ready' | 'error';

const ONNX_CACHE_DIR = path.resolve(process.cwd(), '.cache/onnx');

const LAMA_MODEL_URL =
  'https://huggingface.co/opencv/inpainting_lama/resolve/main/inpainting_lama_2025jan.onnx';
const LAMA_MODEL_FILE = 'inpainting_lama_2025jan.onnx';
const LAMA_LABEL = 'LaMa Big-Mask Inpainting (OpenCV ONNX 512)';
const LAMA_SIZE = 512;

const MOGE_MODEL_URL =
  'https://huggingface.co/Ruicheng/moge-2-vits-normal-onnx/resolve/main/model.onnx';
const MOGE_MODEL_FILE = 'moge-2-vits-normal.onnx';
const MOGE_LABEL = 'MoGe-2 ViT-S Surface Normals (ONNX)';

let lamaSessionPromise: Promise<ort.InferenceSession> | null = null;
let lamaStatus: NeuralToolkitState = 'idle';
let lamaError: string | null = null;

let mogeSessionPromise: Promise<ort.InferenceSession> | null = null;
let mogeStatus: NeuralToolkitState = 'idle';
let mogeError: string | null = null;

export function getNeuralToolkitStatus() {
  return {
    cacheDir: '.cache/onnx',
    inpaint: {
      status: lamaStatus,
      model: LAMA_LABEL,
      error: lamaError,
    },
    normals: {
      status: mogeStatus,
      model: MOGE_LABEL,
      error: mogeError,
    },
  };
}

async function ensureOnnxModelDownloaded(url: string, filename: string): Promise<string> {
  fs.mkdirSync(ONNX_CACHE_DIR, { recursive: true });
  const dstPath = path.join(ONNX_CACHE_DIR, filename);
  if (fs.existsSync(dstPath) && fs.statSync(dstPath).size > 1_000_000) {
    return dstPath;
  }
  const tmpPath = `${dstPath}.download`;
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Не удалось скачать ONNX модель (${res.status} ${res.statusText}): ${filename}`);
  }
  const arrayBuf = await res.arrayBuffer();
  fs.writeFileSync(tmpPath, Buffer.from(arrayBuf));
  fs.renameSync(tmpPath, dstPath);
  return dstPath;
}

async function getLaMaSession(): Promise<ort.InferenceSession> {
  if (lamaSessionPromise) return lamaSessionPromise;
  lamaStatus = 'loading';
  lamaError = null;
  lamaSessionPromise = (async () => {
    try {
      const modelPath = await ensureOnnxModelDownloaded(LAMA_MODEL_URL, LAMA_MODEL_FILE);
      const session = await ort.InferenceSession.create(modelPath, {
        executionProviders: ['cpu'],
        graphOptimizationLevel: 'all',
      });
      lamaStatus = 'ready';
      return session;
    } catch (err) {
      lamaStatus = 'error';
      lamaError = err instanceof Error ? err.message : 'Не удалось загрузить LaMa ONNX';
      lamaSessionPromise = null;
      throw err;
    }
  })();
  return lamaSessionPromise;
}

async function getMoGeSession(): Promise<ort.InferenceSession> {
  if (mogeSessionPromise) return mogeSessionPromise;
  mogeStatus = 'loading';
  mogeError = null;
  mogeSessionPromise = (async () => {
    try {
      const modelPath = await ensureOnnxModelDownloaded(MOGE_MODEL_URL, MOGE_MODEL_FILE);
      const session = await ort.InferenceSession.create(modelPath, {
        executionProviders: ['cpu'],
        graphOptimizationLevel: 'all',
      });
      mogeStatus = 'ready';
      return session;
    } catch (err) {
      mogeStatus = 'error';
      mogeError = err instanceof Error ? err.message : 'Не удалось загрузить MoGe-2 Normals ONNX';
      mogeSessionPromise = null;
      throw err;
    }
  })();
  return mogeSessionPromise;
}

/**
 * Channel-stride-safe grayscale resize in sharp.
 */
async function resizeGraySafe(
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
  if (ch === 1 && data.length === dstW * dstH) return data;
  const out = Buffer.allocUnsafe(dstW * dstH);
  for (let i = 0; i < dstW * dstH; i++) out[i] = data[i * ch] ?? 0;
  return out;
}

/**
 * Binary morphological dilation on a 1-channel mask buffer (eliminates foreground halo fringes before LaMa).
 */
export function dilateBinaryMask(
  mask: Uint8Array,
  width: number,
  height: number,
  radiusPx: number,
): Uint8Array {
  const r = clamp(Math.round(radiusPx), 0, 24);
  if (r <= 0) return new Uint8Array(mask);
  const horiz = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let hit = 0;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width - 1, x + r);
      for (let kx = x0; kx <= x1; kx++) {
        if (mask[row + kx] > 127) {
          hit = 255;
          break;
        }
      }
      horiz[row + x] = hit;
    }
  }
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(height - 1, y + r);
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let hit = 0;
      for (let ky = y0; ky <= y1; ky++) {
        if (horiz[ky * width + x] > 127) {
          hit = 255;
          break;
        }
      }
      out[row + x] = hit;
    }
  }
  return out;
}

export interface InpaintPlateOptions {
  /** Optional explicit binary/grayscale mask (white = area to remove & fill) */
  mask?: string;
  /** Optional depth map (path/dataUrl or 'auto') used to auto-generate the foreground mask when mask is omitted */
  depthMap?: string;
  /** Foreground depth threshold [0.3..0.95] when deriving mask from depthMap (default 0.72) */
  foregroundCut?: number;
  /** Mask dilation radius in 512px inference pixels to remove silhouette fringes (default 7) */
  dilationPx?: number;
  /** Soft alpha feather when compositing neural inpainted patch onto original HD pixels (default 3) */
  featherPx?: number;
  allowFilePath?: boolean;
}

export interface InpaintPlateResult {
  width: number;
  height: number;
  maskCoverage: number;
  durationMs: number;
  model: string;
  cleanPlatePngBuffer: Buffer;
  cleanPlateDataUrl: string;
  maskPngBuffer: Buffer;
  maskDataUrl: string;
}

/**
 * Local Neural LaMa Clean-Plate Inpainting (OpenCV Zoo `inpainting_lama_2025jan.onnx`):
 * 1) Derives or loads the foreground disocclusion mask and dilates edges to prevent halos.
 * 2) Runs 512x512 Fast Fourier Convolution LaMa inpainting on CPU (~6s).
 * 3) Upscales only the inpainted region back to original HD resolution and feather-composites
 *    onto the untouched original background pixels (preserving 100% HD sharpness everywhere outside the hole).
 */
export async function inpaintPlateLaMa(
  imageInput: string,
  options?: InpaintPlateOptions,
): Promise<InpaintPlateResult> {
  const started = Date.now();
  const allowFilePath = options?.allowFilePath ?? false;
  const rawBuffer = resolveImageBuffer(imageInput, allowFilePath);

  const rotated = sharp(rawBuffer).rotate();
  const { data: hdRgb, info: hdInfo } = await rotated
    .clone()
    .resize({ width: 1440, height: 1440, fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const hdW = hdInfo.width;
  const hdH = hdInfo.height;

  // Build 512x512 RGB input for LaMa
  const { data: rgb512 } = await sharp(hdRgb, { raw: { width: hdW, height: hdH, channels: 3 } })
    .resize(LAMA_SIZE, LAMA_SIZE, { fit: 'fill' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Build 512x512 binary mask (255 = remove & inpaint, 0 = keep background)
  let mask512Raw: Buffer;
  if (options?.mask) {
    const maskBuf = resolveImageBuffer(options.mask, allowFilePath);
    const loaded = await sharp(maskBuf)
      .resize(LAMA_SIZE, LAMA_SIZE, { fit: 'fill' })
      .toColourspace('b-w')
      .raw()
      .toBuffer({ resolveWithObject: true });
    const ch = Math.max(1, loaded.info.channels || 1);
    mask512Raw = Buffer.allocUnsafe(LAMA_SIZE * LAMA_SIZE);
    for (let i = 0; i < LAMA_SIZE * LAMA_SIZE; i++) {
      mask512Raw[i] = (loaded.data[i * ch] ?? 0) > 100 ? 255 : 0;
    }
  } else {
    const fgCut = clamp(options?.foregroundCut ?? 0.72, 0.25, 0.95);
    const threshByte = Math.round(fgCut * 255);
    let depthGray: Buffer;
    let dW: number;
    let dH: number;
    if (options?.depthMap && options.depthMap !== 'auto') {
      const dBuf = resolveImageBuffer(options.depthMap, allowFilePath);
      const loaded = await sharp(dBuf)
        .toColourspace('b-w')
        .raw()
        .toBuffer({ resolveWithObject: true });
      dW = loaded.info.width;
      dH = loaded.info.height;
      const ch = Math.max(1, loaded.info.channels || 1);
      depthGray = Buffer.allocUnsafe(dW * dH);
      for (let i = 0; i < dW * dH; i++) depthGray[i] = loaded.data[i * ch] ?? 0;
    } else {
      const depthRes = await estimateDepthBuffer(imageInput, undefined, { allowFilePath });
      depthGray = depthRes.gray;
      dW = depthRes.width;
      dH = depthRes.height;
    }
    const depth512 = await resizeGraySafe(depthGray, dW, dH, LAMA_SIZE, LAMA_SIZE);
    mask512Raw = Buffer.allocUnsafe(LAMA_SIZE * LAMA_SIZE);
    for (let i = 0; i < LAMA_SIZE * LAMA_SIZE; i++) {
      mask512Raw[i] = depth512[i] >= threshByte ? 255 : 0;
    }
  }

  const dilationPx = clamp(options?.dilationPx ?? 7, 0, 20);
  const dilated512 = dilateBinaryMask(mask512Raw, LAMA_SIZE, LAMA_SIZE, dilationPx);

  let holeCount = 0;
  for (let i = 0; i < dilated512.length; i++) {
    if (dilated512[i] > 127) holeCount++;
  }
  const maskCoverage = Math.round((holeCount / (LAMA_SIZE * LAMA_SIZE)) * 10000) / 10000;

  // Pack tensors matching OpenCV LaMa spec:
  // image: [1, 3, 512, 512] float32 in [0..1] RGB (zeroed inside mask)
  // mask:  [1, 1, 512, 512] float32 in {0, 1}
  const plane = LAMA_SIZE * LAMA_SIZE;
  const imgTensorData = new Float32Array(3 * plane);
  const maskTensorData = new Float32Array(plane);
  for (let i = 0; i < plane; i++) {
    const isHole = dilated512[i] > 127 ? 1.0 : 0.0;
    maskTensorData[i] = isHole;
    const keep = 1.0 - isHole;
    imgTensorData[i] = (rgb512[i * 3] / 255) * keep;
    imgTensorData[plane + i] = (rgb512[i * 3 + 1] / 255) * keep;
    imgTensorData[2 * plane + i] = (rgb512[i * 3 + 2] / 255) * keep;
  }

  const session = await getLaMaSession();
  const feeds: Record<string, ort.Tensor> = {
    [session.inputNames[0] || 'image']: new ort.Tensor('float32', imgTensorData, [
      1,
      3,
      LAMA_SIZE,
      LAMA_SIZE,
    ]),
    [session.inputNames[1] || 'mask']: new ort.Tensor('float32', maskTensorData, [
      1,
      1,
      LAMA_SIZE,
      LAMA_SIZE,
    ]),
  };

  const outputs = await session.run(feeds);
  const outTensor = outputs[session.outputNames[0]] ?? Object.values(outputs)[0];
  const outData = outTensor.data as Float32Array;

  // Auto-detect output scale ([0..255] vs [0..1])
  let maxOut = 0;
  for (let i = 0; i < Math.min(4096, outData.length); i++) {
    if (outData[i] > maxOut) maxOut = outData[i];
  }
  const scale = maxOut <= 2.0 ? 255.0 : 1.0;

  const inpainted512Rgb = Buffer.allocUnsafe(plane * 3);
  for (let i = 0; i < plane; i++) {
    inpainted512Rgb[i * 3] = clamp(Math.round(outData[i] * scale), 0, 255);
    inpainted512Rgb[i * 3 + 1] = clamp(Math.round(outData[plane + i] * scale), 0, 255);
    inpainted512Rgb[i * 3 + 2] = clamp(Math.round(outData[2 * plane + i] * scale), 0, 255);
  }

  // Upscale inpainted patch + soft feathered alpha mask back to HD display resolution
  const { data: inpaintedHdRgb } = await sharp(inpainted512Rgb, {
    raw: { width: LAMA_SIZE, height: LAMA_SIZE, channels: 3 },
  })
    .resize(hdW, hdH, { fit: 'fill', kernel: 'lanczos3' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const featherPx = clamp(options?.featherPx ?? 3.0, 0.5, 16);
  const { data: softMaskData, info: softMaskInfo } = await sharp(Buffer.from(dilated512), {
    raw: { width: LAMA_SIZE, height: LAMA_SIZE, channels: 1 },
  })
    .blur(featherPx)
    .resize(hdW, hdH, { fit: 'fill' })
    .toColourspace('b-w')
    .raw()
    .toBuffer({ resolveWithObject: true });

  const mCh = Math.max(1, softMaskInfo.channels || 1);
  const finalHdRgb = Buffer.allocUnsafe(hdW * hdH * 3);
  for (let i = 0; i < hdW * hdH; i++) {
    const a = (softMaskData[i * mCh] ?? 0) / 255;
    const o = i * 3;
    finalHdRgb[o] = clamp(Math.round(hdRgb[o] * (1 - a) + inpaintedHdRgb[o] * a), 0, 255);
    finalHdRgb[o + 1] = clamp(
      Math.round(hdRgb[o + 1] * (1 - a) + inpaintedHdRgb[o + 1] * a),
      0,
      255,
    );
    finalHdRgb[o + 2] = clamp(
      Math.round(hdRgb[o + 2] * (1 - a) + inpaintedHdRgb[o + 2] * a),
      0,
      255,
    );
  }

  const cleanPlatePngBuffer = await sharp(finalHdRgb, {
    raw: { width: hdW, height: hdH, channels: 3 },
  })
    .png({ compressionLevel: 6 })
    .toBuffer();

  const maskPngBuffer = await sharp(Buffer.from(dilated512), {
    raw: { width: LAMA_SIZE, height: LAMA_SIZE, channels: 1 },
  })
    .resize(hdW, hdH, { fit: 'fill' })
    .png({ compressionLevel: 6 })
    .toBuffer();

  return {
    width: hdW,
    height: hdH,
    maskCoverage,
    durationMs: Date.now() - started,
    model: LAMA_LABEL,
    cleanPlatePngBuffer,
    cleanPlateDataUrl: `data:image/png;base64,${cleanPlatePngBuffer.toString('base64')}`,
    maskPngBuffer,
    maskDataUrl: `data:image/png;base64,${maskPngBuffer.toString('base64')}`,
  };
}

export interface EstimateNormalsResult {
  width: number;
  height: number;
  durationMs: number;
  model: string;
  normalPngBuffer: Buffer;
  normalDataUrl: string;
}

/**
 * Local Neural Surface Normal Estimation via MoGe-2 ViT-S Normal ONNX (~4.2s on CPU).
 * Outputs a standard OpenGL/WebGL camera-space RGB normal map:
 *   R = +X (right)  in [0..255]
 *   G = +Y (up)     in [0..255]
 *   B = +Z (toward camera) in [0..255]
 */
export async function estimateNormalMapMoGe2(
  imageInput: string,
  options?: { allowFilePath?: boolean; maxEdge?: number },
): Promise<EstimateNormalsResult> {
  const started = Date.now();
  const allowFilePath = options?.allowFilePath ?? false;
  const rawBuffer = resolveImageBuffer(imageInput, allowFilePath);

  const rotated = sharp(rawBuffer).rotate();
  const meta = await rotated.metadata();
  const srcW = Math.max(1, meta.width || 512);
  const srcH = Math.max(1, meta.height || 512);
  const outDims = computeBoundedDimensions(srcW, srcH, clamp(options?.maxEdge ?? 768, 256, 1024), 64);

  // MoGe-2 ViT-S accepts arbitrary HxW (fast & crisp around 504px longest edge, multiple of 14)
  const rawInfer = computeBoundedDimensions(srcW, srcH, 504, 112);
  const inferW = Math.max(112, Math.round(rawInfer.width / 14) * 14);
  const inferH = Math.max(112, Math.round(rawInfer.height / 14) * 14);

  const { data: rgbInfer } = await rotated
    .clone()
    .resize(inferW, inferH, { fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const plane = inferW * inferH;
  const inputData = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    inputData[i] = rgbInfer[i * 3] / 255;
    inputData[plane + i] = rgbInfer[i * 3 + 1] / 255;
    inputData[2 * plane + i] = rgbInfer[i * 3 + 2] / 255;
  }

  const session = await getMoGeSession();
  const feeds: Record<string, ort.Tensor> = {};
  for (const name of session.inputNames) {
    if (name.toLowerCase().includes('token')) {
      feeds[name] = new ort.Tensor('int64', BigInt64Array.from([BigInt(1200)]), []);
    } else {
      feeds[name] = new ort.Tensor('float32', inputData, [1, 3, inferH, inferW]);
    }
  }

  const outputs = await session.run(feeds);
  const normalName =
    session.outputNames.find((n) => n.toLowerCase().includes('normal')) ?? session.outputNames[0];
  const normalTensor = outputs[normalName];
  if (!normalTensor || !normalTensor.data) {
    throw new Error('Модель MoGe-2 не вернула тензор нормалей.');
  }

  const dims = normalTensor.dims; // Either [1, H, W, 3] or [1, 3, H, W]
  const data = normalTensor.data as Float32Array;
  let nH: number;
  let nW: number;
  let isHwc = false;
  if (dims.length === 4 && dims[3] === 3) {
    nH = dims[1];
    nW = dims[2];
    isHwc = true;
  } else if (dims.length === 4 && dims[1] === 3) {
    nH = dims[2];
    nW = dims[3];
    isHwc = false;
  } else if (dims.length === 3 && dims[2] === 3) {
    nH = dims[0];
    nW = dims[1];
    isHwc = true;
  } else {
    throw new Error(`Неожиданный формат тензора нормалей MoGe-2: [${dims.join(', ')}]`);
  }

  const nPlane = nW * nH;
  const normalRgb = Buffer.allocUnsafe(nPlane * 3);
  for (let i = 0; i < nPlane; i++) {
    let nx: number;
    let ny: number;
    let nz: number;
    if (isHwc) {
      nx = data[i * 3];
      ny = data[i * 3 + 1];
      nz = data[i * 3 + 2];
    } else {
      nx = data[i];
      ny = data[nPlane + i];
      nz = data[2 * nPlane + i];
    }

    if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
      nx = 0;
      ny = 0;
      nz = 1;
    }

    // OpenCV camera coords (+X right, +Y down, +Z forward/away from camera)
    // -> WebGL camera-space normal (+X right, +Y up, +Z toward camera): negate Y and Z!
    const glX = nx;
    const glY = -ny;
    const glZ = -nz;
    const len = Math.hypot(glX, glY, glZ) || 1;
    const ux = clamp(glX / len, -1, 1);
    const uy = clamp(glY / len, -1, 1);
    const uz = clamp(Math.max(0.05, glZ / len), 0, 1);

    normalRgb[i * 3] = clamp(Math.round((ux * 0.5 + 0.5) * 255), 0, 255);
    normalRgb[i * 3 + 1] = clamp(Math.round((uy * 0.5 + 0.5) * 255), 0, 255);
    normalRgb[i * 3 + 2] = clamp(Math.round((uz * 0.5 + 0.5) * 255), 0, 255);
  }

  const normalPngBuffer = await sharp(normalRgb, {
    raw: { width: nW, height: nH, channels: 3 },
  })
    .resize(outDims.width, outDims.height, { fit: 'fill', kernel: 'lanczos3' })
    .png({ compressionLevel: 6 })
    .toBuffer();

  return {
    width: outDims.width,
    height: outDims.height,
    durationMs: Date.now() - started,
    model: MOGE_LABEL,
    normalPngBuffer,
    normalDataUrl: `data:image/png;base64,${normalPngBuffer.toString('base64')}`,
  };
}
