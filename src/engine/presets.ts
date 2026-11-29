import { STUDIO_SCENES } from '../scenes/registry';
import type { MoodPresetItem, TechniqueGuideItem } from './types';

export { STUDIO_SCENES };

/**
 * 1-click anti-artifact mood presets calibrated for stable, clean 2.5D motion
 * on arbitrary uploaded photos, illustrations, and 9:16 vertical stories.
 */
export const MOOD_PRESETS: MoodPresetItem[] = [
  {
    id: 'soft-volume',
    label: 'Мягкий объём',
    description: 'Безопасный кино-диапазон без разрывов краёв — подходит для 95% картинок.',
    patch: {
      pipelineMode: 'pom',
      motionPreset: 'breathe',
      parallaxStrength: 0.28,
      dofAmount: 0.18,
      chromaticAmount: 0.08,
      vignetteAmount: 0.26,
      speed: 0.85,
      atmosphere: 'embers',
      lightRays: 0.22,
      ambientSway: 0.2,
      depthContrast: 0.92,
      inpaintMode: 'multipass',
      isPlaying: true,
    },
  },
  {
    id: 'cinema-push',
    label: 'Кино-наезд',
    description: 'Плавное приближение камеры (Ken Burns) с мягким 2.5D-объёмом и лучами света.',
    patch: {
      pipelineMode: 'pom',
      motionPreset: 'ken-burns',
      parallaxStrength: 0.34,
      dofAmount: 0.28,
      chromaticAmount: 0.12,
      vignetteAmount: 0.36,
      speed: 0.9,
      atmosphere: 'dust',
      lightRays: 0.36,
      ambientSway: 0.16,
      depthContrast: 1.0,
      inpaintMode: 'multipass',
      isPlaying: true,
    },
  },
  {
    id: 'living-portrait',
    label: 'Живой портрет',
    description: 'Фиксирует героя на переднем плане и деликатно размывает дышащий фон.',
    patch: {
      pipelineMode: 'pom',
      motionPreset: 'orbit',
      parallaxStrength: 0.24,
      convergence: 0.72,
      dofAmount: 0.42,
      chromaticAmount: 0.08,
      vignetteAmount: 0.3,
      speed: 0.75,
      atmosphere: 'dust',
      lightRays: 0.18,
      ambientSway: 0.12,
      depthContrast: 0.88,
      inpaintMode: 'multipass',
      isPlaying: true,
    },
  },
  {
    id: 'deep-glide',
    label: 'Глубокий проезд',
    description: 'Выраженный боковой параллакс, мягкий ветер и лёгкий туман для пейзажей.',
    patch: {
      pipelineMode: 'pom',
      motionPreset: 'truck',
      parallaxStrength: 0.48,
      dofAmount: 0.22,
      chromaticAmount: 0.14,
      vignetteAmount: 0.34,
      speed: 1.0,
      atmosphere: 'mist',
      lightRays: 0.28,
      ambientSway: 0.32,
      depthContrast: 1.08,
      inpaintMode: 'multipass',
      isPlaying: true,
    },
  },
];

export const PRO_TECHNIQUES: TechniqueGuideItem[] = [
  {
    id: 'ai-depth-rmbg-fusion',
    index: '01',
    title: 'ONNX-анализ сцены: Depth Anything V2 + BRIA RMBG-1.4',
    industryTools: 'Depth Anything V2 Small q8 · BRIA RMBG-1.4 q8 · RGB Guided Filter',
    summary:
      'Локальный CPU-пайплайн вычисляет карту глубины, палитру, уровень чёрного (Black Floor) и точный силуэт героя, после чего склеивает края глубины с альфа-маской — убирая мягкие ореолы вокруг волос и плеч.',
    howItWorks:
      'CLI-инструменты analyze-photo и extract-mask сохраняют карту глубины и диагностическую сетку координат (x, y, z), чтобы каждый VFX-слой точно попадал в свой план глубины без гаданий.',
    proTip:
      'Откройте вкладку «Глубина» (Теплокарта) или «Маски и FX», чтобы увидеть точные Z-срезы переднего, среднего и дальнего планов.',
    applyPatch: {
      activeTab: 'depth',
      depthOverlay: 'heatmap',
      pipelineMode: 'pom',
    },
  },
  {
    id: 'slimsam-dual-phase-flow',
    index: '02',
    title: 'Точечные маски SlimSAM-77 и Dual-Phase Flowmap',
    industryTools: 'SlimSAM-77 Uniform q8 · Wallpaper Engine Dual-Phase Flow',
    summary:
      'Вместо общего «покачивания» всей картинки движение применяется строго внутри вырезанной ONNX-маски или полигона — шевелятся только листья, вода или облака, а архитектура и вазы остаются монолитными.',
    howItWorks:
      'Две фазы UV-смещения со сдвигом на полпериода плавно перетекают друг в друга по треугольной волне, создавая абсолютно бесшовное течение без скачков и «резиновых» краёв.',
    proTip:
      'Посмотрите сцену «Ателье у окна» или откройте вкладку «Маски и FX», чтобы увидеть границы масок и полигонов эффектов.',
    applyPatch: {
      activeTab: 'masks',
      depthOverlay: 'masks',
      pipelineMode: 'pom',
    },
  },
  {
    id: 'volumetric-fog-light-wrap',
    index: '03',
    title: 'Z-окклюдированный объёмный туман и Nuke Light Wrap',
    industryTools: 'Nuke Light Wrap · Multi-Octave FBM · Black-Level Matching',
    summary:
      'Туман и дымка живут строго в заданном коридоре глубины (depthRange) за передним планом, сохраняют фотографический уровень чёрного (blackLevel) и мягко обтекают контур героя через Light Wrap.',
    howItWorks:
      'Шейдер сэмплирует 8 соседних точек глубины вокруг края переднего плана: там, где за силуэтом светится туман, 3–8 пикселей контура получают деликатное контровое свечение, убирая эффект «картонной вырезки».',
    proTip:
      'Нажмите «До / После» на нижней панели, чтобы сравнить чистый исходник и скомпонованную 2.5D-сцену на одном кадре.',
    applyPatch: {
      activeTab: 'scene',
      depthOverlay: 'final',
      pipelineMode: 'pom',
      effectsBypass: false,
    },
  },
  {
    id: 'god-rays-sobel-relighting',
    index: '04',
    title: 'Лучи света (GPU Gems 3) и релайтинг Sobel Depth-to-Normal',
    industryTools: 'GPU Gems 3 Radial Scattering · Sobel Normals · Soft Depth Particles',
    summary:
      'Солнечные лучи исходят из реальной точки света на фото и перекрываются силуэтами, а фонари и неон восстанавливают 3D-нормали по карте глубины и физически подсвечивают ближайшие поверхности.',
    howItWorks:
      'Частицы (искры, пыльца, снег, лепестки) проходят мягкий Z-тест (Soft Depth Fade) и усиливают яркость, пролетая сквозь лучи или рядом с активными источниками света.',
    proTip:
      'Включайте и отключайте отдельные слои в инспекторе сцены («глаз» и интенсивность), чтобы оценить вклад каждого источника.',
    applyPatch: {
      activeTab: 'scene',
      depthOverlay: 'final',
      pipelineMode: 'pom',
      effectsBypass: false,
    },
  },
  {
    id: 'clean-plate-ldi',
    index: '05',
    title: 'Гибрид POM + LDI 3D-разбор слоёв и HD Clean Plate',
    industryTools: 'DepthFlow · Nuke Projections · 3D Photo Inpainting',
    summary:
      'Лучевой шейдер (POM) сохраняет плавную геометрию полов и улиц, а многопроходный Inpaint или загруженный Clean Plate закрывают скрытые зоны дисокклюзии за передним планом.',
    howItWorks:
      'Во вкладке «3D Слои» можно раздвинуть передний, средний и дальний планы по оси Z, проверить маску разрывов и при необходимости подгрузить чистый фон Clean Plate.',
    proTip:
      'Переключите режим на «3D Разбор слоёв», чтобы визуально проинспектировать разделение планов.',
    applyPatch: {
      activeTab: 'layers',
      pipelineMode: 'exploded',
      inpaintMode: 'multipass',
      layerSeparation: 0.65,
    },
  },
  {
    id: 'deterministic-mp4-comics',
    index: '06',
    title: 'Мульти-панельные комиксы и детерминированный экспорт MP4',
    industryTools: 'Zero-Bleed Panel Clamping · WebCodecs H.264 · mp4-muxer',
    summary:
      'Комикс-страницы разбиваются на независимые кадры с раздельной AI-глубиной и абсолютно ровными рамками, а финальный ролик (9:16 или оригинал) кодируется покадрово в H.264 MP4 без пропусков.',
    howItWorks:
      'Таймлайн монитора, URL-параметр ?t=<сек> и WebCodecs-экспорт используют единую формулу времени computeSyncedSimTime — предпросмотр на любом кадре на 100% совпадает с финальным MP4.',
    proTip:
      'Передвиньте ползунок таймлайна на нужную секунду для точной проверки кадра, затем нажмите «Экспорт» в верхнем правом углу.',
    applyPatch: {
      activeTab: 'comic',
      pipelineMode: 'pom',
    },
  },
];
