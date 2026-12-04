import React, { useRef } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Code2,
  Cpu,
  Eye,
  EyeOff,
  ImagePlus,
  Layers,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  SplitSquareHorizontal,
  Upload,
} from 'lucide-react';
import type { ComputedLdiAssets } from '../engine/imageProcessor';
import type {
  CameraMotionPreset,
  ComicLayoutPreset,
  ComicPlaybackMode,
  DepthBrushTool,
  DepthSourceKind,
  DepthViewOverlay,
  FrameAspectPreset,
  InpaintAlgorithm,
  RenderPipelineMode,
  SceneEffectLayer,
  StudioScenePreset,
  StudioState,
} from '../engine/types';

interface BottomDockProps {
  state: StudioState;
  scenes: StudioScenePreset[];
  activeSceneTitle: string;
  cinematographyNote: string;
  depthSource: DepthSourceKind;
  aiDepthBusy: boolean;
  aiDepthNote: string | null;
  lamaBusy: boolean;
  lamaNote: string | null;
  normalsBusy: boolean;
  comicNote: string | null;
  ldiAssets: ComputedLdiAssets | null;
  collapsed: boolean;
  hasExternalDepth: boolean;
  hasCleanPlate: boolean;
  hasNormalMap: boolean;
  timelineSec: number;
  timelineMaxSec: number;
  photoCrop: { center: number; setCenter: (center: number | null) => void } | null;
  hasModifiedEffects: boolean;
  onToggleCollapse: () => void;
  onUpdateState: (patch: Partial<StudioState>) => void;
  onScrubTime: (timeSec: number) => void;
  onToggleEffectLayer: (effectId: string) => void;
  onUpdateEffectOpacity: (effectId: string, opacity: number) => void;
  onResetEffects: () => void;
  onSelectScene: (sceneId: string) => void;
  onRunAiDepth: () => void;
  onRunLaMaInpaint: () => void;
  onRunAiNormals: () => void;
  onSelectComicMode: (mode: ComicPlaybackMode) => void;
  onSelectComicLayout: (layout: ComicLayoutPreset) => void;
  onChangeComicSplitRatio: (ratio: number) => void;
  onRunComicPerPanelDepth: () => void;
  onUploadImage: (file: File) => void;
  onUploadDepthMap: (file: File) => void;
  onUploadCleanPlate: (file: File) => void;
  onClearCleanPlate: () => void;
  onOpenRecipe: () => void;
  onOpenTechniques: () => void;
  onResetDepth: () => void;
  onRecomputeLdi: () => void;
}

const COMIC_MODE_OPTIONS: ReadonlyArray<{ id: ComicPlaybackMode; label: string }> = [
  { id: 'off', label: 'Выкл (1 сцена)' },
  { id: 'living-page', label: 'Живая страница' },
  { id: 'cinema-tour', label: 'Кино-комикс' },
];

const COMIC_LAYOUT_OPTIONS: ReadonlyArray<{ id: ComicLayoutPreset; label: string }> = [
  { id: 'auto', label: 'Авто-поиск' },
  { id: 'split-2-v', label: '2 кадра ↕' },
  { id: 'split-2-h', label: '2 кадра ↔' },
  { id: 'split-3-v', label: '3 кадра ↕' },
];

const ASPECT_OPTIONS: ReadonlyArray<{ id: FrameAspectPreset; label: string }> = [
  { id: 'original', label: 'Авто' },
  { id: '9:16', label: '9:16' },
  { id: '1:1', label: '1:1' },
  { id: '16:9', label: '16:9' },
];

const MOTION_OPTIONS: ReadonlyArray<{ id: CameraMotionPreset; label: string }> = [
  { id: 'breathe', label: 'Дыхание' },
  { id: 'ken-burns', label: 'Наезд' },
  { id: 'orbit', label: 'Орбита' },
  { id: 'truck', label: 'Проезд' },
  { id: 'dolly-zoom', label: 'Долли-зум' },
  { id: 'pointer', label: 'Курсор' },
];

const PIPELINE_OPTIONS: ReadonlyArray<{ id: RenderPipelineMode; label: string }> = [
  { id: 'pom', label: 'Гибрид 2.5D (POM + Inpaint)' },
  { id: 'ldi', label: 'LDI Слои (3D)' },
  { id: 'exploded', label: '3D Разбор слоёв' },
];

const INPAINT_OPTIONS: ReadonlyArray<{ id: InpaintAlgorithm; label: string }> = [
  { id: 'multipass', label: 'Многопроходный Inpaint' },
  { id: 'mirror', label: 'Зеркальный край' },
  { id: 'none', label: 'Выкл. (показать разрывы)' },
];

const OVERLAY_OPTIONS: ReadonlyArray<{ id: DepthViewOverlay; label: string }> = [
  { id: 'final', label: 'Итог 2.5D' },
  { id: 'grayscale', label: 'Ч/Б глубина' },
  { id: 'heatmap', label: 'Теплокарта' },
  { id: 'normals', label: 'Нормали' },
  { id: 'split', label: 'До / После' },
  { id: 'masks', label: 'Маски / Зоны' },
];

const BRUSH_OPTIONS: ReadonlyArray<{ id: DepthBrushTool; label: string }> = [
  { id: 'near', label: 'Ближе (Белый)' },
  { id: 'far', label: 'Дальше (Чёрный)' },
  { id: 'smooth', label: 'Сгладить' },
];

const DEPTH_SOURCE_LABELS: Record<DepthSourceKind, string> = {
  'ai-onnx': 'Depth Anything V2 Base',
  blueprint: 'Blueprint + Guided Filter',
  'external-png': 'Внешняя PNG + Guided',
  painted: 'Правка кистью',
};

function getEffectTypeMeta(fx: SceneEffectLayer): { shortLabel: string; accentCls: string } {
  switch (fx.type) {
    case 'volumetric-fog':
      return { shortLabel: 'Туман', accentCls: 'text-[#7DD3FC]' };
    case 'god-rays':
      return { shortLabel: 'Лучи', accentCls: 'text-[#FEF08A]' };
    case 'point-light':
      return { shortLabel: 'Свет', accentCls: 'text-[#FDBA74]' };
    case 'flow-motion':
      return { shortLabel: 'Поток', accentCls: 'text-[#E9D5FF]' };
    case 'custom-canvas':
      return { shortLabel: 'Холст', accentCls: 'text-[#5EEAD4]' };
    case 'puppet-sway':
      return { shortLabel: 'Маятник', accentCls: 'text-[#F9A8D4]' };
    case 'depth-particles':
      return {
        shortLabel:
          fx.preset === 'embers'
            ? 'Искры'
            : fx.preset === 'snow'
              ? 'Снег'
              : fx.preset === 'rain'
                ? 'Дождь'
                : fx.preset === 'petals'
                  ? 'Листья'
                  : 'Пыльца',
        accentCls: 'text-[#86EFAC]',
      };
  }
}

function getEffectConfinementTag(fx: SceneEffectLayer): string | null {
  if (fx.maskUrl) return 'SlimSAM';
  if (fx.polygon && fx.polygon.length >= 3) return 'Полигон';
  if (fx.emitter) return 'Эмиттер';
  if (fx.rect) return 'Зона';
  return null;
}

interface SliderControlProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  displayValue: string;
  onChange: (val: number) => void;
}

function SliderControl({
  id,
  label,
  value,
  min,
  max,
  step,
  displayValue,
  onChange,
}: SliderControlProps) {
  return (
    <div className="flex flex-col gap-1 min-w-0">
      <div className="flex items-center justify-between gap-2 text-xs">
        <label htmlFor={id} className="text-[#9AA4B4] whitespace-nowrap">
          {label}
        </label>
        <span className="font-mono tabular-nums text-[#E4E8F0]">{displayValue}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="studio-slider w-full"
      />
    </div>
  );
}

export function BottomDock({
  state,
  scenes,
  activeSceneTitle,
  cinematographyNote,
  depthSource,
  aiDepthBusy,
  aiDepthNote,
  lamaBusy,
  lamaNote,
  normalsBusy,
  comicNote,
  ldiAssets,
  collapsed,
  hasExternalDepth,
  hasCleanPlate,
  hasNormalMap,
  timelineSec,
  timelineMaxSec,
  photoCrop,
  hasModifiedEffects,
  onToggleCollapse,
  onUpdateState,
  onScrubTime,
  onToggleEffectLayer,
  onUpdateEffectOpacity,
  onResetEffects,
  onSelectScene,
  onRunAiDepth,
  onRunLaMaInpaint,
  onRunAiNormals,
  onSelectComicMode,
  onSelectComicLayout,
  onChangeComicSplitRatio,
  onRunComicPerPanelDepth,
  onUploadImage,
  onUploadDepthMap,
  onUploadCleanPlate,
  onClearCleanPlate,
  onOpenRecipe,
  onOpenTechniques,
  onResetDepth,
  onRecomputeLdi,
}: BottomDockProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const depthInputRef = useRef<HTMLInputElement | null>(null);
  const cleanPlateInputRef = useRef<HTMLInputElement | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onUploadImage(file);
      e.target.value = '';
    }
  };

  const dockTab =
    state.activeTab === 'techniques' || state.activeTab === 'masks' ? 'scene' : state.activeTab;
  const activeEffectCount = state.effects.filter((fx) => fx.enabled !== false).length;

  return (
    <div
      className={`pointer-events-none fixed inset-x-0 bottom-0 z-20 flex flex-col items-center px-3 sm:px-5 pb-2.5 transition-transform duration-200 ease-out ${
        collapsed ? 'translate-y-[calc(100%-34px)]' : 'translate-y-0'
      }`}
    >
      {/* Attached Collapse / Expand Tab */}
      <button
        type="button"
        onClick={onToggleCollapse}
        aria-expanded={!collapsed}
        className="pointer-events-auto flex items-center gap-1.5 rounded-t-md border border-b-0 border-white/[0.1] bg-[#131720] px-3.5 py-1 text-xs font-medium text-[#B8C0CE] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
      >
        {collapsed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        <span>{collapsed ? 'Открыть монитор (H)' : 'Скрыть монитор (H)'}</span>
      </button>

      {/* Main Dock Surface (Solid opaque dark studio surface — zero backdrop-filter over WebGL) */}
      <section
        aria-label="Режиссёрский монитор и инспектор слоёв эффектов"
        className="pointer-events-auto w-full max-w-[1400px] rounded-xl border border-white/[0.1] bg-[#131720] px-3 py-2.5 shadow-2xl"
      >
        {/* DIRECTOR'S MONITOR & SCENE FX LAYER INSPECTOR (Финал / Маски и FX) */}
        {dockTab === 'scene' && (
          <div className="flex flex-col gap-2">
            {/* Row 1: Scene Selector + Aspect Crop + Before/After + Upload + JSON + Techniques */}
            <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 border-b border-white/[0.07] pb-2">
              <div className="flex min-w-0 items-center gap-1 overflow-x-auto no-scrollbar">
                {scenes.map((sc) => {
                  const selected = sc.id === state.sceneId;
                  return (
                    <button
                      key={sc.id}
                      type="button"
                      onClick={() => onSelectScene(sc.id)}
                      className={`group flex items-center gap-1.5 rounded-md border px-1.5 py-1 text-left transition-colors cursor-pointer shrink-0 ${
                        selected
                          ? 'border-[#E59838] bg-[#1C222F] text-white'
                          : 'border-white/[0.08] bg-[#171B24] text-[#9AA4B4] hover:border-white/20 hover:text-white'
                      }`}
                    >
                      <img
                        src={sc.imageUrl}
                        alt={sc.title}
                        referrerPolicy="no-referrer"
                        className="h-5 w-5 rounded-sm object-cover bg-[#0B0D10]"
                      />
                      <span className="text-[11px] font-medium whitespace-nowrap">
                        {sc.title}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <div
                  role="group"
                  aria-label="Формат кадра"
                  className="flex items-center gap-0.5 rounded-md bg-[#0D1016] p-0.5 border border-white/[0.06]"
                >
                  {ASPECT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onUpdateState({ frameAspect: opt.id })}
                      className={`rounded px-1.5 py-1 text-[11px] font-mono tabular-nums transition-colors cursor-pointer whitespace-nowrap ${
                        state.frameAspect === opt.id
                          ? 'bg-[#252C3B] text-white'
                          : 'text-[#8F98A8] hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => onUpdateState({ effectsBypass: !state.effectsBypass })}
                  aria-pressed={state.effectsBypass}
                  title="Сравнить исходное фото (До) и скомпонованные слои VFX (После)"
                  className={`flex items-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    state.effectsBypass
                      ? 'border-[#E59838] bg-[#E59838] text-[#0B0D10]'
                      : 'border-white/[0.12] bg-[#1A1F2B] text-[#E4E8F0] hover:border-[#E59838]/60 hover:text-white'
                  }`}
                >
                  <SplitSquareHorizontal className="h-3.5 w-3.5" />
                  <span>{state.effectsBypass ? 'До (исходник)' : 'До / После'}</span>
                </button>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleFileChange}
                  className="hidden"
                  aria-label="Загрузить собственное изображение"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-1 rounded-md border border-white/[0.12] bg-[#1A1F2B] px-2 py-1.5 text-xs font-medium text-[#E4E8F0] hover:bg-[#232A39] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>Фото</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenRecipe}
                  aria-label="Открыть манифест JSON"
                  title="Манифест сцены (JSON)"
                  className="flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#171B24] px-2 py-1.5 text-xs font-medium text-[#9AA4B4] hover:text-white hover:border-white/20 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Code2 className="h-3.5 w-3.5" />
                  <span>JSON</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenTechniques}
                  aria-label="Открыть справочник методик VFX"
                  title="Справочник методик композитинга"
                  className="flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#171B24] px-2 py-1.5 text-xs font-medium text-[#9AA4B4] hover:text-white hover:border-white/20 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">Методики</span>
                </button>
              </div>
            </div>

            {photoCrop && state.frameAspect === '9:16' && state.comicMode === 'off' && (
              <div className="flex items-center gap-3 border-b border-white/[0.07] pb-2">
                <div className="w-full max-w-[250px]">
                  <SliderControl
                    id="slider-photo-crop"
                    label="Горизонтальный центр кадра"
                    value={photoCrop.center}
                    min={0}
                    max={1}
                    step={0.01}
                    displayValue={`${Math.round(photoCrop.center * 100)}%`}
                    onChange={photoCrop.setCenter}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => photoCrop.setCenter(null)}
                  className="rounded border border-white/[0.12] px-2 py-1 text-xs text-[#DCE2EC] hover:border-white/30 cursor-pointer"
                >
                  По центру
                </button>
              </div>
            )}

            {/* Row 2: Director's Playback Transport (Play/Pause + Timeline Scrubber) & Camera Rig */}
            <div className="flex flex-wrap xl:flex-nowrap items-center justify-between gap-3 border-b border-white/[0.07] pb-2">
              <div className="flex items-center gap-2.5 min-w-[240px] flex-1 max-w-[330px]">
                <button
                  type="button"
                  onClick={() => onUpdateState({ isPlaying: !state.isPlaying })}
                  aria-label={state.isPlaying ? 'Пауза воспроизведения' : 'Воспроизвести сцену'}
                  className="flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.12] bg-[#1A1F2B] text-[#F5F7FA] hover:border-[#E59838] transition-colors cursor-pointer shrink-0"
                >
                  {state.isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                </button>

                <div className="flex flex-1 items-center gap-2">
                  <label htmlFor="director-timeline-scrubber" className="sr-only">
                    Таймлайн кадра (секунды)
                  </label>
                  <input
                    id="director-timeline-scrubber"
                    type="range"
                    min={0}
                    max={timelineMaxSec}
                    step={0.05}
                    value={timelineSec}
                    onChange={(e) => onScrubTime(parseFloat(e.target.value))}
                    className="studio-slider flex-1"
                  />
                  <span
                    data-testid="timeline-readout"
                    className="font-mono text-[11px] tabular-nums text-[#DCE2EC] whitespace-nowrap min-w-[94px] text-right"
                  >
                    {timelineSec.toFixed(2)}s / {timelineMaxSec.toFixed(1)}s
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap sm:flex-nowrap items-center gap-3.5 shrink-0">
                <div
                  role="group"
                  aria-label="Траектория камеры"
                  className="flex items-center gap-0.5 rounded-md bg-[#0D1016] p-0.5 border border-white/[0.06] overflow-x-auto"
                >
                  {MOTION_OPTIONS.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onUpdateState({ motionPreset: m.id })}
                      className={`rounded px-2 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        state.motionPreset === m.id
                          ? 'bg-[#252C3B] text-white'
                          : 'text-[#8F98A8] hover:text-white'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-4 gap-4 w-[480px] hidden lg:grid">
                  <SliderControl
                    id="slider-parallax"
                    label="Параллакс"
                    value={state.parallaxStrength}
                    min={0.1}
                    max={1.0}
                    step={0.02}
                    displayValue={`${Math.round(state.parallaxStrength * 100)}%`}
                    onChange={(v) => onUpdateState({ parallaxStrength: v })}
                  />
                  <SliderControl
                    id="slider-convergence"
                    label="Фокус"
                    value={state.convergence}
                    min={0.1}
                    max={0.9}
                    step={0.02}
                    displayValue={`${Math.round(state.convergence * 100)}%`}
                    onChange={(v) => onUpdateState({ convergence: v })}
                  />
                  <SliderControl
                    id="slider-dof"
                    label="Боке DoF"
                    value={state.dofAmount}
                    min={0}
                    max={1}
                    step={0.05}
                    displayValue={`${Math.round(state.dofAmount * 100)}%`}
                    onChange={(v) => onUpdateState({ dofAmount: v })}
                  />
                  <SliderControl
                    id="slider-speed"
                    label="Скорость"
                    value={state.speed}
                    min={0.2}
                    max={2.0}
                    step={0.1}
                    displayValue={`${state.speed.toFixed(1)}×`}
                    onChange={(v) => onUpdateState({ speed: v })}
                  />
                </div>
              </div>
            </div>

            {/* Row 3: Scene FX Layer Inspector (Agent-Authored Z-Occluded Layers) */}
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-[#C7CDD8]">
                  <span className="font-medium text-[#F5F7FA]">Инспектор слоёв FX</span>
                  <span aria-hidden="true" className="text-[#6B7485]">·</span>
                  <span
                    data-testid="fx-active-count"
                    className="font-mono tabular-nums text-[#9AA4B4]"
                  >
                    {state.effectsBypass
                      ? `Сравнение «До» (${state.effects.length} скрыто)`
                      : `${activeEffectCount} / ${state.effects.length} активно`}
                  </span>
                  {hasModifiedEffects && (
                    <>
                      <span aria-hidden="true" className="text-[#6B7485]">·</span>
                      <button
                        type="button"
                        onClick={onResetEffects}
                        className="text-xs font-medium text-[#E59838] hover:text-[#F4B867] transition-colors cursor-pointer whitespace-nowrap"
                      >
                        Сбросить слои
                      </button>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-2 text-[#8F98A8] min-w-0">
                  <span
                    className="truncate max-w-[460px] hidden md:inline"
                    title={aiDepthNote || cinematographyNote}
                  >
                    <span className="text-[#DCE2EC]">{activeSceneTitle}</span>
                    <span aria-hidden="true" className="mx-1.5">·</span>
                    <span>{aiDepthNote || cinematographyNote}</span>
                  </span>
                  <span aria-hidden="true" className="hidden md:inline text-[#6B7485]">·</span>
                  <span className="font-mono text-[11px] tabular-nums whitespace-nowrap">
                    {DEPTH_SOURCE_LABELS[depthSource]}
                    {hasCleanPlate ? ' · Clean Plate' : ''}
                  </span>
                </div>
              </div>

              {state.effects.length > 0 ? (
                <div
                  data-testid="fx-layer-inspector"
                  className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-[154px] overflow-y-auto studio-scroll pr-0.5"
                >
                  {state.effects.map((fx) => {
                    const visible = fx.enabled !== false && !state.effectsBypass;
                    const opacity = fx.opacity ?? 0.7;
                    const typeMeta = getEffectTypeMeta(fx);
                    const confinement = getEffectConfinementTag(fx);
                    return (
                      <div
                        key={fx.id}
                        className={`flex items-center gap-2 rounded-md border px-2 py-1 transition-colors ${
                          visible
                            ? 'border-white/[0.08] bg-[#171C26]'
                            : 'border-white/[0.05] bg-[#10131B] opacity-65'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onToggleEffectLayer(fx.id)}
                          aria-pressed={visible}
                          aria-label={
                            visible ? `Скрыть слой «${fx.label}»` : `Показать слой «${fx.label}»`
                          }
                          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded border transition-colors cursor-pointer ${
                            visible
                              ? 'border-[#E59838]/45 bg-[#231D15] text-[#F4B867] hover:bg-[#2E261B]'
                              : 'border-white/[0.08] bg-[#141821] text-[#6F7888] hover:text-white'
                          }`}
                        >
                          {visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                        </button>

                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="truncate text-[11px] font-medium text-[#ECEFF4]"
                              title={fx.label}
                            >
                              {fx.label}
                            </span>
                            <span className="font-mono text-[10px] tabular-nums text-[#8F98A8] whitespace-nowrap shrink-0">
                              z {fx.depthRange[0].toFixed(2)}–{fx.depthRange[1].toFixed(2)}
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            <span className="flex items-center gap-1 text-[10px] text-[#8F98A8] whitespace-nowrap shrink-0">
                              <span className={`font-medium ${typeMeta.accentCls}`}>
                                {typeMeta.shortLabel}
                              </span>
                              {confinement && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>{confinement}</span>
                                </>
                              )}
                            </span>

                            <label htmlFor={`fx-opacity-${fx.id}`} className="sr-only">
                              Интенсивность слоя {fx.label}
                            </label>
                            <input
                              id={`fx-opacity-${fx.id}`}
                              type="range"
                              min={0}
                              max={1}
                              step={0.02}
                              disabled={!visible}
                              value={opacity}
                              onChange={(e) =>
                                onUpdateEffectOpacity(fx.id, parseFloat(e.target.value))
                              }
                              className="studio-slider flex-1 disabled:opacity-35"
                            />
                            <span className="font-mono text-[10px] tabular-nums text-[#C7CDD8] w-[28px] text-right shrink-0">
                              {Math.round(opacity * 100)}%
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/[0.07] bg-[#10131B] px-3 py-2 text-xs text-[#9AA4B4]">
                  <span>
                    У этой фотографии пока нет авторских слоёв VFX — добавьте их в JSON-манифест
                    или используйте CLI-анализ (analyze-photo + extract-mask).
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={aiDepthBusy}
                      onClick={onRunAiDepth}
                      className="flex items-center gap-1.5 rounded-md border border-[#E59838]/50 bg-[#251E15] px-2.5 py-1 text-xs font-medium text-[#F4B867] hover:bg-[#31271A] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Cpu className="h-3.5 w-3.5" />
                      <span>{aiDepthBusy ? 'Расчёт AI...' : 'AI Глубина'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={onOpenRecipe}
                      className="rounded-md border border-white/[0.12] bg-[#1A1F2B] px-2.5 py-1 text-xs font-medium text-[#E4E8F0] hover:bg-[#232A39] transition-colors cursor-pointer whitespace-nowrap"
                    >
                      Открыть JSON
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* COMIC MULTI-PANEL TAB */}
        {dockTab === 'comic' && (
          <div className="flex flex-col gap-2.5">
            {/* Row 1: Playback Mode + Auto/Manual Panel Layout */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onUpdateState({ isPlaying: !state.isPlaying })}
                  aria-label={state.isPlaying ? 'Пауза анимации' : 'Воспроизвести анимацию'}
                  className="flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.12] bg-[#1A1F2B] text-[#F5F7FA] hover:border-[#E59838] transition-colors cursor-pointer shrink-0"
                >
                  {state.isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                </button>
                <span className="text-xs text-[#8F98A8] whitespace-nowrap">Режим комикса</span>
                <div
                  role="group"
                  aria-label="Режим анимации комикса"
                  className="flex items-center gap-1 rounded-lg bg-[#0D1016] p-0.5 border border-white/[0.06]"
                >
                  {COMIC_MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onSelectComicMode(opt.id)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        state.comicMode === opt.id
                          ? 'bg-[#E59838] text-[#0B0D10]'
                          : 'text-[#9AA4B4] hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs text-[#8F98A8] whitespace-nowrap">Разметка</span>
                <div
                  role="group"
                  aria-label="Способ разбиения кадров комикса"
                  className="flex items-center gap-0.5 rounded-lg bg-[#0D1016] p-0.5 border border-white/[0.06]"
                >
                  {COMIC_LAYOUT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onSelectComicLayout(opt.id)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        state.comicLayout === opt.id
                          ? 'bg-[#252C3B] text-white'
                          : 'text-[#8F98A8] hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Row 2: Active Panel Selector + Fine-Tune Sliders + Per-Panel AI Depth CTA */}
            <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-3">
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-xs text-[#8F98A8] whitespace-nowrap">Фокус</span>
                <div
                  role="group"
                  aria-label="Выбор кадра комикса"
                  className="flex items-center gap-0.5 rounded-lg bg-[#0D1016] p-0.5 border border-white/[0.06]"
                >
                  <button
                    type="button"
                    onClick={() => onUpdateState({ comicActivePanel: -1 })}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      state.comicActivePanel === -1
                        ? 'bg-[#252C3B] text-white'
                        : 'text-[#8F98A8] hover:text-white'
                    }`}
                  >
                    Все кадры
                  </button>
                  {state.comicPanels.map((p, idx) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onUpdateState({ comicActivePanel: idx })}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        state.comicActivePanel === idx
                          ? 'bg-[#252C3B] text-[#F4B867]'
                          : 'text-[#8F98A8] hover:text-white'
                      }`}
                    >
                      Кадр {idx + 1}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid flex-1 grid-cols-2 sm:grid-cols-3 gap-3.5">
                <SliderControl
                  id="slider-comic-parallax"
                  label="Параллакс кадров"
                  value={state.parallaxStrength}
                  min={0.14}
                  max={0.65}
                  step={0.02}
                  displayValue={`${Math.round(state.parallaxStrength * 100)}%`}
                  onChange={(v) => onUpdateState({ parallaxStrength: v, moodPresetId: null })}
                />
                {state.comicLayout === 'split-2-v' || state.comicLayout === 'split-2-h' ? (
                  <SliderControl
                    id="slider-comic-split"
                    label="Линия раздела"
                    value={state.comicSplitRatio}
                    min={0.25}
                    max={0.75}
                    step={0.01}
                    displayValue={`${Math.round(state.comicSplitRatio * 100)}%`}
                    onChange={onChangeComicSplitRatio}
                  />
                ) : (
                  <div
                    className={
                      state.comicMode === 'cinema-tour'
                        ? 'transition-opacity'
                        : 'opacity-50 transition-opacity'
                    }
                    title="Длительность показа каждого кадра в режиме «Кино-комикс»"
                  >
                    <SliderControl
                      id="slider-comic-hold"
                      label="Время на кадр"
                      value={state.comicHoldSec}
                      min={2.0}
                      max={6.0}
                      step={0.2}
                      displayValue={`${state.comicHoldSec.toFixed(1)} с`}
                      onChange={(v) => onUpdateState({ comicHoldSec: v })}
                    />
                  </div>
                )}
                <SliderControl
                  id="slider-comic-speed"
                  label="Скорость"
                  value={state.speed}
                  min={0.4}
                  max={1.8}
                  step={0.1}
                  displayValue={`${state.speed.toFixed(1)}×`}
                  onChange={(v) => onUpdateState({ speed: v })}
                />
              </div>

              <button
                type="button"
                disabled={aiDepthBusy}
                onClick={onRunComicPerPanelDepth}
                className="flex items-center gap-1.5 rounded-md bg-[#E59838] px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-[#EEAA52] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Cpu className="h-3.5 w-3.5" />
                <span>{aiDepthBusy ? 'Расчёт кадров...' : 'AI Глубина по кадрам'}</span>
              </button>
            </div>

            {/* Quiet status / guidance line */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#8F98A8] pt-1 border-t border-white/[0.06]">
              <span className="truncate max-w-[780px]">
                {comicNote ||
                  aiDepthNote ||
                  (state.comicMode === 'cinema-tour'
                    ? 'Кино-комикс: камера плавно переходит от кадра к кадру с независимой 2.5D-глубиной.'
                    : state.comicMode === 'living-page'
                      ? 'Живая страница: все кадры оживают одновременно, а рамка комикса остаётся ровной без искажений.'
                      : 'Нажмите «Авто-поиск» или выберите «2 кадра ↕», чтобы разделить картинку на независимые сцены.')}
              </span>
              <span className="font-mono tabular-nums whitespace-nowrap">
                Кадров: {state.comicPanels.length >= 2 ? state.comicPanels.length : 1} · {DEPTH_SOURCE_LABELS[depthSource]}
              </span>
            </div>
          </div>
        )}

        {/* LAYERS & INPAINTING TAB */}
        {dockTab === 'layers' && (
          <div className="flex flex-col gap-3">
            {/* Pipeline Mode & Inpainting Selector */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-2.5">
              <div className="flex items-center gap-2">
                <span className="text-xs text-[#8F98A8] whitespace-nowrap">Рендер-конвейер</span>
                <div
                  role="group"
                  aria-label="Режим 2.5D рендеринга"
                  className="flex items-center gap-1 rounded-lg bg-[#0D1016] p-1 border border-white/[0.06]"
                >
                  {PIPELINE_OPTIONS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onUpdateState({ pipelineMode: p.id, depthOverlay: 'final' })}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        state.pipelineMode === p.id
                          ? 'bg-[#E59838] text-[#0B0D10]'
                          : 'text-[#9AA4B4] hover:text-white'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs text-[#8F98A8] whitespace-nowrap">Заполнение фона</span>
                <div
                  role="group"
                  aria-label="Алгоритм заполнения пустых зон фона"
                  className="flex items-center gap-1 rounded-lg bg-[#0D1016] p-1 border border-white/[0.06]"
                >
                  {INPAINT_OPTIONS.map((inp) => (
                    <button
                      key={inp.id}
                      type="button"
                      onClick={() => onUpdateState({ inpaintMode: inp.id })}
                      className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        state.inpaintMode === inp.id
                          ? 'bg-[#252C3B] text-white'
                          : 'text-[#8F98A8] hover:text-white'
                      }`}
                    >
                      {inp.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Sliders + 3 Live Diagnostic Layer Plates */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
              <div className="lg:col-span-6 grid grid-cols-2 gap-3.5">
                <SliderControl
                  id="slider-fg-cut"
                  label="Порог переднего плана"
                  value={state.foregroundCut}
                  min={0.4}
                  max={0.88}
                  step={0.02}
                  displayValue={`${Math.round(state.foregroundCut * 100)}%`}
                  onChange={(v) => onUpdateState({ foregroundCut: v })}
                />
                <SliderControl
                  id="slider-mid-cut"
                  label="Порог среднего плана"
                  value={state.midgroundCut}
                  min={0.14}
                  max={0.62}
                  step={0.02}
                  displayValue={`${Math.round(state.midgroundCut * 100)}%`}
                  onChange={(v) => onUpdateState({ midgroundCut: v })}
                />
                <SliderControl
                  id="slider-z-sep"
                  label="Разнос слоёв (Z)"
                  value={state.layerSeparation}
                  min={0.15}
                  max={1.0}
                  step={0.05}
                  displayValue={`${Math.round(state.layerSeparation * 100)}%`}
                  onChange={(v) => onUpdateState({ layerSeparation: v })}
                />
                <SliderControl
                  id="slider-feather"
                  label="Растушёвка краёв"
                  value={state.edgeFeather}
                  min={0.02}
                  max={0.16}
                  step={0.01}
                  displayValue={`${Math.round(state.edgeFeather * 100)}%`}
                  onChange={(v) => onUpdateState({ edgeFeather: v })}
                />
              </div>

              {/* Real-time LDI & Disocclusion Inpainting Inspector Thumbnails */}
              <div className="lg:col-span-6 grid grid-cols-3 gap-2.5">
                <div className="flex flex-col gap-1">
                  <div className="h-16 w-full overflow-hidden rounded-md border border-white/10 bg-[#0B0D10]">
                    {ldiAssets ? (
                      <img
                        src={ldiAssets.foregroundPreviewUrl}
                        alt="Вырезанный передний слой"
                        className="h-full w-full object-contain"
                      />
                    ) : (
                      <div className="h-full w-full bg-[#161A22]" />
                    )}
                  </div>
                  <span className="text-[11px] text-[#9AA4B4] truncate">Передний слой (FG)</span>
                </div>

                <div className="flex flex-col gap-1">
                  <div className="h-16 w-full overflow-hidden rounded-md border border-white/10 bg-[#0B0D10]">
                    {ldiAssets ? (
                      <img
                        src={ldiAssets.holeMaskPreviewUrl}
                        alt="Зона дисокклюзии фона"
                        className="h-full w-full object-contain"
                      />
                    ) : (
                      <div className="h-full w-full bg-[#161A22]" />
                    )}
                  </div>
                  <span className="text-[11px] text-[#9AA4B4] truncate">Зона разрыва (Hole)</span>
                </div>

                <div className="flex flex-col gap-1">
                  <div className="h-16 w-full overflow-hidden rounded-md border border-[#E59838]/40 bg-[#0B0D10]">
                    {ldiAssets ? (
                      <img
                        src={ldiAssets.inpaintedPreviewUrl}
                        alt="Восстановленный фон Inpaint"
                        className="h-full w-full object-contain"
                      />
                    ) : (
                      <div className="h-full w-full bg-[#161A22]" />
                    )}
                  </div>
                  <span className="text-[11px] text-[#F4B867] truncate">
                    {ldiAssets?.usingCleanPlate ? 'Clean Plate (HD)' : 'Заполненный фон'}
                  </span>
                </div>
              </div>
            </div>

            {/* Unboxed quantitative summary + LaMa Neural Clean Plate override */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#8F98A8] pt-1 border-t border-white/[0.06]">
              <div className="flex items-center gap-2 font-mono tabular-nums min-w-0">
                <span className="truncate">
                  {lamaNote ||
                    `Зона дисокклюзии: ${ldiAssets ? `${ldiAssets.holeCoveragePercent}%` : '—'} · ${
                      ldiAssets?.usingCleanPlate
                        ? 'Источник: HD Clean Plate'
                        : `Восстановлено: ${ldiAssets ? ldiAssets.filledPixels.toLocaleString('ru-RU') : '—'} пикс.`
                    }`}
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  disabled={lamaBusy}
                  onClick={onRunLaMaInpaint}
                  className="flex items-center gap-1.5 rounded-md border border-[#E59838]/45 bg-[#251E15] px-2.5 py-1 text-xs font-medium text-[#F4B867] hover:bg-[#31271A] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{lamaBusy ? 'Расчёт LaMa...' : 'Нейро-фон (LaMa)'}</span>
                </button>
                <input
                  ref={cleanPlateInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  aria-label="Загрузить чистый фон Clean Plate"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      onUploadCleanPlate(file);
                      e.target.value = '';
                    }
                  }}
                />
                <button
                  type="button"
                  onClick={() => cleanPlateInputRef.current?.click()}
                  className="flex items-center gap-1.5 text-xs font-medium text-[#DCE2EC] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Layers className="h-3.5 w-3.5 text-[#E59838]" />
                  <span>{hasCleanPlate ? 'Заменить Clean Plate' : 'Загрузить чистый фон'}</span>
                </button>
                {hasCleanPlate && (
                  <button
                    type="button"
                    onClick={onClearCleanPlate}
                    className="text-xs text-[#9AA4B4] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Сбросить фон
                  </button>
                )}
                <button
                  type="button"
                  onClick={onRecomputeLdi}
                  className="text-xs font-medium text-[#E59838] hover:text-[#F4B867] transition-colors cursor-pointer whitespace-nowrap"
                >
                  Пересчитать
                </button>
              </div>
            </div>
          </div>
        )}

        {/* DEPTH MAP SCULPTING TAB */}
        {dockTab === 'depth' && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-2.5">
              <div className="flex items-center gap-2">
                <span className="text-xs text-[#8F98A8] whitespace-nowrap">Визуализация</span>
                <div
                  role="group"
                  aria-label="Режим просмотра карты глубины"
                  className="flex items-center gap-1 rounded-lg bg-[#0D1016] p-1 border border-white/[0.06]"
                >
                  {OVERLAY_OPTIONS.map((ov) => (
                    <button
                      key={ov.id}
                      type="button"
                      onClick={() => onUpdateState({ depthOverlay: ov.id })}
                      className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        state.depthOverlay === ov.id
                          ? 'bg-[#E59838] text-[#0B0D10]'
                          : 'text-[#9AA4B4] hover:text-white'
                      }`}
                    >
                      {ov.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs text-[#8F98A8] whitespace-nowrap">Кисть глубины</span>
                <div
                  role="group"
                  aria-label="Инструмент кисти глубины"
                  className="flex items-center gap-1 rounded-lg bg-[#0D1016] p-1 border border-white/[0.06]"
                >
                  {BRUSH_OPTIONS.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => onUpdateState({ brushTool: b.id })}
                      className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        state.brushTool === b.id
                          ? 'bg-[#252C3B] text-white'
                          : 'text-[#8F98A8] hover:text-white'
                      }`}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3.5 items-end">
              <div className="sm:col-span-3">
                <SliderControl
                  id="slider-brush-radius"
                  label="Размер кисти"
                  value={state.brushRadius}
                  min={0.03}
                  max={0.22}
                  step={0.01}
                  displayValue={`${Math.round(state.brushRadius * 100)} px`}
                  onChange={(v) => onUpdateState({ brushRadius: v })}
                />
              </div>
              <div className="sm:col-span-2">
                <SliderControl
                  id="slider-brush-strength"
                  label="Нажим"
                  value={state.brushStrength}
                  min={0.15}
                  max={1.0}
                  step={0.05}
                  displayValue={`${Math.round(state.brushStrength * 100)}%`}
                  onChange={(v) => onUpdateState({ brushStrength: v })}
                />
              </div>
              <div className="sm:col-span-2">
                <SliderControl
                  id="slider-depth-contrast"
                  label="Контраст"
                  value={state.depthContrast}
                  min={0.6}
                  max={1.6}
                  step={0.05}
                  displayValue={`${state.depthContrast.toFixed(2)}×`}
                  onChange={(v) => onUpdateState({ depthContrast: v })}
                />
              </div>

              <div className="sm:col-span-5 flex flex-wrap items-center justify-end gap-1.5">
                <button
                  type="button"
                  disabled={aiDepthBusy}
                  onClick={onRunAiDepth}
                  className="flex items-center gap-1.5 rounded-md bg-[#E59838] px-2.5 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-[#EEAA52] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Cpu className="h-3.5 w-3.5" />
                  <span>{aiDepthBusy ? 'Расчёт AI...' : 'Авто-глубина AI'}</span>
                </button>
                <button
                  type="button"
                  disabled={normalsBusy}
                  onClick={onRunAiNormals}
                  className="flex items-center gap-1.5 rounded-md border border-sky-400/35 bg-[#15222E] px-2.5 py-2 text-xs font-medium text-sky-200 hover:bg-[#1C2E3F] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{normalsBusy ? 'Нормали...' : hasNormalMap ? 'Обн. нормали' : 'AI Нормали'}</span>
                </button>
                <input
                  ref={depthInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  aria-label="Загрузить карту глубины PNG"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      onUploadDepthMap(file);
                      e.target.value = '';
                    }
                  }}
                />
                <button
                  type="button"
                  onClick={() => depthInputRef.current?.click()}
                  className="flex items-center gap-1.5 rounded-md border border-[#E59838]/40 bg-[#251E15] px-2.5 py-2 text-xs font-medium text-[#F4B867] hover:bg-[#31271A] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ImagePlus className="h-3.5 w-3.5" />
                  <span>{hasExternalDepth ? 'Сменить PNG' : 'Карта PNG'}</span>
                </button>
                <button
                  type="button"
                  onClick={onResetDepth}
                  className="flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-[#1A1F2B] px-2.5 py-2 text-xs font-medium text-[#E4E8F0] hover:bg-[#232A39] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Сбросить</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#8F98A8] pt-1 border-t border-white/[0.06]">
              <span>
                Рисуйте по кадру (белый — ближе, чёрный — дальше) · 16-бит R16F буфер · Depth Anything V2 Base + MoGe-2 нормали.
              </span>
              <span className="font-mono tabular-nums whitespace-nowrap">
                {DEPTH_SOURCE_LABELS[depthSource]}
                {hasNormalMap ? ' · MoGe-2 Normals' : ''}
              </span>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
