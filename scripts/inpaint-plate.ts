import fs from 'node:fs';
import path from 'node:path';
import { inpaintPlateLaMa } from '../src/engine/neuralToolkit';

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

async function main() {
  const args = process.argv.slice(2);
  const input = getArg(args, '--input') ?? getArg(args, '-i');
  if (!input) {
    console.error(
      'Использование: npm run inpaint-plate -- --input <image> [--depth <depth.png|auto>] [--mask <mask.png>] [--fg-cut 0.72] [--dilation 7] [--out <cleanplate.png>]',
    );
    process.exit(1);
  }

  const depthMap = getArg(args, '--depth');
  const mask = getArg(args, '--mask');
  const fgCutStr = getArg(args, '--fg-cut');
  const dilationStr = getArg(args, '--dilation');
  const featherStr = getArg(args, '--feather');
  const outArg = getArg(args, '--out') ?? getArg(args, '-o');

  const baseName = path.basename(input, path.extname(input));
  const outPath = path.resolve(
    process.cwd(),
    outArg || path.join('src/assets/images', `${baseName}_cleanplate_lama.png`),
  );

  const result = await inpaintPlateLaMa(input, {
    mask,
    depthMap: depthMap ?? (mask ? undefined : 'auto'),
    foregroundCut: fgCutStr ? Number(fgCutStr) : 0.72,
    dilationPx: dilationStr ? Number(dilationStr) : 7,
    featherPx: featherStr ? Number(featherStr) : 3,
    allowFilePath: true,
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, result.cleanPlatePngBuffer);

  console.log(
    JSON.stringify(
      {
        ok: true,
        output: path.relative(process.cwd(), outPath),
        width: result.width,
        height: result.height,
        maskCoverage: result.maskCoverage,
        durationMs: result.durationMs,
        model: result.model,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error('Ошибка inpaint-plate:', err instanceof Error ? err.message : err);
  process.exit(1);
});
