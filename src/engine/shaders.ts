import {
  DEPTH_PARTICLE_FRAGMENT_SHADER,
  DEPTH_PARTICLE_VERTEX_SHADER,
  GLSL_FX_COMMON,
  GLSL_FX_CUSTOM_CANVAS,
  GLSL_FX_FLOW_MOTION,
  GLSL_FX_GOD_RAYS,
  GLSL_FX_POINT_LIGHT,
  GLSL_FX_PUPPET_SWAY,
  GLSL_FX_UNIFORMS,
  GLSL_FX_VOLUMETRIC_FOG,
} from './effects/glslModules';

export { DEPTH_PARTICLE_VERTEX_SHADER, DEPTH_PARTICLE_FRAGMENT_SHADER };

export const POM_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const POM_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform sampler2D uColorMap;
  uniform sampler2D uDepthMap;
  uniform sampler2D uInpaintedBgMap;
  uniform vec2 uParallaxOffset;
  uniform float uDepthScale;
  uniform float uConvergence;
  uniform float uDofAmount;
  uniform float uChromatic;
  uniform float uVignette;
  uniform float uUseInpaintBlend;
  uniform float uForegroundCut;
  uniform float uMidgroundCut;
  uniform float uOverlayMode; // 0=final, 1=grayscale, 2=heatmap, 3=split, 4=masks
  uniform float uSplitX;
  uniform float uSteps;
  uniform vec2 uTexelSize;
  uniform vec2 uCropScale;
  uniform vec2 uCropOffset;
  uniform float uPanelCount;
  uniform vec4 uPanelRects[4];   // (uMin, vMin, uMax, vMax) in WebGL UV space
  uniform vec2 uPanelOffsets[4]; // Per-panel independent parallax offset
  uniform float uTime;

  ${GLSL_FX_UNIFORMS}

  varying vec2 vUv;

  vec3 depthToHeatmap(float v) {
    v = clamp(v, 0.0, 1.0);
    if (v < 0.25) {
      return mix(vec3(0.05, 0.07, 0.18), vec3(0.20, 0.22, 0.55), v / 0.25);
    } else if (v < 0.55) {
      return mix(vec3(0.20, 0.22, 0.55), vec3(0.78, 0.42, 0.30), (v - 0.25) / 0.30);
    } else if (v < 0.85) {
      return mix(vec3(0.78, 0.42, 0.30), vec3(0.96, 0.81, 0.21), (v - 0.55) / 0.30);
    }
    return mix(vec3(0.96, 0.81, 0.21), vec3(1.0, 1.0, 0.96), (v - 0.85) / 0.15);
  }

  vec2 clampToRect(vec2 uv, vec4 bounds) {
    return clamp(uv, bounds.xy, bounds.zw);
  }

  ${GLSL_FX_COMMON}
  ${GLSL_FX_FLOW_MOTION}
  ${GLSL_FX_VOLUMETRIC_FOG}
  ${GLSL_FX_GOD_RAYS}
  ${GLSL_FX_POINT_LIGHT}

  // Hybrid Parallax Occlusion Mapping (Raymarching + Binary Refinement + Disocclusion Stretch Detection)
  vec4 raymarchPom(vec2 uv, vec2 shift, vec4 bounds) {
    float steps = max(6.0, uSteps);
    vec2 baseUv = uv + shift * (1.0 - uConvergence);
    vec2 stepUv = -shift / steps;

    vec2 currUv = baseUv;
    float currRayDepth = 1.0;
    float stepDepth = 1.0 / steps;
    float sampledDepth = texture2D(uDepthMap, clampToRect(currUv, bounds)).r;
    float prevSampled = sampledDepth;

    for (int i = 0; i < 18; i++) {
      if (float(i) >= steps) break;
      if (sampledDepth >= currRayDepth) break;
      prevSampled = sampledDepth;
      currUv += stepUv;
      currRayDepth -= stepDepth;
      sampledDepth = texture2D(uDepthMap, clampToRect(currUv, bounds)).r;
    }

    // Binary refinement along the last segment for razor-sharp foreground silhouettes
    vec2 prevUv = currUv - stepUv;
    float prevRay = currRayDepth + stepDepth;
    for (int b = 0; b < 5; b++) {
      vec2 midUv = 0.5 * (currUv + prevUv);
      float midRay = 0.5 * (currRayDepth + prevRay);
      float midSample = texture2D(uDepthMap, clampToRect(midUv, bounds)).r;
      if (midSample >= midRay) {
        currUv = midUv;
        currRayDepth = midRay;
      } else {
        prevUv = midUv;
        prevRay = midRay;
      }
    }

    vec2 safeHit = clampToRect(currUv, bounds);
    float hitDepth = texture2D(uDepthMap, safeHit).r;
    // Detect disocclusion strictly when a ray passes a foreground-cut silhouette into far background
    float depthDrop = max(0.0, prevSampled - hitDepth);
    float passedForeground = smoothstep(uForegroundCut - 0.08, uForegroundCut + 0.04, prevSampled);
    float landedBackground = 1.0 - smoothstep(uForegroundCut - 0.22, uForegroundCut - 0.06, hitDepth);
    float disocclusion = smoothstep(0.16, 0.38, depthDrop) * passedForeground * landedBackground;
    return vec4(safeHit, hitDepth, disocclusion);
  }

  // 12-tap Golden-Angle Spiral Depth-Aware Gather Bokeh in Scene-Referred Linear HDR Space
  // Prevents sharp foreground silhouettes from bleeding onto blurry backgrounds & blooms bright specular highlights
  vec3 sampleOptics(sampler2D tex, vec2 uv, float depthVal, vec4 bounds) {
    float signedCoc = (depthVal - uConvergence) * uDofAmount;
    float centerCoc = abs(signedCoc);
    vec2 chromaVec = (uv - 0.5) * (uChromatic * 0.007 * (0.35 + centerCoc * 1.3));

    if (centerCoc < 0.022) {
      float r = texture2D(tex, clampToRect(uv + chromaVec, bounds)).r;
      float g = texture2D(tex, clampToRect(uv, bounds)).g;
      float b = texture2D(tex, clampToRect(uv - chromaVec, bounds)).b;
      return srgbToLinear(vec3(r, g, b));
    }

    float radius = clamp(centerCoc * 6.5, 0.0, 13.5);
    vec2 px = uTexelSize * radius;

    vec3 centerLin = srgbToLinear(vec3(
      texture2D(tex, clampToRect(uv + chromaVec, bounds)).r,
      texture2D(tex, clampToRect(uv, bounds)).g,
      texture2D(tex, clampToRect(uv - chromaVec, bounds)).b
    ));
    vec3 acc = centerLin * 1.15;
    float wSum = 1.15;

    // 2-ring optical aperture kernel (inner 4 + outer 8 golden-angle distributed taps)
    for (int k = 0; k < 12; k++) {
      float fk = float(k);
      float ang = fk * 2.39996323; // Golden angle (~137.5 deg)
      float ring = sqrt((fk + 0.5) / 12.0);
      vec2 tapOff = vec2(cos(ang), sin(ang)) * ring;
      vec2 tapUv = clampToRect(uv + tapOff * px - chromaVec * (ring * 0.35), bounds);

      float tapDepth = texture2D(uDepthMap, tapUv).r;
      float tapCoc = abs(tapDepth - uConvergence) * uDofAmount;

      // McGuire / Jimenez Foreground-Bleed Guard:
      // - Closer neighbor contributes ONLY if it is itself defocused (sharp FG never smears onto blurry BG)
      // - Farther neighbor is gated by centerCoc (blurry BG never bleeds onto sharp FG)
      float depthDiff = tapDepth - depthVal;
      float wDepth = 1.0;
      if (depthDiff > 0.035) {
        wDepth = smoothstep(0.015, 0.09, tapCoc);
      } else if (depthDiff < -0.035) {
        wDepth = smoothstep(0.015, 0.08, centerCoc);
      }

      if (wDepth > 0.004) {
        vec3 tapLin = srgbToLinear(texture2D(tex, tapUv).rgb);
        // Optical aperture highlight bloom in Linear HDR space (lamps & glints form soft bokeh discs)
        float tapLuma = dot(tapLin, vec3(0.2126, 0.7152, 0.0722));
        float bokehBoost = 1.0 + smoothstep(0.50, 1.25, tapLuma) * clamp(centerCoc * 1.45, 0.0, 1.35);
        float w = wDepth * bokehBoost;
        acc += tapLin * w;
        wSum += w;
      }
    }
    return acc / max(0.0001, wSum);
  }

  ${GLSL_FX_PUPPET_SWAY}
  ${GLSL_FX_CUSTOM_CANVAS}

  void main() {
    // Centered object-fit: cover crop (for 9:16 Reels, 1:1, 16:9, or Cinema-Comic tour framing)
    vec2 croppedUv = vUv * uCropScale + uCropOffset;
    vec2 cropCenter = uCropOffset + uCropScale * 0.5;
    vec4 fullBounds = vec4(0.002, 0.002, 0.998, 0.998);

    // Multi-panel comic mode: keep comic gutters crisp & frozen while clamping each panel's parallax & VFX strictly inside its own frame
    vec4 activeBounds = fullBounds;
    vec2 activeParallax = uParallaxOffset;
    vec2 overscanCenter = cropCenter;
    vec2 panelScale = uCropScale;
    bool onStaticGutter = false;

    if (uPanelCount > 0.5) {
      bool foundPanel = false;
      for (int k = 0; k < 4; k++) {
        if (float(k) >= uPanelCount) break;
        vec4 r = uPanelRects[k];
        if (croppedUv.x >= r.x && croppedUv.x <= r.z && croppedUv.y >= r.y && croppedUv.y <= r.w) {
          vec2 pad = max(uTexelSize * 2.0, vec2(0.003));
          activeBounds = vec4(r.xy + pad, max(r.xy + pad, r.zw - pad));
          activeParallax = uPanelOffsets[k];
          overscanCenter = 0.5 * (r.xy + r.zw);
          panelScale = max(vec2(0.15), r.zw - r.xy);
          foundPanel = true;
          break;
        }
      }
      if (!foundPanel) {
        onStaticGutter = true;
      }
    }

    float overscan = onStaticGutter ? 1.0 : (1.0 + abs(uDepthScale) * 0.11);
    vec2 scaledUv = (croppedUv - overscanCenter) / overscan + overscanCenter;
    scaledUv = clampToRect(scaledUv, activeBounds);

    float rawDepth = texture2D(uDepthMap, scaledUv).r;

    if (uOverlayMode > 0.5 && uOverlayMode < 1.5) {
      gl_FragColor = vec4(vec3(rawDepth), 1.0);
      return;
    }

    if (uOverlayMode >= 1.5 && uOverlayMode < 2.5) {
      gl_FragColor = vec4(depthToHeatmap(rawDepth), 1.0);
      return;
    }

    if (uOverlayMode >= 3.5 && uOverlayMode < 4.5) {
      // Diagnostic Mask & Depth-Slice Inspection Mode (?overlay=masks):
      // Dims source photo and tints FG/MID/BG depth corridors with crisp iso-depth contour lines
      vec3 baseImg = texture2D(uColorMap, scaledUv).rgb;
      float dR = texture2D(uDepthMap, clampToRect(scaledUv + vec2(uTexelSize.x * 2.0, 0.0), activeBounds)).r;
      float dL = texture2D(uDepthMap, clampToRect(scaledUv - vec2(uTexelSize.x * 2.0, 0.0), activeBounds)).r;
      float dU = texture2D(uDepthMap, clampToRect(scaledUv + vec2(0.0, uTexelSize.y * 2.0), activeBounds)).r;
      float dD = texture2D(uDepthMap, clampToRect(scaledUv - vec2(0.0, uTexelSize.y * 2.0), activeBounds)).r;
      float depthGrad = length(vec2(dR - dL, dU - dD));

      vec3 bgTint = vec3(0.20, 0.45, 0.90);
      vec3 midTint = vec3(0.14, 0.76, 0.66);
      vec3 fgTint = vec3(0.95, 0.62, 0.20);

      float midMask = smoothstep(uMidgroundCut - 0.025, uMidgroundCut + 0.025, rawDepth);
      float fgMask = smoothstep(uForegroundCut - 0.025, uForegroundCut + 0.025, rawDepth);
      vec3 sliceCol = mix(bgTint, midTint, midMask);
      sliceCol = mix(sliceCol, fgTint, fgMask);

      float fgIso = 1.0 - smoothstep(0.0, 0.022, abs(rawDepth - uForegroundCut));
      float midIso = 1.0 - smoothstep(0.0, 0.020, abs(rawDepth - uMidgroundCut));
      float silhouetteEdge = smoothstep(0.08, 0.22, depthGrad);

      vec3 viz = mix(baseImg * 0.46, sliceCol, 0.36);
      viz = mix(viz, vec3(0.37, 0.92, 0.83), midIso * 0.85);
      viz = mix(viz, vec3(0.98, 0.80, 0.36), max(fgIso, silhouetteEdge * 0.7));
      gl_FragColor = vec4(viz, 1.0);
      return;
    }

    if (uOverlayMode >= 4.5) {
      // Diagnostic Surface Normals Inspection Mode (?overlay=normals):
      vec3 n = sampleSurfaceNormal(scaledUv, activeBounds, 1.25);
      gl_FragColor = vec4(n * 0.5 + 0.5, 1.0);
      return;
    }

    vec3 finalCol;
    if (onStaticGutter) {
      // Comic gutter: zero parallax, zero VFX bleed (ADR-0004)
      finalCol = srgbToLinear(texture2D(uColorMap, clampToRect(croppedUv, fullBounds)).rgb);
    } else {
      // 1. Physically restrained cinema parallax scale proportional to active frame/panel span
      vec2 shift = activeParallax * (uDepthScale * 0.095) * min(uCropScale, panelScale);
      vec4 hit = raymarchPom(scaledUv, shift, activeBounds);

      // 2. Dual-Phase Flowmap UV Warping (strictly inside masked flow-motion zones; 0 distortion on architecture)
      float flowBlend = 0.0;
      float flowActive = 0.0;
      vec4 flowOff = evaluateFlowMotion(hit.xy, hit.z, activeBounds, flowBlend, flowActive);
      if (flowActive > 0.005) {
        vec2 uv0 = clampToRect(hit.xy + flowOff.xy, activeBounds);
        vec2 uv1 = clampToRect(hit.xy + flowOff.zw, activeBounds);
        // Protect sharp foreground edges from bleeding into flowing background pixels
        float d0 = texture2D(uDepthMap, uv0).r;
        float d1 = texture2D(uDepthMap, uv1).r;
        if (abs(d0 - hit.z) > 0.16) uv0 = hit.xy;
        if (abs(d1 - hit.z) > 0.16) uv1 = hit.xy;
        vec3 col0 = sampleOptics(uColorMap, uv0, hit.z, activeBounds);
        vec3 col1 = sampleOptics(uColorMap, uv1, hit.z, activeBounds);
        finalCol = mix(col0, col1, flowBlend);
      } else {
        finalCol = sampleOptics(uColorMap, hit.xy, hit.z, activeBounds);
      }

      // 3. Seamless disocclusion inpaint fill strictly at foreground-to-background tear edges
      if (uUseInpaintBlend > 0.5 && hit.w > 0.01) {
        vec3 inpaintedCol = sampleOptics(uInpaintedBgMap, hit.xy, hit.z, activeBounds);
        finalCol = mix(finalCol, inpaintedCol, hit.w * 0.85);
      }

      // 3.5 Anchored Puppet-Sway (pendulum / bend / breathe) strictly inside SlimSAM/spatial mask & depth corridor
      float effectiveDepth = hit.z;
      if (uFxCount > 0.5) {
        finalCol = applyPuppetSway(finalCol, hit.xy, effectiveDepth, activeBounds);
      }

      // 3.8 Z-Occluded Scripted Canvas2D Actors (exact POM parallax lock + per-pixel uDepthMap occlusion)
      if (uCustomCanvasCount > 0.5) {
        finalCol = applyCustomCanvasLayers(finalCol, hit.xy, effectiveDepth);
      }

      // 4. Modular Z-Depth Occluded VFX Compositing Stack (volumetric-fog, god-rays, point-light)
      if (uFxCount > 0.5) {
        for (int i = 0; i < 8; i++) {
          if (float(i) >= uFxCount) break;
          float fxType = uFxMeta[i].x;
          if (fxType > 0.5 && fxType < 1.5) {
            finalCol = applyVolumetricFog(finalCol, hit.xy, effectiveDepth, activeBounds, i);
          } else if (fxType >= 1.5 && fxType < 2.5) {
            finalCol = applyGodRays(finalCol, hit.xy, effectiveDepth, activeBounds, i);
          } else if (fxType >= 2.5 && fxType < 3.5) {
            finalCol = applyPointLight(finalCol, hit.xy, effectiveDepth, activeBounds, i);
          }
        }
      }
    }

    // Subtle cinema vignette in linear space
    float dist = length((vUv - 0.5) * vec2(1.15, 1.0));
    float vig = 1.0 - smoothstep(0.42, 0.98, dist) * (uVignette * 0.52);
    finalCol *= vig;

    // Scene-Referred Linear HDR -> Filmic Highlight Rolloff -> Display sRGB
    vec3 displayCol = linearToSrgb(applyFilmicHighlightRolloff(finalCol));

    if (uOverlayMode >= 2.5 && uOverlayMode < 3.5) {
      if (vUv.x < uSplitX) {
        displayCol = mix(texture2D(uColorMap, scaledUv).rgb, depthToHeatmap(rawDepth), 0.72);
      }
      float line = 1.0 - smoothstep(0.0, 0.003, abs(vUv.x - uSplitX));
      displayCol = mix(displayCol, vec3(0.90, 0.60, 0.22), line);
    }

    gl_FragColor = vec4(displayCol, 1.0);
  }
`;

export const LDI_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const LDI_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform sampler2D uLayerMap;
  uniform sampler2D uDepthMap;
  uniform float uLayerDepth;
  uniform float uConvergence;
  uniform float uDofAmount;
  uniform float uChromatic;
  uniform float uVignette;
  uniform float uIsExploded;
  uniform float uShowRawHoleChecker;
  uniform vec2 uTexelSize;
  uniform vec2 uCropScale;
  uniform vec2 uCropOffset;

  varying vec2 vUv;

  vec2 clampSafeUv(vec2 uv) {
    return clamp(uv, vec2(0.001), vec2(0.999));
  }

  vec3 ldiSrgbToLinear(vec3 c) {
    vec3 safe = max(c, vec3(0.0));
    return mix(safe / 12.92, pow((safe + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), safe));
  }

  vec3 ldiLinearToSrgb(vec3 c) {
    vec3 safe = clamp(c, 0.0, 1.0);
    return mix(safe * 12.92, 1.055 * pow(safe, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), safe));
  }

  void main() {
    vec2 sampleUv = clampSafeUv(vUv * uCropScale + uCropOffset);
    vec4 baseSample = texture2D(uLayerMap, sampleUv);

    // When showing exploded view or raw disocclusion holes on the background plane,
    // render a subtle technical dark checkerboard wherever the hole was left unfilled
    if (uShowRawHoleChecker > 0.5 && baseSample.a < 0.08) {
      vec2 grid = floor(vUv * vec2(48.0, 27.0));
      float checker = mod(grid.x + grid.y, 2.0);
      vec3 holeColor = mix(vec3(0.09, 0.10, 0.13), vec3(0.16, 0.12, 0.08), checker);
      gl_FragColor = vec4(holeColor, 0.94);
      return;
    }

    if (baseSample.a < 0.015) {
      discard;
    }

    float coc = abs(uLayerDepth - uConvergence) * uDofAmount * (1.0 - uIsExploded * 0.75);
    vec2 chroma = (vUv - 0.5) * (uChromatic * 0.007 * (0.35 + coc)) * uCropScale;

    vec3 col;
    if (coc < 0.025) {
      float r = texture2D(uLayerMap, clampSafeUv(sampleUv + chroma)).r;
      float g = baseSample.g;
      float b = texture2D(uLayerMap, clampSafeUv(sampleUv - chroma)).b;
      col = ldiSrgbToLinear(vec3(r, g, b));
    } else {
      vec2 px = uTexelSize * (coc * 5.2);
      vec3 cLin = ldiSrgbToLinear(baseSample.rgb);
      vec3 accRgb = cLin * (baseSample.a * 1.15);
      float accW = baseSample.a * 1.15;
      for (int k = 0; k < 8; k++) {
        float fk = float(k);
        float ang = fk * 2.39996323;
        float ring = sqrt((fk + 0.5) / 8.0);
        vec4 tap = texture2D(uLayerMap, clampSafeUv(sampleUv + vec2(cos(ang), sin(ang)) * (ring * px)));
        if (tap.a > 0.02) {
          vec3 tLin = ldiSrgbToLinear(tap.rgb);
          float luma = dot(tLin, vec3(0.2126, 0.7152, 0.0722));
          float w = tap.a * (1.0 + smoothstep(0.55, 1.25, luma) * coc * 1.2);
          accRgb += tLin * w;
          accW += w;
        }
      }
      col = accRgb / max(0.001, accW);
    }

    // Subtle cinema vignette (disabled in exploded 3D stack view for clean plate inspection)
    if (uIsExploded < 0.5) {
      float dist = length((vUv - 0.5) * vec2(1.12, 1.0));
      float vig = 1.0 - smoothstep(0.45, 1.02, dist) * (uVignette * 0.52);
      col *= vig;
    }

    vec3 displayCol = ldiLinearToSrgb(col);
    if (uIsExploded >= 0.5) {
      // Hairline studio plate border in 3D exploded layer inspection mode
      float borderX = min(vUv.x, 1.0 - vUv.x);
      float borderY = min(vUv.y, 1.0 - vUv.y);
      float edge = 1.0 - smoothstep(0.002, 0.006, min(borderX, borderY));
      displayCol = mix(displayCol, vec3(0.90, 0.60, 0.22), edge * 0.65);
    }

    gl_FragColor = vec4(displayCol, baseSample.a);
  }
`;
