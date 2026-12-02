export type WorkspaceTab = 'scene' | 'masks' | 'comic' | 'layers' | 'depth' | 'techniques';

export type RenderPipelineMode = 'pom' | 'ldi' | 'exploded';

export type FrameAspectPreset = 'original' | '9:16' | '1:1' | '16:9';

export type DepthSourceKind = 'blueprint' | 'ai-onnx' | 'external-png' | 'painted';

export type ComicPlaybackMode = 'off' | 'living-page' | 'cinema-tour';

export type ComicLayoutPreset = 'auto' | 'split-2-v' | 'split-2-h' | 'split-3-v';

export interface ComicPanelRect {
  id: string;
  label: string;
  /** Normalized left edge [0..1] */
  x: number;
  /** Normalized top edge [0..1] (image top = 0, bottom = 1) */
  y: number;
  /** Normalized width (0..1] */
  w: number;
  /** Normalized height (0..1] */
  h: number;
}

export interface ComicDetectionResult {
  detected: boolean;
  confidence: number;
  orientation: 'vertical' | 'horizontal' | 'grid' | 'single';
  panels: ComicPanelRect[];
}

export interface ComicTourCameraState {
  activePanelIndex: number;
  cropScaleX: number;
  cropScaleY: number;
  cropOffsetX: number;
  cropOffsetY: number;
  transitionAlpha: number;
}

export type CameraMotionPreset =
  | 'orbit'
  | 'dolly-zoom'
  | 'truck'
  | 'ken-burns'
  | 'breathe'
  | 'pointer';

export type AtmosphereMode = 'none' | 'dust' | 'mist' | 'rain' | 'snow' | 'embers';

export type VideoExportFormat = 'mp4' | 'webm';

export type InpaintAlgorithm = 'multipass' | 'mirror' | 'none';

export type DepthViewOverlay = 'final' | 'grayscale' | 'heatmap' | 'split' | 'masks' | 'normals';

export type DepthBrushTool = 'near' | 'far' | 'smooth';

export type EffectBlendMode = 'normal' | 'screen' | 'add' | 'soft-light';

export type ParticlePresetKind = 'dust' | 'rain' | 'snow' | 'embers' | 'petals';

export interface EffectEmitterSpec {
  /** Normalized horizontal center [0..1] (top-left image space) */
  x: number;
  /** Normalized vertical center [0..1] (top-left image space) */
  y: number;
  /** Horizontal radius [0.02..1] */
  rx: number;
  /** Vertical radius [0.02..1] */
  ry: number;
  /** Soft falloff feather [0..1] (default 0.45) */
  feather?: number;
}

export interface EffectRectBounds {
  x: number;
  y: number;
  w: number;
  h: number;
  feather?: number;
}

export interface BaseSceneEffectLayer {
  id: string;
  label: string;
  enabled?: boolean;
  /** Depth occlusion corridor [minDepth, maxDepth] in [0..1] (0 = far background, 1 = near foreground) */
  depthRange: readonly [number, number];
  /** Soft Z-occlusion feather width (default 0.06) */
  depthFeather?: number;
  /** Optional normalized polygon confinement [[x, y], ...] in top-left [0..1] image space */
  polygon?: ReadonlyArray<readonly [number, number]>;
  /** Softness of polygon boundary feather in normalized UV (default 0.03) */
  polygonFeather?: number;
  /** Optional elliptical spatial emitter/zone confinement */
  emitter?: EffectEmitterSpec;
  /** Optional rectangular spatial bounds confinement */
  rect?: EffectRectBounds;
  /** Optional external grayscale/alpha PNG mask path (e.g. SlimSAM / RMBG output) */
  maskUrl?: string;
  /** Primary effect hex color (e.g. "#84a4cf") */
  color?: string;
  /** Layer opacity [0..1] */
  opacity?: number;
  /** Compositing blend mode */
  blendMode?: EffectBlendMode;
  /** Animation speed multiplier */
  speed?: number;
}

export interface VolumetricFogEffect extends BaseSceneEffectLayer {
  type: 'volumetric-fog';
  /** Fog thickness [0..1.5] */
  density?: number;
  /** FBM noise frequency scale [1..12] */
  scale?: number;
  /** Drift velocity [vx, vy] in UV/sec */
  wind?: readonly [number, number];
  /** Nuke-style foreground silhouette edge light wrap [0..1] */
  lightWrap?: number;
  /** Scene shadow black-level floor hex (e.g. "#03050a") so fog preserves deep darks */
  blackLevel?: string;
  /** Subtle photographic film grain amount [0..0.15] */
  grain?: number;
  /** Domain warp turbulence [0..1] */
  turbulence?: number;
}

export interface GodRaysEffect extends BaseSceneEffectLayer {
  type: 'god-rays';
  /** Actual light source origin [x, y] in normalized top-left image coords */
  origin: readonly [number, number];
  /** Exponential radial scattering decay [0.80..0.99] */
  decay?: number;
  /** Ray cone width/spread [0.15..1.5] */
  spread?: number;
  /** Angular beam frequency / ray count [2..16] */
  rayCount?: number;
  /** Scattering sample weight [0.1..2.0] */
  weight?: number;
  /** Animated atmospheric shimmer [0..1] */
  shimmer?: number;
}

export interface PointLightEffect extends BaseSceneEffectLayer {
  type: 'point-light';
  /** Light emitter center [x, y] in normalized top-left image coords */
  origin: readonly [number, number];
  /** Illumination falloff radius in normalized UV [0.05..0.9] */
  radius?: number;
  /** Relighting brightness multiplier [0.05..2.5] */
  intensity?: number;
  /** 3D depth Z of the light source in [0..1] (defaults to depthRange midpoint) */
  lightZ?: number;
  /** Organic flame/lamp flicker amplitude [0..1] */
  flicker?: number;
  /** Flicker frequency multiplier [0.3..8] */
  flickerSpeed?: number;
  /** Depth-to-Normal / Neural Normal relighting weight [0..2.5] */
  normalStrength?: number;
  /** Direct volumetric halo around emitter core [0..1.5] */
  coreGlow?: number;
  /** Depth-aware screen-space cast shadow strength [0..1] (default 0.48) */
  shadowStrength?: number;
  /** Penumbra softness for screen-space depth shadow raymarching [0.015..0.25] (default 0.06) */
  shadowSoftness?: number;
  /** Subtle Fresnel/Blinn-Phong surface specular sheen [0..1.5] (default 0.28) */
  specularStrength?: number;
}

export interface FlowMotionEffect extends BaseSceneEffectLayer {
  type: 'flow-motion';
  /** Flow travel direction vector [dx, dy] */
  direction?: readonly [number, number];
  /** UV displacement amplitude [0.001..0.045] */
  strength?: number;
  /** Dual-Phase seamless loop period in seconds [1.5..14] */
  cycleSec?: number;
  /** Flow noise spatial frequency [1..12] */
  noiseScale?: number;
  /** Secondary curl turbulence [0..1] */
  turbulence?: number;
}

export interface DepthParticlesEffect extends BaseSceneEffectLayer {
  type: 'depth-particles';
  preset: ParticlePresetKind;
  /** Particle count [6..120] */
  count?: number;
  /** Particle visual size scale [0.3..3.0] */
  size?: number;
  /** Base drift velocity [vx, vy] in normalized frame units/sec (+y = downward for rain/snow, upward for embers) */
  velocity?: readonly [number, number];
  /** Organic curl/sway amplitude [0..1] */
  turbulence?: number;
  /** Soft Depth Fade bandwidth against uDepthMap [0.02..0.28] */
  softDepthFade?: number;
  /** Illumination boost multiplier when crossing scene point-lights / god-rays [0..2.5] */
  lightBoost?: number;
  /** Optional secondary color for gradient/core tint */
  secondaryColor?: string;
}

export interface CustomCanvasEffect extends BaseSceneEffectLayer {
  type: 'custom-canvas';
  /** Registered deterministic Canvas2D script ID (see src/scenes/scripts/registry.ts) */
  scriptId: string;
  /** Optional offscreen canvas longest-edge resolution in px (default 640, clamped 128..768) */
  resolution?: number;
  /** Optional script-specific JSON parameters */
  params?: Record<string, unknown>;
}

export type PuppetSwayMode = 'pendulum' | 'bend' | 'breathe';

export interface PuppetSwayEffect extends BaseSceneEffectLayer {
  type: 'puppet-sway';
  /** Anchored pivot point [x, y] in normalized top-left [0..1] image space (strictly 0 displacement at pivot) */
  pivot: readonly [number, number];
  /** Deformation kinematics: rigid rotation ('pendulum'), cantilever flex ('bend'), or radial pulse ('breathe') */
  mode: PuppetSwayMode;
  /** Peak angular sway in degrees for pendulum/bend (default 2.2, clamped 0..18) */
  amplitudeDeg?: number;
  /** Optional peak linear sway in reference 1080p pixels (default 0, clamped 0..48) */
  swayPx?: number;
  /** Oscillation frequency in Hz (default 0.28, clamped 0.05..4.0) */
  frequency?: number;
  /** Initial phase offset in radians (default 0) */
  phase?: number;
}

export type SceneEffectLayer =
  | VolumetricFogEffect
  | GodRaysEffect
  | PointLightEffect
  | FlowMotionEffect
  | DepthParticlesEffect
  | CustomCanvasEffect
  | PuppetSwayEffect;

export interface DepthRegionSpec {
  label: string;
  layer: 'foreground' | 'midground' | 'background';
  shape: 'ellipse' | 'rect' | 'polygon';
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  /** Optional normalized polygon vertices [[x,y], ...] when shape === 'polygon' */
  points?: ReadonlyArray<readonly [number, number]>;
  /** Top/primary normalized depth (0 = far, 1 = near) */
  depth: number;
  /** Optional bottom depth for smooth receding perspective surfaces (floors, tables, walls) */
  depthBottom?: number;
  softness: number;
  /** Optional luminance upper bound (0..1) so dark foreground structures don't swallow bright background windows/sky */
  lumaMax?: number;
  /** Optional luminance lower bound (0..1) */
  lumaMin?: number;
  /** Optional excess-green foliage gate (g - (0.56*r + 0.44*b)) */
  greenMin?: number;
  /** Optional minimum HSV saturation (0..1) so vibrant objects separate from neutral gray backgrounds */
  satMin?: number;
  /** Optional universal RGB color key ([r,g,b] in 0..1 or 0..255) for arbitrary hue-based object matting */
  colorTarget?: readonly [number, number, number];
  /** Euclidean RGB tolerance (0..1, default 0.25) used with colorTarget */
  colorTolerance?: number;
  /** When true, matches pixels DIFFERENT from colorTarget (ideal for excluding a known sky/wall color!) */
  invertColorTarget?: boolean;
  /** Enable automatic foreground-vs-surrounding-sky silhouette matting (for outdoor silhouettes against bright sky/mist) */
  autoSkyMatte?: boolean;
}

export interface SceneDepthBlueprint {
  horizonY: number;
  groundSlope: number;
  edgeWeight: number;
  /** Optional horizontal depth tilt (positive = left side closer than right, useful for angled room interiors) */
  horizontalTilt?: number;
  /** Optional Guided Filter radius in processing pixels (default 6) */
  guidedRadius?: number;
  /** Optional Guided Filter regularization eps (default 0.004) */
  guidedEps?: number;
  regions: DepthRegionSpec[];
}

export interface StudioScenePreset {
  id: string;
  order?: number;
  title: string;
  category: string;
  imageUrl: string;
  /** Optional pre-computed grayscale depth map PNG (bright = near, dark = far) */
  depthMapUrl?: string;
  /** Optional pre-computed camera-space RGB normal map PNG (MoGe-2 / neural normals) */
  normalMapUrl?: string;
  /** Optional generative clean-plate background PNG (foreground removed) overriding algorithmic inpainting */
  cleanPlateUrl?: string;
  /** Optional pre-defined comic panels for multi-scene pages */
  comicPanels?: ComicPanelRect[];
  /** Optional default comic playback mode */
  defaultComicMode?: ComicPlaybackMode;
  aspectRatio: number;
  defaultMotion: CameraMotionPreset;
  defaultAtmosphere: AtmosphereMode;
  defaultConvergence: number;
  defaultForegroundCut: number;
  defaultMidgroundCut: number;
  /** Optional default safe parallax strength (0.1..1.2) */
  defaultParallaxStrength?: number;
  /** Optional default volumetric light rays intensity (0..1) */
  defaultLightRays?: number;
  /** Optional default organic ambient sway intensity (0..1) */
  defaultAmbientSway?: number;
  /** Modular Z-depth occluded VFX compositing stack (ADR-0006) */
  effects?: SceneEffectLayer[];
  cinematographyNote: string;
  blueprint: SceneDepthBlueprint;
}

export interface MoodPresetItem {
  id: string;
  label: string;
  description: string;
  patch: Partial<StudioState>;
}

export interface CameraRigState {
  offsetX: number;
  offsetY: number;
  dollyZ: number;
  fov: number;
  yaw: number;
  pitch: number;
  roll: number;
}

export interface CoverCropTransform {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
}

export interface LdiSplitResult {
  width: number;
  height: number;
  backgroundRgba: Uint8ClampedArray;
  midgroundRgba: Uint8ClampedArray;
  foregroundRgba: Uint8ClampedArray;
  disocclusionMask: Uint8Array;
  holePixelCount: number;
  holeCoverageRatio: number;
}

export interface InpaintResult {
  inpaintedRgba: Uint8ClampedArray;
  filledPixels: number;
  iterations: number;
}

export interface StudioState {
  activeTab: WorkspaceTab;
  sceneId: string;
  pipelineMode: RenderPipelineMode;
  frameAspect: FrameAspectPreset;
  moodPresetId: string | null;
  motionPreset: CameraMotionPreset;
  isPlaying: boolean;
  /** Optional locked deterministic timestamp (?t=<sec>) for repeatable Playwright inspection */
  lockedTimeSec: number | null;
  speed: number;
  parallaxStrength: number;
  convergence: number;
  dofAmount: number;
  chromaticAmount: number;
  vignetteAmount: number;
  atmosphere: AtmosphereMode;
  lightRays: number;
  ambientSway: number;
  /** Active Z-occluded compositing VFX layers for the scene */
  effects: SceneEffectLayer[];
  /** Bypass composited VFX layers for raw Before/After comparison (?fx=off) */
  effectsBypass: boolean;
  foregroundCut: number;
  midgroundCut: number;
  layerSeparation: number;
  edgeFeather: number;
  inpaintMode: InpaintAlgorithm;
  depthOverlay: DepthViewOverlay;
  brushTool: DepthBrushTool;
  brushRadius: number;
  brushStrength: number;
  depthContrast: number;
  comicMode: ComicPlaybackMode;
  comicLayout: ComicLayoutPreset;
  comicPanels: ComicPanelRect[];
  comicActivePanel: number;
  comicSplitRatio: number;
  comicHoldSec: number;
}

export interface TechniqueGuideItem {
  id: string;
  index: string;
  title: string;
  industryTools: string;
  summary: string;
  howItWorks: string;
  proTip: string;
  applyPatch: Partial<StudioState>;
}
