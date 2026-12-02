import type {
  AtmosphereMode,
  BaseSceneEffectLayer,
  CustomCanvasEffect,
  DepthParticlesEffect,
  EffectBlendMode,
  EffectEmitterSpec,
  EffectRectBounds,
  FlowMotionEffect,
  GodRaysEffect,
  ParticlePresetKind,
  PointLightEffect,
  PuppetSwayEffect,
  PuppetSwayMode,
  SceneEffectLayer,
  VolumetricFogEffect,
} from '../types';

export const MAX_SHADER_EFFECTS = 8;
export const MAX_PARTICLE_LAYERS = 4;
export const MAX_CUSTOM_CANVAS_LAYERS = 2;
export const MAX_SCENE_LIGHT_SOURCES = 4;
export const MAX_PUPPET_SWAY_UV_DISP = 0.045;

export type ShaderEffectLayer =
  | VolumetricFogEffect
  | GodRaysEffect
  | PointLightEffect
  | FlowMotionEffect
  | PuppetSwayEffect;

const VALID_BLEND_MODES: ReadonlySet<EffectBlendMode> = new Set([
  'normal',
  'screen',
  'add',
  'soft-light',
]);

const VALID_PARTICLE_PRESETS: ReadonlySet<ParticlePresetKind> = new Set([
  'dust',
  'rain',
  'snow',
  'embers',
  'petals',
]);

const VALID_PUPPET_SWAY_MODES: ReadonlySet<PuppetSwayMode> = new Set([
  'pendulum',
  'bend',
  'breathe',
]);

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Single authoritative time-scaling formula shared by live playback,
 * ?t=<sec> deterministic inspection, and deterministic WebCodecs MP4 export.
 */
export function computeSyncedSimTime(timeSec: number, speed: number): number {
  const safeTime = Number.isFinite(timeSec) ? Math.max(0, timeSec) : 0;
  const safeSpeed = Number.isFinite(speed) ? clamp(speed, 0.1, 3.0) : 1.0;
  return safeTime * safeSpeed;
}

export function parseHexToRgb01(
  hex: string | undefined,
  fallback: readonly [number, number, number] = [1, 1, 1],
): [number, number, number] {
  if (typeof hex !== 'string') return [fallback[0], fallback[1], fallback[2]];
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    return [r, g, b];
  }
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    const r = parseInt(clean[0] + clean[0], 16) / 255;
    const g = parseInt(clean[1] + clean[1], 16) / 255;
    const b = parseInt(clean[2] + clean[2], 16) / 255;
    return [r, g, b];
  }
  return [fallback[0], fallback[1], fallback[2]];
}

export function blendModeToCode(mode: EffectBlendMode | undefined): number {
  switch (mode) {
    case 'normal':
      return 0;
    case 'add':
      return 2;
    case 'soft-light':
      return 3;
    case 'screen':
    default:
      return 1;
  }
}

export function shaderEffectTypeToCode(type: ShaderEffectLayer['type']): number {
  switch (type) {
    case 'volumetric-fog':
      return 1;
    case 'god-rays':
      return 2;
    case 'point-light':
      return 3;
    case 'flow-motion':
      return 4;
    case 'puppet-sway':
      return 5;
  }
}

export function puppetSwayModeToCode(mode: PuppetSwayMode): number {
  switch (mode) {
    case 'bend':
      return 1;
    case 'breathe':
      return 2;
    case 'pendulum':
    default:
      return 0;
  }
}

export function particlePresetToCode(preset: ParticlePresetKind): number {
  switch (preset) {
    case 'dust':
      return 0;
    case 'rain':
      return 1;
    case 'snow':
      return 2;
    case 'embers':
      return 3;
    case 'petals':
      return 4;
  }
}

/**
 * Pure reference mirror of GLSL Z-corridor occlusion math.
 * Returns 1 inside [minDepth..maxDepth], smoothly occluded outside with feather.
 * Open ends at 0.0 / 1.0 stay fully open so sky (0.0) or ultra-near foreground (1.0) never get dark bands.
 */
export function computeDepthCorridorWeight(
  sceneDepth: number,
  minDepth: number,
  maxDepth: number,
  feather = 0.06,
): number {
  const f = Math.max(0.005, feather);
  const lo = minDepth <= 0.001 ? 1 : smoothstep(minDepth - f, minDepth + f, sceneDepth);
  const hi = maxDepth >= 0.999 ? 1 : 1 - smoothstep(maxDepth - f, maxDepth + f, sceneDepth);
  return clamp(lo * hi, 0, 1);
}

/**
 * Dual-Phase Flowmap loop math (Wallpaper Engine / Motionleap seamless UV flow):
 * Two half-period offset phases blended by a triangle wave hide the phase reset seamlessly.
 */
export function computeDualPhaseFlowWeights(
  timeSec: number,
  cycleSec: number,
): { phase0: number; phase1: number; blendWeight: number } {
  const period = Math.max(0.5, cycleSec);
  const raw0 = timeSec / period;
  const phase0 = raw0 - Math.floor(raw0);
  const raw1 = raw0 + 0.5;
  const phase1 = raw1 - Math.floor(raw1);
  // At phase0 = 0.0 -> blendWeight = 1.0 (100% phase1, hiding phase0 reset)
  // At phase0 = 0.5 -> blendWeight = 0.0 (100% phase0, hiding phase1 reset)
  const blendWeight = Math.abs(2 * phase0 - 1);
  return { phase0, phase1, blendWeight };
}

/**
 * Depth-to-Normal Sobel reconstruction (unit-testable CPU mirror of GLSL point-light relighting).
 */
export function computeSobelNormalFromDepth(
  dLeft: number,
  dRight: number,
  dDown: number,
  dUp: number,
  strength = 1.2,
): [number, number, number] {
  const nx = (dLeft - dRight) * strength;
  const ny = (dDown - dUp) * strength;
  const nz = 1.0;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

/**
 * Soft Depth Fade for 3D depth-particles against uDepthMap.
 * Particles in front of sceneDepth (diff > 0) are visible; behind (diff < -softFade) fade cleanly to 0.
 */
export function computeSoftParticleDepthFade(
  particleDepth: number,
  sceneDepth: number,
  softDepthFade = 0.08,
): number {
  const f = clamp(softDepthFade, 0.015, 0.35);
  const diff = particleDepth - sceneDepth;
  return smoothstep(-f, f * 0.5, diff);
}

export interface SceneLightSourceUniform {
  /** WebGL bottom-left UV X [0..1] */
  u: number;
  /** WebGL bottom-left UV Y [0..1] */
  v: number;
  radius: number;
  intensity: number;
  color: [number, number, number];
}

/**
 * Computes particle illumination boost when passing near scene point-light or god-rays emitters.
 */
export function computeParticleLightBoost(
  u: number,
  v: number,
  lights: ReadonlyArray<SceneLightSourceUniform>,
  boostStrength: number,
): { boost: number; tint: [number, number, number] } {
  let acc = 0;
  let tr = 0;
  let tg = 0;
  let tb = 0;
  for (let i = 0; i < lights.length; i++) {
    const l = lights[i];
    if (l.intensity <= 0.001 || l.radius <= 0.001) continue;
    const dist = Math.hypot(u - l.u, v - l.v);
    const prox = 1 - smoothstep(0, l.radius * 1.15, dist);
    const contrib = prox * prox * l.intensity;
    if (contrib > 0.001) {
      acc += contrib;
      tr += l.color[0] * contrib;
      tg += l.color[1] * contrib;
      tb += l.color[2] * contrib;
    }
  }
  const scaled = clamp(acc * boostStrength, 0, 2.2);
  if (acc <= 0.001) {
    return { boost: 0, tint: [1, 1, 1] };
  }
  return {
    boost: scaled,
    tint: [tr / acc, tg / acc, tb / acc],
  };
}

function parseTuple2(raw: unknown): [number, number] | null {
  if (
    !Array.isArray(raw) ||
    raw.length < 2 ||
    typeof raw[0] !== 'number' ||
    typeof raw[1] !== 'number' ||
    !Number.isFinite(raw[0]) ||
    !Number.isFinite(raw[1])
  ) {
    return null;
  }
  return [raw[0], raw[1]];
}

function parseEmitter(raw: unknown): EffectEmitterSpec | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const e = raw as Record<string, unknown>;
  if (typeof e.x !== 'number' || typeof e.y !== 'number') return undefined;
  const fallbackR = typeof e.radius === 'number' && Number.isFinite(e.radius) ? e.radius : 0.22;
  const rx = typeof e.rx === 'number' && Number.isFinite(e.rx) ? e.rx : fallbackR;
  const ry = typeof e.ry === 'number' && Number.isFinite(e.ry) ? e.ry : fallbackR;
  return {
    x: clamp(e.x, -0.2, 1.2),
    y: clamp(e.y, -0.2, 1.2),
    rx: clamp(rx, 0.02, 1.2),
    ry: clamp(ry, 0.02, 1.2),
    ...(typeof e.feather === 'number' && Number.isFinite(e.feather)
      ? { feather: clamp(e.feather, 0.02, 1.0) }
      : {}),
  };
}

function parseRectBounds(raw: unknown): EffectRectBounds | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.x !== 'number' ||
    typeof r.y !== 'number' ||
    typeof r.w !== 'number' ||
    typeof r.h !== 'number'
  ) {
    return undefined;
  }
  if (r.w <= 0.01 || r.h <= 0.01) return undefined;
  return {
    x: clamp(r.x, -0.2, 1.0),
    y: clamp(r.y, -0.2, 1.0),
    w: clamp(r.w, 0.02, 1.4),
    h: clamp(r.h, 0.02, 1.4),
    ...(typeof r.feather === 'number' && Number.isFinite(r.feather)
      ? { feather: clamp(r.feather, 0.005, 0.35) }
      : {}),
  };
}

export function parseSceneEffectLayer(
  raw: unknown,
  index = 0,
): { ok: true; effect: SceneEffectLayer } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: `effects[${index}] должен быть JSON-объектом.` };
  }
  const obj = raw as Record<string, unknown>;
  const type = obj.type;
  if (
    type !== 'volumetric-fog' &&
    type !== 'god-rays' &&
    type !== 'point-light' &&
    type !== 'flow-motion' &&
    type !== 'depth-particles' &&
    type !== 'custom-canvas' &&
    type !== 'puppet-sway'
  ) {
    return {
      ok: false,
      error: `effects[${index}]: неизвестный тип "${String(type)}". Ожидается volumetric-fog | god-rays | point-light | flow-motion | depth-particles | custom-canvas | puppet-sway.`,
    };
  }

  const rawDepth = parseTuple2(obj.depthRange);
  if (!rawDepth) {
    return {
      ok: false,
      error: `effects[${index}]: обязательное поле depthRange должно быть [min, max] в диапазоне 0..1.`,
    };
  }
  const d0 = clamp(rawDepth[0], 0, 1);
  const d1 = clamp(rawDepth[1], 0, 1);
  const depthRange: [number, number] = d0 <= d1 ? [d0, d1] : [d1, d0];

  let polygon: Array<[number, number]> | undefined;
  if (obj.polygon !== undefined) {
    if (!Array.isArray(obj.polygon) || obj.polygon.length < 3) {
      return {
        ok: false,
        error: `effects[${index}]: polygon должен содержать минимум 3 точки [x, y].`,
      };
    }
    polygon = [];
    for (const pt of obj.polygon) {
      const p = parseTuple2(pt);
      if (!p) {
        return {
          ok: false,
          error: `effects[${index}]: некорректная вершина в polygon.`,
        };
      }
      polygon.push([clamp(p[0], -0.25, 1.25), clamp(p[1], -0.25, 1.25)]);
    }
  }

  const emitter = parseEmitter(obj.emitter);
  const rect = parseRectBounds(obj.rect);

  const base: BaseSceneEffectLayer = {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `${type}-${index + 1}`,
    label: typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : `Слой ${index + 1}`,
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
    depthRange,
    depthFeather:
      typeof obj.depthFeather === 'number' && Number.isFinite(obj.depthFeather)
        ? clamp(obj.depthFeather, 0.008, 0.35)
        : 0.06,
    ...(polygon ? { polygon } : {}),
    ...(typeof obj.polygonFeather === 'number' && Number.isFinite(obj.polygonFeather)
      ? { polygonFeather: clamp(obj.polygonFeather, 0.005, 0.25) }
      : {}),
    ...(emitter ? { emitter } : {}),
    ...(rect ? { rect } : {}),
    ...(typeof obj.maskUrl === 'string' && obj.maskUrl.trim()
      ? { maskUrl: obj.maskUrl.trim() }
      : {}),
    ...(typeof obj.color === 'string' && obj.color.trim() ? { color: obj.color.trim() } : {}),
    opacity:
      typeof obj.opacity === 'number' && Number.isFinite(obj.opacity)
        ? clamp(obj.opacity, 0, 1)
        : 0.5,
    blendMode: VALID_BLEND_MODES.has(obj.blendMode as EffectBlendMode)
      ? (obj.blendMode as EffectBlendMode)
      : 'screen',
    speed:
      typeof obj.speed === 'number' && Number.isFinite(obj.speed)
        ? clamp(obj.speed, 0.05, 4.0)
        : 1.0,
  };

  if (type === 'volumetric-fog') {
    const wind = parseTuple2(obj.wind) ?? [0.04, -0.005];
    const effect: VolumetricFogEffect = {
      ...base,
      type: 'volumetric-fog',
      color: base.color ?? '#8fa8cc',
      density:
        typeof obj.density === 'number' && Number.isFinite(obj.density)
          ? clamp(obj.density, 0.05, 1.5)
          : 0.72,
      scale:
        typeof obj.scale === 'number' && Number.isFinite(obj.scale)
          ? clamp(obj.scale, 1.0, 12.0)
          : 3.4,
      wind: [clamp(wind[0], -0.4, 0.4), clamp(wind[1], -0.4, 0.4)],
      lightWrap:
        typeof obj.lightWrap === 'number' && Number.isFinite(obj.lightWrap)
          ? clamp(obj.lightWrap, 0, 1.0)
          : 0.35,
      ...(typeof obj.blackLevel === 'string' && obj.blackLevel.trim()
        ? { blackLevel: obj.blackLevel.trim() }
        : {}),
      grain:
        typeof obj.grain === 'number' && Number.isFinite(obj.grain)
          ? clamp(obj.grain, 0, 0.15)
          : 0.025,
      turbulence:
        typeof obj.turbulence === 'number' && Number.isFinite(obj.turbulence)
          ? clamp(obj.turbulence, 0, 1.0)
          : 0.45,
    };
    return { ok: true, effect };
  }

  if (type === 'god-rays') {
    const origin = parseTuple2(obj.origin);
    if (!origin) {
      return {
        ok: false,
        error: `effects[${index}] (god-rays): требуется origin: [x, y] источника света.`,
      };
    }
    const effect: GodRaysEffect = {
      ...base,
      type: 'god-rays',
      color: base.color ?? '#ffd69e',
      blendMode: VALID_BLEND_MODES.has(obj.blendMode as EffectBlendMode)
        ? (obj.blendMode as EffectBlendMode)
        : 'add',
      origin: [clamp(origin[0], -0.35, 1.35), clamp(origin[1], -0.35, 1.35)],
      decay:
        typeof obj.decay === 'number' && Number.isFinite(obj.decay)
          ? clamp(obj.decay, 0.8, 0.99)
          : 0.94,
      spread:
        typeof obj.spread === 'number' && Number.isFinite(obj.spread)
          ? clamp(obj.spread, 0.15, 1.5)
          : 0.72,
      rayCount:
        typeof obj.rayCount === 'number' && Number.isFinite(obj.rayCount)
          ? clamp(obj.rayCount, 2, 16)
          : 6.5,
      weight:
        typeof obj.weight === 'number' && Number.isFinite(obj.weight)
          ? clamp(obj.weight, 0.1, 2.0)
          : 0.95,
      shimmer:
        typeof obj.shimmer === 'number' && Number.isFinite(obj.shimmer)
          ? clamp(obj.shimmer, 0, 1.0)
          : 0.25,
    };
    return { ok: true, effect };
  }

  if (type === 'point-light') {
    const origin = parseTuple2(obj.origin);
    if (!origin) {
      return {
        ok: false,
        error: `effects[${index}] (point-light): требуется origin: [x, y] источника света.`,
      };
    }
    const defaultZ = (depthRange[0] + depthRange[1]) * 0.5;
    const effect: PointLightEffect = {
      ...base,
      type: 'point-light',
      color: base.color ?? '#ffba66',
      blendMode: VALID_BLEND_MODES.has(obj.blendMode as EffectBlendMode)
        ? (obj.blendMode as EffectBlendMode)
        : 'add',
      origin: [clamp(origin[0], -0.2, 1.2), clamp(origin[1], -0.2, 1.2)],
      radius:
        typeof obj.radius === 'number' && Number.isFinite(obj.radius)
          ? clamp(obj.radius, 0.05, 0.95)
          : 0.34,
      intensity:
        typeof obj.intensity === 'number' && Number.isFinite(obj.intensity)
          ? clamp(obj.intensity, 0.05, 2.5)
          : 0.85,
      lightZ:
        typeof obj.lightZ === 'number' && Number.isFinite(obj.lightZ)
          ? clamp(obj.lightZ, 0, 1)
          : defaultZ,
      flicker:
        typeof obj.flicker === 'number' && Number.isFinite(obj.flicker)
          ? clamp(obj.flicker, 0, 1.0)
          : 0.18,
      flickerSpeed:
        typeof obj.flickerSpeed === 'number' && Number.isFinite(obj.flickerSpeed)
          ? clamp(obj.flickerSpeed, 0.3, 8.0)
          : 2.4,
      normalStrength:
        typeof obj.normalStrength === 'number' && Number.isFinite(obj.normalStrength)
          ? clamp(obj.normalStrength, 0, 2.5)
          : 1.25,
      coreGlow:
        typeof obj.coreGlow === 'number' && Number.isFinite(obj.coreGlow)
          ? clamp(obj.coreGlow, 0, 1.5)
          : 0.55,
      shadowStrength:
        typeof obj.shadowStrength === 'number' && Number.isFinite(obj.shadowStrength)
          ? clamp(obj.shadowStrength, 0, 1.0)
          : 0.48,
      shadowSoftness:
        typeof obj.shadowSoftness === 'number' && Number.isFinite(obj.shadowSoftness)
          ? clamp(obj.shadowSoftness, 0.015, 0.25)
          : 0.06,
      specularStrength:
        typeof obj.specularStrength === 'number' && Number.isFinite(obj.specularStrength)
          ? clamp(obj.specularStrength, 0, 1.5)
          : 0.28,
    };
    return { ok: true, effect };
  }

  if (type === 'flow-motion') {
    const dir = parseTuple2(obj.direction) ?? [1, 0];
    const mag = Math.hypot(dir[0], dir[1]) || 1;
    const effect: FlowMotionEffect = {
      ...base,
      type: 'flow-motion',
      direction: [dir[0] / mag, dir[1] / mag],
      strength:
        typeof obj.strength === 'number' && Number.isFinite(obj.strength)
          ? clamp(obj.strength, 0.001, 0.045)
          : 0.012,
      cycleSec:
        typeof obj.cycleSec === 'number' && Number.isFinite(obj.cycleSec)
          ? clamp(obj.cycleSec, 1.5, 14.0)
          : 5.0,
      noiseScale:
        typeof obj.noiseScale === 'number' && Number.isFinite(obj.noiseScale)
          ? clamp(obj.noiseScale, 1.0, 12.0)
          : 3.2,
      turbulence:
        typeof obj.turbulence === 'number' && Number.isFinite(obj.turbulence)
          ? clamp(obj.turbulence, 0, 1.0)
          : 0.35,
    };
    return { ok: true, effect };
  }

  if (type === 'custom-canvas') {
    if (typeof obj.scriptId !== 'string' || !obj.scriptId.trim()) {
      return {
        ok: false,
        error: `effects[${index}] (custom-canvas): требуется непустой scriptId скрипта Canvas2D.`,
      };
    }
    if (
      obj.params !== undefined &&
      (typeof obj.params !== 'object' || obj.params === null || Array.isArray(obj.params))
    ) {
      return {
        ok: false,
        error: `effects[${index}] (custom-canvas): поле params должно быть JSON-объектом.`,
      };
    }
    const effect: CustomCanvasEffect = {
      ...base,
      type: 'custom-canvas',
      scriptId: obj.scriptId.trim(),
      opacity:
        typeof obj.opacity === 'number' && Number.isFinite(obj.opacity)
          ? clamp(obj.opacity, 0, 1)
          : 0.9,
      blendMode: VALID_BLEND_MODES.has(obj.blendMode as EffectBlendMode)
        ? (obj.blendMode as EffectBlendMode)
        : 'normal',
      resolution:
        typeof obj.resolution === 'number' && Number.isFinite(obj.resolution)
          ? clamp(Math.round(obj.resolution), 128, 768)
          : 640,
      ...(obj.params ? { params: { ...(obj.params as Record<string, unknown>) } } : {}),
    };
    return { ok: true, effect };
  }

  if (type === 'puppet-sway') {
    const pivot = parseTuple2(obj.pivot);
    if (!pivot) {
      return {
        ok: false,
        error: `effects[${index}] (puppet-sway): требуется pivot: [x, y] точки крепления.`,
      };
    }
    const rawMode = obj.mode ?? 'pendulum';
    if (!VALID_PUPPET_SWAY_MODES.has(rawMode as PuppetSwayMode)) {
      return {
        ok: false,
        error: `effects[${index}] (puppet-sway): неизвестный mode "${String(rawMode)}". Ожидается pendulum | bend | breathe.`,
      };
    }
    const effect: PuppetSwayEffect = {
      ...base,
      type: 'puppet-sway',
      pivot: [clamp(pivot[0], 0, 1), clamp(pivot[1], 0, 1)],
      mode: rawMode as PuppetSwayMode,
      opacity:
        typeof obj.opacity === 'number' && Number.isFinite(obj.opacity)
          ? clamp(obj.opacity, 0, 1)
          : 1.0,
      blendMode: VALID_BLEND_MODES.has(obj.blendMode as EffectBlendMode)
        ? (obj.blendMode as EffectBlendMode)
        : 'normal',
      amplitudeDeg:
        typeof obj.amplitudeDeg === 'number' && Number.isFinite(obj.amplitudeDeg)
          ? clamp(obj.amplitudeDeg, 0, 18)
          : 2.2,
      swayPx:
        typeof obj.swayPx === 'number' && Number.isFinite(obj.swayPx)
          ? clamp(obj.swayPx, 0, 48)
          : 0,
      frequency:
        typeof obj.frequency === 'number' && Number.isFinite(obj.frequency)
          ? clamp(obj.frequency, 0.05, 4.0)
          : 0.28,
      phase:
        typeof obj.phase === 'number' && Number.isFinite(obj.phase)
          ? clamp(obj.phase, -Math.PI * 2, Math.PI * 2)
          : 0,
    };
    return { ok: true, effect };
  }

  // depth-particles
  const preset: ParticlePresetKind = VALID_PARTICLE_PRESETS.has(obj.preset as ParticlePresetKind)
    ? (obj.preset as ParticlePresetKind)
    : 'dust';
  const defaultVel: [number, number] =
    preset === 'rain'
      ? [-0.06, 0.82]
      : preset === 'snow'
        ? [0.025, 0.14]
        : preset === 'embers'
          ? [0.02, -0.095]
          : preset === 'petals'
            ? [0.055, 0.11]
            : [0.015, -0.02];
  const rawVel = parseTuple2(obj.velocity) ?? defaultVel;

  const effect: DepthParticlesEffect = {
    ...base,
    type: 'depth-particles',
    preset,
    color:
      base.color ??
      (preset === 'embers'
        ? '#ffbe63'
        : preset === 'snow'
          ? '#e8f3ff'
          : preset === 'rain'
            ? '#bcd8f4'
            : preset === 'petals'
              ? '#f7b7c4'
              : '#ffebbf'),
    ...(typeof obj.secondaryColor === 'string' && obj.secondaryColor.trim()
      ? { secondaryColor: obj.secondaryColor.trim() }
      : {}),
    count:
      typeof obj.count === 'number' && Number.isFinite(obj.count)
        ? clamp(Math.round(obj.count), 6, 120)
        : 36,
    size:
      typeof obj.size === 'number' && Number.isFinite(obj.size)
        ? clamp(obj.size, 0.3, 3.0)
        : 1.0,
    velocity: [clamp(rawVel[0], -1.5, 1.5), clamp(rawVel[1], -1.5, 1.5)],
    turbulence:
      typeof obj.turbulence === 'number' && Number.isFinite(obj.turbulence)
        ? clamp(obj.turbulence, 0, 1.0)
        : 0.45,
    softDepthFade:
      typeof obj.softDepthFade === 'number' && Number.isFinite(obj.softDepthFade)
        ? clamp(obj.softDepthFade, 0.02, 0.28)
        : 0.08,
    lightBoost:
      typeof obj.lightBoost === 'number' && Number.isFinite(obj.lightBoost)
        ? clamp(obj.lightBoost, 0, 2.5)
        : 1.15,
  };
  return { ok: true, effect };
}

export function parseSceneEffects(
  raw: unknown,
): { ok: true; effects: SceneEffectLayer[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, effects: [] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'Поле "effects" должно быть массивом слоёв эффектов.' };
  }
  const effects: SceneEffectLayer[] = [];
  for (let i = 0; i < raw.length; i++) {
    const res = parseSceneEffectLayer(raw[i], i);
    if (!res.ok) return res;
    effects.push(res.effect);
  }
  return { ok: true, effects };
}

/**
 * Signed distance to a normalized 2D polygon (negative inside, positive outside).
 */
function signedDistancePolygon2D(
  x: number,
  y: number,
  points: ReadonlyArray<readonly [number, number]>,
): number {
  let inside = false;
  let minDistSq = Infinity;
  const n = points.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = points[i][0];
    const yi = points[i][1];
    const xj = points[j][0];
    const yj = points[j][1];

    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;

    const dx = xj - xi;
    const dy = yj - yi;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 1e-9 ? clamp(((x - xi) * dx + (y - yi) * dy) / lenSq, 0, 1) : 0;
    const px = xi + t * dx;
    const py = yi + t * dy;
    const dSq = (x - px) * (x - px) + (y - py) * (y - py);
    if (dSq < minDistSq) minDistSq = dSq;
  }
  const dist = Math.sqrt(minDistSq);
  return inside ? -dist : dist;
}

export function hasSpatialConfinement(effect: BaseSceneEffectLayer): boolean {
  return Boolean(
    (effect.polygon && effect.polygon.length >= 3) ||
      effect.emitter ||
      effect.rect ||
      effect.maskUrl,
  );
}

/**
 * Pure CPU spatial mask rasterizer (top-left [0..1] image space -> single-channel 0..255 buffer).
 * Supports combinations of polygon, rect, and emitter with smooth edge feathering.
 */
export function rasterizeEffectSpatialMask(
  effect: BaseSceneEffectLayer,
  width: number,
  height: number,
): Uint8Array {
  const safeW = Math.max(2, Math.round(width));
  const safeH = Math.max(2, Math.round(height));
  const out = new Uint8Array(safeW * safeH);

  const hasPoly = Boolean(effect.polygon && effect.polygon.length >= 3);
  const hasEmitter = Boolean(effect.emitter);
  const hasRect = Boolean(effect.rect);

  if (!hasPoly && !hasEmitter && !hasRect) {
    out.fill(255);
    return out;
  }

  const polyFeather = Math.max(0.006, effect.polygonFeather ?? 0.03);
  const em = effect.emitter;
  const emFeather = em ? clamp(em.feather ?? 0.55, 0.05, 1.0) : 0.55;
  const rc = effect.rect;
  const rcFeather = rc ? clamp(rc.feather ?? 0.03, 0.005, 0.35) : 0.03;

  for (let y = 0; y < safeH; y++) {
    const ny = (y + 0.5) / safeH;
    const row = y * safeW;
    for (let x = 0; x < safeW; x++) {
      const nx = (x + 0.5) / safeW;
      let m = 1.0;

      if (hasPoly && effect.polygon) {
        const sd = signedDistancePolygon2D(nx, ny, effect.polygon);
        m *= 1 - smoothstep(-polyFeather, polyFeather, sd);
      }

      if (hasEmitter && em && m > 0.002) {
        const dx = (nx - em.x) / Math.max(0.01, em.rx);
        const dy = (ny - em.y) / Math.max(0.01, em.ry);
        const r = Math.hypot(dx, dy);
        const inner = Math.max(0, 1 - emFeather);
        m *= 1 - smoothstep(inner, 1.0, r);
      }

      if (hasRect && rc && m > 0.002) {
        const dLeft = nx - rc.x;
        const dRight = rc.x + rc.w - nx;
        const dTop = ny - rc.y;
        const dBottom = rc.y + rc.h - ny;
        const minEdge = Math.min(dLeft, dRight, dTop, dBottom);
        m *= smoothstep(-rcFeather, rcFeather, minEdge);
      }

      out[row + x] = clamp(Math.round(m * 255), 0, 255);
    }
  }

  return out;
}

/**
 * Combines a procedural spatial mask (polygon/emitter/rect) with an external SlimSAM/matte PNG mask.
 * CRITICAL (Fail-Closed): When an effect explicitly specifies `maskUrl` (`hasExternalMaskUrl = true`)
 * but the external PNG fails to load (`external === null`), returns an all-zero mask instead of falling
 * back to the unconstrained all-white `procedural` buffer (prevents puppet-sway / flow-motion from
 * distorting the entire frame on 404 or transient load errors).
 */
export function combineProceduralAndExternalMask(
  procedural: Uint8Array,
  external: Uint8Array | null,
  hasExternalMaskUrl: boolean,
): Uint8Array {
  if (!hasExternalMaskUrl) return procedural;
  if (!external || external.length !== procedural.length) {
    return new Uint8Array(procedural.length);
  }
  const combined = new Uint8Array(procedural.length);
  for (let i = 0; i < procedural.length; i++) {
    combined[i] = Math.round((procedural[i] * external[i]) / 255);
  }
  return combined;
}

export interface PackedShaderEffectsUniforms {
  count: number;
  shaderLayers: ShaderEffectLayer[];
  meta: Array<[number, number, number, number]>;
  depth: Array<[number, number, number, number]>;
  color: Array<[number, number, number, number]>;
  param1: Array<[number, number, number, number]>;
  param2: Array<[number, number, number, number]>;
  param3: Array<[number, number, number, number]>;
  lightSources: SceneLightSourceUniform[];
}

export function extractSceneLightSources(
  effects: ReadonlyArray<SceneEffectLayer>,
): SceneLightSourceUniform[] {
  const lights: SceneLightSourceUniform[] = [];
  for (const fx of effects) {
    if (fx.enabled === false) continue;
    if (fx.type === 'point-light') {
      lights.push({
        u: fx.origin[0],
        v: 1 - fx.origin[1],
        radius: fx.radius ?? 0.34,
        intensity: (fx.intensity ?? 0.85) * (fx.opacity ?? 0.7),
        color: parseHexToRgb01(fx.color, [1.0, 0.75, 0.42]),
      });
    } else if (fx.type === 'god-rays') {
      lights.push({
        u: fx.origin[0],
        v: 1 - fx.origin[1],
        radius: clamp((fx.spread ?? 0.72) * 0.7, 0.2, 0.9),
        intensity: (fx.opacity ?? 0.35) * (fx.weight ?? 0.9),
        color: parseHexToRgb01(fx.color, [1.0, 0.85, 0.65]),
      });
    }
    if (lights.length >= MAX_SCENE_LIGHT_SOURCES) break;
  }
  return lights;
}

/**
 * Packs up to MAX_SHADER_EFFECTS (8) enabled shader effects into flat vec4 uniform arrays
 * ready for direct Three.js ShaderMaterial upload.
 */
export function packShaderEffectUniforms(
  effects: ReadonlyArray<SceneEffectLayer>,
): PackedShaderEffectsUniforms {
  const shaderLayers: ShaderEffectLayer[] = [];
  for (const fx of effects) {
    if (fx.enabled === false) continue;
    if (fx.type === 'depth-particles' || fx.type === 'custom-canvas') continue;
    shaderLayers.push(fx);
    if (shaderLayers.length >= MAX_SHADER_EFFECTS) break;
  }

  const meta: Array<[number, number, number, number]> = [];
  const depth: Array<[number, number, number, number]> = [];
  const color: Array<[number, number, number, number]> = [];
  const param1: Array<[number, number, number, number]> = [];
  const param2: Array<[number, number, number, number]> = [];
  const param3: Array<[number, number, number, number]> = [];

  for (let i = 0; i < MAX_SHADER_EFFECTS; i++) {
    const fx = shaderLayers[i];
    if (!fx) {
      meta.push([0, 0, 0, 1]);
      depth.push([0, 1, 0.06, 0]);
      color.push([1, 1, 1, 0]);
      param1.push([0, 0, 0, 0]);
      param2.push([0, 0, 0, 0]);
      param3.push([0, 0, 0, 0]);
      continue;
    }

    const typeCode = shaderEffectTypeToCode(fx.type);
    const opacity = clamp(fx.opacity ?? 0.5, 0, 1);
    const blendCode = blendModeToCode(fx.blendMode);
    const speed = clamp(fx.speed ?? 1.0, 0.05, 4.0);
    meta.push([typeCode, opacity, blendCode, speed]);

    const hasMask = hasSpatialConfinement(fx) ? 1 : 0;
    depth.push([
      clamp(fx.depthRange[0], 0, 1),
      clamp(fx.depthRange[1], 0, 1),
      clamp(fx.depthFeather ?? 0.06, 0.008, 0.35),
      hasMask,
    ]);

    const rgb = parseHexToRgb01(fx.color, [0.9, 0.92, 0.98]);

    if (fx.type === 'volumetric-fog') {
      const bl = parseHexToRgb01(fx.blackLevel, [0.02, 0.025, 0.04]);
      const wind = fx.wind ?? [0.04, -0.005];
      color.push([rgb[0], rgb[1], rgb[2], clamp(fx.density ?? 0.72, 0.05, 1.5)]);
      param1.push([
        clamp(fx.scale ?? 3.4, 1.0, 12.0),
        wind[0],
        -wind[1], // flip Y from top-left image space to WebGL UV space
        clamp(fx.lightWrap ?? 0.35, 0, 1.0),
      ]);
      param2.push([bl[0], bl[1], bl[2], clamp(fx.grain ?? 0.025, 0, 0.15)]);
      param3.push([0, 0, 0, 0]);
    } else if (fx.type === 'god-rays') {
      color.push([rgb[0], rgb[1], rgb[2], clamp(fx.decay ?? 0.94, 0.8, 0.99)]);
      param1.push([
        fx.origin[0],
        1 - fx.origin[1], // convert top-left Y to WebGL bottom-left UV
        clamp(fx.spread ?? 0.72, 0.15, 1.5),
        clamp(fx.shimmer ?? 0.25, 0, 1.0),
      ]);
      param2.push([
        clamp(fx.rayCount ?? 6.5, 2, 16),
        clamp(fx.weight ?? 0.95, 0.1, 2.0),
        0,
        0,
      ]);
      param3.push([0, 0, 0, 0]);
    } else if (fx.type === 'point-light') {
      const lightZ = fx.lightZ ?? (fx.depthRange[0] + fx.depthRange[1]) * 0.5;
      color.push([rgb[0], rgb[1], rgb[2], clamp(fx.intensity ?? 0.85, 0.05, 2.5)]);
      param1.push([
        fx.origin[0],
        1 - fx.origin[1],
        clamp(fx.radius ?? 0.34, 0.05, 0.95),
        clamp(lightZ, 0, 1),
      ]);
      param2.push([
        clamp(fx.flicker ?? 0.18, 0, 1.0),
        clamp(fx.flickerSpeed ?? 2.4, 0.3, 8.0),
        clamp(fx.normalStrength ?? 1.25, 0, 2.5),
        clamp(fx.coreGlow ?? 0.55, 0, 1.5),
      ]);
      param3.push([
        clamp(fx.shadowStrength ?? 0.48, 0, 1.0),
        clamp(fx.shadowSoftness ?? 0.06, 0.015, 0.25),
        clamp(fx.specularStrength ?? 0.28, 0, 1.5),
        0,
      ]);
    } else if (fx.type === 'flow-motion') {
      const dir = fx.direction ?? [1, 0];
      color.push([rgb[0], rgb[1], rgb[2], clamp(fx.strength ?? 0.012, 0.001, 0.045)]);
      param1.push([
        dir[0],
        -dir[1], // flip Y to WebGL UV
        clamp(fx.cycleSec ?? 5.0, 1.5, 14.0),
        clamp(fx.noiseScale ?? 3.2, 1.0, 12.0),
      ]);
      param2.push([clamp(fx.turbulence ?? 0.35, 0, 1.0), 0, 0, 0]);
      param3.push([0, 0, 0, 0]);
    } else {
      // puppet-sway
      const ampRad = (clamp(fx.amplitudeDeg ?? 2.2, 0, 18) * Math.PI) / 180;
      const swayNorm = clamp(fx.swayPx ?? 0, 0, 48) / 1080;
      color.push([
        puppetSwayModeToCode(fx.mode),
        ampRad,
        swayNorm,
        clamp(fx.frequency ?? 0.28, 0.05, 4.0),
      ]);
      param1.push([
        clamp(fx.pivot[0], 0, 1),
        1 - clamp(fx.pivot[1], 0, 1), // convert top-left Y to WebGL bottom-left UV
        clamp(fx.phase ?? 0, -Math.PI * 2, Math.PI * 2),
        0,
      ]);
      param2.push([0, 0, 0, 0]);
      param3.push([0, 0, 0, 0]);
    }
  }

  return {
    count: shaderLayers.length,
    shaderLayers,
    meta,
    depth,
    color,
    param1,
    param2,
    param3,
    lightSources: extractSceneLightSources(effects),
  };
}

/**
 * Depth-occluded fallback compiler for freshly uploaded images that have no authored effects[] yet.
 * Guarantees ADR-0006 invariant: even legacy controls ALWAYS respect uDepthMap occlusion (zero flat overlays).
 */
export function buildDepthOccludedFallbackEffects(params: {
  atmosphere: AtmosphereMode;
  lightRays: number;
  ambientSway: number;
  foregroundCut: number;
  midgroundCut: number;
}): SceneEffectLayer[] {
  const { atmosphere, lightRays, ambientSway, foregroundCut, midgroundCut } = params;
  const bgMax = clamp(foregroundCut - 0.12, 0.25, 0.72);
  const out: SceneEffectLayer[] = [];

  if (ambientSway > 0.02) {
    out.push({
      id: 'fallback-flow-bg',
      label: 'Движение дальнего фона',
      type: 'flow-motion',
      enabled: true,
      depthRange: [0.0, clamp(midgroundCut + 0.08, 0.2, 0.55)],
      depthFeather: 0.06,
      rect: { x: 0.0, y: 0.0, w: 1.0, h: 0.65, feather: 0.08 },
      direction: [0.92, -0.18],
      strength: clamp(ambientSway * 0.014, 0.002, 0.016),
      cycleSec: 5.5,
      noiseScale: 3.0,
      opacity: clamp(ambientSway, 0.1, 0.9),
      speed: 1.0,
    });
  }

  if (atmosphere === 'mist') {
    out.push({
      id: 'fallback-fog-bg',
      label: 'Объёмный туман (за героем)',
      type: 'volumetric-fog',
      enabled: true,
      depthRange: [0.02, bgMax],
      depthFeather: 0.08,
      rect: { x: 0.0, y: 0.32, w: 1.0, h: 0.56, feather: 0.12 },
      color: '#9db4d2',
      opacity: 0.44,
      blendMode: 'screen',
      density: 0.7,
      scale: 3.2,
      wind: [0.035, -0.005],
      lightWrap: 0.32,
      grain: 0.022,
      speed: 1.0,
    });
  }

  if (lightRays > 0.02) {
    out.push({
      id: 'fallback-god-rays',
      label: 'Окклюдированные лучи света',
      type: 'god-rays',
      enabled: true,
      depthRange: [0.0, bgMax],
      depthFeather: 0.07,
      origin: [0.22, 0.06],
      color: '#ffdba8',
      opacity: clamp(lightRays * 0.65, 0.05, 0.6),
      blendMode: 'add',
      decay: 0.94,
      spread: 0.78,
      rayCount: 6.5,
      weight: 0.95,
      shimmer: 0.22,
      speed: 1.0,
    });
  }

  if (atmosphere !== 'none' && atmosphere !== 'mist') {
    const preset: ParticlePresetKind =
      atmosphere === 'rain'
        ? 'rain'
        : atmosphere === 'snow'
          ? 'snow'
          : atmosphere === 'embers'
            ? 'embers'
            : 'dust';
    out.push({
      id: `fallback-particles-${preset}`,
      label: 'Глубинные частицы',
      type: 'depth-particles',
      enabled: true,
      preset,
      depthRange: [0.08, bgMax + 0.06],
      depthFeather: 0.07,
      softDepthFade: 0.08,
      count: 34,
      size: 1.0,
      opacity: 0.72,
      lightBoost: 1.1,
      speed: 1.0,
    });
  }

  return out;
}

/**
 * Computes normalized [x, y] centroid in top-left image space for an effect layer (used in ?overlay=masks).
 */
export function computeEffectCentroid(effect: SceneEffectLayer): [number, number] {
  if (effect.type === 'point-light' || effect.type === 'god-rays') {
    return [effect.origin[0], effect.origin[1]];
  }
  if (effect.emitter) {
    return [effect.emitter.x, effect.emitter.y];
  }
  if (effect.polygon && effect.polygon.length >= 3) {
    const sx = effect.polygon.reduce((acc, p) => acc + p[0], 0);
    const sy = effect.polygon.reduce((acc, p) => acc + p[1], 0);
    return [sx / effect.polygon.length, sy / effect.polygon.length];
  }
  if (effect.rect) {
    return [effect.rect.x + effect.rect.w * 0.5, effect.rect.y + effect.rect.h * 0.5];
  }
  if (effect.type === 'puppet-sway') {
    return [effect.pivot[0], clamp(effect.pivot[1] + 0.08, 0.06, 0.94)];
  }
  return [0.5, 0.5];
}

export interface PuppetSwayUvResult {
  srcUv: [number, number];
  dispUv: [number, number];
  angleRad: number;
  dispMagnitude: number;
}

/**
 * Pure CPU reference mirror of GLSL `puppet-sway` inverse UV mapping (WebGL bottom-left UV or
 * top-left UV when aspect matches W/H; strictly 0 displacement at pivot and bounded by MAX_PUPPET_SWAY_UV_DISP).
 * Expects `uv` and `pivot` in WebGL bottom-left UV space (v=1 top, v=0 bottom) to match GLSL 1:1.
 */
export function computePuppetSwayInverseUv(params: {
  uv: readonly [number, number];
  pivot: readonly [number, number];
  aspect: number;
  mode: PuppetSwayMode;
  amplitudeDeg?: number;
  swayPx?: number;
  frequency?: number;
  phase?: number;
  timeSec: number;
  speed?: number;
  opacity?: number;
}): PuppetSwayUvResult {
  const aspectComp = clamp(params.aspect, 0.35, 3.0);
  const ampRad = (clamp(params.amplitudeDeg ?? 2.2, 0, 18) * Math.PI) / 180;
  const swayNorm = clamp(params.swayPx ?? 0, 0, 48) / 1080;
  const freq = clamp(params.frequency ?? 0.28, 0.05, 4.0);
  const phase = params.phase ?? 0;
  const opacity = clamp(params.opacity ?? 1.0, 0, 1);
  const t = params.timeSec * clamp(params.speed ?? 1.0, 0.05, 4.0);

  const dx = (params.uv[0] - params.pivot[0]) * aspectComp;
  const dy = params.uv[1] - params.pivot[1];

  const wave =
    0.78 * Math.sin(Math.PI * 2 * freq * t + phase) +
    0.22 * Math.sin(Math.PI * 2 * freq * 1.73 * t + phase * 1.4);

  let rawDispU = 0;
  let rawDispV = 0;
  let angleRad = 0;

  if (params.mode === 'pendulum') {
    const belowPivot = 1 - smoothstep(-0.015, 0.015, dy);
    angleRad = (ampRad + swayNorm * 3.0) * wave * opacity * belowPivot;
    const c = Math.cos(-angleRad);
    const s = Math.sin(-angleRad);
    const rx = dx * c - dy * s;
    const ry = dx * s + dy * c;
    const targetU = params.pivot[0] + rx / aspectComp;
    const targetV = params.pivot[1] + ry;
    rawDispU = targetU - params.uv[0];
    rawDispV = targetV - params.uv[1];
  } else if (params.mode === 'bend') {
    const r = Math.hypot(dx, dy);
    const flex = Math.pow(Math.min(r * 2.4, 1.0), 1.6);
    const shiftX = (ampRad * 0.45 + swayNorm) * wave * opacity * flex;
    rawDispU = -shiftX / aspectComp;
    rawDispV = 0;
    angleRad = shiftX;
  } else {
    // breathe
    const pulse = (ampRad * 0.35 + swayNorm * 1.5) * wave * opacity;
    const scale = 1 - pulse;
    const targetU = params.pivot[0] + (dx * scale) / aspectComp;
    const targetV = params.pivot[1] + dy * scale;
    rawDispU = targetU - params.uv[0];
    rawDispV = targetV - params.uv[1];
    angleRad = pulse;
  }

  const rawMag = Math.hypot(rawDispU, rawDispV);
  const scaleBack = rawMag > MAX_PUPPET_SWAY_UV_DISP ? MAX_PUPPET_SWAY_UV_DISP / rawMag : 1;
  const dispU = rawDispU * scaleBack;
  const dispV = rawDispV * scaleBack;

  return {
    srcUv: [clamp(params.uv[0] + dispU, 0, 1), clamp(params.uv[1] + dispV, 0, 1)],
    dispUv: [dispU, dispV],
    angleRad,
    dispMagnitude: Math.hypot(dispU, dispV),
  };
}

function fxHash21Cpu(px: number, py: number): number {
  let x = (px * 123.34) % 1;
  if (x < 0) x += 1;
  let y = (py * 456.21) % 1;
  if (y < 0) y += 1;
  const d = x * (x + 45.32) + y * (y + 45.32);
  x += d;
  y += d;
  const prod = (x * y) % 1;
  return prod < 0 ? prod + 1 : prod;
}

function fxValueNoiseCpu(px: number, py: number): number {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = fxHash21Cpu(ix, iy);
  const b = fxHash21Cpu(ix + 1, iy);
  const c = fxHash21Cpu(ix, iy + 1);
  const d = fxHash21Cpu(ix + 1, iy + 1);
  const ab = a + (b - a) * ux;
  const cd = c + (d - c) * ux;
  return ab + (cd - ab) * uy;
}

/**
 * Pure CPU mirror of GLSL applyGodRays continuous unit-circle angular shafts & shimmer
 * (zero atan branch-cut seam across negative X axis).
 */
export function evaluateGodRayAngularField(
  dx: number,
  dy: number,
  rayCount: number,
  timeSec: number,
  shimmerAmount: number,
): { shafts: number; shimmer: number; combined: number } {
  const dist = Math.hypot(dx, dy);
  const nx = (dx + 1e-5) / (Math.hypot(dx + 1e-5, dy) || 1);
  const ny = dy / (Math.hypot(dx + 1e-5, dy) || 1);
  const rayFreq = Math.max(1.5, rayCount * 0.48);
  const drift1x = Math.cos(timeSec * 0.07) * 0.22;
  const drift1y = Math.sin(timeSec * 0.07) * 0.22;
  const drift2x = Math.cos(-timeSec * 0.05 + 1.4) * 0.18;
  const drift2y = Math.sin(-timeSec * 0.05 + 1.4) * 0.18;
  const beamN1 = fxValueNoiseCpu(
    nx * rayFreq + 2.3 + drift1x + nx * (dist * 0.45),
    ny * rayFreq + 4.1 + drift1y + ny * (dist * 0.45),
  );
  const beamN2 = fxValueNoiseCpu(
    nx * (rayFreq * 2.05) - 1.7 + drift2x + nx * (dist * 0.75),
    ny * (rayFreq * 2.05) + 3.3 + drift2y + ny * (dist * 0.75),
  );
  const shafts = smoothstep(0.18, 0.92, beamN1 * 0.65 + beamN2 * 0.35);
  const shimmerWave = Math.sin(timeSec * 0.75 + (nx * 2.4 - ny * 1.8));
  const shimmer = 1 - shimmerAmount * 0.24 + shimmerAmount * 0.24 * shimmerWave;
  return { shafts, shimmer, combined: (0.35 + 0.65 * shafts) * shimmer };
}

/**
 * Computes a deterministic signature of spatial mask geometry across active effect layers.
 * Changing only layer opacity/intensity does NOT change this signature, avoiding unnecessary RGBA atlas rebuilds.
 */
export function computeEffectMaskSignature(
  shaderLayers: ReadonlyArray<ShaderEffectLayer>,
  particleLayers: ReadonlyArray<DepthParticlesEffect>,
  customCanvasLayers: ReadonlyArray<CustomCanvasEffect> = [],
): string {
  const serialize = (fx: BaseSceneEffectLayer) =>
    JSON.stringify({
      id: fx.id,
      maskUrl: fx.maskUrl ?? null,
      polygon: fx.polygon ?? null,
      polygonFeather: fx.polygonFeather ?? null,
      rect: fx.rect ?? null,
      emitter: fx.emitter ?? null,
    });
  return `${shaderLayers.map(serialize).join('|')}||${particleLayers.map(serialize).join('|')}||${customCanvasLayers.map(serialize).join('|')}`;
}

export interface MaskOverlayLabelInput {
  key: string;
  text: string;
  rawLeft: number;
  rawTop: number;
  colorCls: string;
}

export interface PlacedMaskOverlayLabel extends MaskOverlayLabelInput {
  cx: number;
  cy: number;
  estWidthPct: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/**
 * Collision-free, right-edge-safe label layout for ?overlay=masks on both wide 16:9 and narrow 9:16 mattes.
 * Accounts for full character width up to maxWidthPct (72%) so long Cyrillic labels never clip on the right edge.
 */
export function layoutMaskOverlayLabels(
  rawItems: ReadonlyArray<MaskOverlayLabelInput>,
  matteWidthPx: number,
  matteHeightPx: number,
  maxWidthPct = 72,
): PlacedMaskOverlayLabel[] {
  const matteW = Math.max(240, matteWidthPx);
  const matteH = Math.max(360, matteHeightPx);

  // Reserve top axis ticks (y=0..8.2%) and bottom legend bar (y=88.0..100%)
  const placed: Array<{ x0: number; x1: number; y0: number; y1: number }> = [
    { x0: 0, x1: 100, y0: 0, y1: 8.2 },
    { x0: 0, x1: 100, y0: 88.0, y1: 100 },
  ];
  const dense = rawItems.length >= 8;
  const minY = dense ? 10.2 : 11.0;
  const maxY = dense ? 85.4 : 84.5;
  const boxH = dense
    ? Math.max(3.8, (18 / matteH) * 100)
    : Math.max(4.4, (21 / matteH) * 100);
  const padY = dense ? 0.75 : 1.3;
  const padX = 1.4;
  const stepY = boxH + padY;

  const minLeftEdge = 17.5; // strictly clear of left y=0.2..0.8 axis ticks
  const maxRightEdge = 97.5; // strictly inside right matte border with 2.5% safety margin

  const sorted = [...rawItems].sort((a, b) => a.rawTop - b.rawTop);
  const out: PlacedMaskOverlayLabel[] = [];

  for (const item of sorted) {
    // Full-length conservative monospace width estimate (6.4px/char + 20px border/padding), capped strictly at maxWidthPct
    const rawEstPct = ((item.text.length * 6.4 + 20) / matteW) * 100;
    const estWidthPct = Math.min(maxWidthPct, Math.max(12, rawEstPct));
    const halfW = estWidthPct * 0.5;

    const minCenter = Math.min(maxRightEdge - halfW, minLeftEdge + halfW);
    const maxCenter = Math.max(minCenter, maxRightEdge - halfW);
    const baseCx = clamp(item.rawLeft, minCenter, maxCenter);
    const baseCy = clamp(item.rawTop, minY, maxY);

    const collides = (x0: number, x1: number, y0: number, y1: number) =>
      placed.some(
        (p) => p.x0 - padX < x1 && x0 < p.x1 + padX && p.y0 - padY < y1 && y0 < p.y1 + padY,
      );

    let chosenCx = baseCx;
    let chosenCy = baseCy;
    let found = false;

    // 1. Local ring search near the true anchor point
    for (let ring = 0; ring <= 16 && !found; ring++) {
      const dys = ring === 0 ? [0] : [ring * stepY * 0.65, -ring * stepY * 0.65];
      for (const dy of dys) {
        const cy = clamp(baseCy + dy, minY, maxY);
        const x0 = baseCx - halfW;
        const x1 = baseCx + halfW;
        const y0 = cy - boxH * 0.5;
        const y1 = cy + boxH * 0.5;
        if (!collides(x0, x1, y0, y1)) {
          chosenCx = baseCx;
          chosenCy = cy;
          found = true;
          break;
        }
      }
    }

    // 2. Full-range closest free-slot scan if local rings hit fragmentation
    if (!found) {
      let bestDist = Infinity;
      const x0 = baseCx - halfW;
      const x1 = baseCx + halfW;
      for (let cy = minY; cy <= maxY + 1e-4; cy += 0.5) {
        const clampedCy = Math.min(maxY, cy);
        const y0 = clampedCy - boxH * 0.5;
        const y1 = clampedCy + boxH * 0.5;
        if (!collides(x0, x1, y0, y1)) {
          const dist = Math.abs(clampedCy - baseCy);
          if (dist < bestDist) {
            bestDist = dist;
            chosenCx = baseCx;
            chosenCy = clampedCy;
            found = true;
          }
        }
      }
    }

    const x0 = chosenCx - halfW;
    const x1 = chosenCx + halfW;
    const y0 = chosenCy - boxH * 0.5;
    const y1 = chosenCy + boxH * 0.5;
    placed.push({ x0, x1, y0, y1 });

    out.push({
      ...item,
      cx: chosenCx,
      cy: chosenCy,
      estWidthPct,
      x0,
      x1,
      y0,
      y1,
    });
  }

  return out;
}
