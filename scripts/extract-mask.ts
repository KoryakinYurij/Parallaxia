import fs from 'node:fs';
import path from 'node:path';
import {
  extractObjectMaskSlimSam,
  extractSubjectMatte,
  type SamPromptPoint,
} from '../src/engine/visionService';

interface CliArgs {
  mode: 'sam' | 'subject';
  input: string;
  slug?: string;
  name: string;
  outDir: string;
  diagDir: string;
  points: SamPromptPoint[];
  box?: [number, number, number, number];
  maskIndex?: number;
  featherPx?: number;
  fuseDepth?: string;
  haloWidthPx?: number;
  engine?: 'rmbg' | 'birefnet';
  json: boolean;
}

function printUsage() {
  console.log(`Usage:
  1) Prompted object mask via SlimSAM (ONNX q8):
     npx tsx scripts/extract-mask.ts --mode sam --input <imgPath> --name <maskName> --point x,y [--point x,y] [--neg x,y] [--box x0,y0,x1,y1]

  2) Fine-edge foreground subject matte via RMBG-1.4 (q8, fallback MODNet) + optional depth fusion:
     npx tsx scripts/extract-mask.ts --mode subject --input <imgPath> [--name subject] [--fuse-depth <depthPngPath|auto>]

Options:
  --mode <sam|subject>  Extraction mode (default: sam if --point/--box given, else subject)
  --input <path>        Source photograph
  --slug <name>         Output prefix (default: derived from input filename)
  --name <name>         Mask suffix for <slug>_mask_<name>.png (default: object / subject)
  --point <x,y>         Positive normalized [0..1] SlimSAM prompt point (repeatable)
  --neg <x,y>           Negative normalized [0..1] SlimSAM exclude point (repeatable)
  --box <x0,y0,x1,y1>   Normalized [0..1] SlimSAM bounding box
  --mask-index <0|1|2>  Force specific SlimSAM candidate mask instead of highest IoU
  --feather <px>        Slight mask edge feather in px (default: 0.6, 0 for binary)
  --fuse-depth <path>   Subject mode only: path to depth PNG or 'auto' to produce <slug>_depth_fused.png
  --halo-px <int>       Subject mode depth-edge fusion transition band width in px
  --engine <rmbg|birefnet> Subject matting engine: fast RMBG-1.4 q8 (default) or Pro BiRefNet-Lite fp16
  --out-dir <dir>       Output directory for masks & fused depth (default: src/assets/images)
  --diag-dir <dir>      Output directory for visual verification preview PNG (default: .playwright-cli/diag)
  --json                Print structured JSON summary to stdout`);
}

function parsePoint(raw: string, label: 0 | 1): SamPromptPoint {
  const parts = raw.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    throw new Error(`Invalid coordinate "${raw}". Expected "x,y" in normalized [0..1] range.`);
  }
  return { x: parts[0], y: parts[1], label };
}

function parseBox(raw: string): [number, number, number, number] {
  const parts = raw.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 4 || parts.some((v) => !Number.isFinite(v))) {
    throw new Error(`Invalid box "${raw}". Expected "x0,y0,x1,y1" in normalized [0..1] range.`);
  }
  return [parts[0], parts[1], parts[2], parts[3]];
}

function parseArgs(argv: string[]): CliArgs {
  const points: SamPromptPoint[] = [];
  let mode: 'sam' | 'subject' | undefined;
  let input = '';
  let slug: string | undefined;
  let name: string | undefined;
  let outDir = 'src/assets/images';
  let diagDir = '.playwright-cli/diag';
  let box: [number, number, number, number] | undefined;
  let maskIndex: number | undefined;
  let featherPx: number | undefined;
  let fuseDepth: string | undefined;
  let haloWidthPx: number | undefined;
  let engine: 'rmbg' | 'birefnet' | undefined;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      printUsage();
      process.exit(0);
    } else if (token === '--mode' || token === '-m') {
      const val = argv[++i];
      if (val !== 'sam' && val !== 'subject') {
        throw new Error(`Invalid --mode "${val}". Expected "sam" or "subject".`);
      }
      mode = val;
    } else if (token === '--input' || token === '-i') {
      input = argv[++i] || '';
    } else if (token === '--slug' || token === '-s') {
      slug = argv[++i];
    } else if (token === '--name' || token === '-n') {
      name = argv[++i];
    } else if (token === '--point' || token === '-p') {
      points.push(parsePoint(argv[++i] || '', 1));
    } else if (token === '--neg') {
      points.push(parsePoint(argv[++i] || '', 0));
    } else if (token === '--box' || token === '-b') {
      box = parseBox(argv[++i] || '');
    } else if (token === '--mask-index') {
      maskIndex = Number(argv[++i]);
    } else if (token === '--feather') {
      featherPx = Number(argv[++i]);
    } else if (token === '--fuse-depth') {
      fuseDepth = argv[++i];
    } else if (token === '--halo-px') {
      haloWidthPx = Number(argv[++i]);
    } else if (token === '--engine') {
      const val = argv[++i];
      if (val !== 'rmbg' && val !== 'birefnet') {
        throw new Error(`Invalid --engine "${val}". Expected "rmbg" or "birefnet".`);
      }
      engine = val;
    } else if (token === '--out-dir') {
      outDir = argv[++i] || outDir;
    } else if (token === '--diag-dir') {
      diagDir = argv[++i] || diagDir;
    } else if (token === '--json') {
      json = true;
    } else if (!token.startsWith('-') && !input) {
      input = token;
    }
  }

  if (!input) {
    printUsage();
    throw new Error('Missing required --input <image-path>.');
  }

  const resolvedMode: 'sam' | 'subject' = mode ?? (points.length > 0 || box ? 'sam' : 'subject');
  const resolvedName = (name?.trim() || (resolvedMode === 'sam' ? 'object' : 'subject'))
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_');

  return {
    mode: resolvedMode,
    input,
    slug,
    name: resolvedName,
    outDir,
    diagDir,
    points,
    box,
    maskIndex,
    featherPx,
    fuseDepth,
    haloWidthPx,
    engine,
    json,
  };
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

  const outDirAbs = path.resolve(process.cwd(), opts.outDir);
  const diagDirAbs = path.resolve(process.cwd(), opts.diagDir);
  fs.mkdirSync(outDirAbs, { recursive: true });
  fs.mkdirSync(diagDirAbs, { recursive: true });

  if (opts.mode === 'sam') {
    const res = await extractObjectMaskSlimSam(opts.input, {
      points: opts.points,
      box: opts.box,
      maskIndex: Number.isFinite(opts.maskIndex) ? opts.maskIndex : undefined,
      featherPx: Number.isFinite(opts.featherPx) ? opts.featherPx : undefined,
      allowFilePath: true,
    });

    const maskPath = path.join(outDirAbs, `${slug}_mask_${opts.name}.png`);
    const previewPath = path.join(diagDirAbs, `${slug}_mask_${opts.name}_preview.png`);
    fs.writeFileSync(maskPath, res.maskPngBuffer);
    fs.writeFileSync(previewPath, res.previewPngBuffer);

    const summary = {
      mode: 'sam',
      slug,
      name: opts.name,
      model: res.model,
      width: res.width,
      height: res.height,
      iouScore: res.iouScore,
      allIouScores: res.allIouScores,
      selectedMaskIndex: res.selectedMaskIndex,
      maskCoverage: res.maskCoverage,
      durationMs: res.durationMs,
      outputs: {
        maskPng: path.relative(process.cwd(), maskPath),
        previewPng: path.relative(process.cwd(), previewPath),
      },
    };

    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(`Extract-Mask (SlimSAM) complete: ${slug}_mask_${opts.name}.png`);
      console.log(`  Model:    ${res.model} (${res.durationMs} ms)`);
      console.log(
        `  Quality:  IoU=${res.iouScore} (all=${res.allIouScores.join(', ')}) · coverage=${(res.maskCoverage * 100).toFixed(1)}%`,
      );
      console.log(`  Mask PNG: ${summary.outputs.maskPng} (${res.width}x${res.height})`);
      console.log(`  Preview:  ${summary.outputs.previewPng}`);
    }
    return;
  }

  const res = await extractSubjectMatte(opts.input, {
    fuseDepth: opts.fuseDepth,
    edgeHaloWidthPx: Number.isFinite(opts.haloWidthPx) ? opts.haloWidthPx : undefined,
    engine: opts.engine,
    allowFilePath: true,
  });

  const mattePath = path.join(outDirAbs, `${slug}_mask_${opts.name}.png`);
  const previewPath = path.join(diagDirAbs, `${slug}_mask_${opts.name}_preview.png`);
  fs.writeFileSync(mattePath, res.mattePngBuffer);
  fs.writeFileSync(previewPath, res.previewPngBuffer);

  let fusedDepthRel: string | undefined;
  if (res.fusedDepthPngBuffer) {
    const fusedPath = path.join(outDirAbs, `${slug}_depth_fused.png`);
    fs.writeFileSync(fusedPath, res.fusedDepthPngBuffer);
    fusedDepthRel = path.relative(process.cwd(), fusedPath);
  }

  const summary = {
    mode: 'subject',
    slug,
    name: opts.name,
    model: res.model,
    width: res.width,
    height: res.height,
    matteCoverage: res.matteCoverage,
    durationMs: res.durationMs,
    outputs: {
      mattePng: path.relative(process.cwd(), mattePath),
      previewPng: path.relative(process.cwd(), previewPath),
      ...(fusedDepthRel ? { fusedDepthPng: fusedDepthRel } : {}),
    },
  };

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`Extract-Mask (Subject Matting) complete: ${slug}_mask_${opts.name}.png`);
    console.log(`  Model:      ${res.model} (${res.durationMs} ms)`);
    console.log(`  Coverage:   ${(res.matteCoverage * 100).toFixed(1)}%`);
    console.log(`  Matte PNG:  ${summary.outputs.mattePng} (${res.width}x${res.height})`);
    console.log(`  Preview:    ${summary.outputs.previewPng}`);
    if (fusedDepthRel) {
      console.log(`  Fused Depth:${fusedDepthRel}`);
    }
  }
}

main().catch((err) => {
  console.error('extract-mask failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
