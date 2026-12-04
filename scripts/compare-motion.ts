import { execFileSync } from 'node:child_process';
import { lstat, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

type Video = { path: string; width: number; height: number; times: number[] };
const tile = { width: 300, height: 300 };
const header = 38;
const labelHeight = 24;
const gap = 8;
const width = 2 * tile.width + 3 * gap;

function run(command: 'ffprobe' | 'ffmpeg', args: string[]) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === 'ENOENT') throw new Error(`Установите локальный ${command}.`);
    throw err;
  }
}

async function probe(filename: string): Promise<Video> {
  const path = await realpath(filename);
  if (!(await stat(path)).isFile()) throw new Error('Вход должен быть локальным файлом MP4.');
  const result = JSON.parse(run('ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'v:0',
    '-show_streams', '-show_frames', '-show_format',
    '-show_entries', 'stream=width,height:frame=best_effort_timestamp_time:format=format_name',
    '-of', 'json', path,
  ])) as {
    streams?: { width: number; height: number }[];
    frames?: { best_effort_timestamp_time?: string }[];
    format?: { format_name?: string };
  };
  if (!result.format?.format_name?.split(',').includes('mp4')) {
    throw new Error('Вход должен быть MP4.');
  }
  const stream = result.streams?.[0];
  const times = (result.frames ?? []).map((f) => Number(f.best_effort_timestamp_time));
  if (!stream?.width || !stream.height || times.length < 4 ||
      times.some((t, i) => !Number.isFinite(t) || (i > 0 && t <= times[i - 1]))) {
    throw new Error('Нужно видео с минимум четырьмя кадрами и возрастающими отметками времени.');
  }
  return { path, ...stream, times };
}

function extract(video: Video, indices: number[], prefix: string) {
  const selection = indices.map((i) => `eq(n\\,${i})`).join('+');
  run('ffmpeg', [
    '-v', 'error', '-nostdin', '-protocol_whitelist', 'file', '-threads', '2',
    '-i', video.path, '-map', '0:v:0', '-vf', `select=${selection}`,
    '-fps_mode', 'passthrough', '-c:v', 'png', '-threads:v', '1', `${prefix}-%02d.png`,
  ]);
}

const textAt = (value: string, x: number, y: number) =>
  `<text x="${x}" y="${y}" fill="#f3f1ec" font-family="sans-serif" font-size="16">${value}</text>`;

async function main() {
  const [beforePath, afterPath, outputPath, ...extra] = process.argv.slice(2);
  if (!beforePath || !afterPath || !outputPath?.toLowerCase().endsWith('.png') || extra.length) {
    throw new Error('Использование: node --import tsx scripts/compare-motion.ts ДО.mp4 ПОСЛЕ.mp4 РЕЗУЛЬТАТ.png');
  }
  const output = resolve(outputPath);
  await lstat(output).then(
    () => { throw new Error('Файл результата уже существует; укажите другой путь.'); },
    (e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; },
  );
  const before = await probe(beforePath);
  const after = await probe(afterPath);
  if (before.width !== after.width || before.height !== after.height ||
      before.times.length !== after.times.length ||
      before.times.some((t, i) => Math.abs(t - after.times[i]) > 0.001)) {
    throw new Error('Для сравнения нужны одинаковые размеры, число кадров и таймкоды (допуск 1 мс).');
  }
  const last = before.times.length - 1;
  const indices = [0, Math.round(last / 3), Math.round(2 * last / 3), last];
  const height = header + indices.length * (labelHeight + tile.height + gap);
  const dir = await mkdtemp(join(tmpdir(), 'parallaxia-compare-'));
  try {
    const prefixes = ['before', 'after'].map((side) => join(dir, side));
    extract(before, indices, prefixes[0]);
    extract(after, indices, prefixes[1]);

    const layers: { input: Buffer; left: number; top: number }[] = [];
    let labels = textAt('ДО', gap, 25) + textAt('ПОСЛЕ', tile.width + 2 * gap, 25);
    for (const [row, frame] of indices.entries()) {
      const rowTop = header + row * (labelHeight + tile.height + gap);
      labels += textAt(`${before.times[frame].toFixed(3)} с · кадр ${frame + 1}`, gap, rowTop + 17);
      for (const [side, prefix] of prefixes.entries()) {
        const input = await sharp(`${prefix}-0${row + 1}.png`).resize({
          ...tile, fit: 'contain', background: '#101318',
        }).png().toBuffer();
        layers.push({ input, left: gap + side * (tile.width + gap), top: rowTop + labelHeight });
      }
    }
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${labels}</svg>`);
    const sheet = await sharp({ create: { width, height, channels: 3, background: '#181d24' } })
      .composite([...layers, { input: svg, left: 0, top: 0 }]).png().toBuffer();
    await writeFile(output, sheet, { flag: 'wx' });
    console.log(JSON.stringify({ output, indices, seconds: indices.map((i) => before.times[i]) }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
main().catch((err: Error) => {
  console.error(err.message);
  process.exitCode = 1;
});
