import fs from 'node:fs';
import path from 'node:path';
import { estimateNormalMapMoGe2 } from '../src/engine/neuralToolkit';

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
      'Использование: npm run estimate-normals -- --input <image> [--max-edge 768] [--out <normals.png>]',
    );
    process.exit(1);
  }

  const maxEdgeStr = getArg(args, '--max-edge');
  const outArg = getArg(args, '--out') ?? getArg(args, '-o');
  const baseName = path.basename(input, path.extname(input));
  const outPath = path.resolve(
    process.cwd(),
    outArg || path.join('src/assets/images', `${baseName}_normals.png`),
  );

  const result = await estimateNormalMapMoGe2(input, {
    maxEdge: maxEdgeStr ? Number(maxEdgeStr) : 768,
    allowFilePath: true,
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, result.normalPngBuffer);

  console.log(
    JSON.stringify(
      {
        ok: true,
        output: path.relative(process.cwd(), outPath),
        width: result.width,
        height: result.height,
        durationMs: result.durationMs,
        model: result.model,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error('Ошибка estimate-normals:', err instanceof Error ? err.message : err);
  process.exit(1);
});
