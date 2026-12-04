# Parallaxia — Agent-First 2.5D VFX Compositing Playbook

> **Назначение документа:** главный рабочий «скилл» и регламент для AI-агента при превращении новой фотографии пользователя в живую 2.5D VFX-сцену (100% локально, без платных API).
> **Главное правило (`ADR-0006`):** никогда не накладывай плоские глобальные эффекты «поверх всей картинки». Каждый эффект (туман, пыль, дождь, искры, лучи, свет, движение) должен быть **осознанно встроен в 3D-пространство кадра** с учётом карты глубины, масок, источников света и перекрытия передним планом.

---

## Статус инструментов (Code Beats Docs)

- **Уже работает прямо сейчас в коде:**
  - Декларативные JSON-манифесты `src/scenes/*.json` (автозагрузка через `import.meta.glob`, валидация в `depthPipeline.test.ts`).
  - Локальный набор анализа и вырезки (`ISSUE-004`): `scripts/analyze-photo.ts` (`Depth Anything V2 Small q8` + палитра/black-level + координатная сетка глубины), `scripts/extract-mask.ts` (`SlimSAM-77 q8` по точкам/рамке + `BRIA RMBG-1.4 q8` для волос/силуэтов + склейка краёв глубины), а также HTTP API `/api/vision-status`, `/api/analyze-photo`, `/api/extract-mask`.
  - Детерминированная инспекция кадров в браузере: `?t=<секунды>` (синхронизировано с MP4-экспортом через `computeSyncedSimTime`), `?fx=0` (сырой кадр «До» без VFX) и `?overlay=masks` (Z-срезы `FG/MID/BG`, зоны глубины и все `effects[]` эмиттеры/полигоны с координатами `0..1`).
  - Модульный Z-окклюдированный WebGL2 VFX-стек `effects[]` (`ISSUE-005` / `ISSUE-007`, `src/engine/effects/`): `volumetric-fog` (+ Light Wrap, `blackLevel`, `grain`), бесшовные `god-rays` (единичный вектор `dirFromOrigin` без шва `atan`), `point-light` (Sobel Depth-to-Normal + мерцание), `flow-motion` (Dual-Phase Flowmap строго внутри маски/`maskUrl`), `depth-particles` (Soft Depth Fade + усиление яркости рядом со светом), `puppet-sway` (маятниковое/изгибное/дыхательное покачивание объекта вокруг точки крепления `pivot` строго по маске SlimSAM с фоновым инфиллом) и `custom-canvas` (процедурные Canvas2D-акторы из `src/scenes/scripts/` с попиксельной Z-окклюзией и точным параллаксом).
  - Режиссёрский монитор и **Инспектор слоёв FX** (`ISSUE-006`): диагностические вкладки `Финал · Маски и FX · Глубина · 3D Слои · Комикс`, Play/Pause + таймлайн-скруббер `0.0s–8.0s`, послойные тумблеры видимости и подстройки интенсивности без пересборки mask-атласов, кнопка `До / После` и детерминированный экспорт `.mp4` / PNG.
  - 3-канальный RGB Guided Filter, гибридный POM + LDI + HD Clean Plate (`cleanPlateUrl`) WebGL2-рендерер, `9:16` кроп и мульти-панельные комиксы.

---

## Стандартный цикл работы агента с новым фото

### Шаг 1. Визуальный анализ и замер сцены
1. Помести исходное изображение в `src/assets/images/<slug>.jpg` (или `.png` / `.webp`).
2. Запусти локальный анализ фото (`Depth Anything V2 Small q8` + палитра/black-level + сетка координат/глубины):
   ```bash
   npm run analyze-photo -- --input src/assets/images/<slug>.jpg --slug <slug>
   ```
   Скрипт создаст `src/assets/images/<slug>_depth.png`, диагностическую сетку `.playwright-cli/diag/<slug>_probe_grid.png` и JSON-отчёт `.playwright-cli/diag/<slug>_analysis.json`.
3. Открой `<slug>_probe_grid.png` через `view_file` и составь **план композитинга** по точным цифрам `(x, y, z)`, уровню чёрного (`Black Floor`) и найденным источникам света (`L1..L4`):
   - **Планы глубины (`z ∈ [0..1]`, где `1` = ближе к камере):** где дальний фон, средний план, главный герой, и где проходят наклонные поверхности (пол, стол, дорога).
   - **Источники света и цветовая палитра:** откуда падает свет (окно, фонарь, закат, неон), какой уровень чёрного у теней, какие цвета доминируют в атмосфере.
   - **Осознанный список VFX-слоёв:** что и *за кем* должно находиться (например: *туман в долине `z: 0.12..0.48` за героем на `z: 0.85`*, *искры строго из фонаря `(0.16, 0.29, z: 0.38)`*, *дождь только за стеклом окна*, *движение воды/веток только внутри маски*).

### Шаг 2. Вырезка масок и подготовка Clean Plate (когда нужно)
- **Точечная маска объекта (`SlimSAM-77 q8`):** укажи нормализованные `[0..1]` координаты из `probe_grid.png` (`--point` включить, `--neg` исключить; не комбинируй `--box` вместе с `--point` — ONNX-граф SlimSAM принимает ≤ 4 входов и игнорирует `input_boxes`). Проверенный пример для листвы оливы (`botanical-atelier`, `IoU=0.9405`):
  ```bash
  npm run extract-mask -- --mode sam --input src/assets/images/scene_botanical_atelier_1795441167857.jpg --slug botanical_atelier --name olive --point 0.34,0.28 --point 0.28,0.34 --point 0.38,0.38 --neg 0.34,0.62 --neg 0.14,0.22 --neg 0.56,0.25
  ```
- **Тонкий силуэт героя + склейка краёв глубины (`BRIA RMBG-1.4 q8`, fallback `MODNet`):** убирает мягкие ореолы глубины вокруг волос/плеч, создавая `<slug>_mask_subject.png` и `<slug>_depth_fused.png`. Проверенный пример (`twilight-balcony-9x16`):
  ```bash
  npm run extract-mask -- --mode subject --input src/assets/images/scene_vertical_story_9x16_1795584426409.jpg --slug twilight_balcony --fuse-depth src/assets/images/scene_vertical_story_9x16_depth.png
  ```
  Всегда проверяй `<slug>_mask_<name>_preview.png` через `view_file` перед записью в манифест.
- **HD Clean Plate (`cleanPlateUrl`):** для сцен, где крупный объект переднего плана отрывается от сложного фона (книги, окна, архитектура), создай копию кадра без переднего объекта (`generate_image` с `ImagePaths`) и пропиши `"cleanPlateUrl": "/src/assets/images/<slug>_clean_plate.jpg"`.

### Шаг 3. Сборка JSON-манифеста `src/scenes/<NN>-<slug>.json`
- Заполни базовые поля (`id`, `order`, `title`, `category`, `imageUrl`, `depthMapUrl`, опционально `cleanPlateUrl`, `aspectRatio`, `defaultConvergence`, `defaultForegroundCut`, `defaultMidgroundCut`, `blueprint`).
- Опиши массив **`effects[]`** (до 8 шейдерных слоёв + до 4 слоёв частиц; валидация в `src/engine/effects/schema.ts`, см. эталон `src/scenes/00-vertical-twilight-balcony.json`):
  - **Общие поля слоя:** `id`, `label`, `type`, `depthRange: [min, max]`, `depthFeather`, опционально `polygon` / `rect` / `emitter` / `maskUrl`, `color`, `opacity`, `blendMode` (`normal | screen | add | soft-light`), `speed`.
  - **`volumetric-fog`:** `density`, `scale`, `wind: [vx, vy]`, `lightWrap` (мягкое обтекание силуэта переднего плана без «картонной вырезки»), `blackLevel` (hex из `analyze-photo` Black Floor), `grain`, `turbulence`.
  - **`god-rays`:** реальный `origin: [x, y]` источника света на фото, `decay`, `spread`, `rayCount`, `weight`, `shimmer`.
  - **`point-light`:** `origin: [x, y]`, `lightZ`, `radius`, `intensity`, `flicker`, `flickerSpeed`, `normalStrength` (Sobel Depth-to-Normal релайтинг ближайших поверхностей), `coreGlow`.
  - **`flow-motion`:** `direction: [dx, dy]`, `strength`, `cycleSec` (бесшовный Dual-Phase цикл), `noiseScale`, `turbulence` — строго внутри маски воды/облаков/листвы (через `polygon` или SlimSAM `maskUrl`, например `"/src/assets/images/botanical_atelier_mask_olive.png"` в `04-botanical-atelier.json`), никогда не искажай архитектуру.
  - **`depth-particles`:** `preset` (`dust | rain | snow | embers | petals`), `count`, `size`, `velocity: [vx, vy]`, `turbulence`, `softDepthFade`, `lightBoost`, `secondaryColor` — ограничивай `polygon`/`emitter`/`rect` (на комиксах строго внутри рамки панели или окна).
  - **`puppet-sway` (покачивание подвесных/гибких объектов вокруг `pivot`):** `mode` (`pendulum | bend | breathe`), `pivot: [x, y]` (точка крепления, смещение в ней строго `0`), `amplitudeDeg` (`0..18`, обычно `1.5–2.5°` для фонарей), `swayPx`, `frequency`, `phase` + обязательная точная маска (`maskUrl` из `SlimSAM`, например `twilight_balcony_mask_lantern.png`, рекомендуется дублировать узким `rect` вокруг объекта) и `depthRange`, чтобы фон и опоры не искажались (загрузчик масок работает fail-closed: при ошибке загрузки `maskUrl` слой обнуляется, а не качает весь кадр).
  - **`custom-canvas` (сюжетные процедурные акторы: прохожие, птицы, пар, рябь):**
    1. Создай чистый детерминированный скрипт `src/scenes/scripts/<slug>-<actor>.ts`, экспортирующий `CustomCanvasDrawFn = (ctx, width, height, simTimeSec, params) => void` (без `Math.random()` / `Date.now()` — всё только от `simTimeSec`, чтобы работали `?t=<sec>` и MP4-экспорт).
    2. Зарегистрируй `scriptId` в `src/scenes/scripts/registry.ts` (статический объект, чтобы Node-тесты `depthPipeline.test.ts` не падали без Vite).
    3. Подключи слой в `effects[]`: `{ id, label, type: "custom-canvas", scriptId, depthRange, depthFeather, polygon|rect|maskUrl, opacity, blendMode, resolution: 640, params }` (см. `street-walkers` в `src/scenes/00-vertical-twilight-balcony.json`).

### Шпаргалка по фильтрам внутри `blueprint.regions[]` (актуально для ручной доводки глубины)
Порядок зон: **от дальнего фона → к среднему → к переднему плану**.

| Поле | Когда применять | Пример |
|---|---|---|
| `shape: "polygon"` + `points` | Сложные силуэты, столы, полы, стены | `[[0.1,0.7], [0.6,0.7], [0.5,1.0], [0.0,1.0]]` |
| `depthBottom` | Наклонные плоскости (пол, стол, дорога) без ступенек | `depth: 0.35, depthBottom: 0.85` |
| `horizontalTilt` (в `blueprint`) | Комнаты/фасады под углом | `0.18` / `-0.18` |
| `lumaMax` / `lumaMin` | Тёмный силуэт на фоне светлого окна / светлое окно за рамами *(не ставь `lumaMax` на объекты с яркими бликами!)* | `lumaMax: 0.42` |
| `greenMin` / `satMin` | Зелёная листва или яркий объект на сером фоне | `greenMin: 0.012` |
| `colorTarget` + `invertColorTarget` | Хромакей фона (всё внутри полигона, кроме цвета стены/неба) | `colorTarget: [220,225,232], invertColorTarget: true` |

---

## Шаг 4. Детерминированная проверка в браузере (Playwright)
После правки манифеста перезапусти dev-сервер и проверь:
1. **Теплокарта глубины:** `http://localhost:3000/?scene=<slug>&tab=depth&overlay=heatmap`
2. **Инспекция масок и Z-срезов:** `http://localhost:3000/?scene=<slug>&overlay=masks&t=1.0`
3. **Финальный рендер и «До / После» на точных таймкодах (POM):** `http://localhost:3000/?scene=<slug>&tab=scene&overlay=final&pipeline=pom&t=1.2` и `&t=1.2&fx=0` (сырой кадр без эффектов), а также `&t=2.4`
4. **Разрывы и Clean Plate / LDI:** `http://localhost:3000/?scene=<slug>&tab=layers&pipeline=pom` и `&pipeline=exploded`
5. **Юнит-тесты манифестов:** `npx --yes tsx --test src/engine/depthPipeline.test.ts`
6. **Герой вне центра в 9:16:** добавь `&cropX=0.62` к `?scene=alpine-explorer&aspect=9:16&t=0`. Это координата желаемого центра по ширине исходника (0 — слева, 1 — справа); рамка останавливается у края. Выбери положение по композиции, затем проверь несколько кадров в движении и MP4. Работает для указанной встроенной сцены в обычном режиме; не переносится на другое фото или комикс. Без параметра сохраняется центральный кроп.

7. **Герой вне центра у загруженного фото:** в «Финал» нажми «Фото», выбери широкий исходник и формат `9:16`. В «Горизонтальный центр кадра» сдвинь окно к герою, затем проверь начало и конец движения. Кнопка «По центру» возвращает стандартное кадрирование. Положение действует только для текущего фото, не меняет «Авто» и не сохраняется после новой загрузки или перезагрузки. В режиме комикса этой настройки нет.

### Сравнение двух готовых экспортов на одинаковых кадрах
Если уже есть два MP4 Parallaxia с одними настройками длительности и размера, собери четыре пары кадров без нового рендера:

```bash
node --import tsx scripts/compare-motion.ts centered.mp4 focused.mp4 comparison.png
```

Нужны локальные `ffmpeg` и `ffprobe` в PATH (в студии ничего включать не надо). Слева «До», справа «После»; лист подписывает реальное время первого, двух промежуточных и последнего кадров. Команда откажется сравнивать разные размеры, число кадров или таймкоды (допуск 1 мс) и не перезапишет существующий PNG. Смотри лист для проверки композиции и крупных артефактов, а оба ролика в движении отдельно: четыре кадра не выявляют мерцание между ними. Для честного сравнения оставь неизменными скорость камеры и прочие параметры, кроме проверяемой правки.

### Чек-лист качества композитинга (перед показом пользователю)
- [ ] **Нет «эффектов поверх лица»:** фоновый туман/дождь/дымка чётко и мягко скрываются за передним планом.
- [ ] **Естественные края:** нет ореолов на силуэтах, присутствует мягкий Light Wrap при ярком фоне.
- [ ] **Привязка к физике фото:** лучи идут из реального источника, искры/пар — из реального объекта, ветер/вода — только внутри своих масок.
- [ ] **Нет артефактов глубины и комикс-полей:** полы плавные (`depthBottom`), на комиксах нет вытекания эффектов на рамки.
- [ ] **0 ошибок в консоли и 100% зелёные тесты** (`depthPipeline.test.ts` + `npm run lint` + `npm run build`).
