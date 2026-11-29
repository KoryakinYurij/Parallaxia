import type { CustomCanvasDrawFn } from './types';

export interface StreetWalkerPose {
  id: number;
  /** Normalized progress along the cobblestone street spline [0..1] (0 = upper far alley, 1 = lower near street) */
  progress: number;
  /** Normalized top-left image X of feet contact point [0..1] */
  x: number;
  /** Normalized top-left image Y of feet contact point [0..1] */
  y: number;
  /** Perspective-scaled silhouette height in normalized image height units */
  heightNorm: number;
  /** Walking direction (+1 = down-street toward viewer, -1 = up-street toward valley) */
  direction: 1 | -1;
  /** Periodic walking gait phase in radians */
  stridePhase: number;
  /** Gentle vertical stride bob in normalized height units */
  bobNorm: number;
  /** Atmospheric & entry/exit opacity [0..1] */
  alpha: number;
  /** Warm overhead lantern rim illumination [0..1] */
  rimWarmth: number;
  /** Silhouette style variant (0 = long coat, 1 = jacket + backpack, 2 = hooded coat) */
  variant: 0 | 1 | 2;
}

/**
 * Curving cobblestone street centerline calibrated directly from
 * scene_vertical_story_9x16_1795584426409.jpg & twilight_balcony_depth_fused.png.
 * Coordinates are normalized top-left [0..1] image space, ordered from far upper alley (s=0)
 * down to the lower cobblestone foreground street (s=1), strictly behind the balcony railing.
 */
const STREET_SPLINE_PTS: ReadonlyArray<readonly [number, number]> = [
  [0.626, 0.558],
  [0.638, 0.606],
  [0.666, 0.660],
  [0.695, 0.720],
  [0.724, 0.785],
  [0.752, 0.848],
  [0.776, 0.908],
  [0.794, 0.964],
];

interface WalkerSeedSpec {
  id: number;
  startS: number;
  speed: number;
  direction: 1 | -1;
  laneOffset: number;
  heightBias: number;
  strideFreq: number;
  phaseOffset: number;
  variant: 0 | 1 | 2;
}

const DEFAULT_WALKER_SEEDS: ReadonlyArray<WalkerSeedSpec> = [
  {
    id: 0,
    startS: 0.72,
    speed: 0.036,
    direction: 1,
    laneOffset: 0.015,
    heightBias: 1.04,
    strideFreq: 5.4,
    phaseOffset: 0.4,
    variant: 0,
  },
  {
    id: 1,
    startS: 0.56,
    speed: 0.038,
    direction: -1,
    laneOffset: -0.016,
    heightBias: 0.96,
    strideFreq: 5.8,
    phaseOffset: 2.1,
    variant: 1,
  },
  {
    id: 2,
    startS: 0.88,
    speed: 0.033,
    direction: -1,
    laneOffset: 0.008,
    heightBias: 1.06,
    strideFreq: 5.1,
    phaseOffset: 3.7,
    variant: 2,
  },
  {
    id: 3,
    startS: 0.34,
    speed: 0.034,
    direction: 1,
    laneOffset: 0.011,
    heightBias: 0.95,
    strideFreq: 5.6,
    phaseOffset: 1.3,
    variant: 0,
  },
  {
    id: 4,
    startS: 0.16,
    speed: 0.029,
    direction: 1,
    laneOffset: -0.009,
    heightBias: 0.92,
    strideFreq: 5.2,
    phaseOffset: 4.9,
    variant: 1,
  },
];

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function wrap01(v: number): number {
  const m = v % 1;
  return m < 0 ? m + 1 : m;
}

/**
 * Pure piecewise-linear + smooth cubic interpolation along the cobblestone street centerline.
 */
export function sampleStreetCenterline(s: number): { x: number; y: number } {
  const clamped = clamp(s, 0, 1);
  const segCount = STREET_SPLINE_PTS.length - 1;
  const scaled = clamped * segCount;
  const idx = Math.min(segCount - 1, Math.floor(scaled));
  const localT = scaled - idx;

  const p0 = STREET_SPLINE_PTS[Math.max(0, idx - 1)];
  const p1 = STREET_SPLINE_PTS[idx];
  const p2 = STREET_SPLINE_PTS[Math.min(segCount, idx + 1)];
  const p3 = STREET_SPLINE_PTS[Math.min(segCount, idx + 2)];

  // Catmull-Rom spline for graceful curving lane motion
  const t = localT;
  const t2 = t * t;
  const t3 = t2 * t;
  const catmull = (a: number, b: number, c: number, d: number) =>
    0.5 *
    (2 * b +
      (-a + c) * t +
      (2 * a - 5 * b + 4 * c - d) * t2 +
      (-a + 3 * b - 3 * c + d) * t3);

  return {
    x: catmull(p0[0], p1[0], p2[0], p3[0]),
    y: catmull(p0[1], p1[1], p2[1], p3[1]),
  };
}

/**
 * Pure deterministic walker trajectory evaluator (unit-tested in depthPipeline.test.ts).
 * Produces perspective-scaled positions, stride bobbing, and atmospheric fades along the street.
 */
export function evaluateTwilightStreetWalkers(
  simTimeSec: number,
  params: Record<string, unknown> = {},
): StreetWalkerPose[] {
  const safeTime = Number.isFinite(simTimeSec) ? Math.max(0, simTimeSec) : 0;
  const rawCount =
    typeof params.count === 'number' && Number.isFinite(params.count)
      ? Math.round(clamp(params.count, 1, DEFAULT_WALKER_SEEDS.length))
      : DEFAULT_WALKER_SEEDS.length;
  const paceScale =
    typeof params.pace === 'number' && Number.isFinite(params.pace)
      ? clamp(params.pace, 0.25, 2.5)
      : 1.0;
  const scaleMul =
    typeof params.scale === 'number' && Number.isFinite(params.scale)
      ? clamp(params.scale, 0.6, 1.5)
      : 1.0;

  const poses: StreetWalkerPose[] = [];
  for (let i = 0; i < rawCount; i++) {
    const seed = DEFAULT_WALKER_SEEDS[i];
    const progress = wrap01(seed.startS + seed.direction * seed.speed * paceScale * safeTime);
    const center = sampleStreetCenterline(progress);

    // Narrow lateral lane offset cleanly toward the upper street vanishing point
    const perspFactor = 0.34 + 0.66 * Math.pow(progress, 1.15);
    const x = clamp(center.x + seed.laneOffset * perspFactor, 0.54, 0.87);
    const y = clamp(center.y, 0.55, 0.975);

    // Perspective height: ~1.6% frame height at far upper alley -> ~5.6% at lower cobblestones
    const heightNorm = (0.0155 + 0.0415 * Math.pow(progress, 1.28)) * seed.heightBias * scaleMul;
    const stridePhase = safeTime * seed.strideFreq * paceScale + seed.phaseOffset;
    const bobNorm = Math.abs(Math.sin(stridePhase)) * heightNorm * 0.045;

    // Smooth atmospheric emergence from upper valley mist and gentle exit past bottom edge
    const fadeTop = smoothstep(0.02, 0.14, progress);
    const fadeBottom = 1 - smoothstep(0.90, 0.99, progress);
    const distanceMist = 0.54 + 0.44 * smoothstep(0.05, 0.72, progress);
    const alpha = clamp(fadeTop * fadeBottom * distanceMist, 0, 0.96);

    // Overhead lantern strings sit around s≈0.18, 0.45, 0.68, 0.86 — boost warm rim when passing beneath them
    const lanternBoost =
      0.55 +
      0.45 *
        Math.max(
          Math.exp(-Math.pow((progress - 0.22) / 0.12, 2)),
          Math.exp(-Math.pow((progress - 0.50) / 0.13, 2)),
          Math.exp(-Math.pow((progress - 0.74) / 0.14, 2)),
          Math.exp(-Math.pow((progress - 0.90) / 0.12, 2)),
        );

    poses.push({
      id: seed.id,
      progress,
      x,
      y,
      heightNorm,
      direction: seed.direction,
      stridePhase,
      bobNorm,
      alpha,
      rimWarmth: clamp(lanternBoost, 0.4, 1.0),
      variant: seed.variant,
    });
  }

  // Paint back-to-front (far upper walkers first, near lower walkers last)
  poses.sort((a, b) => a.y - b.y);
  return poses;
}

/**
 * Renders subtle, painterly twilight pedestrian silhouettes strolling along the lantern-lit
 * cobblestone street below the balcony. Depth occlusion against the balcony railing & girl
 * is enforced pixel-accurately by the WebGL2 fragment shader via uDepthMap.
 */
export const drawTwilightStreetWalkers: CustomCanvasDrawFn = (
  ctx,
  width,
  height,
  simTimeSec,
  params,
) => {
  ctx.clearRect(0, 0, width, height);

  const walkers = evaluateTwilightStreetWalkers(simTimeSec, params);
  for (const w of walkers) {
    if (w.alpha <= 0.02) continue;

    const footX = w.x * width;
    const footY = w.y * height;
    const h = w.heightNorm * height;
    const bob = w.bobNorm * height;
    const shoulderW = h * (w.variant === 2 ? 0.31 : 0.27);
    const headR = h * 0.125;
    const stride = Math.sin(w.stridePhase);
    const swing = Math.cos(w.stridePhase);

    ctx.save();
    ctx.globalAlpha = w.alpha;

    // 1. Soft elliptical ground contact shadow & subtle wet-stone reflection beneath boots
    const shadowGrad = ctx.createRadialGradient(
      footX,
      footY + h * 0.02,
      h * 0.02,
      footX,
      footY + h * 0.02,
      h * 0.34,
    );
    shadowGrad.addColorStop(0, 'rgba(6, 9, 18, 0.72)');
    shadowGrad.addColorStop(0.55, 'rgba(10, 14, 24, 0.32)');
    shadowGrad.addColorStop(1, 'rgba(10, 14, 24, 0)');
    ctx.fillStyle = shadowGrad;
    ctx.beginPath();
    ctx.ellipse(footX, footY + h * 0.025, h * 0.30, h * 0.10, 0.12, 0, Math.PI * 2);
    ctx.fill();

    // Subtle warm cobblestone lantern bounce right beside feet
    ctx.fillStyle = `rgba(255, 192, 108, ${(0.12 * w.rimWarmth).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(footX + h * 0.04, footY + h * 0.04, h * 0.18, h * 0.06, 0, 0, Math.PI * 2);
    ctx.fill();

    // Blend silhouette dark tone toward misty evening blue-slate with distance (aerial perspective)
    const mistMix = clamp(1 - w.progress, 0, 1);
    const rCoat = Math.round(17 + mistMix * 26);
    const gCoat = Math.round(21 + mistMix * 32);
    const bCoat = Math.round(33 + mistMix * 44);
    const coatFill = `rgb(${rCoat}, ${gCoat}, ${bCoat})`;

    // 2. Striding legs (high-angle perspective foreshortening)
    const hipY = footY - h * 0.36 - bob;
    const legSpread = stride * h * 0.11;
    const legLiftA = Math.max(0, stride) * h * 0.045;
    const legLiftB = Math.max(0, -stride) * h * 0.045;

    ctx.strokeStyle = coatFill;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1.2, h * 0.105);

    ctx.beginPath();
    ctx.moveTo(footX - shoulderW * 0.22, hipY);
    ctx.lineTo(footX - shoulderW * 0.20 + legSpread * 0.45, footY - legLiftA);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(footX + shoulderW * 0.22, hipY);
    ctx.lineTo(footX + shoulderW * 0.20 - legSpread * 0.45, footY - legLiftB);
    ctx.stroke();

    // 3. Autumn coat torso silhouette (slight natural sway with walking gait)
    const torsoSway = swing * h * 0.018;
    const shoulderY = footY - h * 0.74 - bob;
    const hemY = footY - h * 0.25 - bob;
    const hemHalfW = shoulderW * (w.variant === 0 ? 0.68 : 0.56);

    ctx.fillStyle = coatFill;
    ctx.beginPath();
    ctx.moveTo(footX - shoulderW * 0.52 + torsoSway, shoulderY + h * 0.04);
    ctx.quadraticCurveTo(
      footX + torsoSway,
      shoulderY - h * 0.04,
      footX + shoulderW * 0.52 + torsoSway,
      shoulderY + h * 0.04,
    );
    ctx.lineTo(footX + hemHalfW + torsoSway * 0.4, hemY);
    ctx.quadraticCurveTo(
      footX + torsoSway * 0.2,
      hemY + h * 0.05,
      footX - hemHalfW + torsoSway * 0.4,
      hemY,
    );
    ctx.closePath();
    ctx.fill();

    // Subtle arm swing / shoulder bag contour
    if (w.variant === 1) {
      ctx.fillStyle = `rgb(${rCoat + 6}, ${gCoat + 5}, ${bCoat + 4})`;
      ctx.beginPath();
      ctx.ellipse(
        footX - w.direction * shoulderW * 0.34 + torsoSway,
        shoulderY + h * 0.18,
        shoulderW * 0.28,
        h * 0.12,
        0.15,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }

    // 4. Head silhouette
    const headX = footX + torsoSway * 1.1;
    const headY = footY - h * 0.86 - bob;
    ctx.fillStyle = coatFill;
    ctx.beginPath();
    ctx.arc(headX, headY, headR, 0, Math.PI * 2);
    ctx.fill();

    // 5. Warm overhead lantern rim light on top of head & shoulders (physically ties silhouette to street lanterns!)
    const rimAlpha = clamp(0.28 + 0.34 * w.rimWarmth * (0.45 + 0.55 * w.progress), 0.16, 0.62);
    ctx.strokeStyle = `rgba(255, 202, 128, ${rimAlpha.toFixed(3)})`;
    ctx.lineWidth = Math.max(0.85, h * 0.055);
    ctx.beginPath();
    ctx.arc(headX, headY, headR * 0.92, Math.PI * 1.15, Math.PI * 1.88);
    ctx.stroke();

    ctx.strokeStyle = `rgba(255, 190, 112, ${(rimAlpha * 0.78).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.8, h * 0.05);
    ctx.beginPath();
    ctx.moveTo(footX - shoulderW * 0.46 + torsoSway, shoulderY + h * 0.03);
    ctx.quadraticCurveTo(
      footX + torsoSway,
      shoulderY - h * 0.045,
      footX + shoulderW * 0.46 + torsoSway,
      shoulderY + h * 0.03,
    );
    ctx.stroke();

    ctx.restore();
  }
};
