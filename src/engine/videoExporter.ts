import { ArrayBufferTarget, Muxer } from 'mp4-muxer';

export type Mp4MuxerCodec = 'avc' | 'vp9';

export interface Mp4CodecCandidate {
  webCodecsCodec: string;
  muxerCodec: Mp4MuxerCodec;
  label: string;
}

export interface Mp4ExportResult {
  blob: Blob;
  codecLabel: string;
  frameCount: number;
  width: number;
  height: number;
}

/**
 * Ordered list of MP4-compatible WebCodecs video profiles.
 * Prefers H.264 (AVC) for universal iOS/Android/Telegram/Reels compatibility,
 * falling back cleanly to VP9-in-MP4 on open-source Chromium builds without H.264 encoders.
 */
export const MP4_CODEC_CANDIDATES: ReadonlyArray<Mp4CodecCandidate> = [
  { webCodecsCodec: 'avc1.4d002a', muxerCodec: 'avc', label: 'H.264 (Main)' },
  { webCodecsCodec: 'avc1.42001f', muxerCodec: 'avc', label: 'H.264 (Baseline)' },
  { webCodecsCodec: 'avc1.640028', muxerCodec: 'avc', label: 'H.264 (High)' },
  { webCodecsCodec: 'vp09.00.31.08', muxerCodec: 'vp9', label: 'VP9 (MP4)' },
];

/**
 * Computes a clean, social-media-grade video bitrate proportional to pixel count & fps.
 */
export function computeVideoBitrate(width: number, height: number, fps = 30): number {
  const safeW = Math.max(64, width);
  const safeH = Math.max(64, height);
  const safeFps = Math.max(15, Math.min(60, fps));
  // ~0.24 bits per pixel per frame yields crisp 720x1280@30fps (~6.6 Mbps) with minimal banding
  const raw = Math.round(safeW * safeH * safeFps * 0.24);
  return Math.max(2_500_000, Math.min(12_000_000, raw));
}

/**
 * Builds deterministic frame schedule for offline frame-by-frame video rendering.
 */
export function buildDeterministicFrameTimestamps(
  durationSec: number,
  fps = 30,
): { frameCount: number; frameDurationUs: number; timestampsSec: number[] } {
  const safeDur = Math.max(0.5, Math.min(30, durationSec));
  const safeFps = Math.max(10, Math.min(60, Math.round(fps)));
  const frameCount = Math.max(1, Math.round(safeDur * safeFps));
  const frameDurationUs = Math.round(1_000_000 / safeFps);
  const timestampsSec: number[] = new Array(frameCount);
  for (let i = 0; i < frameCount; i++) {
    timestampsSec[i] = i / safeFps;
  }
  return { frameCount, frameDurationUs, timestampsSec };
}

export function isWebCodecsAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof VideoEncoder !== 'undefined' &&
    typeof VideoFrame !== 'undefined'
  );
}

/**
 * Builds a WebCodecs VideoEncoderConfig optimized for crisp, fast client-side MP4 encoding.
 */
function buildEncoderConfig(
  codec: string,
  width: number,
  height: number,
  bitrate: number,
  fps: number,
  useFastOptions: boolean,
): VideoEncoderConfig {
  if (!useFastOptions) {
    return { codec, width, height, bitrate, framerate: fps };
  }
  return {
    codec,
    width,
    height,
    bitrate,
    framerate: fps,
    latencyMode: 'realtime',
    bitrateMode: 'variable',
  };
}

/**
 * Probes browser WebCodecs VideoEncoder support across MP4_CODEC_CANDIDATES.
 */
export async function probeBestMp4EncoderConfig(
  width: number,
  height: number,
  fps = 30,
): Promise<{ candidate: Mp4CodecCandidate; config: VideoEncoderConfig } | null> {
  if (!isWebCodecsAvailable()) return null;

  const bitrate = computeVideoBitrate(width, height, fps);
  for (const candidate of MP4_CODEC_CANDIDATES) {
    for (const useFastOptions of [true, false]) {
      try {
        const cfg = buildEncoderConfig(
          candidate.webCodecsCodec,
          width,
          height,
          bitrate,
          fps,
          useFastOptions,
        );
        const support = await VideoEncoder.isConfigSupported(cfg);
        if (support.supported) {
          return { candidate, config: support.config ?? cfg };
        }
      } catch {
        // Try fallback config or next codec candidate
      }
    }
  }
  return null;
}

/**
 * Deterministically renders and encodes a canvas frame sequence into an ISO BMFF .mp4 Blob
 * using WebCodecs VideoEncoder + mp4-muxer (zero dropped frames even on slow GPUs/SwiftShader).
 */
export async function exportCanvasSequenceToMp4(params: {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  durationSec: number;
  fps?: number;
  renderFrame: (timeSec: number, frameIndex: number) => void;
  onProgress: (ratio: number) => void;
}): Promise<Mp4ExportResult> {
  const { canvas, width, height, durationSec, fps = 30, renderFrame, onProgress } = params;

  // Ensure codec-safe even dimensions
  const encW = Math.max(64, Math.round(width / 2) * 2);
  const encH = Math.max(64, Math.round(height / 2) * 2);

  const probed = await probeBestMp4EncoderConfig(encW, encH, fps);
  if (!probed) {
    throw new Error(
      'Этот браузер не поддерживает WebCodecs MP4-кодирование — выберите формат WebM.',
    );
  }
  const { candidate: codec, config: encoderConfig } = probed;

  const schedule = buildDeterministicFrameTimestamps(durationSec, fps);
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: codec.muxerCodec,
      width: encW,
      height: encH,
    },
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  let encodeError: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      muxer.addVideoChunk(chunk, meta);
    },
    error: (err) => {
      encodeError = err instanceof Error ? err : new Error(String(err));
    },
  });

  encoder.configure(encoderConfig);

  const keyFrameInterval = Math.max(15, fps * 2);

  try {
    for (let i = 0; i < schedule.frameCount; i++) {
      if (encodeError) throw encodeError;

      // Backpressure guard so memory stays bounded during long 8s exports
      while (encoder.encodeQueueSize > 8) {
        await new Promise((r) => window.setTimeout(r, 8));
        if (encodeError) throw encodeError;
      }

      renderFrame(schedule.timestampsSec[i], i);

      const timestampUs = i * schedule.frameDurationUs;
      const frame = new VideoFrame(canvas, {
        timestamp: timestampUs,
        duration: schedule.frameDurationUs,
      });
      try {
        encoder.encode(frame, { keyFrame: i % keyFrameInterval === 0 });
      } finally {
        frame.close();
      }

      onProgress((i + 1) / schedule.frameCount);

      // Yield briefly every 4 frames so the modal progress bar repaints smoothly
      if (i % 4 === 3) {
        await new Promise((r) => window.setTimeout(r, 0));
      }
    }

    await encoder.flush();
    if (encodeError) throw encodeError;
    muxer.finalize();
  } finally {
    if (encoder.state !== 'closed') {
      encoder.close();
    }
  }

  const blob = new Blob([target.buffer], { type: 'video/mp4' });
  return {
    blob,
    codecLabel: codec.label,
    frameCount: schedule.frameCount,
    width: encW,
    height: encH,
  };
}
