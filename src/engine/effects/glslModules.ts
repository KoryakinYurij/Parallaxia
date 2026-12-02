/**
 * Modular WebGL2 GLSL VFX Compositing Modules (ADR-0006):
 * 1. Dual-Phase Flowmap UV warping (flow-motion)
 * 2. Multi-Octave Volumetric Fog + Nuke Light Wrap + Black-Level & Film Grain (volumetric-fog)
 * 3. GPU Gems 3 Depth-Occluded Radial God Rays (god-rays)
 * 4. Sobel Depth-to-Normal Point Light Relighting + Organic Flicker (point-light)
 * 5. Soft Depth-Faded 3D Particles with Light-Crossing Illumination Boost (depth-particles)
 */

export const GLSL_FX_UNIFORMS = /* glsl */ `
  uniform sampler2D uEffectMaskTex0; // Channels R,G,B,A = spatial masks for shader effects 0..3
  uniform sampler2D uEffectMaskTex1; // Channels R,G,B,A = spatial masks for shader effects 4..7
  uniform sampler2D uNormalMap;      // Optional MoGe-2 neural camera-space normal map (RGB -> [-1..1])
  uniform float uHasNormalMap;       // 1.0 if neural normal map is loaded, 0.0 -> 16-bit depth Sobel fallback
  uniform float uShadowSteps;        // Depth-aware screen-space shadow raymarch steps (10 SwiftShader / 14 GPU)
  uniform float uFxCount;            // Active shader effects count (0..8)
  uniform float uGodRaySamples;      // Radial scattering step budget (10 SwiftShader / 18 GPU)
  uniform vec4 uFxMeta[8];           // (typeCode 1..5, opacity, blendMode 0..3, speed)
  uniform vec4 uFxDepth[8];          // (depthMin, depthMax, depthFeather, hasSpatialMask)
  uniform vec4 uFxColor[8];          // (r, g, b, primaryStrengthParam)
  uniform vec4 uFxParam1[8];         // type-specific parameters block 1
  uniform vec4 uFxParam2[8];         // type-specific parameters block 2
  uniform vec4 uFxParam3[8];         // type-specific parameters block 3 (shadows, specular)

  uniform sampler2D uCustomCanvasTex0;
  uniform sampler2D uCustomCanvasTex1;
  uniform sampler2D uCustomCanvasMaskTex; // Channels R, G = spatial masks for custom-canvas 0..1
  uniform float uCustomCanvasCount;       // Active custom-canvas count (0..2)
  uniform vec4 uCustomCanvasMeta[2];      // (enabled, opacity, blendMode 0..3, hasSpatialMask)
  uniform vec4 uCustomCanvasDepth[2];     // (depthMin, depthMax, depthFeather, 0)
`;

export const GLSL_FX_COMMON = /* glsl */ `
  float fxHash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float fxValueNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = fxHash21(i);
    float b = fxHash21(i + vec2(1.0, 0.0));
    float c = fxHash21(i + vec2(0.0, 1.0));
    float d = fxHash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fxFbm4(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += a * fxValueNoise(p);
      p = rot * p * 2.03 + vec2(17.1, 31.7);
      a *= 0.5;
    }
    return v;
  }

  float sampleFxSpatialMask(int idx, vec2 uv) {
    vec4 m = idx < 4 ? texture2D(uEffectMaskTex0, uv) : texture2D(uEffectMaskTex1, uv);
    int ch = idx - (idx / 4) * 4;
    if (ch == 0) return m.r;
    if (ch == 1) return m.g;
    if (ch == 2) return m.b;
    return m.a;
  }

  float computeFxZCorridor(float sceneDepth, float dMin, float dMax, float feather) {
    float f = max(0.006, feather);
    float lo = dMin <= 0.001 ? 1.0 : smoothstep(dMin - f, dMin + f, sceneDepth);
    float hi = dMax >= 0.999 ? 1.0 : (1.0 - smoothstep(dMax - f, dMax + f, sceneDepth));
    return clamp(lo * hi, 0.0, 1.0);
  }

  // Exact IEC 61966-2-1 sRGB <-> Scene-Referred Linear transfer functions
  vec3 srgbToLinear(vec3 c) {
    vec3 safe = max(c, vec3(0.0));
    vec3 lo = safe / 12.92;
    vec3 hi = pow((safe + 0.055) / 1.055, vec3(2.4));
    return mix(lo, hi, step(vec3(0.04045), safe));
  }

  vec3 linearToSrgb(vec3 c) {
    vec3 safe = clamp(c, 0.0, 1.0);
    vec3 lo = safe * 12.92;
    vec3 hi = 1.055 * pow(safe, vec3(1.0 / 2.4)) - 0.055;
    return mix(lo, hi, step(vec3(0.0031308), safe));
  }

  // Nuke / ACES-inspired Linear HDR Filmic Highlight Rolloff:
  // Identity-matched below knee (0.68) so already-graded plates never suffer double-tonemapping,
  // while smoothly rolling off HDR energy > 0.68 with natural incandescent desaturation.
  vec3 applyFilmicHighlightRolloff(vec3 col) {
    vec3 pos = max(col, vec3(0.0));
    float maxC = max(pos.r, max(pos.g, pos.b));
    const float knee = 0.68;
    if (maxC <= knee) return pos;
    const float headroom = 1.0 - knee;
    float excess = maxC - knee;
    float compressedMax = knee + (headroom * excess) / (headroom + excess);
    vec3 mapped = pos * (compressedMax / max(1e-5, maxC));
    float desat = clamp((maxC - 0.95) / (maxC + 1.15), 0.0, 0.55);
    float luma = dot(mapped, vec3(0.2126, 0.7152, 0.0722));
    return clamp(mix(mapped, vec3(luma), desat), 0.0, 1.0);
  }

  // Reconstruct camera-space surface normal from 16-bit depth Sobel + optional MoGe-2 neural normal map
  vec3 sampleSurfaceNormal(vec2 uv, vec4 bounds, float normalStrength) {
    vec2 eps = uTexelSize * 2.2;
    float dTL = texture2D(uDepthMap, clampToRect(uv + vec2(-eps.x,  eps.y), bounds)).r;
    float dTC = texture2D(uDepthMap, clampToRect(uv + vec2(   0.0,  eps.y), bounds)).r;
    float dTR = texture2D(uDepthMap, clampToRect(uv + vec2( eps.x,  eps.y), bounds)).r;
    float dML = texture2D(uDepthMap, clampToRect(uv + vec2(-eps.x,    0.0), bounds)).r;
    float dMR = texture2D(uDepthMap, clampToRect(uv + vec2( eps.x,    0.0), bounds)).r;
    float dBL = texture2D(uDepthMap, clampToRect(uv + vec2(-eps.x, -eps.y), bounds)).r;
    float dBC = texture2D(uDepthMap, clampToRect(uv + vec2(   0.0, -eps.y), bounds)).r;
    float dBR = texture2D(uDepthMap, clampToRect(uv + vec2( eps.x, -eps.y), bounds)).r;

    float gx = (dTR + 2.0 * dMR + dBR) - (dTL + 2.0 * dML + dBL);
    float gy = (dTL + 2.0 * dTC + dTR) - (dBL + 2.0 * dBC + dBR);
    float nStr = max(0.25, normalStrength) * 3.0;
    vec3 sobelN = normalize(vec3(-gx * nStr, -gy * nStr, 1.0));

    if (uHasNormalMap > 0.5) {
      vec3 rawN = texture2D(uNormalMap, clampToRect(uv, bounds)).rgb * 2.0 - 1.0;
      rawN.z = max(0.08, rawN.z);
      vec3 neuralN = normalize(rawN);
      return normalize(mix(sobelN, neuralN, 0.84));
    }
    return sobelN;
  }

  vec3 blendFxColor(vec3 base, vec3 fxCol, float alpha, float mode) {
    float a = clamp(alpha, 0.0, 1.0);
    if (a <= 0.0005) return base;
    if (mode < 0.5) {
      // 0: normal (linear premult-safe mix)
      return mix(base, fxCol, a);
    } else if (mode < 1.5) {
      // 1: HDR-safe linear screen (never produces negative values when base > 1.0)
      vec3 damp = max(vec3(0.0), 1.0 - min(vec3(1.0), base));
      return base + fxCol * a * damp;
    } else if (mode < 2.5) {
      // 2: physical linear additive (Filmic HDR shoulder compresses highlights cleanly at output)
      return base + fxCol * a;
    }
    // 3: soft-light in [0..1] preserving HDR headroom above 1.0
    vec3 clampedBase = clamp(base, 0.0, 1.0);
    vec3 hdrExcess = max(base - 1.0, vec3(0.0));
    vec3 clampedFx = clamp(fxCol, 0.0, 1.0);
    vec3 soft = mix(
      2.0 * clampedBase * clampedFx + clampedBase * clampedBase * (1.0 - 2.0 * clampedFx),
      sqrt(max(vec3(0.0001), clampedBase)) * (2.0 * clampedFx - 1.0) + 2.0 * clampedBase * (1.0 - clampedFx),
      step(0.5, clampedFx)
    );
    return mix(clampedBase, soft, a) + hdrExcess;
  }
`;

export const GLSL_FX_FLOW_MOTION = /* glsl */ `
  // Module 1: Dual-Phase Flowmap UV Warping (strictly inside masked zones + depth corridor)
  // Returns vec4(offset0.xy, offset1.xy) and writes dual-phase blend weight into outBlend (<=0 if inactive)
  vec4 evaluateFlowMotion(
    vec2 baseUv,
    float baseDepth,
    vec4 bounds,
    out float outBlend,
    out float outActive
  ) {
    outBlend = 0.0;
    outActive = 0.0;
    if (uFxCount < 0.5) return vec4(0.0);

    vec2 accOff0 = vec2(0.0);
    vec2 accOff1 = vec2(0.0);
    float blendSum = 0.0;
    float weightSum = 0.0;

    for (int i = 0; i < 8; i++) {
      if (float(i) >= uFxCount) break;
      vec4 meta = uFxMeta[i];
      if (abs(meta.x - 4.0) > 0.25) continue;

      vec4 dep = uFxDepth[i];
      float zMask = computeFxZCorridor(baseDepth, dep.x, dep.y, dep.z);
      if (zMask < 0.005) continue;

      float sMask = dep.w > 0.5 ? sampleFxSpatialMask(i, baseUv) : 1.0;
      float w = zMask * sMask * meta.y;
      if (w < 0.005) continue;

      float strength = uFxColor[i].w;
      vec4 p1 = uFxParam1[i]; // (dirX, dirY, cycleSec, noiseScale)
      float turb = uFxParam2[i].x;

      float cycle = max(1.0, p1.z);
      float tScaled = uTime * meta.w;
      float phase0 = fract(tScaled / cycle);
      float phase1 = fract(tScaled / cycle + 0.5);
      float bw = abs(2.0 * phase0 - 1.0);

      vec2 dir = p1.xy;
      // Add organic curl variation without ever leaking outside the masked zone
      float nA = fxValueNoise(baseUv * p1.w + dir * (tScaled * 0.15)) - 0.5;
      float nB = fxValueNoise(baseUv * p1.w * 1.65 + vec2(4.3, -2.9) - dir * (tScaled * 0.11)) - 0.5;
      vec2 flowVec = dir + vec2(nA, nB) * (turb * 0.85);

      vec2 spanScale = max(vec2(0.25), bounds.zw - bounds.xy);
      vec2 amp = flowVec * (strength * w) * spanScale;

      accOff0 += -amp * (phase0 - 0.5);
      accOff1 += -amp * (phase1 - 0.5);
      blendSum += bw * w;
      weightSum += w;
    }

    if (weightSum > 0.005) {
      outActive = clamp(weightSum, 0.0, 1.0);
      outBlend = blendSum / weightSum;
    }
    return vec4(accOff0, accOff1);
  }
`;

export const GLSL_FX_VOLUMETRIC_FOG = /* glsl */ `
  // Module 2: Volumetric FBM Fog occluded behind foreground + Nuke Light Wrap + Black-Level & Grain
  vec3 applyVolumetricFog(
    vec3 col,
    vec2 hitUv,
    float hitDepth,
    vec4 bounds,
    int idx
  ) {
    vec4 meta = uFxMeta[idx];
    vec4 dep = uFxDepth[idx];
    vec4 colP = uFxColor[idx];
    vec4 p1 = uFxParam1[idx]; // (scale, windX, windY, lightWrap)
    vec4 p2 = uFxParam2[idx]; // (blackR, blackG, blackB, grain)

    float sMask = dep.w > 0.5 ? sampleFxSpatialMask(idx, hitUv) : 1.0;
    float zMask = computeFxZCorridor(hitDepth, dep.x, dep.y, dep.z);

    float t = uTime * meta.w;
    vec2 flowUv = hitUv * p1.x + vec2(-p1.y, -p1.z) * t;
    // Gentle domain warp for billowing volumetric mist
    vec2 warp = vec2(
      fxFbm4(flowUv * 0.72 + vec2(1.7, 9.2) + t * 0.04),
      fxFbm4(flowUv * 0.72 + vec2(8.3, 2.8) - t * 0.03)
    ) - 0.5;
    float mistA = fxFbm4(flowUv + warp * 0.65);
    float mistB = fxFbm4(flowUv * 1.85 - vec2(p1.y, p1.z) * (t * 1.45) + 4.1);
    float fogNoise = smoothstep(0.20, 0.86, mistA * 0.68 + mistB * 0.32);
    float fogDensity = fogNoise * colP.w;

    // Convert sRGB fog & black-level colors to Linear space + subtle photographic grain
    float grainNoise = (fxHash21(hitUv * 420.0 + fract(uTime * 1.7)) - 0.5) * (p2.w * 0.65);
    vec3 fogRgb = max(srgbToLinear(colP.rgb), srgbToLinear(p2.rgb)) + vec3(grainNoise);

    // 1) Main Z-occluded volumetric mist inside depthRange
    float mainAlpha = clamp(fogDensity * sMask * zMask * meta.y, 0.0, 0.92);
    vec3 outCol = blendFxColor(col, fogRgb, mainAlpha, meta.z);

    // 2) Nuke-style Light Wrap on foreground silhouette rims bordering foggy background
    float lightWrap = p1.w;
    if (lightWrap > 0.005 && dep.y < 0.98) {
      float isFgOccluder = smoothstep(dep.y - dep.z * 0.5, dep.y + dep.z * 1.1, hitDepth);
      if (isFgOccluder > 0.01) {
        float bgNeighbors = 0.0;
        vec2 rPx = uTexelSize * 5.2;
        for (int k = 0; k < 8; k++) {
          float ang = float(k) * 0.78539816;
          vec2 dir = vec2(cos(ang), sin(ang));
          vec2 tapUv = clampToRect(hitUv + dir * rPx, bounds);
          float tapD = texture2D(uDepthMap, tapUv).r;
          float tapBg = computeFxZCorridor(tapD, dep.x, dep.y, dep.z);
          float tapMask = dep.w > 0.5 ? sampleFxSpatialMask(idx, tapUv) : 1.0;
          bgNeighbors += tapBg * tapMask;
        }
        bgNeighbors *= 0.125;
        // Soft edge halo strictly along foreground-to-mist contour (0 inside deep FG interior)
        float wrapWeight = smoothstep(0.05, 0.65, bgNeighbors) * isFgOccluder * lightWrap * meta.y * (0.35 + 0.65 * fogDensity);
        outCol = blendFxColor(outCol, fogRgb * 1.12, clamp(wrapWeight * 0.58, 0.0, 0.48), 1.0);
      }
    }

    return outCol;
  }
`;

export const GLSL_FX_GOD_RAYS = /* glsl */ `
  // Module 3: GPU Gems 3 Depth-Occluded Radial Light Scattering anchored at real light origin
  vec3 applyGodRays(
    vec3 col,
    vec2 hitUv,
    float hitDepth,
    vec4 bounds,
    int idx
  ) {
    vec4 meta = uFxMeta[idx];
    vec4 dep = uFxDepth[idx];
    vec4 colP = uFxColor[idx];   // (r, g, b, decay)
    vec4 p1 = uFxParam1[idx];    // (originU, originV, spread, shimmer)
    vec4 p2 = uFxParam2[idx];    // (rayCount, weight, 0, 0)

    vec2 originUv = p1.xy;
    vec2 toOrigin = originUv - hitUv;
    float dist = length(toOrigin);
    float maxRange = max(0.2, p1.z * 1.35);
    if (dist > maxRange) return col;

    float sMask = dep.w > 0.5 ? sampleFxSpatialMask(idx, hitUv) : 1.0;
    if (sMask < 0.005) return col;

    // Radial march from pixel toward light origin; foreground objects with depth > dMax block the shaft
    float samples = max(8.0, uGodRaySamples);
    vec2 stepVec = (toOrigin / samples) * 0.88;
    vec2 sampleUv = hitUv;
    float decay = colP.w;
    float illumDecay = 1.0;
    float transmittance = 0.0;
    float weightSum = 0.0;

    for (int s = 0; s < 18; s++) {
      if (float(s) >= samples) break;
      sampleUv += stepVec;
      vec2 clamped = clampToRect(sampleUv, bounds);
      // Penalize marching outside panel bounds in multi-panel comic mode
      float inBounds =
        step(bounds.x, sampleUv.x) * step(sampleUv.x, bounds.z) *
        step(bounds.y, sampleUv.y) * step(sampleUv.y, bounds.w);
      float sd = texture2D(uDepthMap, clamped).r;
      // 1.0 where ray travels through open sky/midground inside depthRange, 0.0 when blocked by FG occluder
      float openSky = 1.0 - smoothstep(dep.y - dep.z, dep.y + dep.z, sd);
      vec3 tapCol = texture2D(uColorMap, clamped).rgb;
      float tapLuma = dot(tapCol, vec3(0.299, 0.587, 0.114));
      float energy = openSky * (0.45 + 0.55 * smoothstep(0.18, 0.85, tapLuma)) * inBounds;
      transmittance += energy * illumDecay;
      weightSum += illumDecay;
      illumDecay *= decay;
    }

    float scatter = transmittance / max(0.001, weightSum);

    // Organic photographic crepuscular shafts sampled on continuous unit-circle dirFromOrigin
    // (eliminates atan(dy, dx) +-PI horizontal branch-cut seam to the left of right-side origins)
    vec2 dirFromOrigin = normalize(hitUv - originUv + vec2(1e-5, 0.0));
    float t = uTime * meta.w;
    float rayFreq = max(1.5, p2.x * 0.48);
    vec2 drift1 = vec2(cos(t * 0.07), sin(t * 0.07)) * 0.22;
    vec2 drift2 = vec2(cos(-t * 0.05 + 1.4), sin(-t * 0.05 + 1.4)) * 0.18;
    float beamN1 = fxValueNoise(dirFromOrigin * rayFreq + vec2(2.3, 4.1) + drift1 + dirFromOrigin * (dist * 0.45));
    float beamN2 = fxValueNoise(dirFromOrigin * (rayFreq * 2.05) + vec2(-1.7, 3.3) + drift2 + dirFromOrigin * (dist * 0.75));
    float shafts = smoothstep(0.18, 0.92, beamN1 * 0.65 + beamN2 * 0.35);
    // Gentle downward atmospheric bias so sky-anchored rays cascade softly instead of spiking into top sky
    float downwardBias = mix(0.52, 1.0, smoothstep(0.55, -0.35, dirFromOrigin.y));
    float shimmerWave = sin(t * 0.75 + dot(dirFromOrigin, vec2(2.4, -1.8)));
    float shimmer = 1.0 - p1.w * 0.24 + p1.w * 0.24 * shimmerWave;
    // Soft radial falloff with smooth center bloom (no harsh starburst pinch at origin)
    float radialFalloff = smoothstep(maxRange, 0.02, dist) * (0.48 + 0.52 * smoothstep(0.0, 0.14, dist));

    // Occlude strongly on dense foreground objects (allowing gentle rim wrap at the boundary)
    float zOpen = computeFxZCorridor(hitDepth, dep.x, dep.y, dep.z * 1.25);
    float fgRim = 0.14 * (1.0 - zOpen) * smoothstep(dep.y + 0.26, dep.y - 0.02, hitDepth);
    float zGate = max(zOpen, fgRim);

    float intensity = clamp(
      scatter * (0.35 + 0.65 * shafts) * downwardBias * shimmer * radialFalloff * zGate * sMask * p2.y * meta.y,
      0.0,
      0.95
    );
    return blendFxColor(col, srgbToLinear(colP.rgb) * 1.18, intensity, meta.z);
  }
`;

export const GLSL_FX_POINT_LIGHT = /* glsl */ `
  // Module 4: Dynamic Point-Light with Neural/16-bit Normal Relighting, Blinn-Phong Specular,
  // and Depth-Aware Screen-Space Cast Shadow Raymarching (Linear HDR)
  vec3 applyPointLight(
    vec3 col,
    vec2 hitUv,
    float hitDepth,
    vec4 bounds,
    int idx
  ) {
    vec4 meta = uFxMeta[idx];
    vec4 dep = uFxDepth[idx];
    vec4 colP = uFxColor[idx];   // (r, g, b, intensity)
    vec4 p1 = uFxParam1[idx];    // (originU, originV, radius, lightZ)
    vec4 p2 = uFxParam2[idx];    // (flicker, flickerSpeed, normalStrength, coreGlow)
    vec4 p3 = uFxParam3[idx];    // (shadowStrength, shadowSoftness, specularStrength, 0)

    vec2 originUv = p1.xy;
    float radius = max(0.04, p1.z);
    vec2 delta = originUv - hitUv;
    // Aspect-balanced radial distance
    float aspectComp = uTexelSize.y / max(0.00001, uTexelSize.x);
    vec2 deltaMetric = vec2(delta.x * clamp(aspectComp, 0.5, 2.0), delta.y);
    float dist2D = length(deltaMetric);
    if (dist2D > radius * 1.25) return col;

    float sMask = dep.w > 0.5 ? sampleFxSpatialMask(idx, hitUv) : 1.0;
    if (sMask < 0.005) return col;

    // Multi-harmonic organic lamp/lantern/neon flicker
    float t = uTime * meta.w * p2.y;
    float flickWave = 0.55 * sin(t) + 0.30 * sin(t * 2.37 + 1.3) + 0.15 * cos(t * 4.13 + 0.7);
    float flickerMul = max(0.35, 1.0 + p2.x * 0.38 * flickWave);

    // Hybrid Neural (MoGe-2) + 16-bit Depth Sobel surface normal
    vec3 normal = sampleSurfaceNormal(hitUv, bounds, p2.z);

    float dz = (p1.w - hitDepth) * 0.65;
    vec3 lightDir = normalize(vec3(deltaMetric, dz + 0.22));
    float ndotl = clamp(dot(normal, lightDir), 0.0, 1.0);
    // Combine directional normal relighting with gentle ambient bounce near the light
    float relightFactor = mix(0.42, 0.22 + 1.05 * pow(ndotl, 0.85), clamp(p2.z * 0.65, 0.0, 1.0));

    // Subtle Blinn-Phong view-dependent specular sheen (wood railings, wet stone, metal, hair)
    vec3 viewDir = vec3(0.0, 0.0, 1.0);
    vec3 halfVec = normalize(lightDir + viewDir);
    float spec = pow(clamp(dot(normal, halfVec), 0.0, 1.0), 20.0) * p3.z * ndotl;

    // Depth-Aware Screen-Space Cast Shadow Raymarching from surface point toward light source
    float shadowVis = 1.0;
    float shadowStr = p3.x;
    if (shadowStr > 0.01 && dist2D > 0.025) {
      float steps = max(6.0, uShadowSteps);
      float softness = max(0.018, p3.y);
      // Interleaved hash jitter eliminates discrete step banding along penumbra
      float jitter = fxHash21(hitUv * 317.0 + float(idx) * 19.3) * 0.85;
      float occ = 0.0;
      for (int s = 1; s <= 14; s++) {
        if (float(s) > steps) break;
        float frac = (float(s) - 0.5 + jitter * 0.5) / (steps + 0.5);
        // Stop just before the emitter core so the lamp housing doesn't self-shadow everything
        float tRay = frac * 0.90;
        vec2 marchUv = clampToRect(mix(hitUv, originUv, tRay), bounds);
        float sampleD = texture2D(uDepthMap, marchUv).r;
        float rayZ = mix(hitDepth, p1.w, tRay);
        // Occluder must sit measurably closer to camera than the light ray
        float block = sampleD - (rayZ + 0.042);
        if (block > 0.0) {
          // Penumbra widens naturally with distance from occluder
          float penumbra = smoothstep(0.0, softness * (0.7 + tRay * 1.1), block);
          // Fade self-shadow right next to start point to avoid noisy self-intersection
          float nearFade = smoothstep(0.06, 0.22, tRay);
          occ = max(occ, penumbra * nearFade);
          if (occ > 0.96) break;
        }
      }
      shadowVis = mix(1.0, 1.0 - occ * 0.86, shadowStr);
    }

    // Quadratic cinema distance falloff + depth corridor gate
    float att = pow(smoothstep(radius, 0.0, dist2D), 1.85);
    float zSurface = computeFxZCorridor(hitDepth, dep.x, dep.y, dep.z);

    // Direct volumetric emitter core glow (occluded if a closer foreground object sits in front of lightZ)
    float coreAtt = pow(smoothstep(radius * 0.34, 0.0, dist2D), 2.4);
    float coreOcclude = 1.0 - smoothstep(p1.w + 0.14, p1.w + 0.30, hitDepth);
    float coreEnergy = coreAtt * p2.w * coreOcclude;

    // Linear-space surface bounce + specular + emitter core (Filmic rolloff handles HDR cleanly)
    vec3 linearLightCol = srgbToLinear(colP.rgb);
    vec3 surfaceBounce = linearLightCol * (0.28 + 1.15 * col);
    vec3 specularBounce = linearLightCol * (0.55 + 0.65 * col) * spec;
    float relightEnergy = att * zSurface * colP.w * shadowVis;
    vec3 totalLight = (
      (surfaceBounce * relightFactor + specularBounce) * relightEnergy +
      linearLightCol * (coreEnergy * colP.w * 1.15)
    ) * flickerMul * sMask * meta.y;

    return blendFxColor(col, min(vec3(2.8), totalLight), 1.0, meta.z);
  }
`;

export const GLSL_FX_PUPPET_SWAY = /* glsl */ `
  // Module 6: Anchored Puppet Sway (Pendulum / Bend / Breathe) strictly inside spatial mask + depth corridor
  // Zero displacement at pivot, edge-clean background infill on vacated side, zero tearing on background sky/architecture
  vec3 applyPuppetSway(
    vec3 baseCol,
    vec2 hitUv,
    inout float hitDepth,
    vec4 bounds
  ) {
    if (uFxCount < 0.5) return baseCol;
    vec3 outCol = baseCol;
    float aspectComp = clamp(uTexelSize.y / max(0.00001, uTexelSize.x), 0.35, 3.0);

    for (int i = 0; i < 8; i++) {
      if (float(i) >= uFxCount) break;
      vec4 meta = uFxMeta[i];
      if (abs(meta.x - 5.0) > 0.25) continue;

      float opacity = meta.y;
      if (opacity < 0.005) continue;

      vec4 dep = uFxDepth[i];
      vec4 colP = uFxColor[i];  // (modeCode 0..2, ampRad, swayNorm, freq)
      vec4 p1 = uFxParam1[i];   // (pivotU, pivotV, phase, 0)

      vec2 pivotUv = p1.xy;
      vec2 relUv = hitUv - pivotUv;
      if (dot(relUv, relUv) > 0.45) continue;

      vec2 d = vec2(relUv.x * aspectComp, relUv.y);
      float t = uTime * meta.w;
      float freq = colP.w;
      float phase = p1.z;
      float wave =
        0.78 * sin(6.2831853 * freq * t + phase) +
        0.22 * sin(6.2831853 * freq * 1.73 * t + phase * 1.4);

      vec2 rawDisp = vec2(0.0);
      if (colP.x < 0.5) {
        // 0: pendulum (rigid isotropic rotation around anchor hook; strictly 0 at pivot and above hook)
        float belowPivot = 1.0 - smoothstep(-0.015, 0.015, d.y);
        float angleRad = (colP.y + colP.z * 3.0) * wave * opacity * belowPivot;
        float ca = cos(-angleRad);
        float sa = sin(-angleRad);
        vec2 rotD = vec2(d.x * ca - d.y * sa, d.x * sa + d.y * ca);
        vec2 targetUv = pivotUv + vec2(rotD.x / aspectComp, rotD.y);
        rawDisp = targetUv - hitUv;
      } else if (colP.x < 1.5) {
        // 1: bend (cantilever flex growing smoothly away from anchor)
        float r = length(d);
        float flex = pow(min(r * 2.4, 1.0), 1.6);
        float shiftX = (colP.y * 0.45 + colP.z) * wave * opacity * flex;
        rawDisp = vec2(-shiftX / aspectComp, 0.0);
      } else {
        // 2: breathe (gentle radial scale around pivot)
        float pulse = (colP.y * 0.35 + colP.z * 1.5) * wave * opacity;
        float sc = 1.0 - pulse;
        vec2 targetUv = pivotUv + vec2((d.x * sc) / aspectComp, d.y * sc);
        rawDisp = targetUv - hitUv;
      }

      float rawMag = length(rawDisp);
      vec2 dispUv = rawMag > 0.045 ? (rawDisp * (0.045 / rawMag)) : rawDisp;
      vec2 srcUv = clampToRect(hitUv + dispUv, bounds);

      float origMask = dep.w > 0.5 ? sampleFxSpatialMask(i, hitUv) : 1.0;
      float origZ = computeFxZCorridor(hitDepth, dep.x, dep.y, dep.z);
      float origPresence = origMask * origZ;

      float srcMask = dep.w > 0.5 ? sampleFxSpatialMask(i, srcUv) : 1.0;
      float srcDepth = texture2D(uDepthMap, srcUv).r;
      float srcZ = computeFxZCorridor(srcDepth, dep.x, dep.y, dep.z);
      float srcPresence = srcMask * srcZ;

      if (origPresence < 0.005 && srcPresence < 0.005) continue;

      // 1) Clean background infill where the swaying object moved AWAY from hitUv (prevents ghost double-edge)
      float vacated = smoothstep(0.02, 0.42, origPresence - srcPresence);
      if (vacated > 0.005) {
        vec2 stepDir = srcUv - hitUv;
        float stepLen = length(stepDir);
        vec2 unitDir = stepLen > 0.00002 ? (stepDir / stepLen) : vec2(1.0, 0.0);
        vec2 pA = clampToRect(hitUv + stepDir * 1.45 + unitDir * (uTexelSize * 2.8), bounds);
        vec2 pB = clampToRect(hitUv + stepDir * 2.35 + unitDir * (uTexelSize * 5.5), bounds);
        vec2 pC = clampToRect(hitUv + stepDir * 3.40 + unitDir * (uTexelSize * 9.0), bounds);
        float mA = dep.w > 0.5 ? sampleFxSpatialMask(i, pA) : 0.0;
        float mB = dep.w > 0.5 ? sampleFxSpatialMask(i, pB) : 0.0;
        vec2 cleanBgUv = mA < 0.06 ? pA : (mB < 0.06 ? pB : pC);
        float bgDepth = texture2D(uDepthMap, cleanBgUv).r;
        vec3 bgCol = sampleOptics(uColorMap, cleanBgUv, bgDepth, bounds);
        outCol = mix(outCol, bgCol, vacated);
        hitDepth = mix(hitDepth, bgDepth, vacated);
      }

      // 2) Composite swayed object pixels (strictly occluded if a closer foreground surface sits in front)
      if (srcPresence > 0.005) {
        float notOccluded = 1.0 - smoothstep(dep.y + dep.z * 0.5, dep.y + dep.z * 1.5, hitDepth) * (1.0 - origPresence);
        float alpha = clamp(srcPresence * notOccluded, 0.0, 1.0);
        vec3 swayedCol = sampleOptics(uColorMap, srcUv, srcDepth, bounds);
        outCol = mix(outCol, swayedCol, alpha);
        hitDepth = mix(hitDepth, srcDepth, alpha);
      }
    }

    return outCol;
  }
`;

export const GLSL_FX_CUSTOM_CANVAS = /* glsl */ `
  // Module 7: Z-Occluded Scripted Canvas2D Actors (exact POM parallax lock + per-pixel uDepthMap occlusion)
  vec3 applyCustomCanvasLayers(
    vec3 col,
    vec2 hitUv,
    float hitDepth
  ) {
    if (uCustomCanvasCount < 0.5) return col;
    vec3 outCol = col;

    for (int c = 0; c < 2; c++) {
      if (float(c) >= uCustomCanvasCount) break;
      vec4 meta = uCustomCanvasMeta[c];
      if (meta.x < 0.5 || meta.y < 0.005) continue;

      vec4 dep = uCustomCanvasDepth[c];
      float zMask = computeFxZCorridor(hitDepth, dep.x, dep.y, dep.z);
      if (zMask < 0.005) continue;

      float sMask = 1.0;
      if (meta.w > 0.5) {
        vec4 cm = texture2D(uCustomCanvasMaskTex, hitUv);
        sMask = c == 0 ? cm.r : cm.g;
        if (sMask < 0.005) continue;
      }

      vec4 actor = c == 0
        ? texture2D(uCustomCanvasTex0, hitUv)
        : texture2D(uCustomCanvasTex1, hitUv);
      float alpha = clamp(actor.a * meta.y * zMask * sMask, 0.0, 1.0);
      if (alpha < 0.004) continue;
      outCol = blendFxColor(outCol, srgbToLinear(actor.rgb), alpha, meta.z);
    }

    return outCol;
  }
`;

export const DEPTH_PARTICLE_VERTEX_SHADER = /* glsl */ `
  attribute float aScale;
  attribute float aPhase;
  attribute float aDepthNorm; // normalized [0..1] depth seed within layer's depthRange

  uniform float uTime;
  uniform float uPreset;      // 0=dust, 1=rain, 2=snow, 3=embers, 4=petals
  uniform float uPixelRatio;
  uniform vec2 uBounds;       // visible plane width, height in world units
  uniform vec2 uDepthRange;   // (minDepth, maxDepth)
  uniform vec2 uVelocity;     // (vx, vy) in normalized frame/sec (+y = downward in top-left convention)
  uniform float uTurbulence;
  uniform float uSizeScale;
  uniform float uOpacity;
  uniform vec4 uEmitter;      // (cx, cy, rx, ry) in top-left [0..1] image space (rx<=0 means full frame)
  uniform vec2 uCropScale;
  uniform vec2 uCropOffset;
  uniform vec2 uParallaxOffset;
  uniform float uDepthScale;
  uniform float uConvergence;

  varying float vAlpha;
  varying float vPreset;
  varying float vPhase;
  varying float vDepth;
  varying vec2 vSourceUv;

  void main() {
    vPreset = uPreset;
    vPhase = aPhase;

    // Distribute each particle smoothly across the layer's authored 3D depth corridor
    float pDepth = mix(uDepthRange.x, uDepthRange.y, aDepthNorm);
    vDepth = pDepth;

    // Position seed stored in [0..1] x [0..1] top-left image UV space
    vec2 seed = position.xy + 0.5;
    vec2 imgPos;

    if (uEmitter.z > 0.01) {
      // Constrain particle lifecycle around emitter/zone box in top-left image space
      vec2 span = vec2(uEmitter.z * 2.0, uEmitter.w * 2.0);
      vec2 origin = vec2(uEmitter.x - uEmitter.z, uEmitter.y - uEmitter.w);
      vec2 local = seed;
      local.x = fract(local.x + (uTime * uVelocity.x) / max(0.08, span.x) + sin(uTime * (0.85 + fract(aPhase * 1.9)) + aPhase * 5.0) * uTurbulence * 0.14);
      local.y = fract(local.y + (uTime * uVelocity.y) / max(0.08, span.y));
      imgPos = origin + local * span;
      // Soft radial fade at emitter perimeter
      vec2 normRad = (imgPos - uEmitter.xy) / max(vec2(0.02), uEmitter.zw);
      float emFade = 1.0 - smoothstep(0.55, 1.02, length(normRad));
      vAlpha = uOpacity * emFade;
    } else {
      // Full-frame lifecycle (spatial mask / polygon / comic panel still clips in fragment shader)
      float speedVar = 0.72 + fract(aPhase * 1.73) * 0.56;
      imgPos.x = fract(seed.x + uTime * uVelocity.x * speedVar + sin(uTime * (0.9 + fract(aPhase * 2.1)) + aPhase * 4.7) * uTurbulence * 0.055);
      imgPos.y = fract(seed.y + uTime * uVelocity.y * speedVar);
      vAlpha = uOpacity;
    }

    // Subtle organic twinkle for dust / embers / snow
    if (uPreset < 0.5 || uPreset > 2.5) {
      vAlpha *= 0.62 + 0.38 * sin(uTime * 2.4 + aPhase * 6.2831);
    } else if (uPreset >= 1.5 && uPreset < 2.5) {
      vAlpha *= 0.75 + 0.25 * sin(uTime * 1.3 + aPhase * 4.0);
    }

    // Convert top-left image UV -> WebGL bottom-left UV
    vec2 srcUv = vec2(imgPos.x, 1.0 - imgPos.y);
    vSourceUv = srcUv;

    // Apply matching 2.5D parallax shift proportional to (pDepth - uConvergence) so particles lock into 3D space!
    vec2 parShift = -uParallaxOffset * (pDepth - uConvergence) * (uDepthScale * 0.085) * uCropScale;
    vec2 shiftedSrcUv = srcUv + parShift;

    // Project from source UV into visible cropped matte UV [0..1]
    vec2 matteUv = (shiftedSrcUv - uCropOffset) / max(vec2(0.001), uCropScale);

    // Smooth fade at visible matte border so nothing pokes out into black letterboxing
    float edgeX = smoothstep(0.0, 0.06, matteUv.x) * smoothstep(1.0, 0.94, matteUv.x);
    float edgeY = smoothstep(0.0, 0.06, matteUv.y) * smoothstep(1.0, 0.94, matteUv.y);
    vAlpha *= edgeX * edgeY;

    vec3 worldPos = vec3((matteUv.x - 0.5) * uBounds.x, (matteUv.y - 0.5) * uBounds.y, 0.02);
    vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
    gl_Position = projectionMatrix * mvPos;

    // Perspective depth sizing: closer particles appear slightly larger
    float depthSizeBoost = 0.72 + 0.68 * pDepth;
    float baseSize = 11.5;
    if (uPreset >= 0.5 && uPreset < 1.5) baseSize = 16.5;      // rain streak
    else if (uPreset >= 1.5 && uPreset < 2.5) baseSize = 13.5; // snow
    else if (uPreset >= 2.5 && uPreset < 3.5) baseSize = 14.5; // embers
    else if (uPreset >= 3.5) baseSize = 15.5;                  // petals

    gl_PointSize = clamp((baseSize * aScale * uSizeScale * depthSizeBoost * uPixelRatio) / max(0.8, -mvPos.z), 2.5, 52.0);
  }
`;

export const DEPTH_PARTICLE_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform sampler2D uDepthMap;
  uniform sampler2D uParticleMaskTex;
  uniform float uMaskChannel;     // 0=R, 1=G, 2=B, 3=A
  uniform float uHasSpatialMask;  // 1.0 if polygon/rect/maskUrl confinement active
  uniform float uSoftDepthFade;   // Soft depth fade bandwidth against uDepthMap
  uniform vec3 uPrimaryColor;
  uniform vec3 uSecondaryColor;
  uniform float uLightBoost;
  uniform float uLightCount;
  uniform vec4 uLightSources[4];  // (u, v, radius, intensity)
  uniform vec3 uLightColors[4];
  uniform float uPanelCount;
  uniform vec4 uPanelRects[4];    // Zero comic-gutter bleed enforcement (ADR-0004)

  varying float vAlpha;
  varying float vPreset;
  varying float vPhase;
  varying float vDepth;
  varying vec2 vSourceUv;

  float readMaskChannel(vec2 uv) {
    vec4 m = texture2D(uParticleMaskTex, clamp(uv, vec2(0.001), vec2(0.999)));
    if (uMaskChannel < 0.5) return m.r;
    if (uMaskChannel < 1.5) return m.g;
    if (uMaskChannel < 2.5) return m.b;
    return m.a;
  }

  void main() {
    if (vAlpha < 0.004) discard;
    if (vSourceUv.x < 0.0 || vSourceUv.x > 1.0 || vSourceUv.y < 0.0 || vSourceUv.y > 1.0) discard;

    // 1. Enforce zero comic-gutter bleed when multi-panel comic mode is active (ADR-0004)
    if (uPanelCount > 0.5) {
      bool inPanel = false;
      for (int k = 0; k < 4; k++) {
        if (float(k) >= uPanelCount) break;
        vec4 r = uPanelRects[k];
        if (vSourceUv.x >= r.x + 0.003 && vSourceUv.x <= r.z - 0.003 &&
            vSourceUv.y >= r.y + 0.003 && vSourceUv.y <= r.w - 0.003) {
          inPanel = true;
          break;
        }
      }
      if (!inPanel) discard;
    }

    // 2. Spatial mask / polygon / maskUrl confinement
    float spatialMask = uHasSpatialMask > 0.5 ? readMaskChannel(vSourceUv) : 1.0;
    if (spatialMask < 0.01) discard;

    // 3. Soft Depth Fade occlusion against uDepthMap (particles behind foreground cleanly disappear!)
    float sceneDepth = texture2D(uDepthMap, clamp(vSourceUv, vec2(0.002), vec2(0.998))).r;
    float depthDiff = vDepth - sceneDepth;
    float softOcclusion = smoothstep(-uSoftDepthFade, uSoftDepthFade * 0.5, depthDiff);
    if (softOcclusion < 0.01) discard;

    // 4. Procedural cinema particle sprite
    vec2 c = gl_PointCoord - 0.5;
    float shapeAlpha = 0.0;
    vec3 color = uPrimaryColor;

    if (vPreset < 0.5) {
      // 0: sunlit dust mote
      float d = length(c);
      shapeAlpha = pow(smoothstep(0.5, 0.0, d), 2.1);
      color = mix(uSecondaryColor, uPrimaryColor, smoothstep(0.45, 0.0, d));
    } else if (vPreset < 1.5) {
      // 1: angled cinema rain streak
      float x = abs(c.x + c.y * 0.16);
      float y = abs(c.y);
      shapeAlpha = smoothstep(0.075, 0.012, x) * smoothstep(0.48, 0.08, y);
      color = mix(uSecondaryColor, uPrimaryColor, smoothstep(0.4, 0.0, y));
    } else if (vPreset < 2.5) {
      // 2: soft backlit snowflake bokeh dot
      float d = length(c);
      float core = smoothstep(0.30, 0.0, d);
      float halo = pow(smoothstep(0.5, 0.0, d), 2.0) * 0.65;
      shapeAlpha = core * 0.68 + halo;
      color = mix(uSecondaryColor, uPrimaryColor, core);
    } else if (vPreset < 3.5) {
      // 3: glowing amber/gold ember spark with hot core
      float d = length(c);
      float core = smoothstep(0.22, 0.0, d);
      float glow = pow(smoothstep(0.5, 0.0, d), 2.3);
      shapeAlpha = core * 0.88 + glow * 0.72;
      vec3 outerCol = mix(uSecondaryColor, uPrimaryColor, fract(vPhase));
      color = mix(outerCol, vec3(1.0, 0.96, 0.86), core);
    } else {
      // 4: fluttering botanical petal
      float ang = vPhase * 6.2831;
      mat2 rot = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
      vec2 pc = rot * c;
      float d = length(vec2(pc.x * 1.15, pc.y * 2.15));
      shapeAlpha = smoothstep(0.46, 0.12, d);
      color = mix(uSecondaryColor, uPrimaryColor, smoothstep(0.35, -0.2, pc.x));
    }

    // 5. Dynamic illumination boost when crossing scene light rays / point-light emitters
    if (uLightBoost > 0.01 && uLightCount > 0.5) {
      float accBoost = 0.0;
      vec3 lightTint = vec3(0.0);
      for (int i = 0; i < 4; i++) {
        if (float(i) >= uLightCount) break;
        vec4 ls = uLightSources[i];
        float dL = length(vSourceUv - ls.xy);
        float prox = 1.0 - smoothstep(0.0, max(0.05, ls.z * 1.15), dL);
        float contrib = prox * prox * ls.w;
        accBoost += contrib;
        lightTint += uLightColors[i] * contrib;
      }
      if (accBoost > 0.005) {
        vec3 avgTint = lightTint / accBoost;
        float boostAmt = clamp(accBoost * uLightBoost, 0.0, 1.85);
        color = mix(color, avgTint * 1.15, clamp(boostAmt * 0.45, 0.0, 0.65)) * (1.0 + boostAmt * 0.65);
        shapeAlpha *= 1.0 + clamp(boostAmt * 0.35, 0.0, 0.55);
      }
    }

    float finalAlpha = clamp(shapeAlpha * vAlpha * spatialMask * softOcclusion, 0.0, 0.96);
    if (finalAlpha < 0.005) discard;
    gl_FragColor = vec4(color, finalAlpha);
  }
`;
