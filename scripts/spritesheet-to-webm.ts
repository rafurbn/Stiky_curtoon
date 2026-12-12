import { spawn } from 'node:child_process';
import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function buildSpriteSheetCropFilter(cols: number, rows: number): string {
  return `crop=iw/${cols}:ih/${rows}:(mod(n\\,${cols}))*(iw/${cols}):(floor(n/${cols}))*(ih/${rows}),format=rgba`;
}

export function buildSpriteSheetFfmpegArgs(
  inputPath: string,
  outputPath: string,
  cols: number,
  rows: number,
  fps: number
): string[] {
  return [
    '-y',
    '-loop',
    '1',
    '-framerate',
    String(fps),
    '-i',
    inputPath,
    '-vf',
    buildSpriteSheetCropFilter(cols, rows),
    '-frames:v',
    String(cols * rows),
    '-r',
    String(fps),
    '-an',
    '-c:v',
    'libvpx-vp9',
    '-pix_fmt',
    'yuva420p',
    '-auto-alt-ref',
    '0',
    '-b:v',
    '1M',
    outputPath,
  ];
}

function parseGridValue(value: string | undefined, label: string, maximum: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`${label} must be an integer from 1 to ${maximum}.`);
  }
  return parsed;
}

async function convertSpriteSheet(
  inputArgument: string,
  cols: number,
  rows: number,
  fps: number,
  outputArgument?: string
): Promise<void> {
  if (path.extname(inputArgument).toLowerCase() !== '.png') {
    throw new Error('Input must be a PNG spritesheet so its alpha channel is preserved.');
  }
  const ffmpegPath = ffmpegStatic;
  if (typeof ffmpegPath !== 'string' || !ffmpegPath) {
    throw new Error('The ffmpeg-static executable is unavailable.');
  }

  const inputPath = path.resolve(projectRoot, inputArgument);
  const inputBuffer = await readFile(inputPath);
  if (inputBuffer.length < PNG_SIGNATURE.length || !inputBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Input file does not have a valid PNG signature.');
  }

  const outputPath = outputArgument
    ? path.resolve(projectRoot, outputArgument)
    : path.resolve(projectRoot, 'public', 'assets', 'videos', `${path.parse(inputPath).name}.webm`);
  await mkdir(path.dirname(outputPath), { recursive: true });

  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      ffmpegPath,
      buildSpriteSheetFfmpegArgs(inputPath, outputPath, cols, rows, fps)
    );
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.stdin?.end();
    child.on('error', reject);
    child.on('close', (code: number | null) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg failed with exit code ${code}: ${stderr.slice(-2000)}`));
    });
  });

  const outputStat = await stat(outputPath);
  if (outputStat.size === 0) throw new Error(`FFmpeg created an empty file: ${outputPath}`);
  console.log(`Created ${path.relative(projectRoot, outputPath)} (${cols}x${rows} frames at ${fps} fps).`);
}

async function main(args: string[]): Promise<void> {
  if (args.length < 4 || args.length > 5) {
    throw new Error(
      'Usage: npm run spritesheet-to-webm -- <sheet.png> <cols> <rows> <fps> [output.webm]'
    );
  }

  const cols = parseGridValue(args[1], 'Columns', 16);
  const rows = parseGridValue(args[2], 'Rows', 8);
  const fps = parseGridValue(args[3], 'FPS', 24);
  await convertSpriteSheet(args[0], cols, rows, fps, args[4]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
