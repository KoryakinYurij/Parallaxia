import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { estimateDepthMap, getDepthModelStatus } from './src/engine/depthService';
import {
  analyzePhoto,
  extractObjectMaskSlimSam,
  extractSubjectMatte,
  getVisionModelsStatus,
  type SamPromptPoint,
} from './src/engine/visionService';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '24mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      mode: 'local-studio',
      depth: getDepthModelStatus(),
      vision: getVisionModelsStatus(),
    });
  });

  app.get('/api/depth-status', (_req, res) => {
    res.json(getDepthModelStatus());
  });

  app.get('/api/vision-status', (_req, res) => {
    res.json(getVisionModelsStatus());
  });

  app.post('/api/depth-estimate', async (req, res) => {
    const image = req.body?.image;
    const panels = Array.isArray(req.body?.panels) ? req.body.panels : undefined;
    if (typeof image !== 'string' || image.trim().length < 10) {
      res.status(400).json({ error: 'Не передано изображение для расчёта карты глубины.' });
      return;
    }
    try {
      const result = await estimateDepthMap(image, panels);
      res.json(result);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Ошибка нейросетевого расчёта глубины.';
      const status =
        message.includes('Ожидается изображение') || message.includes('Недопустимый путь')
          ? 400
          : 500;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/analyze-photo', async (req, res) => {
    const image = req.body?.image;
    const panels = Array.isArray(req.body?.panels) ? req.body.panels : undefined;
    const cols = typeof req.body?.cols === 'number' ? req.body.cols : undefined;
    const rows = typeof req.body?.rows === 'number' ? req.body.rows : undefined;
    const title = typeof req.body?.title === 'string' ? req.body.title.slice(0, 64) : undefined;
    if (typeof image !== 'string' || image.trim().length < 10) {
      res.status(400).json({ error: 'Не передано изображение для анализа.' });
      return;
    }
    try {
      const result = await analyzePhoto(image, {
        cols,
        rows,
        panels,
        title,
        allowFilePath: false,
      });
      res.json({
        width: result.width,
        height: result.height,
        aspectRatio: result.aspectRatio,
        depthWidth: result.depthWidth,
        depthHeight: result.depthHeight,
        durationMs: result.durationMs,
        model: result.model,
        panelCount: result.panelCount,
        colorStats: result.colorStats,
        probeGrid: result.probeGrid,
        depthDataUrl: result.depthDataUrl,
        probeGridDataUrl: result.probeGridDataUrl,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Ошибка анализа фотографии.';
      const status =
        message.includes('Ожидается изображение') || message.includes('Недопустимый путь')
          ? 400
          : 500;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/extract-mask', async (req, res) => {
    const image = req.body?.image;
    const mode = req.body?.mode === 'subject' ? 'subject' : 'sam';
    if (typeof image !== 'string' || image.trim().length < 10) {
      res.status(400).json({ error: 'Не передано изображение для выделения маски.' });
      return;
    }
    try {
      if (mode === 'subject') {
        const fuseDepth =
          typeof req.body?.fuseDepth === 'string' ? req.body.fuseDepth : undefined;
        const edgeHaloWidthPx =
          typeof req.body?.edgeHaloWidthPx === 'number' ? req.body.edgeHaloWidthPx : undefined;
        const result = await extractSubjectMatte(image, {
          fuseDepth,
          edgeHaloWidthPx,
          allowFilePath: false,
        });
        res.json({
          mode: 'subject',
          width: result.width,
          height: result.height,
          matteCoverage: result.matteCoverage,
          durationMs: result.durationMs,
          model: result.model,
          matteDataUrl: result.matteDataUrl,
          previewDataUrl: result.previewDataUrl,
          ...(result.fusedDepthDataUrl ? { fusedDepthDataUrl: result.fusedDepthDataUrl } : {}),
        });
        return;
      }

      const rawPoints = Array.isArray(req.body?.points) ? req.body.points : [];
      const points: SamPromptPoint[] = rawPoints
        .filter(
          (p: unknown): p is { x: number; y: number; label?: number } =>
            Boolean(p && typeof p === 'object' && typeof (p as { x?: unknown }).x === 'number' && typeof (p as { y?: unknown }).y === 'number'),
        )
        .slice(0, 16)
        .map((p: { x: number; y: number; label?: number }) => ({
          x: p.x,
          y: p.y,
          label: p.label === 0 ? 0 : 1,
        }));

      const rawBox = req.body?.box;
      const box: [number, number, number, number] | undefined =
        Array.isArray(rawBox) &&
        rawBox.length === 4 &&
        rawBox.every((v) => typeof v === 'number' && Number.isFinite(v))
          ? [rawBox[0], rawBox[1], rawBox[2], rawBox[3]]
          : undefined;

      const maskIndex =
        typeof req.body?.maskIndex === 'number' ? req.body.maskIndex : undefined;
      const featherPx =
        typeof req.body?.featherPx === 'number' ? req.body.featherPx : undefined;

      const result = await extractObjectMaskSlimSam(image, {
        points,
        box,
        maskIndex,
        featherPx,
        allowFilePath: false,
      });

      res.json({
        mode: 'sam',
        width: result.width,
        height: result.height,
        iouScore: result.iouScore,
        allIouScores: result.allIouScores,
        selectedMaskIndex: result.selectedMaskIndex,
        maskCoverage: result.maskCoverage,
        durationMs: result.durationMs,
        model: result.model,
        maskDataUrl: result.maskDataUrl,
        previewDataUrl: result.previewDataUrl,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Ошибка выделения маски.';
      const status =
        message.includes('Ожидается изображение') ||
        message.includes('Недопустимый путь') ||
        message.includes('Для SlimSAM необходимо')
          ? 400
          : 500;
      res.status(status).json({ error: message });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Parallaxia local studio listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
