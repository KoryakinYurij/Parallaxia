import * as THREE from 'three';
import { loadImageElement } from '../imageProcessor';
import type { BaseSceneEffectLayer, CustomCanvasEffect, DepthParticlesEffect } from '../types';
import {
  combineProceduralAndExternalMask,
  MAX_CUSTOM_CANVAS_LAYERS,
  MAX_PARTICLE_LAYERS,
  MAX_SHADER_EFFECTS,
  rasterizeEffectSpatialMask,
  type ShaderEffectLayer,
} from './schema';

const MASK_ATLAS_SIZE = 256;

export interface PackedEffectMaskAtlas {
  shaderMaskTex0: THREE.DataTexture;
  shaderMaskTex1: THREE.DataTexture;
  particleMaskTex: THREE.DataTexture;
  customCanvasMaskTex: THREE.DataTexture;
  dispose: () => void;
}

function makeMaskDataTexture(data: Uint8Array, size: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.premultiplyAlpha = false;
  tex.flipY = true; // aligns top-left row 0 with WebGL UV v=1.0
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

async function sampleExternalMaskUrl(
  maskUrl: string,
  size: number,
): Promise<Uint8Array | null> {
  try {
    const img = await loadImageElement(maskUrl);
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(img, 0, 0, size, size);
    const rgba = ctx.getImageData(0, 0, size, size).data;
    const out = new Uint8Array(size * size);
    for (let i = 0; i < size * size; i++) {
      const idx = i * 4;
      const lum = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      const alpha = rgba[idx + 3] / 255;
      out[i] = Math.min(255, Math.max(0, Math.round(lum * alpha)));
    }
    return out;
  } catch {
    return null;
  }
}

async function buildSingleLayerMask(
  effect: BaseSceneEffectLayer | undefined,
  size: number,
  externalCache: Map<string, Uint8Array | null>,
): Promise<Uint8Array> {
  const total = size * size;
  if (!effect) {
    const ones = new Uint8Array(total);
    ones.fill(255);
    return ones;
  }

  const procedural = rasterizeEffectSpatialMask(effect, size, size);
  if (!effect.maskUrl) return procedural;

  let ext = externalCache.get(effect.maskUrl);
  if (ext === undefined) {
    ext = await sampleExternalMaskUrl(effect.maskUrl, size);
    if (!ext) {
      console.warn(
        `[Parallaxia] Effect "${effect.id}" failed to load maskUrl "${effect.maskUrl}"; failing closed to an empty mask to prevent full-frame distortion.`,
      );
    }
    externalCache.set(effect.maskUrl, ext);
  }

  return combineProceduralAndExternalMask(procedural, ext, true);
}

function packFourChannels(
  ch0: Uint8Array,
  ch1: Uint8Array,
  ch2: Uint8Array,
  ch3: Uint8Array,
  size: number,
): Uint8Array {
  const total = size * size;
  const rgba = new Uint8Array(total * 4);
  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    rgba[idx] = ch0[i];
    rgba[idx + 1] = ch1[i];
    rgba[idx + 2] = ch2[i];
    rgba[idx + 3] = ch3[i];
  }
  return rgba;
}

/**
 * Builds 1x1 all-white placeholder DataTexture.
 */
export function createIdentityMaskTexture(): THREE.DataTexture {
  return makeMaskDataTexture(new Uint8Array([255, 255, 255, 255]), 1);
}

/**
 * Builds 1x1 all-zero fail-closed placeholder DataTexture for masked effects
 * while async external maskUrl PNGs are still loading (effects without spatial masks
 * bypass the mask texture via dep.w < 0.5 / uHasSpatialMask < 0.5).
 */
export function createEmptyMaskTexture(): THREE.DataTexture {
  return makeMaskDataTexture(new Uint8Array([0, 0, 0, 0]), 1);
}

/**
 * Rasterizes & packs spatial masks (maskUrl PNGs, polygons, emitters, rects) for up to
 * 8 shader effects (2 RGBA DataTextures) + 4 depth-particle layers + 2 custom-canvas layers.
 * Uses DataTexture with premultiplyAlpha=false so all 4 RGBA channels remain strictly independent.
 */
export async function buildPackedEffectMaskAtlas(
  shaderLayers: ReadonlyArray<ShaderEffectLayer>,
  particleLayers: ReadonlyArray<DepthParticlesEffect>,
  customCanvasLayers: ReadonlyArray<CustomCanvasEffect> = [],
  size = MASK_ATLAS_SIZE,
): Promise<PackedEffectMaskAtlas> {
  const externalCache = new Map<string, Uint8Array | null>();

  const shaderChannels: Uint8Array[] = [];
  for (let i = 0; i < MAX_SHADER_EFFECTS; i++) {
    shaderChannels.push(await buildSingleLayerMask(shaderLayers[i], size, externalCache));
  }

  const particleChannels: Uint8Array[] = [];
  for (let i = 0; i < MAX_PARTICLE_LAYERS; i++) {
    particleChannels.push(await buildSingleLayerMask(particleLayers[i], size, externalCache));
  }

  const customChannels: Uint8Array[] = [];
  for (let i = 0; i < MAX_CUSTOM_CANVAS_LAYERS; i++) {
    customChannels.push(await buildSingleLayerMask(customCanvasLayers[i], size, externalCache));
  }
  const ones = new Uint8Array(size * size);
  ones.fill(255);

  const tex0Data = packFourChannels(
    shaderChannels[0],
    shaderChannels[1],
    shaderChannels[2],
    shaderChannels[3],
    size,
  );
  const tex1Data = packFourChannels(
    shaderChannels[4],
    shaderChannels[5],
    shaderChannels[6],
    shaderChannels[7],
    size,
  );
  const particleData = packFourChannels(
    particleChannels[0],
    particleChannels[1],
    particleChannels[2],
    particleChannels[3],
    size,
  );
  const customData = packFourChannels(
    customChannels[0],
    customChannels[1],
    ones,
    ones,
    size,
  );

  const shaderMaskTex0 = makeMaskDataTexture(tex0Data, size);
  const shaderMaskTex1 = makeMaskDataTexture(tex1Data, size);
  const particleMaskTex = makeMaskDataTexture(particleData, size);
  const customCanvasMaskTex = makeMaskDataTexture(customData, size);

  return {
    shaderMaskTex0,
    shaderMaskTex1,
    particleMaskTex,
    customCanvasMaskTex,
    dispose: () => {
      shaderMaskTex0.dispose();
      shaderMaskTex1.dispose();
      particleMaskTex.dispose();
      customCanvasMaskTex.dispose();
    },
  };
}
