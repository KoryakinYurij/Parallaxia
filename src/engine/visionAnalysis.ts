import { clamp, smoothstep } from './depthPipeline';

export type RgbTuple = [number, number, number];

export interface PaletteSwatch {
  hex: string;
  rgb: RgbTuple;
  /** Fraction of sampled pixels belonging to this color cluster (0..1) */
  ratio: number;
  /** Relative perceptual luminance (0..1) */
  luma: number;
  role: 'shadow' | 'midtone' | 'highlight' | 'accent';
}

export interface BrightSpotCandidate {
  /** Normalized horizontal coordinate [0..1] (left = 0, right = 1) */
  x: number;
  /** Normalized vertical coordinate [0..1] (top = 0, bottom = 1) */
  y: number;
  hex: string;
  luma: number;
}

export interface ImageColorStats {
  /** Darkest ~2% shadow floor of the photograph for physically matching fog/glow black levels */
  blackLevel: {
    rgb: RgbTuple;
    hex: string;
    luma: number;
  };
  meanLuma: number;
  palette: PaletteSwatch[];
  /** Top bright highlights / candidate light emitters (lanterns, windows, sun, neon) */
  brightSpots: BrightSpotCandidate[];
}

export interface DepthProbeCell {
  col: number;
  row: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  cx: number;
  cy: number;
  meanDepth: number;
  medianDepth: number;
  minDepth: number;
  maxDepth: number;
  band: 'bg' | 'mid' | 'fg';
}

export interface DepthProbeGrid {
  cols: number;
  rows: number;
  cells: DepthProbeCell[];
  stats: {
    p10: number;
    p25: number;
    p50: number;
    p75: number;
    p90: number;
  };
  suggestedCuts: {
    midgroundCut: number;
    foregroundCut: number;
    convergence: number;
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

function rgbLuma(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function rgbSaturation(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max > 0 ? (max - min) / max : 0;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

const INSPECTION_TIME_LIMIT_SEC = 3600;
const TIMELINE_BLOCK_SEC = 8;

/** Keep earlier inspection times reachable after the playhead crosses an 8s block. */
export function updateInspectionTimeline(
  previousMaxSec: number,
  timeSec: number,
): { currentSec: number; maxSec: number } {
  const currentSec = clamp(Number.isFinite(timeSec) ? timeSec : 0, 0, INSPECTION_TIME_LIMIT_SEC);
  const maxSec = Math.max(
    previousMaxSec,
    TIMELINE_BLOCK_SEC,
    Math.ceil(currentSec / TIMELINE_BLOCK_SEC) * TIMELINE_BLOCK_SEC,
  );
  return { currentSec, maxSec };
}

/**
 * Parses ?t=<seconds> URL parameter for deterministic timestamp rendering.
 * Rejects empty, non-numeric, or negative strings by returning null.
 */
export function parseInspectionTimeParam(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return clamp(parsed, 0, INSPECTION_TIME_LIMIT_SEC);
}

/**
 * Extracts physically grounded scene color telemetry from raw RGB/RGBA pixels:
 * - Black-level floor (mean RGB of the darkest 2% of pixels) so fog/mist never crushes or lifts shadows
 * - Deterministic dominant palette (top 6 merged quantized color clusters)
 * - Top candidate bright light spots (windows, lanterns, sun, neon) with normalized [0..1] coords
 */
export function analyzeImageColorStats(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  channels: 3 | 4 = 3,
): ImageColorStats {
  const safeW = Math.max(1, Math.floor(width));
  const safeH = Math.max(1, Math.floor(height));
  const totalPixels = safeW * safeH;
  const stride = Math.max(1, Math.floor(Math.sqrt(totalPixels / 18000)));

  // 1) Sample pixels into 4-bit quantized RGB buckets (16x16x16 = 4096 buckets) + luminance histogram
  const lumaHist = new Uint32Array(256);
  const bucketCount = new Uint32Array(4096);
  const bucketR = new Float64Array(4096);
  const bucketG = new Float64Array(4096);
  const bucketB = new Float64Array(4096);

  let sampleCount = 0;
  let lumaSum = 0;

  for (let y = 0; y < safeH; y += stride) {
    for (let x = 0; x < safeW; x += stride) {
      const idx = (y * safeW + x) * channels;
      const r = pixels[idx] ?? 0;
      const g = pixels[idx + 1] ?? 0;
      const b = pixels[idx + 2] ?? 0;
      const yByte = clamp(Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b), 0, 255);
      lumaHist[yByte]++;
      lumaSum += yByte / 255;

      const bi = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      bucketCount[bi]++;
      bucketR[bi] += r;
      bucketG[bi] += g;
      bucketB[bi] += b;
      sampleCount++;
    }
  }

  const denom = Math.max(1, sampleCount);

  // 2) Black-level floor: threshold at 2nd percentile of luminance, then average RGB of pixels <= p2
  const darkTarget = Math.max(1, Math.ceil(denom * 0.02));
  let accHist = 0;
  let darkLumaCut = 0;
  for (let b = 0; b < 256; b++) {
    accHist += lumaHist[b];
    if (accHist >= darkTarget) {
      darkLumaCut = b;
      break;
    }
  }

  let darkR = 0;
  let darkG = 0;
  let darkB = 0;
  let darkN = 0;
  for (let y = 0; y < safeH; y += stride) {
    for (let x = 0; x < safeW; x += stride) {
      const idx = (y * safeW + x) * channels;
      const r = pixels[idx] ?? 0;
      const g = pixels[idx + 1] ?? 0;
      const b = pixels[idx + 2] ?? 0;
      const yByte = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
      if (yByte <= darkLumaCut) {
        darkR += r;
        darkG += g;
        darkB += b;
        darkN++;
      }
    }
  }

  const blRgb: RgbTuple =
    darkN > 0
      ? [Math.round(darkR / darkN), Math.round(darkG / darkN), Math.round(darkB / darkN)]
      : [0, 0, 0];

  // 3) Build sorted quantized clusters and greedily merge nearby colors (Euclidean RGB < 42)
  interface RawCluster {
    r: number;
    g: number;
    b: number;
    count: number;
  }
  const rawClusters: RawCluster[] = [];
  for (let bi = 0; bi < 4096; bi++) {
    const c = bucketCount[bi];
    if (c === 0) continue;
    rawClusters.push({
      r: bucketR[bi] / c,
      g: bucketG[bi] / c,
      b: bucketB[bi] / c,
      count: c,
    });
  }
  rawClusters.sort((a, b) => b.count - a.count);

  const merged: RawCluster[] = [];
  const MERGE_DIST_SQ = 42 * 42;
  for (const rc of rawClusters) {
    let absorbed = false;
    for (const mc of merged) {
      const dr = rc.r - mc.r;
      const dg = rc.g - mc.g;
      const db = rc.b - mc.b;
      if (dr * dr + dg * dg + db * db <= MERGE_DIST_SQ) {
        const total = mc.count + rc.count;
        mc.r = (mc.r * mc.count + rc.r * rc.count) / total;
        mc.g = (mc.g * mc.count + rc.g * rc.count) / total;
        mc.b = (mc.b * mc.count + rc.b * rc.count) / total;
        mc.count = total;
        absorbed = true;
        break;
      }
    }
    if (!absorbed) {
      merged.push({ ...rc });
    }
    if (merged.length >= 24) break;
  }

  merged.sort((a, b) => b.count - a.count);
  const topClusters = merged.slice(0, 6);
  const palette: PaletteSwatch[] = topClusters.map((c) => {
    const rgb: RgbTuple = [
      clamp(Math.round(c.r), 0, 255),
      clamp(Math.round(c.g), 0, 255),
      clamp(Math.round(c.b), 0, 255),
    ];
    const luma = rgbLuma(rgb[0], rgb[1], rgb[2]);
    const sat = rgbSaturation(rgb[0], rgb[1], rgb[2]);
    let role: PaletteSwatch['role'] = 'midtone';
    if (luma < 0.22) role = 'shadow';
    else if (luma > 0.72) role = 'highlight';
    else if (sat > 0.42) role = 'accent';

    return {
      hex: rgbToHex(rgb[0], rgb[1], rgb[2]),
      rgb,
      ratio: round3(c.count / denom),
      luma: round3(luma),
      role,
    };
  });

  // 4) Candidate light sources: scan a 12x12 grid and extract distinct high-luminance local peaks
  const gridN = 12;
  const cellLuma = new Float32Array(gridN * gridN);
  const cellR = new Float32Array(gridN * gridN);
  const cellG = new Float32Array(gridN * gridN);
  const cellB = new Float32Array(gridN * gridN);
  const cellPeakX = new Float32Array(gridN * gridN);
  const cellPeakY = new Float32Array(gridN * gridN);

  for (let gy = 0; gy < gridN; gy++) {
    const y0 = Math.floor((gy / gridN) * safeH);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) / gridN) * safeH));
    for (let gx = 0; gx < gridN; gx++) {
      const x0 = Math.floor((gx / gridN) * safeW);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) / gridN) * safeW));

      let topL = -1;
      let sumL = 0;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let cnt = 0;
      let bestX = (x0 + x1) * 0.5;
      let bestY = (y0 + y1) * 0.5;

      for (let y = y0; y < y1; y += stride) {
        for (let x = x0; x < x1; x += stride) {
          const idx = (y * safeW + x) * channels;
          const r = pixels[idx] ?? 0;
          const g = pixels[idx + 1] ?? 0;
          const b = pixels[idx + 2] ?? 0;
          const l = rgbLuma(r, g, b);
          sumL += l;
          sumR += r;
          sumG += g;
          sumB += b;
          cnt++;
          if (l > topL) {
            topL = l;
            bestX = x;
            bestY = y;
          }
        }
      }
      const ci = gy * gridN + gx;
      const meanL = cnt > 0 ? sumL / cnt : 0;
      // Blend peak and cell mean so tiny 1px noise doesn't win over actual glowing windows/lanterns
      cellLuma[ci] = Math.max(0, topL * 0.45 + meanL * 0.55);
      cellR[ci] = cnt > 0 ? sumR / cnt : 0;
      cellG[ci] = cnt > 0 ? sumG / cnt : 0;
      cellB[ci] = cnt > 0 ? sumB / cnt : 0;
      cellPeakX[ci] = clamp(bestX / safeW, 0, 1);
      cellPeakY[ci] = clamp(bestY / safeH, 0, 1);
    }
  }

  const peakThreshold = Math.max(0.62, (lumaSum / denom) + 0.24);
  const candidates: BrightSpotCandidate[] = [];
  for (let gy = 0; gy < gridN; gy++) {
    for (let gx = 0; gx < gridN; gx++) {
      const ci = gy * gridN + gx;
      const val = cellLuma[ci];
      if (val < peakThreshold) continue;
      let isLocalMax = true;
      for (let dy = -1; dy <= 1 && isLocalMax; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = gx + dx;
          const ny = gy + dy;
          if (nx >= 0 && nx < gridN && ny >= 0 && ny < gridN) {
            if (cellLuma[ny * gridN + nx] > val + 1e-4) {
              isLocalMax = false;
              break;
            }
          }
        }
      }
      if (isLocalMax) {
        candidates.push({
          x: round3(cellPeakX[ci]),
          y: round3(cellPeakY[ci]),
          hex: rgbToHex(cellR[ci], cellG[ci], cellB[ci]),
          luma: round3(val),
        });
      }
    }
  }
  candidates.sort((a, b) => b.luma - a.luma);

  const brightSpots: BrightSpotCandidate[] = [];
  for (const cand of candidates) {
    if (brightSpots.every((b) => Math.hypot(b.x - cand.x, b.y - cand.y) > 0.14)) {
      brightSpots.push(cand);
    }
    if (brightSpots.length >= 4) break;
  }

  return {
    blackLevel: {
      rgb: blRgb,
      hex: rgbToHex(blRgb[0], blRgb[1], blRgb[2]),
      luma: round3(rgbLuma(blRgb[0], blRgb[1], blRgb[2])),
    },
    meanLuma: round3(lumaSum / denom),
    palette,
    brightSpots,
  };
}

/**
 * Computes a regular (cols x rows) depth probe grid over normalized [0..1] image space,
 * reporting mean/median/min/max depth per cell plus percentile statistics and cut suggestions.
 */
export function buildDepthProbeGrid(
  depth: Float32Array | Uint8Array,
  width: number,
  height: number,
  cols?: number,
  rows?: number,
): DepthProbeGrid {
  const safeW = Math.max(1, Math.floor(width));
  const safeH = Math.max(1, Math.floor(height));
  const isUint8 = depth instanceof Uint8Array;

  const gridCols = clamp(
    Math.round(cols ?? (safeH > safeW * 1.15 ? 8 : 10)),
    3,
    16,
  );
  const gridRows = clamp(
    Math.round(rows ?? (safeH > safeW * 1.15 ? 10 : 8)),
    3,
    16,
  );

  // Global percentiles via 256-bin histogram
  const hist = new Uint32Array(256);
  const total = safeW * safeH;
  for (let i = 0; i < total; i++) {
    const raw = depth[i] ?? 0;
    const norm = isUint8 ? raw / 255 : clamp(Number.isFinite(raw) ? raw : 0, 0, 1);
    hist[clamp(Math.round(norm * 255), 0, 255)]++;
  }
  const quantile = (q: number): number => {
    const target = Math.max(1, Math.floor(total * q));
    let acc = 0;
    for (let b = 0; b < 256; b++) {
      acc += hist[b];
      if (acc >= target) return round3(b / 255);
    }
    return 1;
  };

  const p10 = quantile(0.1);
  const p25 = quantile(0.25);
  const p50 = quantile(0.5);
  const p75 = quantile(0.75);
  const p90 = quantile(0.9);

  const midgroundCut = round3(clamp(p25 * 0.55 + p50 * 0.45, 0.18, 0.58));
  const foregroundCut = round3(clamp(p75 * 0.65 + p90 * 0.35, midgroundCut + 0.14, 0.88));
  const convergence = round3(clamp(midgroundCut * 0.3 + foregroundCut * 0.7, 0.3, 0.85));

  const cells: DepthProbeCell[] = [];
  const cellHist = new Uint32Array(256);

  for (let row = 0; row < gridRows; row++) {
    const y0 = Math.floor((row / gridRows) * safeH);
    const y1 = Math.max(y0 + 1, Math.floor(((row + 1) / gridRows) * safeH));
    for (let col = 0; col < gridCols; col++) {
      const x0 = Math.floor((col / gridCols) * safeW);
      const x1 = Math.max(x0 + 1, Math.floor(((col + 1) / gridCols) * safeW));

      cellHist.fill(0);
      let sum = 0;
      let count = 0;
      let minV = 1;
      let maxV = 0;

      for (let y = y0; y < y1; y++) {
        const rowOff = y * safeW;
        for (let x = x0; x < x1; x++) {
          const raw = depth[rowOff + x] ?? 0;
          const v = isUint8 ? raw / 255 : clamp(Number.isFinite(raw) ? raw : 0, 0, 1);
          sum += v;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
          cellHist[clamp(Math.round(v * 255), 0, 255)]++;
          count++;
        }
      }

      const half = Math.max(1, Math.ceil(count * 0.5));
      let acc = 0;
      let med = 0;
      for (let b = 0; b < 256; b++) {
        acc += cellHist[b];
        if (acc >= half) {
          med = b / 255;
          break;
        }
      }

      const meanDepth = round3(count > 0 ? sum / count : 0);
      const medianDepth = round3(med);
      const band: DepthProbeCell['band'] =
        medianDepth >= foregroundCut
          ? 'fg'
          : medianDepth >= midgroundCut
            ? 'mid'
            : 'bg';

      cells.push({
        col,
        row,
        x0: round3(col / gridCols),
        y0: round3(row / gridRows),
        x1: round3((col + 1) / gridCols),
        y1: round3((row + 1) / gridRows),
        cx: round3((col + 0.5) / gridCols),
        cy: round3((row + 0.5) / gridRows),
        meanDepth,
        medianDepth,
        minDepth: round3(minV),
        maxDepth: round3(maxV),
        band,
      });
    }
  }

  return {
    cols: gridCols,
    rows: gridRows,
    cells,
    stats: { p10, p25, p50, p75, p90 },
    suggestedCuts: { midgroundCut, foregroundCut, convergence },
  };
}

/**
 * Separable O(N) weighted box blur helper used for masked edge-aware depth-matte fusion.
 */
function maskedSeparableBoxMean(
  values: Float32Array,
  weights: Float32Array,
  width: number,
  height: number,
  radius: number,
): { mean: Float32Array; weightSum: Float32Array } {
  const n = width * height;
  const hVal = new Float32Array(n);
  const hW = new Float32Array(n);
  const outVal = new Float32Array(n);
  const outW = new Float32Array(n);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sV = 0;
    let sW = 0;
    for (let x = 0; x <= Math.min(width - 1, radius); x++) {
      const w = weights[row + x];
      sV += values[row + x] * w;
      sW += w;
    }
    for (let x = 0; x < width; x++) {
      hVal[row + x] = sV;
      hW[row + x] = sW;
      const addX = x + radius + 1;
      const remX = x - radius;
      if (addX < width) {
        const w = weights[row + addX];
        sV += values[row + addX] * w;
        sW += w;
      }
      if (remX >= 0) {
        const w = weights[row + remX];
        sV -= values[row + remX] * w;
        sW -= w;
      }
    }
  }

  for (let x = 0; x < width; x++) {
    let sV = 0;
    let sW = 0;
    for (let y = 0; y <= Math.min(height - 1, radius); y++) {
      sV += hVal[y * width + x];
      sW += hW[y * width + x];
    }
    for (let y = 0; y < height; y++) {
      const idx = y * width + x;
      outVal[idx] = sW > 1e-5 ? sV / sW : 0;
      outW[idx] = sW;
      const addY = y + radius + 1;
      const remY = y - radius;
      if (addY < height) {
        sV += hVal[addY * width + x];
        sW += hW[addY * width + x];
      }
      if (remY >= 0) {
        sV -= hVal[remY * width + x];
        sW -= hW[remY * width + x];
      }
    }
  }

  return { mean: outVal, weightSum: outW };
}

/**
 * Fuses a smooth neural depth map (e.g. Depth Anything V2) with a razor-sharp
 * fine-edge foreground subject alpha matte (e.g. RMBG-1.4 / MODNet) to eliminate
 * blurry silhouette halos around hair, shoulders, and clothing while preserving
 * full internal 3D depth relief on both subject and background.
 */
export function fuseDepthWithSubjectMatte(params: {
  depth: Float32Array;
  matte: Float32Array;
  width: number;
  height: number;
  edgeHaloWidthPx?: number;
}): Float32Array {
  const { depth, matte, width, height } = params;
  const total = width * height;
  if (depth.length < total || matte.length < total || total === 0) {
    return new Float32Array(depth);
  }

  const radius = clamp(
    Math.round(params.edgeHaloWidthPx ?? Math.max(4, Math.min(width, height) * 0.022)),
    2,
    32,
  );

  // Step 1: Identify raw FG/BG presence to locate the silhouette halo transition band
  const fgPresence = new Float32Array(total);
  const bgPresence = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const m = clamp(Number.isFinite(matte[i]) ? matte[i] : 0, 0, 1);
    fgPresence[i] = m > 0.15 ? 1 : 0;
    bgPresence[i] = m < 0.85 ? 1 : 0;
  }

  const ones = new Float32Array(total).fill(1);
  const nearFg = maskedSeparableBoxMean(fgPresence, ones, width, height, radius).mean;
  const nearBg = maskedSeparableBoxMean(bgPresence, ones, width, height, radius).mean;

  // Step 2: Build UNCONTAMINATED interior FG and exterior BG reference masks
  // (excluding the halo band around the silhouette so bloated depth halos cannot pollute localBg!)
  const fgCore = new Float32Array(total);
  const bgCore = new Float32Array(total);

  let fgGlobalSum = 0;
  let fgGlobalCount = 0;
  let bgGlobalSum = 0;
  let bgGlobalCount = 0;

  for (let i = 0; i < total; i++) {
    const m = clamp(Number.isFinite(matte[i]) ? matte[i] : 0, 0, 1);
    const d = clamp(Number.isFinite(depth[i]) ? depth[i] : 0, 0, 1);
    const cleanFg = smoothstep(0.85, 0.98, m) * (1 - smoothstep(0.02, 0.18, nearBg[i]));
    const cleanBg = (1 - smoothstep(0.02, 0.15, m)) * (1 - smoothstep(0.02, 0.18, nearFg[i]));
    fgCore[i] = cleanFg;
    bgCore[i] = cleanBg;
    if (cleanFg > 0.5) {
      fgGlobalSum += d;
      fgGlobalCount++;
    } else if (cleanBg > 0.5) {
      bgGlobalSum += d;
      bgGlobalCount++;
    }
  }

  // Fallback for very small subjects where interior erosion leaves too few core pixels
  if (fgGlobalCount < 4) {
    for (let i = 0; i < total; i++) {
      const m = clamp(Number.isFinite(matte[i]) ? matte[i] : 0, 0, 1);
      if (m > 0.85) {
        fgCore[i] = 1;
        fgGlobalSum += clamp(Number.isFinite(depth[i]) ? depth[i] : 0, 0, 1);
        fgGlobalCount++;
      }
    }
  }
  if (bgGlobalCount < 4) {
    for (let i = 0; i < total; i++) {
      const m = clamp(Number.isFinite(matte[i]) ? matte[i] : 0, 0, 1);
      if (m < 0.15) {
        bgCore[i] = 1;
        bgGlobalSum += clamp(Number.isFinite(depth[i]) ? depth[i] : 0, 0, 1);
        bgGlobalCount++;
      }
    }
  }

  // If the matte is completely empty or completely solid, return original depth untouched
  if (fgGlobalCount < 4 || bgGlobalCount < 4) {
    return new Float32Array(depth);
  }

  const fgFallback = fgGlobalSum / fgGlobalCount;
  const bgFallback = bgGlobalSum / bgGlobalCount;

  // Step 3: Propagate clean interior FG and exterior BG depths across the halo band (radius * 2)
  const searchRadius = clamp(radius * 2 + 2, 4, 48);
  const localFg = maskedSeparableBoxMean(depth, fgCore, width, height, searchRadius);
  const localBg = maskedSeparableBoxMean(depth, bgCore, width, height, searchRadius);

  const out = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const m = clamp(Number.isFinite(matte[i]) ? matte[i] : 0, 0, 1);
    const orig = clamp(Number.isFinite(depth[i]) ? depth[i] : 0, 0, 1);

    // Band strength is 1 right along the silhouette transition halo, 0 deep inside subject or far background
    const boundaryBand = clamp(Math.min(nearFg[i], nearBg[i]) * 5.0, 0, 1);
    if (boundaryBand <= 0.001) {
      out[i] = orig;
      continue;
    }

    const fgD = localFg.weightSum[i] > 0.25 ? localFg.mean[i] : fgFallback;
    const bgD = localBg.weightSum[i] > 0.25 ? localBg.mean[i] : bgFallback;

    // Crisp matte-snapped target depth along the boundary:
    // - Outside matte (m ~ 0): clean local BG depth (eliminates bright foreground depth halo leaking onto sky/wall)
    // - Inside matte (m ~ 1): preserve original relief if it is already consistent with FG, otherwise pull up from dark bleed
    // - On semi-transparent hair strands (0 < m < 1): smooth blend proportional to exact alpha
    const targetFg = m > 0.88 ? Math.max(orig, fgD - 0.04) : fgD;
    const snapped = bgD + (targetFg - bgD) * m;

    const blendStrength = m < 0.12 ? boundaryBand : boundaryBand * 0.92;
    out[i] = clamp(orig * (1 - blendStrength) + snapped * blendStrength, 0, 1);
  }

  return out;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface ProbeGridLayout {
  padLeft: number;
  padTop: number;
  padRight: number;
  padBottom: number;
  totalWidth: number;
  totalHeight: number;
}

export function getProbeGridLayout(width: number, height: number): ProbeGridLayout {
  const padLeft = 44;
  const padTop = 38;
  const padRight = 18;
  const padBottom = 74;
  return {
    padLeft,
    padTop,
    padRight,
    padBottom,
    totalWidth: width + padLeft + padRight,
    totalHeight: height + padTop + padBottom,
  };
}

/**
 * Generates a crisp diagnostic SVG overlay containing:
 * - Outer dark ruler frame with exact 0.0..1.0 X & Y coordinate axes
 * - Dashed cell grid lines + color-coded per-cell median depth pills (FG/MID/BG)
 * - Highlight / candidate light emitter target markers (L1, L2, ...)
 * - Bottom telemetry legend strip (Black-Level Floor + Dominant Palette + Depth Cut recommendations)
 */
export function buildProbeGridSvg(params: {
  width: number;
  height: number;
  probeGrid: DepthProbeGrid;
  colorStats: ImageColorStats;
  title?: string;
}): { svg: string; layout: ProbeGridLayout } {
  const { width, height, probeGrid, colorStats, title = 'Parallaxia Photo Analysis' } = params;
  const layout = getProbeGridLayout(width, height);
  const { padLeft, padTop, totalWidth, totalHeight } = layout;

  const lines: string[] = [];
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${totalHeight}" viewBox="0 0 ${totalWidth} ${totalHeight}">`,
  );

  // Dark studio frame around the photo (leaving exact photo rectangle transparent so composited photo shines through)
  lines.push(
    `<path fill="#0D1016" fill-rule="evenodd" d="M0 0 H${totalWidth} V${totalHeight} H0 Z M${padLeft} ${padTop} H${padLeft + width} V${padTop + height} H${padLeft} Z"/>`,
  );

  // Crisp photo border
  lines.push(
    `<rect x="${padLeft}" y="${padTop}" width="${width}" height="${height}" fill="none" stroke="#E59838" stroke-opacity="0.55" stroke-width="1.2"/>`,
  );

  // Top title & summary on ruler margin
  lines.push(
    `<text x="${padLeft}" y="14" fill="#DCE2EC" font-family="monospace" font-size="11" font-weight="600">${escapeXml(title)} · ${width}×${height} · ${probeGrid.cols}×${probeGrid.rows} Probe Grid (z: 0=far, 1=near)</text>`,
  );

  // Vertical grid lines + X axis ticks (0.0 .. 1.0)
  for (let c = 0; c <= probeGrid.cols; c++) {
    const frac = c / probeGrid.cols;
    const x = padLeft + frac * width;
    if (c > 0 && c < probeGrid.cols) {
      lines.push(
        `<line x1="${x.toFixed(1)}" y1="${padTop}" x2="${x.toFixed(1)}" y2="${padTop + height}" stroke="#FFFFFF" stroke-opacity="0.32" stroke-width="1" stroke-dasharray="3 3"/>`,
      );
    }
    const anchor = c === 0 ? 'start' : c === probeGrid.cols ? 'end' : 'middle';
    lines.push(
      `<text x="${x.toFixed(1)}" y="${padTop - 6}" text-anchor="${anchor}" fill="#9AA4B4" font-family="monospace" font-size="10">${frac.toFixed(2)}</text>`,
    );
  }

  // Horizontal grid lines + Y axis ticks (0.0 .. 1.0)
  for (let r = 0; r <= probeGrid.rows; r++) {
    const frac = r / probeGrid.rows;
    const y = padTop + frac * height;
    if (r > 0 && r < probeGrid.rows) {
      lines.push(
        `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${padLeft + width}" y2="${y.toFixed(1)}" stroke="#FFFFFF" stroke-opacity="0.32" stroke-width="1" stroke-dasharray="3 3"/>`,
      );
    }
    lines.push(
      `<text x="${padLeft - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="#9AA4B4" font-family="monospace" font-size="10">${frac.toFixed(2)}</text>`,
    );
  }

  // Per-cell numeric median depth readout badges
  const cellW = width / probeGrid.cols;
  const cellH = height / probeGrid.rows;
  const pillW = Math.min(40, Math.max(28, cellW * 0.66));
  const pillH = Math.min(18, Math.max(14, cellH * 0.34));
  const fontSize = pillW < 33 ? 9 : 10.5;

  for (const cell of probeGrid.cells) {
    const cx = padLeft + cell.cx * width;
    const cy = padTop + cell.cy * height;
    const stroke =
      cell.band === 'fg' ? '#F4B867' : cell.band === 'mid' ? '#5EEAD4' : '#93C5FD';
    const textFill =
      cell.band === 'fg' ? '#FCD394' : cell.band === 'mid' ? '#99F6E4' : '#BFDBFE';

    lines.push(
      `<rect x="${(cx - pillW * 0.5).toFixed(1)}" y="${(cy - pillH * 0.5).toFixed(1)}" width="${pillW.toFixed(1)}" height="${pillH.toFixed(1)}" rx="3" fill="#0B0D10" fill-opacity="0.76" stroke="${stroke}" stroke-opacity="0.75" stroke-width="0.9"/>`,
    );
    lines.push(
      `<text x="${cx.toFixed(1)}" y="${(cy + fontSize * 0.35).toFixed(1)}" text-anchor="middle" fill="${textFill}" font-family="monospace" font-size="${fontSize.toFixed(1)}" font-weight="700">${cell.medianDepth.toFixed(2)}</text>`,
    );
  }

  // Bright light-source candidate crosshairs (with tight bounding-box collision staggering & frame clamping)
  const placedSpotLabels: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];
  const labelHeight = 14;
  const minXBound = padLeft + 4;
  const maxXBound = padLeft + width - 4;
  const minYBound = padTop + 14;
  const maxYBound = padTop + height - 6;

  colorStats.brightSpots.forEach((spot, idx) => {
    const sx = padLeft + spot.x * width;
    const sy = padTop + spot.y * height;
    const label = `L${idx + 1}(${spot.x.toFixed(2)},${spot.y.toFixed(2)})`;
    lines.push(
      `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="8" fill="none" stroke="#FBBF24" stroke-width="1.6"/>`,
    );
    lines.push(
      `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="2" fill="#FEF08A"/>`,
    );

    const estWidth = label.length * 6.4 + 12;
    const preferLeft = spot.x > 0.68;
    const candidates: Array<{ x0: number; y: number }> = [
      { x0: preferLeft ? sx - 12 - estWidth : sx + 12, y: sy - 11 },
      { x0: preferLeft ? sx - 12 - estWidth : sx + 12, y: sy + 21 },
      { x0: preferLeft ? sx + 12 : sx - 12 - estWidth, y: sy - 11 },
      { x0: preferLeft ? sx + 12 : sx - 12 - estWidth, y: sy + 21 },
      { x0: preferLeft ? sx - 12 - estWidth : sx + 12, y: sy - 29 },
      { x0: preferLeft ? sx - 12 - estWidth : sx + 12, y: sy + 39 },
      { x0: sx - estWidth * 0.5, y: sy - 29 },
      { x0: sx - estWidth * 0.5, y: sy + 39 },
    ];

    const overlaps = (box: { x0: number; x1: number; y0: number; y1: number }) =>
      placedSpotLabels.some(
        (p) =>
          p.x0 - 4 < box.x1 &&
          box.x0 < p.x1 + 4 &&
          p.y0 - 4 < box.y1 &&
          box.y0 < p.y1 + 4,
      );

    let chosen = {
      x0: clamp(candidates[0].x0, minXBound, Math.max(minXBound, maxXBound - estWidth)),
      y: clamp(candidates[0].y, minYBound, maxYBound),
    };
    for (const cand of candidates) {
      const cx0 = clamp(cand.x0, minXBound, Math.max(minXBound, maxXBound - estWidth));
      const cy = clamp(cand.y, minYBound, maxYBound);
      const box = { x0: cx0, x1: cx0 + estWidth, y0: cy - labelHeight + 3, y1: cy + 3 };
      if (!overlaps(box)) {
        chosen = { x0: cx0, y: cy };
        break;
      }
    }

    placedSpotLabels.push({
      x0: chosen.x0,
      x1: chosen.x0 + estWidth,
      y0: chosen.y - labelHeight + 3,
      y1: chosen.y + 3,
    });
    lines.push(
      `<text x="${(chosen.x0 + 2).toFixed(1)}" y="${chosen.y.toFixed(1)}" text-anchor="start" fill="#FEF08A" stroke="#0B0D10" stroke-width="2.6" paint-order="stroke" font-family="monospace" font-size="9.5" font-weight="700">${label}</text>`,
    );
  });

  // Bottom telemetry strip: Black-Level Floor + Dominant Palette + Suggested Cuts
  const footerY = padTop + height + 14;
  lines.push(
    `<rect x="${padLeft}" y="${footerY}" width="14" height="14" rx="2" fill="${colorStats.blackLevel.hex}" stroke="#9AA4B4" stroke-width="1"/>`,
  );
  lines.push(
    `<text x="${padLeft + 20}" y="${footerY + 11}" fill="#DCE2EC" font-family="monospace" font-size="10.5">Black Floor ${colorStats.blackLevel.hex} (Y=${colorStats.blackLevel.luma.toFixed(2)}) · FG≥${probeGrid.suggestedCuts.foregroundCut.toFixed(2)} MID≥${probeGrid.suggestedCuts.midgroundCut.toFixed(2)} CONV=${probeGrid.suggestedCuts.convergence.toFixed(2)}</text>`,
  );

  // Palette swatches on row 2 of footer
  const swatchY = footerY + 24;
  let cursorX = padLeft;
  const maxSwatches = Math.min(5, colorStats.palette.length);
  const swatchStride = Math.max(82, Math.floor(width / Math.max(1, maxSwatches)));
  for (let i = 0; i < maxSwatches; i++) {
    const sw = colorStats.palette[i];
    if (cursorX + 76 > totalWidth - 8) break;
    lines.push(
      `<rect x="${cursorX}" y="${swatchY}" width="14" height="14" rx="2" fill="${sw.hex}" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="0.8"/>`,
    );
    lines.push(
      `<text x="${cursorX + 19}" y="${swatchY + 11}" fill="#B8C0CE" font-family="monospace" font-size="10">${sw.hex} ${Math.round(sw.ratio * 100)}%</text>`,
    );
    cursorX += Math.min(118, swatchStride);
  }

  lines.push('</svg>');
  return { svg: lines.join('\n'), layout };
}
