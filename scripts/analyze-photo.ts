import fs from 'node:fs';
import path from 'node:path';
import { analyzePhoto } from '../src/engine/visionService';

interface CliArgs {
  input: string;
  slug?: string;
  outDir: string;
  diagDir: string;
  cols?: number;
  rows?: number;
  json: boolean;
}

function printUsage() {
  console.log(`Usage:
  npx tsx scripts/analyze-photo.ts --input <image-path> [options]

Options:
  --input <path>      Source photograph (relative to workspace or /src/assets/images/...)
  --slug <name>       Output file prefix (default: derived from input filename)
  --out-dir <dir>     Directory for <slug>_depth.png (default: src/assets/images)
  --diag-dir <dir>    Directory for <slug>_probe_grid.png & JSON report (default: .playwright-cli/diag)
  --cols <int>        Probe grid columns (3..16, default auto: 8 portrait / 10 landscape)
  --rows <int>        Probe grid rows (3..16, default auto: 10 portrait / 8 landscape)
  --json              Print full structured JSON readout to stdout
  --help              Show this help`);
}

function parseArgs(argv: string[]): CliArgs {
  const args: Partial<CliArgs> = {
    outDir: 'src/assets/images',
    diagDir: '.playwright-cli/diag',
    json: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      printUsage();
      process.exit(0);
    } else if (token === '--input' || token === '-i') {
      args.input = argv[++i];
    } else if (token === '--slug' || token === '-s') {
      args.slug = argv[++i];
    } else if (token === '--out-dir') {
      args.outDir = argv[++i];
    } else if (token === '--diag-dir') {
      args.diagDir = argv[++i];
    } else if (token === '--cols') {
      args.cols = Number(argv[++i]);
    } else if (token === '--rows') {
      args.rows = Number(argv[++i]);
    } else if (token === '--json') {
      args.json = true;
    } else if (!token.startsWith('-') && !args.input) {
      args.input = token;
    }
  }

  if (!args.input) {
    printUsage();
    throw new Error('Missing required --input <image-path>.');
  }

  return args as CliArgs;
}

function deriveSlug(inputPath: string): string {
  const base = path.basename(inputPath, path.extname(inputPath));
  return (
    base
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'scene'
  );
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const slug = opts.slug?.trim() || deriveSlug(opts.input);

  const result = await analyzePhoto(opts.input, {
    cols: Number.isFinite(opts.cols) ? opts.cols : undefined,
    rows: Number.isFinite(opts.rows) ? opts.rows : undefined,
    title: slug,
    allowFilePath: true,
  });

  const outDirAbs = path.resolve(process.cwd(), opts.outDir);
  const diagDirAbs = path.resolve(process.cwd(), opts.diagDir);
  fs.mkdirSync(outDirAbs, { recursive: true });
  fs.mkdirSync(diagDirAbs, { recursive: true });

  const depthPath = path.join(outDirAbs, `${slug}_depth.png`);
  const probeGridPath = path.join(diagDirAbs, `${slug}_probe_grid.png`);
  const reportPath = path.join(diagDirAbs, `${slug}_analysis.json`);

  fs.writeFileSync(depthPath, result.depthPngBuffer);
  fs.writeFileSync(probeGridPath, result.probeGridPngBuffer);

  const report = {
    slug,
    input: opts.input,
    dimensions: {
      width: result.width,
      height: result.height,
      aspectRatio: result.aspectRatio,
      depthWidth: result.depthWidth,
      depthHeight: result.depthHeight,
    },
    model: result.model,
    durationMs: result.durationMs,
    outputs: {
      depthPng: path.relative(process.cwd(), depthPath),
      probeGridPng: path.relative(process.cwd(), probeGridPath),
      reportJson: path.relative(process.cwd(), reportPath),
    },
    colorStats: result.colorStats,
    probeGrid: result.probeGrid,
  };

  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`Analyze-Photo complete: ${slug} (${result.width}x${result.height}, aspect=${result.aspectRatio})`);
  console.log(`  Model:        ${result.model} (${result.durationMs} ms)`);
  console.log(`  Depth PNG:    ${report.outputs.depthPng} (${result.depthWidth}x${result.depthHeight})`);
  console.log(`  Probe Grid:   ${report.outputs.probeGridPng} (${result.probeGrid.cols}x${result.probeGrid.rows})`);
  console.log(`  JSON Report:  ${report.outputs.reportJson}`);
  console.log(
    `  Black Floor:  ${result.colorStats.blackLevel.hex} (rgb=${result.colorStats.blackLevel.rgb.join(',')}, luma=${result.colorStats.blackLevel.luma})`,
  );
  console.log(
    `  Palette:      ${result.colorStats.palette.map((p) => `${p.hex}(${Math.round(p.ratio * 100)}%,${p.role})`).join('  ')}`,
  );
  if (result.colorStats.brightSpots.length > 0) {
    console.log(
      `  Bright Spots: ${result.colorStats.brightSpots.map((s, i) => `L${i + 1}@(${s.x},${s.y}) ${s.hex} Y=${s.luma}`).join('  ')}`,
    );
  }
  console.log(
    `  Depth Cuts:   midground=${result.probeGrid.suggestedCuts.midgroundCut} foreground=${result.probeGrid.suggestedCuts.foregroundCut} convergence=${result.probeGrid.suggestedCuts.convergence}`,
  );
}

main().catch((err) => {
  console.error('analyze-photo failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
