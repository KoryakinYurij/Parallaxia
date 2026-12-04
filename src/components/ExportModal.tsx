import React, { useEffect, useState } from 'react';
import { Download, Film, Image as ImageIcon, Layers, X } from 'lucide-react';
import { computeExportDimensions, resolveTargetAspect } from '../engine/depthPipeline';
import type { ComicPlaybackMode, FrameAspectPreset, VideoExportFormat } from '../engine/types';
import { isWebCodecsAvailable, type Mp4ExportResult } from '../engine/videoExporter';

interface ExportModalProps {
  open: boolean;
  sceneTitle: string;
  frameAspect: FrameAspectPreset;
  sourceAspect: number;
  comicMode?: ComicPlaybackMode;
  comicPanelCount?: number;
  onClose: () => void;
  onRecordingChange: (recording: boolean) => void;
  onRecordMp4: (durationSec: number, onProgress: (p: number) => void) => Promise<Mp4ExportResult>;
  onRecordWebm: (durationSec: number, onProgress: (p: number) => void) => Promise<Blob>;
  onDownloadFramePng: () => void;
  onDownloadDepthPng: () => void;
  onDownloadInpaintedBgPng: () => void;
}

export function ExportModal({
  open,
  sceneTitle,
  frameAspect,
  sourceAspect,
  comicMode = 'off',
  comicPanelCount = 0,
  onClose,
  onRecordingChange,
  onRecordMp4,
  onRecordWebm,
  onDownloadFramePng,
  onDownloadDepthPng,
  onDownloadInpaintedBgPng,
}: ExportModalProps) {
  const mp4Supported = isWebCodecsAvailable();
  const [format, setFormat] = useState<VideoExportFormat>(mp4Supported ? 'mp4' : 'webm');
  const [durationSec, setDurationSec] = useState<number>(comicMode === 'cinema-tour' ? 8 : 4);
  const [recording, setRecording] = useState(false);
  const [progress, setProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [completedMsg, setCompletedMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setDurationSec(comicMode === 'cinema-tour' ? 8 : 4);
      setErrorMsg(null);
      setCompletedMsg(null);
    }
  }, [open, comicMode]);

  if (!open) return null;

  const targetAspect = resolveTargetAspect(frameAspect, sourceAspect);
  const exportDims = computeExportDimensions(targetAspect, 1280);
  const aspectLabel =
    frameAspect === 'original'
      ? targetAspect < 0.8
        ? '9:16 (оригинал)'
        : targetAspect > 1.2
          ? '16:9 (оригинал)'
          : 'Оригинал'
      : frameAspect;

  const comicLabel =
    comicMode === 'cinema-tour' && comicPanelCount >= 2
      ? ` · Кино-комикс (${comicPanelCount} кадра)`
      : comicMode === 'living-page' && comicPanelCount >= 2
        ? ` · Живая страница (${comicPanelCount} кадра)`
        : '';

  const slug =
    sceneTitle
      .toLowerCase()
      .replace(/[^a-zа-я0-9]+/gi, '-')
      .replace(/^-|-$/g, '') || 'scene';

  const handleRecord = async () => {
    setErrorMsg(null);
    setCompletedMsg(null);
    onRecordingChange(true);
    setRecording(true);
    setProgress(0);
    try {
      if (format === 'mp4') {
        const res = await onRecordMp4(durationSec, (p) => setProgress(p));
        const url = URL.createObjectURL(res.blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `parallaxia-${slug}-${res.width}x${res.height}-${durationSec}s.mp4`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
        setCompletedMsg(
          `Видео MP4 (${res.width}×${res.height}, ${durationSec} сек, ${res.codecLabel}, 30 fps) сохранено.`,
        );
      } else {
        const blob = await onRecordWebm(durationSec, (p) => setProgress(p));
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `parallaxia-${slug}-${exportDims.width}x${exportDims.height}-${durationSec}s.webm`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
        setCompletedMsg(
          `Видео WebM (${exportDims.width}×${exportDims.height}, ${durationSec} сек, без чёрных полей) сохранено.`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Не удалось записать видео.');
    } finally {
      onRecordingChange(false);
      setRecording(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !recording) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-xl border border-white/[0.1] bg-[#131720] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.08] pb-4">
          <div>
            <h2
              id="export-modal-title"
              className="font-display text-lg font-bold text-[#F5F7FA]"
            >
              Экспорт 2.5D-анимации и пассов
            </h2>
            <p className="mt-1 text-xs text-[#8F98A8] font-mono tabular-nums">
              {sceneTitle} · {aspectLabel} · {exportDims.width}×{exportDims.height} px{comicLabel}
            </p>
          </div>
          <button
            type="button"
            disabled={recording}
            onClick={onClose}
            aria-label="Закрыть окно экспорта"
            className="flex h-8 w-8 items-center justify-center rounded-md border border-white/[0.1] bg-[#1B202C] text-[#9AA4B4] hover:text-white disabled:opacity-40 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Section 1: Video Export (MP4 H.264 / WebM) */}
        <div className="mt-5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div
              role="group"
              aria-label="Формат экспорта видео"
              className="flex items-center gap-1 rounded-md bg-[#0D1016] p-1 border border-white/[0.06]"
            >
              <button
                type="button"
                disabled={recording || !mp4Supported}
                onClick={() => setFormat('mp4')}
                title="Покадровый MP4 30 fps без пропусков — готов для Reels, Shorts и Telegram"
                className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors disabled:opacity-40 ${
                  format === 'mp4'
                    ? 'bg-[#252C3B] text-[#F4B867]'
                    : 'text-[#8F98A8] hover:text-white'
                }`}
              >
                MP4 (Reels / TG)
              </button>
              <button
                type="button"
                disabled={recording}
                onClick={() => setFormat('webm')}
                className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  format === 'webm'
                    ? 'bg-[#252C3B] text-white'
                    : 'text-[#8F98A8] hover:text-white'
                }`}
              >
                WebM
              </button>
            </div>

            <div className="flex items-center gap-1 rounded-md bg-[#0D1016] p-1 border border-white/[0.06] shrink-0">
              {[4, 6, 8].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  disabled={recording}
                  onClick={() => setDurationSec(sec)}
                  className={`rounded px-2.5 py-1 text-xs font-mono tabular-nums whitespace-nowrap cursor-pointer transition-colors ${
                    durationSec === sec
                      ? 'bg-[#252C3B] text-white'
                      : 'text-[#8F98A8] hover:text-white'
                  }`}
                >
                  {sec} сек
                </button>
              ))}
            </div>
          </div>

          <p className="mt-2 text-[11px] text-[#8F98A8]">
            {format === 'mp4'
              ? 'Покадровый рендер 30 fps без пропусков и чёрных полей — сразу для телефона, Telegram, Reels и Shorts.'
              : 'Запись в реальном времени 30 fps без чёрных полей (универсальный резервный формат браузера).'}
          </p>

          {recording && (
            <div className="mt-3">
              <div className="flex justify-between text-xs text-[#9AA4B4] mb-1.5 font-mono tabular-nums">
                <span>
                  {format === 'mp4' ? 'Кодирование MP4' : 'Захват WebM'} {exportDims.width}×{exportDims.height}...
                </span>
                <span>{Math.round(progress * 100)}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full bg-[#E59838] transition-all duration-100"
                  style={{ width: `${Math.round(progress * 100)}%` }}
                />
              </div>
            </div>
          )}

          {errorMsg && (
            <p role="alert" className="mt-3 text-xs text-amber-300">
              {errorMsg}
            </p>
          )}
          {completedMsg && (
            <p role="status" className="mt-3 text-xs text-emerald-300">
              {completedMsg}
            </p>
          )}

          <button
            type="button"
            disabled={recording}
            onClick={handleRecord}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-md bg-[#E59838] px-4 py-2.5 text-sm font-semibold text-[#0B0D10] hover:bg-[#EEAA52] disabled:opacity-50 transition-colors cursor-pointer"
          >
            <Film className="h-4 w-4" />
            <span>
              {recording
                ? format === 'mp4'
                  ? 'Сборка MP4...'
                  : 'Запись WebM...'
                : `Скачать ${format.toUpperCase()} · ${exportDims.width}×${exportDims.height} (${durationSec} сек)`}
            </span>
          </button>
        </div>

        {/* Section 2: Compositing Passes (PNG) */}
        <div className="mt-6 border-t border-white/[0.08] pt-5">
          <p className="text-xs font-medium text-[#8F98A8] mb-3">
            Отдельные пассы (PNG)
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={onDownloadFramePng}
              className="flex flex-col items-start gap-1.5 rounded-lg border border-white/[0.08] bg-[#181C26] p-3 text-left hover:border-white/25 transition-colors cursor-pointer"
            >
              <ImageIcon className="h-4 w-4 text-[#E59838]" />
              <span className="text-xs font-medium text-[#ECEFF4]">2.5D кадр</span>
              <span className="text-[11px] text-[#8F98A8] font-mono tabular-nums">
                {exportDims.width}×{exportDims.height} PNG
              </span>
            </button>

            <button
              type="button"
              onClick={onDownloadDepthPng}
              className="flex flex-col items-start gap-1.5 rounded-lg border border-white/[0.08] bg-[#181C26] p-3 text-left hover:border-white/25 transition-colors cursor-pointer"
            >
              <Download className="h-4 w-4 text-[#E59838]" />
              <span className="text-xs font-medium text-[#ECEFF4]">Карта глубины</span>
              <span className="text-[11px] text-[#8F98A8]">Grayscale Depth PNG</span>
            </button>

            <button
              type="button"
              onClick={onDownloadInpaintedBgPng}
              className="flex flex-col items-start gap-1.5 rounded-lg border border-white/[0.08] bg-[#181C26] p-3 text-left hover:border-white/25 transition-colors cursor-pointer"
            >
              <Layers className="h-4 w-4 text-[#E59838]" />
              <span className="text-xs font-medium text-[#ECEFF4]">Фон (Inpaint)</span>
              <span className="text-[11px] text-[#8F98A8]">Чистая подложка PNG</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
