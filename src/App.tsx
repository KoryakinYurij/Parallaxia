import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BottomDock } from './components/BottomDock';
import { ExportModal } from './components/ExportModal';
import { ParallaxViewport, type ParallaxViewportHandle } from './components/ParallaxViewport';
import { RecipeModal } from './components/RecipeModal';
import { TechniquesDrawer } from './components/TechniquesDrawer';
import { TopBar } from './components/TopBar';
import {
  applyDepthBrushStroke,
  applyDepthContrast,
  buildPresetComicPanels,
  detectComicPanels,
  parseAndValidateBlueprint,
  parseAndValidateSceneManifest,
  parseCropFocusX,
} from './engine/depthPipeline';
import { parseInspectionTimeParam, updateInspectionTimeline } from './engine/visionAnalysis';
import {
  computeLdiAndInpaintAssets,
  exportDepthMapDataUrl,
  generateInitialDepth,
  loadCleanPlateCanvas,
  loadExternalDepthBuffer,
  loadNormalMapCanvas,
  prepareImageAssets,
  requestAiDepthEstimation,
  requestLaMaInpaint,
  requestNormalMapEstimation,
  type ComputedLdiAssets,
  type LoadedImageAssets,
} from './engine/imageProcessor';
import { STUDIO_SCENES } from './engine/presets';
import type {
  AtmosphereMode,
  ComicLayoutPreset,
  ComicPanelRect,
  ComicPlaybackMode,
  DepthSourceKind,
  DepthViewOverlay,
  FrameAspectPreset,
  RenderPipelineMode,
  SceneDepthBlueprint,
  StudioScenePreset,
  StudioState,
  WorkspaceTab,
} from './engine/types';

function triggerDownloadDataUrl(dataUrl: string, filename: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Не удалось прочитать файл'));
    };
    reader.onerror = () => reject(new Error('Ошибка чтения файла'));
    reader.readAsDataURL(file);
  });
}

function parseInitialUrlOverrides(scenes: StudioScenePreset[]) {
  if (typeof window === 'undefined') {
    return {
      scene: scenes[0],
      tab: 'scene' as WorkspaceTab,
      overlay: 'final' as DepthViewOverlay,
      pipeline: 'pom' as RenderPipelineMode,
      aspect: 'original' as FrameAspectPreset,
      comicMode: (scenes[0].defaultComicMode ?? 'off') as ComicPlaybackMode,
      atmosphere: scenes[0].defaultAtmosphere,
      lightRays: scenes[0].defaultLightRays ?? 0.22,
      ambientSway: scenes[0].defaultAmbientSway ?? 0.2,
      dockCollapsed: false,
      paused: false,
      lockedTimeSec: null as number | null,
      effectsBypass: false,
      cropFocusX: null as number | null,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const sceneParam = params.get('scene');
  const scene = scenes.find((s) => s.id === sceneParam) ?? scenes[0];

  const tabParam = params.get('tab');
  const overlayParam = params.get('overlay');
  const tab: WorkspaceTab =
    tabParam === 'comic' ||
    tabParam === 'layers' ||
    tabParam === 'depth' ||
    tabParam === 'masks' ||
    tabParam === 'scene'
      ? tabParam
      : overlayParam === 'masks'
        ? 'masks'
        : 'scene';

  const overlay: DepthViewOverlay =
    overlayParam === 'heatmap' ||
    overlayParam === 'grayscale' ||
    overlayParam === 'split' ||
    overlayParam === 'masks' ||
    overlayParam === 'normals' ||
    overlayParam === 'final'
      ? overlayParam
      : tab === 'depth'
        ? 'heatmap'
        : tab === 'masks'
          ? 'masks'
          : 'final';

  const pipeParam = params.get('pipeline');
  const pipeline: RenderPipelineMode =
    pipeParam === 'ldi' || pipeParam === 'exploded' || pipeParam === 'pom' ? pipeParam : 'pom';

  const aspectParam = params.get('aspect');
  const aspect: FrameAspectPreset =
    aspectParam === '9:16' || aspectParam === '1:1' || aspectParam === '16:9'
      ? aspectParam
      : 'original';

  const comicParam = params.get('comic');
  const comicMode: ComicPlaybackMode =
    comicParam === 'living-page' || comicParam === 'cinema-tour' || comicParam === 'off'
      ? comicParam
      : (scene.defaultComicMode ?? 'off');

  const atmoParam = params.get('atmo');
  const atmosphere: AtmosphereMode =
    atmoParam === 'none' ||
    atmoParam === 'dust' ||
    atmoParam === 'mist' ||
    atmoParam === 'rain' ||
    atmoParam === 'snow' ||
    atmoParam === 'embers'
      ? atmoParam
      : scene.defaultAtmosphere;

  const raysParam = params.get('rays');
  const parsedRays = raysParam !== null ? Number(raysParam) : NaN;
  const lightRays = Number.isFinite(parsedRays)
    ? Math.max(0, Math.min(1, parsedRays))
    : (scene.defaultLightRays ?? 0.22);

  const swayParam = params.get('sway');
  const parsedSway = swayParam !== null ? Number(swayParam) : NaN;
  const ambientSway = Number.isFinite(parsedSway)
    ? Math.max(0, Math.min(1, parsedSway))
    : (scene.defaultAmbientSway ?? 0.2);

  const dockCollapsed = params.get('dock') === '0';
  const lockedTimeSec = parseInspectionTimeParam(params.get('t'));
  const paused = params.get('paused') === '1' || lockedTimeSec !== null;
  const fxParam = params.get('fx');
  const effectsBypass = fxParam === '0' || fxParam === 'off' || params.get('before') === '1';

  return {
    scene,
    tab,
    overlay,
    pipeline,
    aspect,
    comicMode,
    atmosphere,
    lightRays,
    ambientSway,
    dockCollapsed,
    paused,
    lockedTimeSec,
    effectsBypass,
    cropFocusX: sceneParam === scene.id ? parseCropFocusX(params.get('cropX')) : null,
  };
}

export default function App() {
  const boot = useMemo(() => parseInitialUrlOverrides(STUDIO_SCENES), []);
  const initialScene = boot.scene;
  const viewportRef = useRef<ParallaxViewportHandle | null>(null);
  const aiAbortRef = useRef<AbortController | null>(null);
  const lamaAbortRef = useRef<AbortController | null>(null);
  const normalsAbortRef = useRef<AbortController | null>(null);

  // The request instance is the owner, even if a scene's URL is selected again.
  const abortAuxiliaryPasses = useCallback(() => {
    lamaAbortRef.current?.abort();
    normalsAbortRef.current?.abort();
  }, []);

  const [state, setState] = useState<StudioState>({
    activeTab: boot.tab,
    sceneId: initialScene.id,
    pipelineMode: boot.pipeline,
    frameAspect: boot.aspect,
    moodPresetId: initialScene.defaultParallaxStrength ? 'soft-volume' : null,
    motionPreset: initialScene.defaultMotion,
    isPlaying: !boot.paused,
    lockedTimeSec: boot.lockedTimeSec,
    speed: 0.9,
    parallaxStrength: initialScene.defaultParallaxStrength ?? 0.34,
    convergence: initialScene.defaultConvergence,
    dofAmount: 0.2,
    chromaticAmount: 0.1,
    vignetteAmount: 0.28,
    atmosphere: boot.atmosphere,
    lightRays: boot.lightRays,
    ambientSway: boot.ambientSway,
    effects: initialScene.effects ?? [],
    effectsBypass: boot.effectsBypass,
    foregroundCut: initialScene.defaultForegroundCut,
    midgroundCut: initialScene.defaultMidgroundCut,
    layerSeparation: 0.6,
    edgeFeather: 0.06,
    inpaintMode: 'multipass',
    depthOverlay: boot.overlay,
    brushTool: 'near',
    brushRadius: 0.09,
    brushStrength: 0.7,
    depthContrast: 1.0,
    comicMode: boot.comicMode,
    comicLayout: 'auto',
    comicPanels: initialScene.comicPanels ?? [],
    comicActivePanel: -1,
    comicSplitRatio: 0.5,
    comicHoldSec: 3.4,
  });

  const [dockCollapsed, setDockCollapsed] = useState(boot.dockCollapsed);
  const [techniquesOpen, setTechniquesOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const exportKeyboardLockRef = useRef(false);
  const [recipeOpen, setRecipeOpen] = useState(false);
  const [loadingScene, setLoadingScene] = useState(true);
  const [sceneError, setSceneError] = useState<string | null>(null);
  const [timeline, setTimeline] = useState(() => updateInspectionTimeline(0, boot.lockedTimeSec ?? 0));
  const setTimelineSec = useCallback((sec: number) => {
    setTimeline((prev) => {
      const next = updateInspectionTimeline(prev.maxSec, sec);
      return next.currentSec === prev.currentSec && next.maxSec === prev.maxSec ? prev : next;
    });
  }, []);

  const [customImageUrl, setCustomImageUrl] = useState<string | null>(null);
  const [customCropFocusX, setCustomCropFocusX] = useState<number | null>(null);
  const [customTitle, setCustomTitle] = useState<string | null>(null);
  const [customNote, setCustomNote] = useState<string | null>(null);
  const [customBlueprint, setCustomBlueprint] = useState<SceneDepthBlueprint | null>(null);

  // External studio passes (can come from Scene Manifest JSON, live AI Depth Anything V2, or user PNG upload)
  const [customDepthMapUrl, setCustomDepthMapUrl] = useState<string | null>(null);
  const [depthSource, setDepthSource] = useState<DepthSourceKind>(
    initialScene.depthMapUrl ? 'ai-onnx' : 'blueprint',
  );
  const [aiDepthBusy, setAiDepthBusy] = useState(false);
  const [aiDepthNote, setAiDepthNote] = useState<string | null>(null);
  const [comicNote, setComicNote] = useState<string | null>(null);
  const [invertExternalDepth, setInvertExternalDepth] = useState(false);
  const [snapExternalDepth, setSnapExternalDepth] = useState(true);

  const [customCleanPlateUrl, setCustomCleanPlateUrl] = useState<string | null>(null);
  const [cleanPlateCanvas, setCleanPlateCanvas] = useState<HTMLCanvasElement | null>(null);
  const [customNormalMapUrl, setCustomNormalMapUrl] = useState<string | null>(null);
  const [normalMapCanvas, setNormalMapCanvas] = useState<HTMLCanvasElement | null>(null);
  const [lamaBusy, setLamaBusy] = useState(false);
  const [lamaNote, setLamaNote] = useState<string | null>(null);
  const [normalsBusy, setNormalsBusy] = useState(false);

  const [imageAssets, setImageAssets] = useState<LoadedImageAssets | null>(null);
  const [ldiAssets, setLdiAssets] = useState<ComputedLdiAssets | null>(null);

  // Mutable depth buffer stored in ref for smooth 60Hz interactive brushing + revision counter for LDI rebuild
  const depthBufferRef = useRef<Float32Array | null>(null);
  const [depthRevision, setDepthRevision] = useState(0);

  const activePreset = useMemo(
    () => STUDIO_SCENES.find((s) => s.id === state.sceneId) ?? STUDIO_SCENES[0],
    [state.sceneId],
  );

  const activeImageUrl = customImageUrl ?? activePreset.imageUrl;
  const activeSceneTitle = customTitle ?? activePreset.title;
  const activeNote = customNote ?? activePreset.cinematographyNote;
  const activeBlueprint = customBlueprint ?? activePreset.blueprint;
  // The preset stays selected for navigation, but its derived maps belong only to its own image.
  const sourcePreset = customImageUrl ? null : activePreset;
  const effectiveDepthMapUrl = customDepthMapUrl ?? sourcePreset?.depthMapUrl ?? null;
  const effectiveCleanPlateUrl = customCleanPlateUrl ?? sourcePreset?.cleanPlateUrl ?? null;
  const effectiveNormalMapUrl = customNormalMapUrl ?? sourcePreset?.normalMapUrl ?? null;

  // Build current live manifest snapshot for the Recipe JSON modal
  const liveManifest = useMemo<StudioScenePreset>(
    () => ({
      id: activePreset.id,
      ...(activePreset.order !== undefined ? { order: activePreset.order } : {}),
      title: activeSceneTitle,
      category: activePreset.category,
      imageUrl: customImageUrl ? '(uploaded-data-url)' : activePreset.imageUrl,
      ...(sourcePreset?.depthMapUrl ? { depthMapUrl: sourcePreset.depthMapUrl } : {}),
      ...(sourcePreset?.cleanPlateUrl ? { cleanPlateUrl: sourcePreset.cleanPlateUrl } : {}),
      ...(sourcePreset?.normalMapUrl ? { normalMapUrl: sourcePreset.normalMapUrl } : {}),
      ...(state.comicPanels.length >= 2 ? { comicPanels: state.comicPanels } : {}),
      ...(state.comicMode !== 'off' ? { defaultComicMode: state.comicMode } : {}),
      aspectRatio: imageAssets?.aspectRatio ?? activePreset.aspectRatio,
      defaultMotion: state.motionPreset,
      defaultAtmosphere: state.atmosphere,
      defaultConvergence: state.convergence,
      defaultForegroundCut: state.foregroundCut,
      defaultMidgroundCut: state.midgroundCut,
      defaultParallaxStrength: state.parallaxStrength,
      defaultLightRays: state.lightRays,
      defaultAmbientSway: state.ambientSway,
      ...(state.effects.length > 0 ? { effects: state.effects } : {}),
      cinematographyNote: activeNote,
      blueprint: activeBlueprint,
    }),
    [
      activePreset,
      sourcePreset,
      activeSceneTitle,
      customImageUrl,
      imageAssets,
      state.comicPanels,
      state.comicMode,
      state.motionPreset,
      state.atmosphere,
      state.convergence,
      state.foregroundCut,
      state.midgroundCut,
      state.parallaxStrength,
      state.lightRays,
      state.ambientSway,
      state.effects,
      activeNote,
      activeBlueprint,
    ],
  );

  // Load source image + depth buffer (external/AI Depth PNG if present, otherwise blueprint synthesis + RGB Guided Filter)
  useEffect(() => {
    let cancelled = false;
    setLoadingScene(true);
    setSceneError(null);

    prepareImageAssets(activeImageUrl)
      .then(async (assets) => {
        if (cancelled) return;
        let depth: Float32Array;
        if (effectiveDepthMapUrl) {
          depth = await loadExternalDepthBuffer({
            depthMapUrl: effectiveDepthMapUrl,
            assets,
            applyGuidedSnap: snapExternalDepth,
            invert: invertExternalDepth,
            softenCliffs: true,
          });
        } else {
          depth = generateInitialDepth(assets, activeBlueprint);
        }
        if (cancelled) return;
        depthBufferRef.current = depth;
        setImageAssets(assets);
        setDepthRevision((r) => r + 1);
        setLoadingScene(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setSceneError(err instanceof Error ? err.message : 'Ошибка загрузки изображения');
        setLoadingScene(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeImageUrl,
    activeBlueprint,
    effectiveDepthMapUrl,
    snapExternalDepth,
    invertExternalDepth,
  ]);

  // Abort in-flight AI requests on unmount
  useEffect(() => {
    return () => {
      aiAbortRef.current?.abort();
      abortAuxiliaryPasses();
    };
  }, [abortAuxiliaryPasses]);

  // Load optional HD Clean Plate background whenever active cleanPlateUrl or display size changes
  useEffect(() => {
    if (!imageAssets || !effectiveCleanPlateUrl) {
      setCleanPlateCanvas(null);
      return;
    }
    let cancelled = false;
    loadCleanPlateCanvas(
      effectiveCleanPlateUrl,
      imageAssets.displayWidth,
      imageAssets.displayHeight,
    )
      .then((canvas) => {
        if (!cancelled) setCleanPlateCanvas(canvas);
      })
      .catch((err) => {
        if (!cancelled) {
          setCleanPlateCanvas(null);
          setSceneError(
            err instanceof Error ? err.message : 'Не удалось загрузить чистый фон (Clean Plate)',
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [imageAssets, effectiveCleanPlateUrl]);

  // Load optional MoGe-2 neural surface normal map whenever active normalMapUrl changes
  useEffect(() => {
    if (!imageAssets || !effectiveNormalMapUrl) {
      setNormalMapCanvas(null);
      return;
    }
    let cancelled = false;
    loadNormalMapCanvas(effectiveNormalMapUrl)
      .then((canvas) => {
        if (!cancelled) setNormalMapCanvas(canvas);
      })
      .catch(() => {
        if (!cancelled) setNormalMapCanvas(null);
      });
    return () => {
      cancelled = true;
    };
  }, [imageAssets, effectiveNormalMapUrl]);

  // Recompute LDI 3-layer separation + disocclusion inpainting (or Clean Plate composite)
  useEffect(() => {
    if (!imageAssets || !depthBufferRef.current) return;
    const computed = computeLdiAndInpaintAssets({
      assets: imageAssets,
      rawDepth: depthBufferRef.current,
      depthContrast: state.depthContrast,
      foregroundCut: state.foregroundCut,
      midgroundCut: state.midgroundCut,
      edgeFeather: state.edgeFeather,
      inpaintMode: state.inpaintMode,
      cleanPlateCanvas,
    });
    setLdiAssets(computed);
  }, [
    imageAssets,
    depthRevision,
    state.depthContrast,
    state.foregroundCut,
    state.midgroundCut,
    state.edgeFeather,
    state.inpaintMode,
    cleanPlateCanvas,
  ]);

  // Keyboard shortcuts: H toggles bottom dock, Space toggles play/pause, Escape closes modals
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Do not let global shortcuts hide the active export or change its scene.
      if (exportKeyboardLockRef.current) {
        if (e.key === ' ' || e.key === 'Escape') e.preventDefault();
        return;
      }
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'h' || e.key === 'H' || e.key === 'р' || e.key === 'Р') {
        setDockCollapsed((c) => !c);
      } else if (e.key === ' ') {
        e.preventDefault();
        setState((prev) => ({
          ...prev,
          isPlaying: !prev.isPlaying,
          lockedTimeSec: !prev.isPlaying ? null : prev.lockedTimeSec,
        }));
      } else if (e.key === 'Escape') {
        setTechniquesOpen(false);
        setExportOpen(false);
        setRecipeOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Low-frequency (~5Hz) timeline readout poll while playing (never 60Hz setState in RAF)
  useEffect(() => {
    if (state.lockedTimeSec !== null) {
      setTimelineSec(state.lockedTimeSec);
      return;
    }
    const sampleTime = () => {
      const t = viewportRef.current?.getCurrentTimeSec();
      if (typeof t === 'number' && Number.isFinite(t)) {
        setTimelineSec(t);
      }
    };
    sampleTime();
    if (!state.isPlaying) return;
    const id = window.setInterval(sampleTime, 180);
    return () => window.clearInterval(id);
  }, [setTimelineSec, state.isPlaying, state.lockedTimeSec]);

  const updateState = useCallback((patch: Partial<StudioState>) => {
    setState((prev) => ({
      ...prev,
      ...patch,
      ...(patch.isPlaying === true && patch.lockedTimeSec === undefined
        ? { lockedTimeSec: null }
        : {}),
    }));
  }, []);

  const handleScrubTime = useCallback((sec: number) => {
    const clamped = Math.min(timeline.maxSec, updateInspectionTimeline(0, sec).currentSec);
    setTimelineSec(clamped);
    setState((prev) => ({
      ...prev,
      isPlaying: false,
      lockedTimeSec: clamped,
    }));
  }, [setTimelineSec, timeline.maxSec]);

  const handleToggleEffectLayer = useCallback((effectId: string) => {
    setState((prev) => ({
      ...prev,
      effectsBypass: false,
      effects: prev.effects.map((fx) =>
        fx.id === effectId ? { ...fx, enabled: fx.enabled === false } : fx,
      ),
    }));
  }, []);

  const handleUpdateEffectOpacity = useCallback((effectId: string, opacity: number) => {
    const clamped = Math.max(0, Math.min(1, opacity));
    setState((prev) => ({
      ...prev,
      effectsBypass: false,
      effects: prev.effects.map((fx) => (fx.id === effectId ? { ...fx, opacity: clamped } : fx)),
    }));
  }, []);

  const handleResetEffects = useCallback(() => {
    setState((prev) => ({
      ...prev,
      effectsBypass: false,
      effects: activePreset.effects ? activePreset.effects.map((fx) => ({ ...fx })) : [],
    }));
  }, [activePreset]);

  const handleSelectTab = useCallback((tab: WorkspaceTab) => {
    if (tab === 'techniques') {
      setTechniquesOpen(true);
      return;
    }
    setTechniquesOpen(false);
    setDockCollapsed(false);
    setState((prev) => ({
      ...prev,
      activeTab: tab,
      depthOverlay:
        tab === 'masks'
          ? 'masks'
          : tab === 'depth'
            ? prev.depthOverlay === 'final' || prev.depthOverlay === 'masks'
              ? 'heatmap'
              : prev.depthOverlay
            : 'final',
    }));
  }, []);

  const triggerAiDepthForImage = useCallback(
    async (imageInput: string, panels?: ReadonlyArray<ComicPanelRect>) => {
      aiAbortRef.current?.abort();
      const controller = new AbortController();
      aiAbortRef.current = controller;

      const isMultiPanel = Boolean(panels && panels.length >= 2);
      setAiDepthBusy(true);
      setSceneError(null);
      setAiDepthNote(
        isMultiPanel
          ? `Локальный расчёт независимой AI-глубины для ${panels!.length} кадров...`
          : 'Локальный расчёт глубины (Depth Anything V2 Base)...',
      );
      try {
        const result = await requestAiDepthEstimation(imageInput, controller.signal, panels);
        if (controller.signal.aborted) return;
        setInvertExternalDepth(false);
        setSnapExternalDepth(true);
        setCustomDepthMapUrl(result.depthDataUrl);
        setDepthSource('ai-onnx');
        const sec = (result.durationMs / 1000).toFixed(1);
        const msg =
          result.panelCount >= 2
            ? `Раздельная AI-глубина готова для ${result.panelCount} кадров за ${sec} с · рамка комикса защищена.`
            : `AI-глубина готова за ${sec} с (${result.width}×${result.height}) · мягкая защита краёв активна.`;
        setAiDepthNote(msg);
        if (result.panelCount >= 2) setComicNote(msg);
      } catch (err) {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : 'Не удалось рассчитать AI-глубину';
        setSceneError(msg);
        setAiDepthNote(null);
      } finally {
        if (!controller.signal.aborted) {
          setAiDepthBusy(false);
        }
      }
    },
    [],
  );

  const handleRunAiDepth = useCallback(() => {
    const panels =
      state.comicMode !== 'off' && state.comicPanels.length >= 2 ? state.comicPanels : undefined;
    void triggerAiDepthForImage(activeImageUrl, panels);
  }, [activeImageUrl, state.comicMode, state.comicPanels, triggerAiDepthForImage]);

  const handleRunLaMaInpaint = useCallback(async () => {
    lamaAbortRef.current?.abort();
    const controller = new AbortController();
    lamaAbortRef.current = controller;
    setLamaBusy(true);
    setSceneError(null);
    setLamaNote('Нейро-восстановление чистого фона (LaMa ONNX)...');
    try {
      const cut = Math.min(state.foregroundCut, Math.max(0.34, state.midgroundCut));
      const res = await requestLaMaInpaint({
        image: activeImageUrl,
        depthMap: effectiveDepthMapUrl ?? undefined,
        foregroundCut: cut,
        dilationPx: 9,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setCustomCleanPlateUrl(res.cleanPlateDataUrl);
      setState((prev) => ({ ...prev, inpaintMode: 'multipass' }));
      const sec = (res.durationMs / 1000).toFixed(1);
      const pct = Math.round(res.maskCoverage * 100);
      setLamaNote(`LaMa Clean Plate готов за ${sec} с · маска ${pct}%.`);
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : 'Не удалось выполнить нейро-инпейнтинг LaMa';
      setSceneError(msg);
      setLamaNote(null);
    } finally {
      if (!controller.signal.aborted) {
        lamaAbortRef.current = null;
        setLamaBusy(false);
      }
    }
  }, [activeImageUrl, effectiveDepthMapUrl, state.foregroundCut, state.midgroundCut]);

  const handleRunAiNormals = useCallback(async () => {
    normalsAbortRef.current?.abort();
    const controller = new AbortController();
    normalsAbortRef.current = controller;
    setNormalsBusy(true);
    setSceneError(null);
    setAiDepthNote('Расчёт карты нормалей поверхности (MoGe-2 ONNX)...');
    try {
      const res = await requestNormalMapEstimation(activeImageUrl, controller.signal);
      if (controller.signal.aborted) return;
      setCustomNormalMapUrl(res.normalDataUrl);
      setState((prev) => ({ ...prev, depthOverlay: 'normals' }));
      const sec = (res.durationMs / 1000).toFixed(1);
      setAiDepthNote(`AI-нормали MoGe-2 готовы за ${sec} с (${res.width}×${res.height}).`);
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : 'Не удалось рассчитать AI-нормали';
      setSceneError(msg);
      setAiDepthNote(null);
    } finally {
      if (!controller.signal.aborted) {
        normalsAbortRef.current = null;
        setNormalsBusy(false);
      }
    }
  }, [activeImageUrl]);

  const handleSelectComicMode = useCallback(
    (mode: ComicPlaybackMode) => {
      setComicNote(null);
      if (mode === 'off') {
        setState((prev) => ({ ...prev, comicMode: 'off', comicActivePanel: -1 }));
        return;
      }

      if (state.comicPanels.length >= 2) {
        setState((prev) => ({ ...prev, comicMode: mode, pipelineMode: 'pom' }));
        return;
      }

      // Try automatic panel detection on live pixels first; fall back to clean 2-panel vertical split
      if (imageAssets) {
        const det = detectComicPanels(
          imageAssets.procRgba,
          imageAssets.procWidth,
          imageAssets.procHeight,
        );
        if (det.detected && det.panels.length >= 2) {
          setComicNote(
            `Автоматически найдено кадров: ${det.panels.length}. Нажмите «AI Глубина по кадрам» для раздельного объёма.`,
          );
          setState((prev) => ({
            ...prev,
            comicMode: mode,
            comicLayout: 'auto',
            comicPanels: det.panels,
            comicActivePanel: -1,
            pipelineMode: 'pom',
          }));
          return;
        }
      }

      const fallbackPanels = buildPresetComicPanels('split-2-v', state.comicSplitRatio);
      setComicNote('Явная рамка не найдена — применено деление 50/50 (можно сдвинуть линию раздела).');
      setState((prev) => ({
        ...prev,
        comicMode: mode,
        comicLayout: 'split-2-v',
        comicPanels: fallbackPanels,
        comicActivePanel: -1,
        pipelineMode: 'pom',
      }));
    },
    [imageAssets, state.comicPanels, state.comicSplitRatio],
  );

  const handleSelectComicLayout = useCallback(
    (layout: ComicLayoutPreset) => {
      if (layout === 'auto') {
        if (imageAssets) {
          const det = detectComicPanels(
            imageAssets.procRgba,
            imageAssets.procWidth,
            imageAssets.procHeight,
          );
          if (det.detected && det.panels.length >= 2) {
            setComicNote(`Авто-поиск нашёл ${det.panels.length} кадра комикса по границам.`);
            setState((prev) => ({
              ...prev,
              comicLayout: 'auto',
              comicPanels: det.panels,
              comicActivePanel: -1,
              comicMode: prev.comicMode === 'off' ? 'living-page' : prev.comicMode,
              pipelineMode: 'pom',
            }));
            return;
          }
        }
        const fallback = buildPresetComicPanels('split-2-v', state.comicSplitRatio);
        setComicNote('Границы не найдены — применено деление «2 кадра ↕» (подправьте линию раздела).');
        setState((prev) => ({
          ...prev,
          comicLayout: 'split-2-v',
          comicPanels: fallback,
          comicActivePanel: -1,
          comicMode: prev.comicMode === 'off' ? 'living-page' : prev.comicMode,
          pipelineMode: 'pom',
        }));
        return;
      }

      const panels = buildPresetComicPanels(layout, state.comicSplitRatio);
      setComicNote(`Применена разметка: ${panels.length} кадра.`);
      setState((prev) => ({
        ...prev,
        comicLayout: layout,
        comicPanels: panels,
        comicActivePanel: -1,
        comicMode: prev.comicMode === 'off' ? 'living-page' : prev.comicMode,
        pipelineMode: 'pom',
      }));
    },
    [imageAssets, state.comicSplitRatio],
  );

  const handleChangeComicSplitRatio = useCallback((ratio: number) => {
    setState((prev) => {
      const layout: 'split-2-v' | 'split-2-h' =
        prev.comicLayout === 'split-2-h' ? 'split-2-h' : 'split-2-v';
      const panels = buildPresetComicPanels(layout, ratio);
      return {
        ...prev,
        comicLayout: layout,
        comicSplitRatio: ratio,
        comicPanels: panels,
        comicMode: prev.comicMode === 'off' ? 'living-page' : prev.comicMode,
        pipelineMode: 'pom',
      };
    });
  }, []);

  const handleRunComicPerPanelDepth = useCallback(() => {
    let panels = state.comicPanels;
    if (panels.length < 2) {
      panels = buildPresetComicPanels('split-2-v', state.comicSplitRatio);
      setState((prev) => ({
        ...prev,
        comicLayout: 'split-2-v',
        comicPanels: panels,
        comicMode: prev.comicMode === 'off' ? 'living-page' : prev.comicMode,
        pipelineMode: 'pom',
      }));
    }
    void triggerAiDepthForImage(activeImageUrl, panels);
  }, [activeImageUrl, state.comicPanels, state.comicSplitRatio, triggerAiDepthForImage]);

  const handleSelectScene = useCallback((sceneId: string) => {
    const preset = STUDIO_SCENES.find((s) => s.id === sceneId);
    if (!preset) return;
    aiAbortRef.current?.abort();
    abortAuxiliaryPasses();
    setAiDepthBusy(false);
    setAiDepthNote(null);
    setLamaBusy(false);
    setLamaNote(null);
    setNormalsBusy(false);
    setComicNote(null);
    setCustomImageUrl(null);
    setCustomCropFocusX(null);
    setCustomTitle(null);
    setCustomNote(null);
    setCustomBlueprint(null);
    setCustomDepthMapUrl(null);
    setCustomCleanPlateUrl(null);
    setCustomNormalMapUrl(null);
    setDepthSource(preset.depthMapUrl ? 'ai-onnx' : 'blueprint');
    setInvertExternalDepth(false);
    setSnapExternalDepth(true);
    setState((prev) => ({
      ...prev,
      sceneId: preset.id,
      moodPresetId: preset.defaultParallaxStrength ? 'soft-volume' : null,
      motionPreset: preset.defaultMotion,
      atmosphere: preset.defaultAtmosphere,
      parallaxStrength: preset.defaultParallaxStrength ?? 0.34,
      lightRays: preset.defaultLightRays ?? 0.18,
      ambientSway: preset.defaultAmbientSway ?? 0.16,
      effects: preset.effects ?? [],
      effectsBypass: false,
      convergence: preset.defaultConvergence,
      foregroundCut: preset.defaultForegroundCut,
      midgroundCut: preset.defaultMidgroundCut,
      depthContrast: 1.0,
      comicMode: preset.defaultComicMode ?? 'off',
      comicLayout: 'auto',
      comicPanels: preset.comicPanels ?? [],
      comicActivePanel: -1,
    }));
  }, [abortAuxiliaryPasses]);

  const handleUploadImage = useCallback(
    (file: File) => {
      readFileAsDataUrl(file)
        .then(async (dataUrl) => {
          const probeAssets = await prepareImageAssets(dataUrl);
          const comicDet = detectComicPanels(
            probeAssets.procRgba,
            probeAssets.procWidth,
            probeAssets.procHeight,
          );
          const isComic = comicDet.detected && comicDet.panels.length >= 2;

          abortAuxiliaryPasses();
          setLamaBusy(false);
          setNormalsBusy(false);
          setCustomImageUrl(dataUrl);
          setCustomCropFocusX(null);
          setCustomTitle(file.name.replace(/\.[^.]+$/, '') || 'Пользовательское фото');
          // These upload notes outlive a failed depth request. Only its success path announces a ready map.
          setCustomNote(
            isComic
              ? `Обнаружено кадров: ${comicDet.panels.length}. Включён режим «Живая страница».`
              : 'Фото загружено. Упрощённая глубина доступна без AI-карты.',
          );
          setComicNote(
            isComic
              ? `Обнаружено кадров: ${comicDet.panels.length}. Для раздельного объёма используйте «AI Глубина по кадрам».`
              : null,
          );
          setCustomBlueprint({
            horizonY: 0.42,
            groundSlope: 0.42,
            edgeWeight: 0.08,
            regions: [],
          });
          setCustomDepthMapUrl(null);
          setCustomCleanPlateUrl(null);
          setCustomNormalMapUrl(null);
          setLamaNote(null);
          setDepthSource('blueprint');
          setState((prev) => ({
            ...prev,
            pipelineMode: 'pom',
            motionPreset: 'breathe',
            parallaxStrength: 0.28,
            dofAmount: 0.16,
            speed: 0.85,
            atmosphere: 'none',
            lightRays: 0,
            ambientSway: 0,
            depthContrast: 0.94,
            inpaintMode: 'multipass',
            isPlaying: true,
            moodPresetId: null,
            frameAspect: 'original',
            effects: [],
            effectsBypass: false,
            convergence: 0.62,
            foregroundCut: 0.72,
            midgroundCut: 0.36,
            comicMode: isComic ? 'living-page' : 'off',
            comicLayout: 'auto',
            comicPanels: isComic ? comicDet.panels : [],
            comicActivePanel: -1,
          }));
          // Immediately kick off local Depth Anything V2 Small ONNX estimation (per-panel if comic!)
          void triggerAiDepthForImage(dataUrl, isComic ? comicDet.panels : undefined);
        })
        .catch((err) => {
          setSceneError(err instanceof Error ? err.message : 'Ошибка загрузки файла');
        });
    },
    [abortAuxiliaryPasses, triggerAiDepthForImage],
  );

  const handleUploadDepthMap = useCallback((file: File) => {
    readFileAsDataUrl(file)
      .then((dataUrl) => {
        setCustomDepthMapUrl(dataUrl);
        setDepthSource('external-png');
        setAiDepthNote('Загружена внешняя Ч/Б карта глубины PNG + RGB Guided Filter.');
      })
      .catch((err) => {
        setSceneError(err instanceof Error ? err.message : 'Ошибка чтения карты глубины');
      });
  }, []);

  const handleUploadCleanPlate = useCallback((file: File) => {
    readFileAsDataUrl(file)
      .then((dataUrl) => {
        setCustomCleanPlateUrl(dataUrl);
      })
      .catch((err) => {
        setSceneError(err instanceof Error ? err.message : 'Ошибка чтения чистого фона');
      });
  }, []);

  const handleApplyRecipeJson = useCallback(
    (rawJson: string): { ok: true } | { ok: false; error: string } => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawJson);
      } catch (err) {
        return {
          ok: false,
          error: `Синтаксическая ошибка JSON: ${err instanceof Error ? err.message : 'некорректный JSON'}`,
        };
      }

      if (parsed && typeof parsed === 'object' && 'blueprint' in parsed) {
        const res = parseAndValidateSceneManifest(parsed);
        if (!res.ok) return res;
        const m = res.manifest;
        setCustomBlueprint(m.blueprint);
        setCustomTitle(m.title);
        setCustomNote(m.cinematographyNote);
        setCustomDepthMapUrl(m.depthMapUrl ?? null);
        setDepthSource(m.depthMapUrl ? 'external-png' : 'blueprint');
        // Replace recipe-owned overrides; missing passes fall back to this source's defaults.
        setCustomCleanPlateUrl(m.cleanPlateUrl ?? null);
        setCustomNormalMapUrl(m.normalMapUrl ?? null);
        setState((prev) => ({
          ...prev,
          motionPreset: m.defaultMotion,
          atmosphere: m.defaultAtmosphere,
          convergence: m.defaultConvergence,
          foregroundCut: m.defaultForegroundCut,
          midgroundCut: m.defaultMidgroundCut,
          ...(m.defaultParallaxStrength ? { parallaxStrength: m.defaultParallaxStrength } : {}),
          ...(m.comicPanels ? { comicPanels: m.comicPanels } : {}),
          ...(m.defaultComicMode ? { comicMode: m.defaultComicMode } : {}),
          effects: m.effects ?? [],
        }));
        return { ok: true };
      }

      const bpRes = parseAndValidateBlueprint(parsed);
      if (!bpRes.ok) return bpRes;
      setCustomDepthMapUrl(null);
      setDepthSource('blueprint');
      setCustomBlueprint(bpRes.blueprint);
      return { ok: true };
    },
    [],
  );

  const brushThrottleRef = useRef(0);
  const handleBrushPaint = useCallback(
    (point: { nx: number; ny: number } | null, commit: boolean) => {
      if (!imageAssets || !depthBufferRef.current) return;
      if (point) {
        applyDepthBrushStroke({
          depth: depthBufferRef.current,
          width: imageAssets.procWidth,
          height: imageAssets.procHeight,
          nx: point.nx,
          ny: point.ny,
          radiusNorm: state.brushRadius,
          strength: state.brushStrength,
          tool: state.brushTool,
        });
      }

      const now = performance.now();
      if (commit || now - brushThrottleRef.current > 90) {
        brushThrottleRef.current = now;
        setDepthSource('painted');
        setDepthRevision((r) => r + 1);
      }
    },
    [imageAssets, state.brushRadius, state.brushStrength, state.brushTool],
  );

  const handleResetDepth = useCallback(() => {
    if (!imageAssets) return;
    setCustomDepthMapUrl(null);
    setAiDepthNote(null);
    setDepthSource('blueprint');
    depthBufferRef.current = generateInitialDepth(imageAssets, activeBlueprint);
    setState((prev) => ({ ...prev, depthContrast: 1.0 }));
    setDepthRevision((r) => r + 1);
  }, [imageAssets, activeBlueprint]);

  const handleRecomputeLdi = useCallback(() => {
    setDepthRevision((r) => r + 1);
  }, []);

  const handleApplyTechnique = useCallback((patch: Partial<StudioState>) => {
    setDockCollapsed(false);
    setState((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleDownloadFramePng = useCallback(() => {
    const url = viewportRef.current?.captureFrameDataUrl();
    if (url) triggerDownloadDataUrl(url, 'parallaxia-frame.png');
  }, []);

  const handleDownloadDepthPng = useCallback(() => {
    if (!imageAssets || !depthBufferRef.current) return;
    const adjusted = applyDepthContrast(depthBufferRef.current, state.depthContrast);
    const url = exportDepthMapDataUrl(
      adjusted,
      imageAssets.procWidth,
      imageAssets.procHeight,
      false,
    );
    triggerDownloadDataUrl(url, 'parallaxia-depth-map.png');
  }, [imageAssets, state.depthContrast]);

  const handleDownloadInpaintedBgPng = useCallback(() => {
    if (!ldiAssets) return;
    const url = ldiAssets.backgroundCanvas.toDataURL('image/png');
    triggerDownloadDataUrl(url, 'parallaxia-inpainted-background.png');
  }, [ldiAssets]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#0B0D10] text-[#ECEFF4]">
      <TopBar
        activeTab={techniquesOpen ? 'techniques' : state.activeTab}
        onSelectTab={handleSelectTab}
        onOpenExport={() => setExportOpen(true)}
      />

      <main className="relative flex-1 overflow-hidden">
        <ParallaxViewport
          ref={viewportRef}
          state={state}
          blueprint={activeBlueprint}
          dockCollapsed={dockCollapsed}
          imageAssets={imageAssets}
          ldiAssets={ldiAssets}
          normalMapCanvas={normalMapCanvas}
          fallbackImageUrl={activeImageUrl}
          cropFocusX={customImageUrl
            ? customCropFocusX
            : sourcePreset?.id === initialScene.id ? boot.cropFocusX : null}
          onBrushPaint={handleBrushPaint}
        />

        {/* Subtle loading veil during scene asset switch */}
        {loadingScene && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-[#0B0D10]/70">
            <p className="font-mono text-xs text-[#C7CDD8]">
              Синтез карты глубины и LDI-слоёв...
            </p>
          </div>
        )}

        {/* Clean non-blocking local ONNX AI progress notice */}
        {(aiDepthBusy || lamaBusy || normalsBusy) && !loadingScene && (
          <div
            role="status"
            className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 z-20 rounded-lg border border-[#E59838]/35 bg-[#161922] px-4 py-2 text-xs text-[#F4B867]"
          >
            {lamaBusy
              ? lamaNote || 'Нейро-восстановление фона LaMa (локально)...'
              : aiDepthNote || 'Расчёт AI-карты локально (ONNX)...'}
          </div>
        )}

        {sceneError && (
          <div
            role="alert"
            className="absolute top-4 left-1/2 -translate-x-1/2 z-20 rounded-lg border border-red-500/30 bg-[#1B1214] px-4 py-2 text-xs text-red-200"
          >
            {sceneError}
          </div>
        )}

        {/* Exploded 3D Layer Legend (only shown when inspecting 3D Z-planes) */}
        {state.pipelineMode === 'exploded' && state.activeTab !== 'depth' && (
          <div className="pointer-events-none absolute top-4 left-4 z-10 rounded-lg border border-white/[0.08] bg-[#12161E]/95 px-3.5 py-2.5 text-xs">
            <p className="font-medium text-[#F5F7FA]">3D Разбор слоёв (LDI Stack)</p>
            <p className="mt-1 text-[#9AA4B4]">
              Дальний план ({ldiAssets?.usingCleanPlate ? 'Clean Plate' : 'Inpaint'}) · Средний план · Передний план
            </p>
          </div>
        )}

        <BottomDock
          state={state}
          scenes={STUDIO_SCENES}
          activeSceneTitle={activeSceneTitle}
          cinematographyNote={activeNote}
          depthSource={depthSource}
          aiDepthBusy={aiDepthBusy}
          aiDepthNote={aiDepthNote}
          lamaBusy={lamaBusy}
          lamaNote={lamaNote}
          normalsBusy={normalsBusy}
          comicNote={comicNote}
          ldiAssets={ldiAssets}
          collapsed={dockCollapsed}
          hasExternalDepth={Boolean(effectiveDepthMapUrl)}
          hasCleanPlate={Boolean(effectiveCleanPlateUrl)}
          hasNormalMap={Boolean(effectiveNormalMapUrl)}
          timelineSec={timeline.currentSec}
          timelineMaxSec={timeline.maxSec}
          photoCrop={customImageUrl && imageAssets && !loadingScene &&
            imageAssets.aspectRatio > 9 / 16 + 0.002
            ? { center: customCropFocusX ?? 0.5, setCenter: setCustomCropFocusX }
            : null}
          hasModifiedEffects={
            state.effectsBypass ||
            JSON.stringify(state.effects) !== JSON.stringify(activePreset.effects ?? [])
          }
          onToggleCollapse={() => setDockCollapsed((c) => !c)}
          onUpdateState={updateState}
          onScrubTime={handleScrubTime}
          onToggleEffectLayer={handleToggleEffectLayer}
          onUpdateEffectOpacity={handleUpdateEffectOpacity}
          onResetEffects={handleResetEffects}
          onSelectScene={handleSelectScene}
          onRunAiDepth={handleRunAiDepth}
          onRunLaMaInpaint={handleRunLaMaInpaint}
          onRunAiNormals={handleRunAiNormals}
          onSelectComicMode={handleSelectComicMode}
          onSelectComicLayout={handleSelectComicLayout}
          onChangeComicSplitRatio={handleChangeComicSplitRatio}
          onRunComicPerPanelDepth={handleRunComicPerPanelDepth}
          onUploadImage={handleUploadImage}
          onUploadDepthMap={handleUploadDepthMap}
          onUploadCleanPlate={handleUploadCleanPlate}
          onClearCleanPlate={() => {
            setCustomCleanPlateUrl(null);
            setLamaNote(null);
          }}
          onOpenRecipe={() => setRecipeOpen(true)}
          onOpenTechniques={() => setTechniquesOpen(true)}
          onResetDepth={handleResetDepth}
          onRecomputeLdi={handleRecomputeLdi}
        />
      </main>

      <RecipeModal
        open={recipeOpen}
        currentManifest={liveManifest}
        hasExternalDepth={Boolean(effectiveDepthMapUrl)}
        hasCleanPlate={Boolean(effectiveCleanPlateUrl)}
        invertExternalDepth={invertExternalDepth}
        snapExternalDepth={snapExternalDepth}
        onClose={() => setRecipeOpen(false)}
        onApplyJson={handleApplyRecipeJson}
        onUploadDepthMap={handleUploadDepthMap}
        onClearDepthMap={() => {
          setCustomDepthMapUrl(null);
          setDepthSource('blueprint');
        }}
        onToggleInvertDepth={setInvertExternalDepth}
        onToggleSnapDepth={setSnapExternalDepth}
        onUploadCleanPlate={handleUploadCleanPlate}
        onClearCleanPlate={() => setCustomCleanPlateUrl(null)}
      />

      <TechniquesDrawer
        open={techniquesOpen}
        onClose={() => setTechniquesOpen(false)}
        onApplyTechnique={handleApplyTechnique}
      />

      <ExportModal
        open={exportOpen}
        sceneTitle={activeSceneTitle}
        frameAspect={state.frameAspect}
        sourceAspect={imageAssets?.aspectRatio ?? activePreset.aspectRatio}
        comicMode={state.comicMode}
        comicPanelCount={state.comicPanels.length}
        onClose={() => setExportOpen(false)}
        onRecordingChange={(recording) => { exportKeyboardLockRef.current = recording; }}
        onRecordMp4={(durationSec, onProgress) => {
          if (!viewportRef.current) {
            return Promise.reject(new Error('Viewport не готов'));
          }
          return viewportRef.current.recordLoopMp4(durationSec, onProgress);
        }}
        onRecordWebm={(durationSec, onProgress) => {
          if (!viewportRef.current) {
            return Promise.reject(new Error('Viewport не готов'));
          }
          return viewportRef.current.recordLoopWebm(durationSec, onProgress);
        }}
        onDownloadFramePng={handleDownloadFramePng}
        onDownloadDepthPng={handleDownloadDepthPng}
        onDownloadInpaintedBgPng={handleDownloadInpaintedBgPng}
      />
    </div>
  );
}
