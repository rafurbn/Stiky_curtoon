import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs/promises';
import os from 'os';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import ffmpegStatic from 'ffmpeg-static';
import {
  detectMentionedActors,
  getCharacterDisplayName,
  normalizeScriptActors,
  parseDialogueSpeaker,
  resolveCanonicalCharacterId,
  tryResolveActorId,
  type CanonicalActorId,
} from './src/lib/characterDictionary';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FFMPEG_PATH =
  typeof ffmpegStatic === 'string' && ffmpegStatic.length > 0 ? ffmpegStatic : 'ffmpeg';

const DATA_DIR = path.resolve(__dirname, 'data');
const SAVED_VIDEOS_DIR = path.join(DATA_DIR, 'saved-videos');
const SAVED_VIDEOS_INDEX = path.join(SAVED_VIDEOS_DIR, 'index.json');
const SAVED_PROJECTS_FILE = path.join(DATA_DIR, 'video-projects.json');
const CUSTOM_ASSETS_DIR = path.join(DATA_DIR, 'custom-assets');
const CUSTOM_ASSETS_INDEX = path.join(CUSTOM_ASSETS_DIR, 'index.json');
const PUBLIC_ASSETS_ROOT = path.resolve(__dirname, 'public', 'assets');
const PUBLIC_BACKGROUNDS_DIR = path.resolve(__dirname, 'public', 'assets', 'backgrounds');
const PUBLIC_ACTORS_DIR = path.resolve(__dirname, 'public', 'assets', 'actors');
const PUBLIC_AUDIO_SONGS_DIR = path.resolve(__dirname, 'public', 'assets', 'audio', 'songs');
const PUBLIC_AUDIO_BGM_DIR = path.resolve(__dirname, 'public', 'assets', 'audio', 'bgm');
const PUBLIC_AUDIO_SFX_DIR = path.resolve(__dirname, 'public', 'assets', 'audio', 'sfx');

const app = express();
app.use(express.json({ limit: '45mb' }));
app.use(
  '/assets',
  express.static(path.resolve(__dirname, 'public', 'assets'), {
    maxAge: 0,
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    },
  })
);
app.use(
  '/assets',
  express.static(path.resolve(__dirname, 'dist', 'assets'), {
    maxAge: 0,
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    },
  })
);

const uploadVideo = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 80 * 1024 * 1024 },
});

const uploadAsset = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

async function ensureDataDirs() {
  await fs.mkdir(SAVED_VIDEOS_DIR, { recursive: true });
  await fs.mkdir(CUSTOM_ASSETS_DIR, { recursive: true });
}

interface SavedVideoMeta {
  id: string;
  videoId: string;
  title: string;
  category: string;
  renderStyle: 'stick_meme' | 'cartoon_2d';
  aspectRatio: '9:16' | '1:1';
  durationSec: number;
  sizeBytes: number;
  mimeType: string;
  createdAt: string;
  fbCaption?: string;
  fileName: string;
  serverUrl: string;
}

async function readSavedVideosIndex(): Promise<SavedVideoMeta[]> {
  await ensureDataDirs();
  try {
    const raw = await fs.readFile(SAVED_VIDEOS_INDEX, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeSavedVideosIndex(items: SavedVideoMeta[]): Promise<void> {
  await ensureDataDirs();
  await fs.writeFile(SAVED_VIDEOS_INDEX, JSON.stringify(items, null, 2), 'utf8');
}

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractGeminiErrorInfo(err: unknown): {
  code?: number;
  status?: string;
  message: string;
} {
  const rawMessage = err instanceof Error ? err.message : String(err || 'Unknown error');
  const errObj = err as { status?: number; code?: number };
  let code =
    typeof errObj?.status === 'number'
      ? errObj.status
      : typeof errObj?.code === 'number'
        ? errObj.code
        : undefined;
  let statusText: string | undefined;
  let cleanMessage = rawMessage;

  try {
    const jsonStart = rawMessage.indexOf('{');
    if (jsonStart !== -1) {
      const parsed = JSON.parse(rawMessage.slice(jsonStart));
      const inner = parsed?.error ?? parsed;
      if (typeof inner?.code === 'number') code = inner.code;
      if (typeof inner?.status === 'string') statusText = inner.status;
      if (typeof inner?.message === 'string') cleanMessage = inner.message;
    }
  } catch {
    // Keep original message
  }
  return { code, status: statusText, message: cleanMessage };
}

function shouldRetryOrFallback(err: unknown): boolean {
  const info = extractGeminiErrorInfo(err);
  const msg = info.message.toLowerCase();
  return (
    info.code === 503 ||
    info.code === 429 ||
    info.code === 500 ||
    info.code === 404 ||
    info.status === 'UNAVAILABLE' ||
    info.status === 'RESOURCE_EXHAUSTED' ||
    info.status === 'NOT_FOUND' ||
    msg.includes('high demand') ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('resource_exhausted') ||
    msg.includes('not_found') ||
    msg.includes('fetch failed')
  );
}

function formatFriendlyGeminiError(err: unknown): { httpStatus: number; message: string } {
  const info = extractGeminiErrorInfo(err);
  const msg = info.message.toLowerCase();
  if (info.code === 503 || info.status === 'UNAVAILABLE' || msg.includes('high demand')) {
    return {
      httpStatus: 503,
      message:
        'AI সার্ভারে এই মুহূর্তে অতিরিক্ত চাপ রয়েছে (503)। অনুগ্রহ করে ১০–১৫ সেকেন্ড পর আবার চেষ্টা করুন।',
    };
  }
  if (info.code === 429 || info.status === 'RESOURCE_EXHAUSTED' || msg.includes('quota')) {
    return {
      httpStatus: 429,
      message:
        'Gemini API রেট লিমিট বা ফ্রি কোটা সাময়িকভাবে পূর্ণ হয়েছে (429)। কিছুক্ষণ পর আবার চেষ্টা করুন।',
    };
  }
  return {
    httpStatus: 500,
    message: info.message || 'AI স্ক্রিপ্ট তৈরি করা যায়নি।',
  };
}

const GEMINI_TEXT_MODEL_CHAIN = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;

async function generateJsonWithRetryAndFallback(params: {
  ai: GoogleGenAI;
  contents: string;
  systemInstruction: string;
  responseSchema: Record<string, unknown>;
}) {
  let lastError: unknown;
  for (const model of GEMINI_TEXT_MODEL_CHAIN) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const isGemini4 = model.startsWith('gemini-4');
        const response = await params.ai.models.generateContent({
          model,
          contents: params.contents,
          config: {
            systemInstruction: params.systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: params.responseSchema as never,
            ...(isGemini4
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
          },
        });
        if (response.text?.trim()) {
          return response;
        }
      } catch (err) {
        lastError = err;
        if (!shouldRetryOrFallback(err)) {
          throw err;
        }
        await sleep(1400 * (attempt + 1));
      }
    }
  }
  throw lastError || new Error('All Gemini models failed.');
}

async function generateTextWithRetryAndFallback(params: {
  ai: GoogleGenAI;
  contents: string;
  systemInstruction: string;
}) {
  let lastError: unknown;
  for (const model of GEMINI_TEXT_MODEL_CHAIN) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const isGemini4 = model.startsWith('gemini-4');
        const response = await params.ai.models.generateContent({
          model,
          contents: params.contents,
          config: {
            systemInstruction: params.systemInstruction,
            ...(isGemini4
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
          },
        });
        if (response.text?.trim()) {
          return response.text.trim();
        }
      } catch (err) {
        lastError = err;
        if (!shouldRetryOrFallback(err)) {
          throw err;
        }
        await sleep(800 * (attempt + 1));
      }
    }
  }
  throw lastError || new Error('All Gemini models failed.');
}

/* ============================================================================
 * HYBRID SPRITE & BACKGROUND ASSET MANAGER (Builtin + Local Folder + Upload + AI SVG)
 * ========================================================================== */

interface HybridAssetMeta {
  id: string;
  name: string;
  keywords: string[];
  category:
    | 'background'
    | 'sprite_actor'
    | 'prop'
    | 'audio_song'
    | 'audio_bgm'
    | 'audio_sfx';
  format:
    | 'svg'
    | 'svg_spritesheet'
    | 'png_spritesheet'
    | 'png'
    | 'mp3'
    | 'wav'
    | 'ogg'
    | 'm4a';
  source: 'builtin' | 'folder' | 'uploaded' | 'ai_generated';
  url: string;
  fileName?: string;
  cols?: number;
  rows?: number;
  frameCount?: number;
  fps?: number;
  createdAt?: string;
}

const BUILTIN_ASSET_DEFS: HybridAssetMeta[] = [
  {
    id: 'feild',
    name: 'সবুজ মাঠ ও গাছপালা (PNG ব্যাকগ্রাউন্ড)',
    keywords: ['মাঠ', 'ঘাস', 'খামার', 'চারণভূমি', 'field', 'feild', 'meadow', 'pasture', 'grass'],
    category: 'background',
    format: 'png',
    source: 'builtin',
    url: '/assets/backgrounds/feild.png',
  },
  {
    id: 'village',
    name: 'বাংলাদেশের গ্রাম ও কুঁড়েঘর (PNG ব্যাকগ্রাউন্ড)',
    keywords: ['গ্রাম', 'রাস্তা', 'কুঁড়েঘর', 'বাড়ি', 'মেঠোপথ', 'village', 'rural', 'road'],
    category: 'background',
    format: 'png',
    source: 'builtin',
    url: '/assets/backgrounds/village.png',
  },
  {
    id: 'clear_day_sky',
    name: 'পরিষ্কার আকাশ ও মাঠ',
    keywords: ['পরিষ্কার আকাশ', 'আকাশ', 'রোদ', 'সবুজ মাঠ', 'ঘোরাঘুরি', 'clear sky', 'day', 'sunny'],
    category: 'background',
    format: 'svg',
    source: 'builtin',
    url: '/assets/backgrounds/clear_day_sky.svg',
  },
  {
    id: 'village_road',
    name: 'গ্রামীণ মেঠো রাস্তা',
    keywords: ['গ্রাম', 'রাস্তা', 'কুঁড়েঘর', 'তালগাছ', 'মেঠোপথ', 'village', 'rural'],
    category: 'background',
    format: 'svg',
    source: 'builtin',
    url: '/assets/backgrounds/village_road.svg',
  },
  {
    id: 'bazar_street',
    name: 'হাট-বাজার ও দোকান',
    keywords: ['বাজার', 'হাট', 'দোকান', 'রাস্তা', 'market', 'bazar', 'shop'],
    category: 'background',
    format: 'svg',
    source: 'builtin',
    url: '/assets/backgrounds/bazar_street.svg',
  },
  {
    id: 'river_ghat',
    name: 'নদীর ঘাট ও নৌকা',
    keywords: ['নদী', 'ঘাট', 'নৌকা', 'পানি', 'পুকুর', 'river', 'boat'],
    category: 'background',
    format: 'svg',
    source: 'builtin',
    url: '/assets/backgrounds/river_ghat.svg',
  },
  {
    id: 'field_meadow',
    name: 'সবুজ খোলা মাঠ ও বেড়া',
    keywords: ['মাঠ', 'ঘাস', 'খামার', 'চারণভূমি', 'field', 'meadow', 'pasture'],
    category: 'background',
    format: 'svg',
    source: 'builtin',
    url: '/assets/backgrounds/field_meadow.svg',
  },
  {
    id: 'tea_stall_day',
    name: 'দিনের টং চা-স্টল',
    keywords: ['চা দোকান', 'টং দোকান', 'চা-স্টল', 'tea stall', 'addaa'],
    category: 'background',
    format: 'svg',
    source: 'builtin',
    url: '/assets/backgrounds/tea_stall_day.svg',
  },
  // === COW (গরু) 8-Frame PNG Sprite Sheets ===
  {
    id: 'cow_eating',
    name: 'গরু ঘাস খাচ্ছে (৮-ফ্রেম PNG)',
    keywords: ['গরু', 'গুরু', 'গাভী', 'ঘাস', 'খাচ্ছে', 'চরে', 'শান্ত গরু', 'cow', 'cow eating', 'grazing', 'eat', 'idle'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/cow_eating.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 4,
  },
  {
    id: 'cow_walk',
    name: 'গরু হাঁটছে (৮-ফ্রেম PNG)',
    keywords: ['গরু হাঁটা', 'গরু আসছে', 'গরু', 'গুরু', 'cow', 'cow walk', 'walk', 'walking'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/cow_walk.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 8,
  },
  {
    id: 'cow_talking_mooing',
    name: 'গরু ডাকছে / কথা বলছে (৮-ফ্রেম PNG)',
    keywords: ['গরু ডাকছে', 'হাম্বা', 'হাম্বাআ', 'গরু কথা', 'ডাক', 'গরু', 'গুরু', 'cow', 'cow mooing', 'moo', 'talk', 'speaking'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/cow_talking_mooing.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 8,
  },
  {
    id: 'cow_angry',
    name: 'গরু রেগে গেছে (৮-ফ্রেম PNG)',
    keywords: ['রাগান্বিত গরু', 'গরু রাগ', 'গুঁতো', 'তেড়ে', 'গরু', 'cow', 'cow angry', 'angry', 'mad'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/cow_angry.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 7,
  },
  {
    id: 'cow_run',
    name: 'গরু দৌড়াচ্ছে / তাড়া করছে (৮-ফ্রেম PNG)',
    keywords: ['গরু দৌড়', 'গরু তাড়া', 'গরু আক্রমণ', 'দৌড়ানি', 'তাড়া', 'গরু', 'cow', 'cow run', 'run', 'chase', 'attack'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/cow_run.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 10,
  },
  {
    id: 'cow_sit_lie_down',
    name: 'গরু বসে / শুয়ে আছে (৮-ফ্রেম PNG)',
    keywords: ['গরু বসা', 'গরু শুয়ে', 'বিশ্রাম', 'ঘুম', 'গরু', 'cow', 'cow sit', 'sit', 'lie', 'rest', 'sleep'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/cow_sit_lie_down.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 6,
  },
  // === GOAT (ছাগল) 8-Frame PNG Sprite Sheets ===
  {
    id: 'goat_eating',
    name: 'ছাগল ঘাস খাচ্ছে (৮-ফ্রেম PNG)',
    keywords: ['ছাগল খাচ্ছে', 'ছাগল ঘাস', 'ছাগল', 'খাসি', 'goat', 'goat eating', 'eat', 'grazing'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/goat_eating.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 4,
  },
  {
    id: 'goat_walk',
    name: 'ছাগল হাঁটছে (৮-ফ্রেম PNG)',
    keywords: ['ছাগল হাঁটা', 'ছাগল', 'খাসি', 'বকরি', 'goat', 'goat walk', 'walk', 'idle'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/goat_walk.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 8,
  },
  {
    id: 'goat_talking',
    name: 'ছাগল ডাকছে / কথা বলছে (৮-ফ্রেম PNG)',
    keywords: ['ছাগল কথা', 'মে-এ্যা', 'ডাক', 'ছাগল', 'goat', 'goat talking', 'talk', 'bleat'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/goat_talking.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 8,
  },
  {
    id: 'goat_angry',
    name: 'ছাগল রেগে গেছে (৮-ফ্রেম PNG)',
    keywords: ['ছাগল রাগ', 'গুঁতো', 'ছাগল', 'goat', 'goat angry', 'angry', 'mad'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/goat_angry.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 8,
  },
  {
    id: 'goat_run',
    name: 'ছাগল দৌড়াচ্ছে / তাড়া করছে (৮-ফ্রেম PNG)',
    keywords: ['ছাগল দৌড়', 'ছাগল পালাচ্ছে', 'ছাগল তাড়া', 'ছাগল', 'goat', 'goat run', 'run', 'chase', 'flee'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/goat_run.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 10,
  },
  {
    id: 'goat_scared',
    name: 'ছাগল ভয় পেয়েছে (৮-ফ্রেম PNG)',
    keywords: ['ছাগল ভয়', 'চমকে', 'ছাগল', 'goat', 'goat scared', 'scared', 'shocked'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/goat_scared.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 8,
  },
  {
    id: 'goat_sit_lie_down',
    name: 'ছাগল বসে / শুয়ে আছে (৮-ফ্রেম PNG)',
    keywords: ['ছাগল বসা', 'ছাগল শুয়ে', 'বিশ্রাম', 'ছাগল', 'goat', 'goat sit', 'sit', 'lie', 'rest'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/goat_sit_lie_down.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 6,
  },
  // === FARHAN (ফারহান) 8-Frame (8x1) PNG Sprite Sheets ===
  {
    id: 'farhan_walk',
    name: 'ফারহান হাঁটছে ও কথা বলছে (৮-ফ্রেম 8×1 PNG)',
    keywords: ['ফারহান', 'ফারহান ভাই', 'ছেলে', 'হাঁটা', 'কথা', 'গান', 'farhan', 'farhan walk', 'walk', 'talk', 'boy'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/farhan_walk.png',
    cols: 8,
    rows: 1,
    frameCount: 8,
    fps: 8,
  },
  {
    id: 'farhan_run',
    name: 'ফারহান দৌড়াচ্ছে / পালাচ্ছে (৮-ফ্রেম 8×1 PNG)',
    keywords: ['ফারহান দৌড়', 'ফারহান পালাচ্ছে', 'পালা', 'দৌড়ে', 'ভাগ', 'ফারহান', 'farhan', 'farhan run', 'run', 'flee', 'escape'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/farhan_run.png',
    cols: 8,
    rows: 1,
    frameCount: 8,
    fps: 10,
  },
  {
    id: 'farhan_jump',
    name: 'ফারহান লাফ দিচ্ছে / পড়ে যাচ্ছে (৮-ফ্রেম 8×1 PNG)',
    keywords: ['ফারহান লাফ', 'পড়ে', 'লাফ', 'ফারহান', 'farhan', 'farhan jump', 'jump', 'fall', 'trip'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/farhan_jump.png',
    cols: 8,
    rows: 1,
    frameCount: 8,
    fps: 9,
  },
  {
    id: 'farhan_scared_surprised',
    name: 'ফারহান ভয় / অবাক হয়েছে (৮-ফ্রেম 8×1 PNG)',
    keywords: ['ভয়', 'চমকে', 'অবাক', 'আতঙ্ক', 'কান্না', 'ফারহান ভয়', 'ফারহান', 'farhan', 'farhan scared', 'scared', 'surprised', 'shocked'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/farhan_scared_surprised.png',
    cols: 8,
    rows: 1,
    frameCount: 8,
    fps: 8,
  },
];

function sanitizeSvg(rawInput: string): string {
  const trimmed = String(rawInput || '')
    .replace(/^```(?:svg|xml|html)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  const start = trimmed.search(/<svg[\s>]/i);
  const end = trimmed.toLowerCase().lastIndexOf('</svg>');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('বৈধ SVG কোড পাওয়া যায়নি।');
  }
  let svg = trimmed.slice(start, end + 6);
  // Strip dangerous executable or embedded tags
  svg = svg.replace(/<(script|iframe|object|embed|foreignObject|link|meta)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  svg = svg.replace(/<(script|iframe|object|embed|foreignObject|link|meta)\b[^>]*\/?>/gi, '');
  // Strip inline event handlers like onload=, onclick=, onmouseover=
  svg = svg.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  // Neutralize javascript:/vbscript:/data:text/html URIs
  svg = svg.replace(/(href|xlink:href|src)\s*=\s*(['"])\s*(?:javascript|vbscript|data:text\/html|data:application)[^'"]*\2/gi, '$1=""');
  svg = svg.replace(/javascript\s*:/gi, '');
  if (!/xmlns\s*=/i.test(svg)) {
    svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  const openTagMatch = svg.match(/^<svg\b[^>]*>/i);
  if (openTagMatch) {
    let openTag = openTagMatch[0];
    const vbMatch = openTag.match(/\bviewBox\s*=\s*["']\s*[-0-9.]+\s+[-0-9.]+\s+([0-9.]+)\s+([0-9.]+)\s*["']/i);
    if (vbMatch) {
      const vbW = Number(vbMatch[1]);
      const vbH = Number(vbMatch[2]);
      if (vbW > 0 && vbH > 0) {
        if (!/\bwidth\s*=/i.test(openTag)) {
          openTag = openTag.replace(/^<svg\b/i, `<svg width="${vbW}"`);
        }
        if (!/\bheight\s*=/i.test(openTag)) {
          openTag = openTag.replace(/^<svg\b/i, `<svg height="${vbH}"`);
        }
        svg = openTag + svg.slice(openTagMatch[0].length);
      }
    }
  }
  return svg;
}

function resolveConfinedAssetPath(filename: string): string | null {
  const safeBase = path.basename(String(filename || '')).replace(/[^a-zA-Z0-9_.-]/g, '');
  if (!safeBase || safeBase !== filename) return null;
  const resolved = path.resolve(CUSTOM_ASSETS_DIR, safeBase);
  if (!resolved.startsWith(CUSTOM_ASSETS_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

async function readCustomAssetsIndex(): Promise<HybridAssetMeta[]> {
  await ensureDataDirs();
  try {
    const raw = await fs.readFile(CUSTOM_ASSETS_INDEX, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeCustomAssetsIndex(items: HybridAssetMeta[]): Promise<void> {
  await ensureDataDirs();
  await fs.writeFile(CUSTOM_ASSETS_INDEX, JSON.stringify(items, null, 2), 'utf8');
}

async function scanFolderAssets(
  dirPath: string,
  category: 'background' | 'sprite_actor',
  urlPrefix: string,
  builtinIds: Set<string>
): Promise<HybridAssetMeta[]> {
  const results: HybridAssetMeta[] = [];
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!['.svg', '.png', '.webp', '.jpg', '.jpeg'].includes(ext)) continue;
      const stem = path.basename(entry.name, ext);
      const id = stem.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
      if (builtinIds.has(id)) continue;

      const isSvg = ext === '.svg';
      let cols = 1;
      let rows = 1;
      let frameCount = 1;
      let fps = 1;

      if (category === 'sprite_actor') {
        const gridMatch = stem.match(/_(\d+)x(\d+)$/i);
        if (gridMatch) {
          cols = Math.max(1, Math.min(16, Number(gridMatch[1]) || 4));
          rows = Math.max(1, Math.min(8, Number(gridMatch[2]) || 1));
          frameCount = cols * rows;
          fps = 7;
        } else if (stem.toLowerCase().includes('spritesheet') || isSvg) {
          if (isSvg) {
            try {
              const svgHead = await fs.readFile(path.join(dirPath, entry.name), 'utf8');
              const openTagMatch = svgHead.match(/<svg\b[^>]*>/i);
              const openTag = openTagMatch ? openTagMatch[0] : svgHead.slice(0, 400);
              const vbMatch = openTag.match(
                /viewBox\s*=\s*["']\s*[-0-9.]+\s+[-0-9.]+\s+([0-9.]+)\s+([0-9.]+)\s*["']/i
              );
              const wAttrMatch = openTag.match(/\bwidth\s*=\s*["']\s*([0-9.]+)(?:px)?\s*["']/i);
              const hAttrMatch = openTag.match(/\bheight\s*=\s*["']\s*([0-9.]+)(?:px)?\s*["']/i);
              const vbW = vbMatch ? Number(vbMatch[1]) : wAttrMatch ? Number(wAttrMatch[1]) : 0;
              const vbH = vbMatch ? Number(vbMatch[2]) : hAttrMatch ? Number(hAttrMatch[1]) : 0;
              const ratio = vbH > 0 ? vbW / vbH : 0;
              if (vbW >= 1100 && vbW <= 2200 && vbH >= 550 && vbH <= 1200 && ratio >= 1.55 && ratio <= 2.15) {
                cols = 4;
                rows = 2;
                frameCount = 8;
                fps = 8;
              } else if (vbW === 1200 || /viewBox\s*=\s*["']0\s+0\s+1200\s+/i.test(openTag)) {
                cols = 4;
                rows = 1;
                frameCount = 4;
                fps = 7;
              }
            } catch {
              // ignore
            }
          } else if (stem.toLowerCase().includes('spritesheet')) {
            cols = 4;
            rows = 1;
            frameCount = 4;
            fps = 7;
          }
        }
      }

      const format: HybridAssetMeta['format'] =
        category === 'sprite_actor' && frameCount > 1
          ? isSvg
            ? 'svg_spritesheet'
            : 'png_spritesheet'
          : isSvg
            ? 'svg'
            : 'png';

      const displayName = stem.replace(/[_-]+/g, ' ').replace(/\b\d+x\d+\b/g, '').trim();
      results.push({
        id,
        name: displayName || id,
        keywords: displayName.toLowerCase().split(/\s+/).filter(Boolean),
        category,
        format,
        source: 'folder',
        url: `${urlPrefix}/${encodeURIComponent(entry.name)}`,
        cols,
        rows,
        frameCount,
        fps,
      });
    }
  } catch {
    // Folder might not exist yet
  }
  return results;
}

async function scanAudioFolderAssets(
  dirPath: string,
  category: 'audio_song' | 'audio_bgm' | 'audio_sfx',
  urlPrefix: string
): Promise<HybridAssetMeta[]> {
  const results: HybridAssetMeta[] = [];
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!['.mp3', '.wav', '.ogg', '.m4a'].includes(ext)) continue;
      const stem = path.basename(entry.name, ext);
      const id = `${category}_${stem.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`;
      const displayName = stem.replace(/[_-]+/g, ' ').trim();
      const format = ext.slice(1) as 'mp3' | 'wav' | 'ogg' | 'm4a';
      results.push({
        id,
        name: displayName || stem,
        keywords: Array.from(
          new Set(
            [displayName, ...displayName.toLowerCase().split(/[\s,_\-।()]+/)].filter(
              (w) => w && w.length >= 2
            )
          )
        ),
        category,
        format,
        source: 'folder',
        url: `${urlPrefix}/${encodeURIComponent(entry.name)}`,
      });
    }
  } catch {
    // Folder might not exist yet
  }
  return results;
}

async function getAllHybridAssets(): Promise<HybridAssetMeta[]> {
  const builtinIds = new Set(BUILTIN_ASSET_DEFS.map((a) => a.id));
  const [
    folderBgs,
    folderActors,
    folderRootActors,
    folderSongs,
    folderBgm,
    folderSfx,
    customAssets,
  ] = await Promise.all([
    scanFolderAssets(PUBLIC_BACKGROUNDS_DIR, 'background', '/assets/backgrounds', builtinIds),
    scanFolderAssets(PUBLIC_ACTORS_DIR, 'sprite_actor', '/assets/actors', builtinIds),
    scanFolderAssets(PUBLIC_ASSETS_ROOT, 'sprite_actor', '/assets', builtinIds),
    scanAudioFolderAssets(PUBLIC_AUDIO_SONGS_DIR, 'audio_song', '/assets/audio/songs'),
    scanAudioFolderAssets(PUBLIC_AUDIO_BGM_DIR, 'audio_bgm', '/assets/audio/bgm'),
    scanAudioFolderAssets(PUBLIC_AUDIO_SFX_DIR, 'audio_sfx', '/assets/audio/sfx'),
    readCustomAssetsIndex(),
  ]);
  const byId = new Map<string, HybridAssetMeta>();
  for (const a of BUILTIN_ASSET_DEFS) byId.set(a.id, a);
  for (const a of folderBgs) byId.set(a.id, a);
  for (const a of folderActors) byId.set(a.id, a);
  for (const a of folderRootActors) if (!byId.has(a.id)) byId.set(a.id, a);
  for (const a of folderSongs) byId.set(a.id, a);
  for (const a of folderBgm) byId.set(a.id, a);
  for (const a of folderSfx) byId.set(a.id, a);
  for (const a of customAssets) byId.set(a.id, a);
  return Array.from(byId.values());
}

async function generateAndSaveHybridSvgAsset(params: {
  prompt: string;
  category: 'background' | 'sprite_actor';
  requestedId?: string;
  name?: string;
  keywords?: string[];
  saveToLibrary?: boolean;
}): Promise<{ asset?: HybridAssetMeta; svg: string }> {
  const ai = getGeminiClient();
  const isBg = params.category === 'background';

  const systemInstruction = isBg
    ? `You are a professional 2D cartoon vector background illustrator.
Return ONLY a single valid, clean, flat-design colorful SVG (no markdown fences, no commentary).
Rules:
- Root element: <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 1280" width="720" height="1280">
- Horizon/ground line MUST sit at y="922" (72% from top): sky/buildings/trees occupy y=0..922 and ground/road/grass/floor occupies y=922..1280.
- Use crisp Bengali 2D cartoon shapes, soft <linearGradient> sky, warm outlines, zero text watermarks, zero <script>, zero external href/url links.`
    : `You are a professional 2D cartoon sprite-sheet vector artist.
Return ONLY a single valid, clean, colorful 4-frame horizontal sprite sheet SVG (no markdown fences, no commentary).
Rules:
- Root element: <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 260" width="1200" height="260">
- Strictly 4 equal animation frames placed side-by-side:
  Frame 0 (x: 0..300): Idle standing pose facing RIGHT, feet/wheels touching y=245
  Frame 1 (x: 300..600): Walk/move stride A facing RIGHT, feet/wheels touching y=245
  Frame 2 (x: 600..900): Walk/move stride B facing RIGHT, feet/wheels touching y=245
  Frame 3 (x: 900..1200): Dramatic action / charge / jump / attack pose facing RIGHT
- Keep each frame strictly centered inside its 300px cell (centers at x=150, 450, 750, 1050) without overlapping neighbor cells.
- Use bold dark cartoon outlines (#1E293B stroke-width="3"), vivid flat colors, transparent background, zero <script>, zero external links.`;

  const rawSvg = await generateTextWithRetryAndFallback({
    ai,
    systemInstruction,
    contents: isBg
      ? `Draw a colorful 2D Bangladeshi cartoon background scene for: "${params.prompt}". Keep horizon strictly at y=922.`
      : `Draw a 4-frame horizontal 2D cartoon sprite sheet (facing RIGHT, transparent background) for: "${params.prompt}".`,
  });

  const cleanSvg = sanitizeSvg(rawSvg);

  if (params.saveToLibrary === false) {
    return { svg: cleanSvg };
  }

  await ensureDataDirs();
  const slugBase = (params.requestedId || params.name || params.prompt)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  const id = slugBase
    ? `${slugBase}_${Date.now().toString(36).slice(-4)}`
    : `ai_${Date.now().toString(36)}`;
  const fileName = `${id}.svg`;
  const filePath = resolveConfinedAssetPath(fileName);
  if (!filePath) throw new Error('অবৈধ ফাইল নাম।');

  await fs.writeFile(filePath, cleanSvg, 'utf8');

  const meta: HybridAssetMeta = {
    id,
    name: params.name || params.prompt.slice(0, 40),
    keywords:
      params.keywords && params.keywords.length > 0
        ? params.keywords
        : params.prompt.toLowerCase().split(/[\s,]+/).filter(Boolean).slice(0, 8),
    category: params.category,
    format: isBg ? 'svg' : 'svg_spritesheet',
    source: 'ai_generated',
    url: `/api/assets/file/${encodeURIComponent(fileName)}`,
    fileName,
    ...(isBg ? {} : { cols: 4, rows: 1, frameCount: 4, fps: 7 }),
    createdAt: new Date().toISOString(),
  };

  const existing = await readCustomAssetsIndex();
  await writeCustomAssetsIndex([meta, ...existing.filter((x) => x.id !== id)]);
  return { asset: meta, svg: cleanSvg };
}

app.get('/api/health', (_req, res) => {
  return res.json({
    ok: true,
    aiConfigured: Boolean(process.env.GEMINI_API_KEY),
  });
});

app.get('/api/assets', async (_req, res) => {
  try {
    const assets = await getAllHybridAssets();
    return res.json({ assets });
  } catch (err) {
    console.error('List assets error:', err);
    return res.status(500).json({ error: 'অ্যাসেট তালিকা লোড করা যায়নি।' });
  }
});

app.get('/api/assets/file/:filename', async (req, res) => {
  try {
    const filePath = resolveConfinedAssetPath(req.params.filename);
    if (!filePath) {
      return res.status(400).json({ error: 'Invalid filename' });
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime =
      ext === '.svg'
        ? 'image/svg+xml'
        : ext === '.png'
          ? 'image/png'
          : ext === '.webp'
            ? 'image/webp'
            : ext === '.mp3'
              ? 'audio/mpeg'
              : ext === '.wav'
                ? 'audio/wav'
                : ext === '.ogg'
                  ? 'audio/ogg'
                  : ext === '.m4a'
                    ? 'audio/mp4'
                    : 'image/jpeg';
    await fs.access(filePath);
    res.setHeader('Content-Type', mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    return res.sendFile(filePath);
  } catch {
    return res.status(404).json({ error: 'অ্যাসেট ফাইল পাওয়া যায়নি।' });
  }
});

app.post('/api/assets/upload', uploadAsset.single('file'), async (req, res) => {
  try {
    const file = req.file;
    if (!file) {
      return res.status(400).json({
        error: 'আপলোড করার জন্য একটি SVG, PNG, MP3 অথবা WAV ফাইল নির্বাচন করুন।',
      });
    }
    const origExt = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    const isSvg = origExt === '.svg' || mime.includes('svg');
    const isRaster =
      ['.png', '.webp', '.jpg', '.jpeg'].includes(origExt) ||
      ['image/png', 'image/webp', 'image/jpeg'].includes(mime);
    const isAudio =
      ['.mp3', '.wav', '.ogg', '.m4a'].includes(origExt) || mime.startsWith('audio/');

    if (!isSvg && !isRaster && !isAudio) {
      return res.status(400).json({
        error: 'শুধুমাত্র .svg, .png, .webp, .jpg, .mp3, .wav, .ogg অথবা .m4a ফাইল আপলোড করা যাবে।',
      });
    }

    await ensureDataDirs();
    const {
      name = '',
      category = isAudio ? 'audio_song' : 'sprite_actor',
      keywords = '',
      cols = '4',
      rows = '1',
      frameCount = '4',
      fps = '7',
    } = req.body ?? {};

    const cleanCategory: HybridAssetMeta['category'] = isAudio
      ? category === 'audio_bgm' || category === 'audio_sfx' || category === 'audio_song'
        ? category
        : 'audio_song'
      : category === 'background'
        ? 'background'
        : category === 'prop'
          ? 'prop'
          : 'sprite_actor';

    const parsedCols = Math.max(1, Math.min(16, Number(cols) || 1));
    const parsedRows = Math.max(1, Math.min(8, Number(rows) || 1));
    const parsedFrames = Math.max(1, Math.min(64, Number(frameCount) || parsedCols * parsedRows));
    const parsedFps = Math.max(1, Math.min(24, Number(fps) || 7));

    const baseName = String(
      name || path.basename(file.originalname, origExt) || 'custom_asset'
    ).trim();
    const slug = baseName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32);
    const id = `${slug || 'asset'}_${Date.now().toString(36).slice(-5)}`;
    const safeExt = isSvg
      ? '.svg'
      : isAudio
        ? origExt === '.wav' || mime.includes('wav')
          ? '.wav'
          : origExt === '.ogg' || mime.includes('ogg')
            ? '.ogg'
            : origExt === '.m4a' || mime.includes('mp4')
              ? '.m4a'
              : '.mp3'
        : origExt === '.webp'
          ? '.webp'
          : origExt === '.jpg' || origExt === '.jpeg'
            ? '.jpg'
            : '.png';
    const fileName = `${id}${safeExt}`;
    const filePath = resolveConfinedAssetPath(fileName);
    if (!filePath) {
      return res.status(400).json({ error: 'অবৈধ ফাইল নাম।' });
    }

    if (isSvg) {
      const sanitized = sanitizeSvg(file.buffer.toString('utf8'));
      await fs.writeFile(filePath, sanitized, 'utf8');
    } else {
      await fs.writeFile(filePath, file.buffer);
    }

    const parsedKeywords = Array.isArray(keywords)
      ? keywords.map((k) => String(k).trim()).filter(Boolean)
      : String(keywords || '')
          .split(/[,।\n]+/)
          .map((k) => k.trim())
          .filter(Boolean);

    const isSheet = cleanCategory === 'sprite_actor' && parsedFrames > 1;
    const format: HybridAssetMeta['format'] = isAudio
      ? (safeExt.slice(1) as 'mp3' | 'wav' | 'ogg' | 'm4a')
      : isSheet
        ? isSvg
          ? 'svg_spritesheet'
          : 'png_spritesheet'
        : isSvg
          ? 'svg'
          : 'png';

    const autoKeywords = Array.from(
      new Set([
        baseName.toLowerCase(),
        ...baseName
          .toLowerCase()
          .split(/[\s,_\-।()]+/)
          .map((w) => w.trim())
          .filter((w) => w.length >= 2),
      ])
    ).filter(Boolean);

    const meta: HybridAssetMeta = {
      id,
      name: baseName,
      keywords: parsedKeywords.length > 0 ? parsedKeywords : autoKeywords,
      category: cleanCategory,
      format,
      source: 'uploaded',
      url: `/api/assets/file/${encodeURIComponent(fileName)}`,
      fileName,
      ...(cleanCategory === 'sprite_actor'
        ? { cols: parsedCols, rows: parsedRows, frameCount: parsedFrames, fps: parsedFps }
        : {}),
      createdAt: new Date().toISOString(),
    };

    const existing = await readCustomAssetsIndex();
    await writeCustomAssetsIndex([meta, ...existing.filter((x) => x.id !== id)]);
    return res.json({ asset: meta });
  } catch (err) {
    console.error('Asset upload error:', err);
    return res.status(400).json({
      error: err instanceof Error ? err.message : 'অ্যাসেট আপলোড করা যায়নি।',
    });
  }
});

app.post('/api/assets/generate-svg', async (req, res) => {
  try {
    const {
      prompt = '',
      category = 'sprite_actor',
      name = '',
      keywords = '',
      saveToLibrary = true,
    } = req.body ?? {};
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      return res.status(400).json({ error: 'SVG তৈরি করার জন্য বর্ণনা (Prompt) লিখুন।' });
    }
    const cleanCategory = category === 'background' ? 'background' : 'sprite_actor';
    const kwList = Array.isArray(keywords)
      ? keywords.map((k) => String(k).trim()).filter(Boolean)
      : String(keywords || '')
          .split(/[,।\n]+/)
          .map((k) => k.trim())
          .filter(Boolean);

    const result = await generateAndSaveHybridSvgAsset({
      prompt: cleanPrompt,
      category: cleanCategory,
      name: String(name || '').trim() || undefined,
      keywords: kwList,
      saveToLibrary: saveToLibrary !== false,
    });

    return res.json(result);
  } catch (err) {
    const friendly = formatFriendlyGeminiError(err);
    console.error('Generate SVG asset error:', err);
    return res.status(friendly.httpStatus).json({ error: friendly.message });
  }
});

app.delete('/api/assets/:id', async (req, res) => {
  try {
    const cleanId = String(req.params.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (BUILTIN_ASSET_DEFS.some((a) => a.id === cleanId)) {
      return res.status(400).json({ error: 'বিল্ট-ইন অ্যাসেট মুছে ফেলা যাবে না।' });
    }
    const existing = await readCustomAssetsIndex();
    const target = existing.find((x) => x.id === cleanId);
    if (!target) {
      return res.status(404).json({ error: 'কাস্টম অ্যাসেট খুঁজে পাওয়া যায়নি।' });
    }
    if (target.fileName) {
      const filePath = resolveConfinedAssetPath(target.fileName);
      if (filePath) {
        await fs.unlink(filePath).catch(() => {});
      }
    }
    await writeCustomAssetsIndex(existing.filter((x) => x.id !== cleanId));
    return res.json({ ok: true });
  } catch (err) {
    console.error('Delete asset error:', err);
    return res.status(500).json({ error: 'অ্যাসেট মুছে ফেলা যায়নি।' });
  }
});

const CATEGORY_POOL = [
  'বন্ধুদের আড্ডা ও মেস লাইফ',
  'টাকা ধার ও কৃপণ বন্ধু',
  'দৈনন্দিন মজার বিব্রতকর ঘটনা',
  'চা-দোকানের বুদ্ধিজীবী গপ্পো',
  'অফিস, বস ও ছুটির বাহানা',
  'মোবাইল, নেট ও পরীক্ষার হল',
];

app.post('/api/generate-comic', async (req, res) => {
  const {
    category = 'auto',
    languageMode = 'bangla',
    layout = 'auto',
    paperTheme = 'studio_white',
    customHint = '',
  } = req.body ?? {};

  const chosenCategory =
    category === 'auto'
      ? CATEGORY_POOL[Math.floor(Math.random() * CATEGORY_POOL.length)]
      : String(category);
  const chosenLayout = ['1-panel', '2-panel', '3-panel', '4-panel'].includes(String(layout))
    ? String(layout)
    : '2-panel';
  const panelCount = parseInt(chosenLayout, 10) || 2;
  const chosenTheme = [
    'cream_sketch',
    'studio_white',
    'notebook_grid',
    'sunny_tint',
    'chalk_mint',
  ].includes(String(paperTheme))
    ? String(paperTheme)
    : 'studio_white';

  const buildLocalFallbackComic = () => {
    const normalizedHint = normalizeScriptActors(String(customHint || '').trim());
    const actors = detectMentionedActors(normalizedHint);
    const cast: CanonicalActorId[] =
      actors.length >= 2
        ? actors.slice(0, 2)
        : actors.length === 1
          ? [actors[0], actors[0] === 'farhan' ? 'cow' : 'farhan']
          : ['farhan', 'cow'];

    const lines = normalizedHint
      ? normalizedHint
          .split(/[\n।!?]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    const panels = Array.from({ length: panelCount }, (_, idx) => {
      const line = lines[idx] || '';
      const parsed = parseDialogueSpeaker(line);
      const a0 = cast[0];
      const a1 = cast[1] || (a0 === 'farhan' ? 'goat' : 'farhan');
      const speech0 =
        parsed.hasSpeakerPrefix && parsed.speakerId === a0
          ? parsed.spokenText
          : idx === 0
            ? line || (a0 === 'cow' ? 'হাম্বাআ! আজকের ঘাস দারুণ!' : a0 === 'goat' ? 'মে-এ্যা! দেখো তো!' : 'আরে, আজ তো দারুণ দিন!')
            : a0 === 'farhan'
              ? 'ওরে বাবা! এটা কী হলো!'
              : a0 === 'cow'
                ? 'হাম্বাআআ!'
                : 'মে-এ্যা-এ্যা!';
      const speech1 =
        parsed.hasSpeakerPrefix && parsed.speakerId === a1
          ? parsed.spokenText
          : idx === panelCount - 1
            ? a1 === 'cow'
              ? 'হাম্বা! একদম চুপ!'
              : a1 === 'goat'
                ? 'মে-এ্যা-এ্যা! পালাও ভাই!'
                : 'আর আসব না রে বাবা!'
            : a1 === 'goat'
              ? 'মে-এ্যা! মজা হচ্ছে!'
              : a1 === 'cow'
                ? 'হাম্বা!'
                : 'দারুণ ব্যাপার!';

      return {
        panelIndex: idx,
        captionTop: line ? line.slice(0, 50) : idx === 0 ? 'মাঠের ধারে' : 'তারপর যা হলো...',
        sceneProp: idx === panelCount - 1 ? 'exclamation' : 'none',
        moodFx: idx === panelCount - 1 ? 'sweat' : 'sparkles',
        characters: [
          {
            id: a0,
            name: getCharacterDisplayName(a0),
            side: 'left',
            expression: idx === panelCount - 1 ? 'shocked' : 'happy',
            pose: idx === panelCount - 1 ? 'hands_up' : 'standing',
            speech: speech0.slice(0, 56),
          },
          {
            id: a1,
            name: getCharacterDisplayName(a1),
            side: 'right',
            expression: idx === panelCount - 1 ? 'angry' : 'laughing',
            pose: idx === panelCount - 1 ? 'pointing' : 'standing',
            speech: speech1.slice(0, 56),
          },
        ],
      };
    });

    const titleText =
      normalizedHint.slice(0, 36).trim() ||
      `${getCharacterDisplayName(cast[0])} ও ${getCharacterDisplayName(cast[1])}-এর মজার কাণ্ড!`;

    return {
      id: `rf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      title: titleText,
      category: chosenCategory,
      layout: chosenLayout,
      paperTheme: chosenTheme,
      panels,
      fbCaption: `${titleText} 😂 #FarhanCowGoat #BanglaCartoon`,
      createdAt: new Date().toISOString(),
      seed: Math.floor(Math.random() * 900000) + 100000,
    };
  };

  try {
    const langRule =
      languageMode === 'banglish'
        ? 'Write witty Bangladeshi Banglish (Bengali words in English letters).'
        : 'Write natural, witty Bangladeshi colloquial Bengali (বাংলা).';

    const ai = getGeminiClient();
    const prompt = `Create a ${panelCount}-panel 100% original copyright-free Bengali cartoon comic strip using STRICTLY ONLY these 3 characters:
1. "farhan" -> ফারহান (Farhan)
2. "cow" -> গরু (Cow)
3. "goat" -> ছাগল (Goat)
NEVER introduce any other characters!
Category: ${chosenCategory}.
${customHint ? `Topic hint: "${normalizeScriptActors(String(customHint).trim())}".` : ''}
${langRule}
Keep speeches short (max 42 characters). Write an engaging Facebook caption with 2-3 hashtags.`;

    const response = await generateJsonWithRetryAndFallback({
      ai,
      contents: prompt,
      systemInstruction:
        'You are a viral Bengali cartoon comic writer. Strictly cast ONLY from the 3 characters: farhan (ফারহান), cow (গরু), goat (ছাগল). Return strictly valid JSON.',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          fbCaption: { type: Type.STRING },
          panels: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                panelIndex: { type: Type.INTEGER },
                captionTop: { type: Type.STRING },
                sceneProp: {
                  type: Type.STRING,
                  enum: [
                    'none',
                    'tea_cup',
                    'smartphone',
                    'laptop',
                    'money',
                    'clock',
                    'book',
                    'heart',
                    'sweat',
                    'anger_vein',
                    'question',
                    'exclamation',
                    'lightbulb',
                  ],
                },
                moodFx: {
                  type: Type.STRING,
                  enum: [
                    'none',
                    'sweat',
                    'anger_vein',
                    'sparkles',
                    'question',
                    'exclamation',
                    'lightbulb',
                  ],
                },
                characters: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      id: {
                        type: Type.STRING,
                        enum: ['farhan', 'cow', 'goat'],
                      },
                      name: { type: Type.STRING },
                      side: { type: Type.STRING, enum: ['left', 'right', 'center'] },
                      expression: {
                        type: Type.STRING,
                        enum: [
                          'happy',
                          'laughing',
                          'shocked',
                          'angry',
                          'deadpan',
                          'confused',
                          'crying',
                          'smug',
                          'wink',
                        ],
                      },
                      pose: {
                        type: Type.STRING,
                        enum: [
                          'standing',
                          'pointing',
                          'facepalm',
                          'hands_up',
                          'shrugging',
                          'holding_phone',
                          'holding_tea',
                          'sitting_desk',
                          'running',
                        ],
                      },
                      speech: { type: Type.STRING },
                      thought: { type: Type.BOOLEAN },
                    },
                    required: ['id', 'name', 'side', 'expression', 'pose'],
                  },
                },
              },
              required: ['panelIndex', 'sceneProp', 'characters'],
            },
          },
        },
        required: ['title', 'fbCaption', 'panels'],
      },
    });

    const rawText = response.text?.trim();
    if (!rawText) {
      return res.json(buildLocalFallbackComic());
    }
    const parsed = JSON.parse(rawText);
    const sanitizedPanels = (Array.isArray(parsed.panels) ? parsed.panels : [])
      .slice(0, panelCount)
      .map((p: Record<string, unknown>, idx: number) => ({
        ...p,
        panelIndex: idx,
        characters: (Array.isArray(p.characters) ? p.characters : []).map(
          (c: Record<string, unknown>) => {
            const cid = resolveCanonicalCharacterId(String(c?.id || c?.name || 'farhan'));
            return {
              ...c,
              id: cid,
              name: getCharacterDisplayName(cid),
            };
          }
        ),
      }));

    return res.json({
      id: `rf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      title: String(parsed.title || 'ফারহান, গরু ও ছাগলের কাণ্ড'),
      category: chosenCategory,
      layout: chosenLayout,
      paperTheme: chosenTheme,
      panels: sanitizedPanels,
      fbCaption: String(parsed.fbCaption || 'কার সাথে এমন হয়েছে? কমেন্টে জানান!'),
      createdAt: new Date().toISOString(),
      seed: Math.floor(Math.random() * 900000) + 100000,
    });
  } catch (err) {
    console.warn('Generate comic AI fallback triggered:', err instanceof Error ? err.message : err);
    return res.json(buildLocalFallbackComic());
  }
});

const VALID_VIDEO_THEMES = [
  'bathroom_rush',
  'room_door',
  'bedroom_night',
  'exam_hall',
  'rain_storm',
  'desert_sun',
  'office_drama',
  'tea_stall',
  'street_night',
] as const;

app.post('/api/generate-video', async (req, res) => {
  try {
    const {
      mode = 'auto',
      customScript = '',
      customHint = '',
      renderStyle = 'auto',
      aspectRatio = '9:16',
      dialogueMode = 'bangla',
      recentTitles = [],
      clientCustomAssets = [],
      selectedSongAssetId = 'auto',
      selectedBgmAssetId = 'auto',
      songPlayMode = 'singing_scenes',
    } = req.body ?? {};

    const safeAspect = aspectRatio === '1:1' ? '1:1' : '9:16';
    const requestedStyle =
      renderStyle === 'stick_meme' || renderStyle === 'cartoon_2d' ? renderStyle : 'auto';
    const rawUserScript = typeof customScript === 'string' ? customScript.trim() : '';
    const rawHint = typeof customHint === 'string' ? customHint.trim() : '';
    const isLocalScriptMode = mode === 'local_script';
    const isCustomScriptMode = mode === 'custom_script' && rawUserScript.length > 0;

    if ((mode === 'custom_script' || mode === 'local_script') && !rawUserScript) {
      return res.status(400).json({ error: 'অনুগ্রহ করে আপনার স্ক্রিপ্ট বা গল্পটি লিখুন।' });
    }

    const serverCatalog = await getAllHybridAssets();
    const mergedById = new Map<string, HybridAssetMeta>();
    for (const a of serverCatalog) mergedById.set(a.id.toLowerCase(), a);
    if (Array.isArray(clientCustomAssets)) {
      for (const ca of clientCustomAssets as Array<Record<string, unknown>>) {
        const cid = typeof ca?.id === 'string' ? ca.id.trim() : '';
        if (!cid || mergedById.has(cid.toLowerCase())) continue;
        const rawCat = String(ca.category || 'sprite_actor');
        const cat: HybridAssetMeta['category'] =
          rawCat === 'background'
            ? 'background'
            : rawCat === 'prop'
              ? 'prop'
              : rawCat === 'audio_song' || rawCat === 'audio_bgm' || rawCat === 'audio_sfx'
                ? (rawCat as HybridAssetMeta['category'])
                : 'sprite_actor';
        const rawFmt = String(ca.format || 'png_spritesheet');
        const fmt: HybridAssetMeta['format'] = (
          ['svg', 'png', 'png_spritesheet', 'svg_spritesheet', 'mp3', 'wav', 'ogg', 'm4a'].includes(
            rawFmt
          )
            ? rawFmt
            : 'png_spritesheet'
        ) as HybridAssetMeta['format'];
        mergedById.set(cid.toLowerCase(), {
          id: cid,
          name: String(ca.name || cid),
          keywords: Array.isArray(ca.keywords)
            ? ca.keywords.map((k) => String(k))
            : [String(ca.name || cid)],
          category: cat,
          format: fmt,
          source: 'uploaded',
          url: typeof ca.url === 'string' ? ca.url : '',
          cols: Number(ca.cols) || undefined,
          rows: Number(ca.rows) || undefined,
          frameCount: Number(ca.frameCount) || undefined,
          fps: Number(ca.fps) || undefined,
        });
      }
    }
    const hybridCatalog = Array.from(mergedById.values());

    // Helper: Match uploaded/folder audio assets (songs, BGM, SFX) cleanly by keywords/title/action
    const matchBestAudioAsset = (
      category: 'audio_song' | 'audio_bgm' | 'audio_sfx',
      query: string
    ): HybridAssetMeta | undefined => {
      const pool = hybridCatalog.filter((a) => a.category === category);
      if (pool.length === 0) return undefined;
      const q = query
        .toLowerCase()
        .replace(/গুরু/g, 'গরু')
        .replace(/রফু/g, 'রাফু')
        .replace(/গুতু/g, 'গুঁতো')
        .replace(/দোড়ানি/g, 'দৌড়ানি');
      let best: HybridAssetMeta | undefined;
      let bestScore = 0;
      for (const a of pool) {
        let score = 0;
        const idLow = a.id.toLowerCase();
        const nameLow = a.name.toLowerCase().replace(/গুরু/g, 'গরু').replace(/রফু/g, 'রাফু');
        if (idLow.length >= 2 && q.includes(idLow)) score += 6;
        for (const kw of a.keywords) {
          const k = kw.toLowerCase().replace(/গুরু/g, 'গরু').replace(/রফু/g, 'রাফু').trim();
          if (k.length >= 2 && q.includes(k)) score += 5;
        }
        for (const word of nameLow.split(/[\s,_\-।()]+/)) {
          if (word.length >= 2 && q.includes(word)) score += 3;
        }
        if (score > bestScore) {
          bestScore = score;
          best = a;
        }
      }
      if (bestScore > 0) return best;
      return undefined;
    };

    const attachAudioAssetsToScenesAndMeta = (
      sceneList: Array<Record<string, unknown>>,
      fullTextContext: string,
      currentMusicStyle: string
    ) => {
      const songPool = hybridCatalog.filter((a) => a.category === 'audio_song');
      const bgmPool = hybridCatalog.filter((a) => a.category === 'audio_bgm');
      const uploadedSongs = songPool.filter((a) => a.source === 'uploaded');
      const uploadedBgms = bgmPool.filter((a) => a.source === 'uploaded');
      let chosenMusicStyle = currentMusicStyle;

      const safeSongPickId =
        typeof selectedSongAssetId === 'string' ? selectedSongAssetId.trim() : 'auto';
      const safeBgmPickId =
        typeof selectedBgmAssetId === 'string' ? selectedBgmAssetId.trim() : 'auto';
      const playWholeVideo = songPlayMode === 'whole_video';
      const contextLower = fullTextContext.toLowerCase();
      const scriptHasSingingCue = /(sing|গান|গাই|সুর|গুনগুন|song|music)/.test(contextLower);

      if (
        (!chosenMusicStyle || chosenMusicStyle === 'cinematic_parody') &&
        /(গান|গাই|সুর|বাঁশি|দোতারা|মাঠ|গ্রাম|মেঠো|ফোক|folk)/.test(contextLower)
      ) {
        chosenMusicStyle = 'folk';
      }

      let matchedBgm: HybridAssetMeta | undefined;
      if (safeBgmPickId === 'none') {
        chosenMusicStyle = 'none';
        matchedBgm = undefined;
      } else if (safeBgmPickId && safeBgmPickId !== 'auto') {
        matchedBgm =
          hybridCatalog.find((a) => a.id === safeBgmPickId) ||
          bgmPool.find((a) => a.id === safeBgmPickId);
      } else {
        matchedBgm =
          matchBestAudioAsset('audio_bgm', fullTextContext) ||
          (uploadedBgms.length === 1
            ? uploadedBgms[0]
            : /(গান|সুর|ফোক|গ্রাম|মাঠ|folk)/.test(contextLower)
              ? bgmPool.find((a) => a.source === 'uploaded') || bgmPool[0]
              : undefined);
      }

      const forcedSong =
        safeSongPickId && safeSongPickId !== 'auto' && safeSongPickId !== 'none'
          ? hybridCatalog.find((a) => a.id === safeSongPickId) ||
            songPool.find((a) => a.id === safeSongPickId)
          : undefined;
      const explicitContextSong = matchBestAudioAsset('audio_song', fullTextContext);
      const latestSongFallback = uploadedSongs[0] || songPool[0];
      const autoMatchedSong =
        safeSongPickId === 'auto'
          ? explicitContextSong ||
            (scriptHasSingingCue || uploadedSongs.length === 1 ? latestSongFallback : undefined)
          : undefined;
      const targetSong = safeSongPickId === 'none' ? undefined : forcedSong || autoMatchedSong;

      let attachedSongAny = false;
      let attachedSongId: string | undefined;
      let attachedSongName: string | undefined;

      // If user chose "whole_video" song mode (and didn't override BGM manually), loop song cleanly across full video
      if (playWholeVideo && targetSong && (!matchedBgm || safeBgmPickId === 'auto')) {
        matchedBgm = targetSong;
        attachedSongAny = true;
        attachedSongId = targetSong.id;
        attachedSongName = targetSong.name;
      }

      for (let sIdx = 0; sIdx < sceneList.length; sIdx++) {
        const sc = sceneList[sIdx];
        const scCaption = String(sc.captionTop || '');
        const chars = Array.isArray(sc.characters)
          ? (sc.characters as Array<Record<string, unknown>>)
          : [];
        for (let cIdx = 0; cIdx < chars.length; cIdx++) {
          const ch = chars[cIdx];
          if (ch.customAudioUrl || ch.customAudioDataUrl || ch.customAudioAssetId) {
            attachedSongAny = true;
            continue;
          }
          const actionLow = String(ch.action || '').toLowerCase();
          const speechLow = String(ch.speech || '').toLowerCase();
          const nameLow = String(ch.name || '').toLowerCase();
          const charQuery = `${nameLow} ${actionLow} ${speechLow} ${scCaption}`;

          const isAngryOrChaseOrAnimalAction =
            /(chas|flee|charge|roar|attack|scared|scream|angry|cry|moo|bleat)/.test(actionLow) ||
            /(angry|shocked|crying)/.test(String(ch.expression || '').toLowerCase());
          const hasNonSingingDialogue =
            speechLow.length > 0 &&
            /(নষ্ট|দাঁড়া|পালা|বাঁচাও|হাম্বা|মে-|ম্যা|মেঁ|moo|bleat)/.test(speechLow);
          const charActionIsSinging = /\bsing(?:ing|s)?\b|গান|গাই|সুর|গুনগুন/.test(actionLow);

          if (
            !playWholeVideo &&
            targetSong &&
            !isAngryOrChaseOrAnimalAction &&
            !hasNonSingingDialogue &&
            (charActionIsSinging ||
              (sIdx <= 1 &&
                cIdx === 0 &&
                scriptHasSingingCue &&
                /(walk|idle|happy)/.test(actionLow)))
          ) {
            if (targetSong.url) ch.customAudioUrl = targetSong.url;
            ch.customAudioAssetId = targetSong.id;
            attachedSongAny = true;
            attachedSongId = targetSong.id;
            attachedSongName = targetSong.name;
            continue;
          }

          const matchedSfx = matchBestAudioAsset('audio_sfx', charQuery);
          if (matchedSfx) {
            if (matchedSfx.url) ch.customAudioUrl = matchedSfx.url;
            ch.customAudioAssetId = matchedSfx.id;
          }
        }
      }

      // If user picked/uploaded a song and it still didn't hit a singing beat (e.g. non-singing story), attach cleanly to Scene 0 lead
      if (!playWholeVideo && !attachedSongAny && targetSong && sceneList.length > 0) {
        const firstScene = sceneList[0];
        const firstChars = Array.isArray(firstScene?.characters)
          ? (firstScene.characters as Array<Record<string, unknown>>)
          : [];
        if (firstChars.length > 0) {
          if (targetSong.url) firstChars[0].customAudioUrl = targetSong.url;
          firstChars[0].customAudioAssetId = targetSong.id;
          attachedSongId = targetSong.id;
          attachedSongName = targetSong.name;
        }
      }

      return {
        musicStyle: chosenMusicStyle,
        customBgmUrl: matchedBgm?.url || undefined,
        customBgmAssetId: matchedBgm?.id || undefined,
        customBgmName: matchedBgm?.name || undefined,
        attachedSongId,
        attachedSongName,
      };
    };

    // =========================================================================
    // ZERO-COST, ZERO-BLOCKER 3-ACTOR LOCAL SCRIPT DIRECTOR (cow / goat / farhan)
    // =========================================================================
    const buildLocalVideoFromScript = (sourceScript: string, sourceHint = '') => {
      const spriteCatalog = hybridCatalog.filter((a) => a.category === 'sprite_actor');
      const bgCatalog = hybridCatalog.filter((a) => a.category === 'background');

      const normalizeScript = (s: string) =>
        normalizeScriptActors(s)
          .replace(/হাঠতে/g, 'হাঁটতে')
          .replace(/গুতু/g, 'গুঁতো')
          .replace(/দোড়ানি/g, 'দৌড়ানি')
          .replace(/একটি\s+গুরু/g, 'একটি গরু')
          .replace(/(মাঠ|ঘাস|হাম্বা|গুঁতো|গরু|তাড়া)([^।!?\n]{0,45})গুরু/g, '$1$2গরু')
          .replace(/গুরু([^।!?\n]{0,45})(মাঠ|ঘাস|হাম্বা|গুঁতো|তাড়া|দৌড়ানি|পাশে)/g, 'গরু$1$2')
          .replace(/\s+/g, ' ')
          .trim();

      const cleanedDisplayScript = normalizeScriptActors(sourceScript || sourceHint || 'ফারহান, গরু ও ছাগল সবুজ মাঠে আড্ডা দিচ্ছে')
        .replace(/গুতু/g, 'গুঁতো')
        .replace(/দোড়ানি/g, 'দৌড়ানি')
        .replace(/হাঠতে/g, 'হাঁটতে')
        .trim();
      const normFull = normalizeScript(cleanedDisplayScript);
      const normLow = normFull.toLowerCase();

      const pickBgId = (clause: string, fallbackBg = 'feild'): string => {
        const q = `${clause} ${normLow}`.toLowerCase();
        const mentionsMeadow = /(মাঠ|ঘাস|চারণ|field|feild|meadow|grass)/.test(q);
        const mentionsVillageHut = /(গ্রাম|বাড়ি|কুঁড়েঘর|রাস্তা|মেঠোপথ|village|rural|road)/.test(q);
        let bestId = '';
        let bestScore = 0;
        for (const bg of bgCatalog) {
          let score = 0;
          if (q.includes(bg.id.toLowerCase())) score += 6;
          for (const kw of bg.keywords) {
            const k = kw.toLowerCase().trim();
            if (k.length >= 2 && clause.toLowerCase().includes(k)) score += 6;
            else if (k.length >= 2 && q.includes(k)) score += 3;
          }
          if (bg.id === 'feild' && mentionsMeadow && !mentionsVillageHut) {
            score += 7;
          }
          if (bg.id === 'village' && mentionsVillageHut) {
            score += 6;
          }
          if (score > bestScore) {
            bestScore = score;
            bestId = bg.id;
          }
        }
        if (bestId) return bestId;
        if (mentionsMeadow) return 'feild';
        if (mentionsVillageHut) return 'village';
        if (/(নদী|পুকুর|নৌকা|river|boat)/.test(q)) return 'river_ghat';
        if (/(বাজার|হাট|দোকান|bazar|market)/.test(q)) return 'bazar_street';
        if (/(চা|টং|tea)/.test(q)) return 'tea_stall_day';
        return fallbackBg;
      };

      const findCatalogSprite = (id: string) =>
        spriteCatalog.find((s) => s.id.toLowerCase() === id.toLowerCase());

      // Detect ONLY the 3 canonical actors present in script
      const mentionedActors = detectMentionedActors(cleanedDisplayScript);
      const customMatchedSprites = spriteCatalog.filter((sp) => {
        if (sp.source === 'builtin') return false;
        const keys = [sp.id, sp.name, ...sp.keywords].map((k) => k.toLowerCase().trim());
        return keys.some((k) => k.length >= 2 && normLow.includes(k));
      });

      const activeActors: CanonicalActorId[] =
        mentionedActors.length > 0 ? mentionedActors : ['farhan'];

      const hasFarhan = activeActors.includes('farhan');
      const hasCow = activeActors.includes('cow');
      const hasGoat = activeActors.includes('goat');

      const buildCanonicalActor = (opts: {
        actorId: CanonicalActorId;
        spriteId?: string;
        action: string;
        expression: string;
        speech?: string;
        voiceEffect?: string;
        side?: 'left' | 'right' | 'center';
        keyframes: Array<Record<string, unknown>>;
      }): Record<string, unknown> => {
        const defaultSpriteByActor: Record<CanonicalActorId, string> = {
          farhan: 'farhan_walk',
          cow: 'cow_eating',
          goat: 'goat_walk',
        };
        const defaultVoiceFxByActor: Record<CanonicalActorId, string> = {
          farhan: 'normal',
          cow: 'dramatic_boss',
          goat: 'cartoon_high',
        };
        const customForActor = customMatchedSprites.find((sp) => {
          const spActor = tryResolveActorId(`${sp.id} ${sp.name} ${sp.keywords.join(' ')}`);
          return spActor === opts.actorId;
        });
        const chosenSprite =
          opts.spriteId && findCatalogSprite(opts.spriteId)
            ? opts.spriteId
            : customForActor?.id || defaultSpriteByActor[opts.actorId];

        return {
          id: opts.actorId,
          name: getCharacterDisplayName(opts.actorId),
          kind: 'sprite_actor',
          spriteAssetId: chosenSprite,
          side: opts.side || (opts.actorId === 'farhan' ? 'left' : 'right'),
          expression: opts.expression,
          action: opts.action,
          prop: 'none',
          voiceEffect: opts.voiceEffect || defaultVoiceFxByActor[opts.actorId],
          speech: opts.speech || '',
          keyframes: opts.keyframes,
        };
      };

      const unwrappedScript = cleanedDisplayScript.replace(/^[“"'\s]+|[”"'\s]+$/g, '').trim();
      const newlineLines = unwrappedScript
        .split(/\n+/)
        .map((l) => l.replace(/^[“"'\s]+|[”"'\s]+$/g, '').trim())
        .filter(Boolean);
      const hasDialoguePrefixes = newlineLines.some((l) => parseDialogueSpeaker(l).hasSpeakerPrefix);
      const rawLines = hasDialoguePrefixes
        ? newlineLines
        : unwrappedScript
            .split(/[\n।!?]+/)
            .map((l) => l.replace(/^[“"'\s]+|[”"'\s]+$/g, '').trim())
            .filter(Boolean);

      let songLine = '';
      const colonMatch = unwrappedScript.match(
        /(?:গান(?:\s*গাই[তেছল]*)?|গাইতে(?:\s*গাইতে)?|sing(?:ing)?)\s*:\s*[“"']?([^”"'\n।!?]{2,70})[”"']?/i
      );
      if (colonMatch?.[1]) {
        songLine = colonMatch[1].trim();
      } else {
        const innerQuoteMatch = unwrappedScript.match(/[“"']([^”"'\n।!?]{2,55})[”"']/);
        if (innerQuoteMatch?.[1] && !hasDialoguePrefixes) {
          songLine = innerQuoteMatch[1].trim();
        } else {
          const singSentence =
            rawLines.find((l) => /(গান|গাই|সুর|গুনগুন|\bsing(?:ing|s)?\b)/i.test(l)) || '';
          const beforeSingMatch = singSentence.match(
            /^(.*?)\s*(?:গান\s*গাই|গান(?:\s|$)|গাইতে\s*গাইতে|গাইতে|গাইছে|গুনগুন)/i
          );
          if (beforeSingMatch?.[1]) {
            const candidate = beforeSingMatch[1]
              .replace(/^(?:ফারহান|রাফু|গরু|ছাগল|ছেলেটি|একটা\s*ছেলে|একটি\s*ছেলে|সে)\s+/i, '')
              .replace(/^(?:আনন্দে|মনের\s*সুখে|মনের\s*আনন্দে|খুশিতে)\s+/i, '')
              .replace(/[“"',:;.\s]+$/g, '')
              .trim();
            if (
              candidate.length >= 3 &&
              !/^(?:ফারহান|রাফু|গরু|ছাগল|ছেলে|মাঠে|রাস্তায়|একটি|একটা|তারপর|হঠাৎ)$/i.test(candidate)
            ) {
              songLine = candidate;
            }
          }
        }
      }

      let explicitAnimalCall = '';
      for (const line of rawLines) {
        const callMatch = line.match(
          /(?:ডেকে\s*উঠ[বেলছ]*|ডাক[বেলছ]*|ডেকে\s*বল[বেলছ]*|বলে\s*উঠ[বেলছ]*)\s*[:“"']?\s*([^\n।!?]{2,32})/i
        );
        if (callMatch?.[1]) {
          const cleanedCall = callMatch[1]
            .replace(/^[“"'\-–\s]+|[”"'\s]+$/g, '')
            .replace(/\s*(?:করে|বলে)$/g, '')
            .trim();
          if (cleanedCall.length >= 2) {
            explicitAnimalCall = cleanedCall;
            break;
          }
        }
      }

      const hasSinging = /(গান|গাই|সুর|গুনগুন|\bsing(?:ing|s)?\b|\bsong\b)/.test(normLow) || Boolean(songLine);
      const hasWalkNear = /(পাশে|সামনে|আস[েল]|হাঁটতে|হেটে|হেঁটে|রাস্তা|\bwalk(?:ing|s)?\b|\bmeet(?:s|ing)?\b)/.test(normLow);
      const hasAnimalCall =
        /(হাম্বা|ডেক[েো]|ডাক[বেলছ]|মে-এ্যা|ম্যা|রাগান্বিত|রাগ|রেগে|ভয়|\bmoo(?:ing|s)?\b|\bbleat(?:ing|s)?\b|\bangry\b|\bscared\b)/.test(
          normLow
        ) || Boolean(explicitAnimalCall);
      const hasChase = /(তাড়া|দৌড়ানি|দোড়ানি|গুঁতো|গুতু|তেড়ে|আক্রমণ|ধাক্কা|পালা|ভাগ|\bchas(?:e|es|ing)\b|\battack(?:s|ing)?\b|\bflee(?:s|ing)?\b)/.test(
        normLow
      );

      const sentencesLow = normLow
        .split(/[\n।!?]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const chaseSentence =
        sentencesLow.find((s) =>
          /(তাড়া|দৌড়ানি|দোড়ানি|গুঁতো|গুতু|তেড়ে|আক্রমণ|ধাক্কা|পালা|ভাগ|\bchas(?:e|es|ing)\b|\battack(?:s|ing)?\b|\bflee(?:s|ing)?\b)/.test(
            s
          )
        ) || '';

      const animalPat = '(?:গরু|গাভী|ষাঁড়|ছাগল|খাসি|cow|goat)';
      const humanPat = '(?:ফারহান|farhan|ছেলে(?:টি|টা)?)';
      const farhanChasesAnimal =
        new RegExp(
          `${humanPat}\\s+(?:[^।!?\\n]{0,20}\\s)?${animalPat}(?:টি|টা|কে|টিকে|টাকে)?\\s+(?:[^।!?\\n]{0,15})?(?:তাড়া|দৌড়ানি|তাড়িয়ে|তেড়ে|ধরতে|chas)`
        ).test(chaseSentence) ||
        new RegExp(
          `${animalPat}(?:টিকে|টাকে|কে)\\s+(?:[^।!?\\n]{0,18}\\s)?${humanPat}\\s+(?:[^।!?\\n]{0,15})?(?:তাড়া|দৌড়ানি|তাড়িয়ে)`
        ).test(chaseSentence) ||
        new RegExp(
          `${animalPat}(?:টি|টা|কে|টিকে|টাকে)?\\s+(?:দৌড়ানি\\s*খ|ভয়ে\\s*পালা|ভয়ে\\s*দৌড়|দৌড়ে\\s*পালা)`
        ).test(chaseSentence);

      const cowChasesGoat =
        hasCow &&
        hasGoat &&
        !hasFarhan &&
        /(?:গরু|cow).{0,28}(?:ছাগল|goat).{0,22}(?:তাড়া|দৌড়ানি|গুঁতো|chas|attack)/.test(chaseSentence);

      const primaryAnimal: 'cow' | 'goat' | null = hasCow ? 'cow' : hasGoat ? 'goat' : null;
      const mainBgId = pickBgId(normLow, 'feild');
      const chaseBg2 = bgCatalog.some((b) => b.id === 'village')
        ? 'village'
        : bgCatalog.some((b) => b.id === 'village_road')
          ? 'village_road'
          : mainBgId;
      const localScenes: Array<Record<string, unknown>> = [];

      // Case A: Narrative Action / Singing / Encounter / Chase Story (supports 1, 2, or all 3 actors!)
      if (!hasDialoguePrefixes && (hasChase || hasAnimalCall || hasSinging)) {
        const chaserActor: CanonicalActorId = farhanChasesAnimal
          ? 'farhan'
          : cowChasesGoat
            ? 'cow'
            : primaryAnimal || 'farhan';
        const fleeingActor: CanonicalActorId = farhanChasesAnimal
          ? primaryAnimal || 'goat'
          : cowChasesGoat
            ? 'goat'
            : hasFarhan
              ? 'farhan'
              : hasGoat && hasCow
                ? 'goat'
                : 'cow';

        // Scene 0: Intro / Singing / Grazing
        const introSpeech =
          songLine ||
          (hasSinging && hasFarhan
            ? 'মনের আনন্দে চলি রে, সবুজ মাঠের পথে!'
            : hasFarhan
              ? 'আজকের দিনটা বেশ সুন্দর!'
              : hasCow
                ? 'হাম্বাআআ! তাজা ঘাস খাচ্ছি!'
                : 'মে-এ্যা-এ্যা! সবুজ মাঠ!');
        const introChars: Array<Record<string, unknown>> = [];

        const scene0MovingIntro = Boolean(hasSinging || hasWalkNear);
        if (hasFarhan) {
          introChars.push(
            buildCanonicalActor({
              actorId: 'farhan',
              spriteId: 'farhan_walk',
              action: hasSinging ? 'singing' : hasWalkNear ? 'walk_in' : 'talk',
              expression: 'happy',
              speech: introSpeech,
              voiceEffect: 'normal',
              side: 'left',
              keyframes: scene0MovingIntro
                ? [
                    { t: 0, x: 0.16, y: 0, facing: 1, scale: 1, expression: 'happy' },
                    { t: 1, x: hasCow || hasGoat ? 0.30 : 0.48, y: 0, facing: 1, scale: 1, expression: 'happy' },
                  ]
                : [
                    { t: 0, x: hasCow || hasGoat ? 0.24 : 0.48, y: 0, facing: 1, scale: 1, expression: 'happy' },
                    { t: 1, x: hasCow || hasGoat ? 0.24 : 0.48, y: 0, facing: 1, scale: 1, expression: 'happy' },
                  ],
            })
          );
        }
        if (hasCow && (!hasFarhan || !hasWalkNear || hasGoat)) {
          introChars.push(
            buildCanonicalActor({
              actorId: 'cow',
              spriteId: 'cow_eating',
              action: 'grazing',
              expression: 'deadpan',
              speech: !hasFarhan ? introSpeech : '',
              side: hasFarhan && hasGoat ? 'center' : hasFarhan ? 'right' : 'left',
              keyframes: hasFarhan
                ? [
                    { t: 0, x: hasGoat ? 0.56 : 0.70, y: 0, facing: -1, scale: 1, expression: 'deadpan' },
                    { t: 1, x: hasGoat ? 0.56 : 0.70, y: 0, facing: -1, scale: 1, expression: 'deadpan' },
                  ]
                : [
                    { t: 0, x: 0.34, y: 0, facing: 1, scale: 1, expression: 'deadpan' },
                    { t: 1, x: 0.34, y: 0, facing: 1, scale: 1, expression: 'deadpan' },
                  ],
            })
          );
        }
        if (hasGoat && (!hasFarhan || !hasWalkNear || hasCow)) {
          introChars.push(
            buildCanonicalActor({
              actorId: 'goat',
              spriteId: 'goat_eating',
              action: 'grazing',
              expression: 'happy',
              speech: !hasFarhan && !hasCow ? introSpeech : '',
              side: 'right',
              keyframes: [
                { t: 0, x: 0.80, y: 0, facing: -1, scale: 1, expression: 'happy' },
                { t: 1, x: 0.80, y: 0, facing: -1, scale: 1, expression: 'happy' },
              ],
            })
          );
        }

        const leadName = getCharacterDisplayName(activeActors[0]);
        localScenes.push({
          sceneIndex: localScenes.length,
          durationSec: 4.0,
          theme: mainBgId,
          backgroundAssetId: mainBgId,
          parallax: scene0MovingIntro ? 0.35 : 0,
          camera: 'wide',
          sfx: 'pop',
          captionTop: hasSinging
            ? `${leadName} গান গাইতে গাইতে হাঁটছে`
            : `${activeActors.map((a) => getCharacterDisplayName(a)).join(' ও ')} মাঠে রয়েছে`,
          effects: hasSinging
            ? [
                {
                  t: 0.12,
                  duration: 0.85,
                  type: 'tickle_sparks',
                  x: 0.3,
                  y: 0.42,
                  text: '♪ ♫',
                  targetCharIndex: 0,
                },
              ]
            : [],
          sfxCues: [{ t: 0.08, sfx: 'pop' }],
          characters: introChars,
        });

        // Scene 1: Approach / Encounter (if multiple actors and walking/singing cue)
        if (activeActors.length >= 2 && (hasWalkNear || hasSinging)) {
          const approachChars: Array<Record<string, unknown>> = [];
          if (hasFarhan) {
            approachChars.push(
              buildCanonicalActor({
                actorId: 'farhan',
                spriteId: 'farhan_walk',
                action: hasSinging ? 'singing' : 'walk_in',
                expression: 'happy',
                speech: '',
                side: 'left',
                keyframes: [
                  { t: 0, x: 0.2, y: 0, facing: 1, scale: 1, expression: 'happy' },
                  { t: 1, x: hasCow && hasGoat ? 0.26 : 0.36, y: 0, facing: 1, scale: 1, expression: 'happy' },
                ],
              })
            );
          }
          if (hasCow) {
            approachChars.push(
              buildCanonicalActor({
                actorId: 'cow',
                spriteId: 'cow_walk',
                action: 'walk',
                expression: 'deadpan',
                speech: '',
                side: hasFarhan && hasGoat ? 'center' : hasFarhan ? 'right' : 'left',
                keyframes: [
                  { t: 0, x: hasFarhan && hasGoat ? 0.56 : hasFarhan ? 0.72 : 0.34, y: 0, facing: hasFarhan ? -1 : 1, scale: 1 },
                  { t: 1, x: hasFarhan && hasGoat ? 0.54 : hasFarhan ? 0.68 : 0.38, y: 0, facing: hasFarhan ? -1 : 1, scale: 1 },
                ],
              })
            );
          }
          if (hasGoat) {
            approachChars.push(
              buildCanonicalActor({
                actorId: 'goat',
                spriteId: 'goat_walk',
                action: 'walk',
                expression: 'happy',
                speech: '',
                side: 'right',
                keyframes: [
                  { t: 0, x: 0.78, y: 0, facing: -1, scale: 1 },
                  { t: 1, x: 0.74, y: 0, facing: -1, scale: 1 },
                ],
              })
            );
          }
          localScenes.push({
            sceneIndex: localScenes.length,
            durationSec: 2.7,
            theme: mainBgId,
            backgroundAssetId: mainBgId,
            parallax: 0.25,
            camera: 'wide',
            sfx: 'none',
            captionTop: `${activeActors.map((a) => getCharacterDisplayName(a)).join(' ও ')} মুখোমুখি হলো`,
            effects: hasSinging
              ? [{ t: 0.15, duration: 0.65, type: 'tickle_sparks', x: 0.32, y: 0.45, text: '♪', targetCharIndex: 0 }]
              : [],
            sfxCues: [],
            characters: approachChars,
          });
        }

        // Scene 2: Reaction / Animal Call Closeup
        if (hasAnimalCall || hasChase) {
          const callerActor: CanonicalActorId = primaryAnimal || 'farhan';
          const callerCall =
            explicitAnimalCall ||
            (callerActor === 'cow' ? 'হাম্বাআআ!' : callerActor === 'goat' ? 'মে-এ্যা-এ্যা!' : 'এই দাঁড়া!');
          const reactionChars: Array<Record<string, unknown>> = [];

          if (hasFarhan) {
            reactionChars.push(
              buildCanonicalActor({
                actorId: 'farhan',
                spriteId: farhanChasesAnimal ? 'farhan_walk' : 'farhan_scared_surprised',
                action: farhanChasesAnimal ? 'talk' : 'scared',
                expression: farhanChasesAnimal ? 'angry' : 'shocked',
                speech: !primaryAnimal ? callerCall : '',
                side: 'left',
                keyframes: farhanChasesAnimal
                  ? [
                      { t: 0, x: 0.24, y: 0, facing: 1, scale: 1, expression: 'confused' },
                      { t: 1, x: 0.28, y: 0, facing: 1, scale: 1, expression: 'angry' },
                    ]
                  : [
                      { t: 0, x: 0.24, y: 0, facing: 1, scale: 1, expression: 'shocked' },
                      { t: 0.5, x: 0.22, y: 0, facing: 1, scale: 1, expression: 'shocked' },
                      { t: 1, x: 0.22, y: 0, facing: -1, scale: 1, expression: 'shocked' },
                    ],
              })
            );
          }
          if (hasCow) {
            reactionChars.push(
              buildCanonicalActor({
                actorId: 'cow',
                spriteId: farhanChasesAnimal ? 'cow_talking_mooing' : hasChase ? 'cow_angry' : 'cow_talking_mooing',
                action: farhanChasesAnimal ? 'mooing' : hasChase ? 'angry' : 'mooing',
                expression: farhanChasesAnimal ? 'happy' : 'angry',
                speech: callerActor === 'cow' ? callerCall : '',
                voiceEffect: 'dramatic_boss',
                side: hasFarhan && hasGoat ? 'center' : hasFarhan ? 'right' : 'left',
                keyframes: [
                  { t: 0, x: hasFarhan && hasGoat ? 0.54 : hasFarhan ? 0.68 : 0.34, y: 0, facing: hasFarhan ? -1 : 1, scale: 1.03 },
                  { t: 1, x: hasFarhan && hasGoat ? 0.52 : hasFarhan ? 0.66 : 0.36, y: 0, facing: hasFarhan ? -1 : 1, scale: 1.05 },
                ],
              })
            );
          }
          if (hasGoat) {
            const goatSpeaksHere = callerActor === 'goat' || (hasCow && hasGoat && /মে-এ্যা|goat|ছাগল/.test(normLow));
            reactionChars.push(
              buildCanonicalActor({
                actorId: 'goat',
                spriteId: cowChasesGoat || farhanChasesAnimal ? 'goat_scared' : goatSpeaksHere ? 'goat_talking' : 'goat_angry',
                action: cowChasesGoat || farhanChasesAnimal ? 'scared' : goatSpeaksHere ? 'bleat' : 'angry',
                expression: cowChasesGoat || farhanChasesAnimal ? 'shocked' : 'angry',
                speech: callerActor === 'goat' ? callerCall : goatSpeaksHere && !cowChasesGoat ? 'মে-এ্যা-এ্যা!' : '',
                voiceEffect: 'cartoon_high',
                side: 'right',
                keyframes: [
                  { t: 0, x: 0.80, y: 0, facing: -1, scale: 0.96 },
                  { t: 0.5, x: 0.80, y: 0, facing: -1, scale: 0.98 },
                  { t: 1, x: 0.80, y: 0, facing: -1, scale: 0.96 },
                ],
              })
            );
          }

          localScenes.push({
            sceneIndex: localScenes.length,
            durationSec: 3.1,
            theme: mainBgId,
            backgroundAssetId: mainBgId,
            parallax: 0,
            camera: 'wide',
            sfx: farhanChasesAnimal ? 'pop' : 'dramatic_boom',
            captionTop: `${getCharacterDisplayName(callerActor)} ডেকে উঠল: ${callerCall}`,
            effects: [
              { t: 0.2, duration: 0.45, type: 'screen_shake', x: 0.5, y: 0.5 },
              { t: 0.3, duration: 0.6, type: 'sweat_burst', x: 0.24, y: 0.48, targetCharIndex: 0 },
            ],
            sfxCues: [{ t: 0.1, sfx: farhanChasesAnimal ? 'pop' : 'dramatic_boom' }],
            characters: reactionChars,
          });
        }

        // Scene 3 & 4: Classic 2-Pass Cartoon Chase (grounded y=0 & clear horizontal separation!)
        if (hasChase && activeActors.length >= 2) {
          const chaserName = getCharacterDisplayName(chaserActor);
          const fleeingName = getCharacterDisplayName(fleeingActor);
          const thirdActor = activeActors.find((a) => a !== chaserActor && a !== fleeingActor);

          const chaserSprite =
            chaserActor === 'cow'
              ? 'cow_run'
              : chaserActor === 'farhan'
                ? 'farhan_run'
                : 'goat_run';
          const fleeingSprite =
            fleeingActor === 'farhan'
              ? 'farhan_run'
              : fleeingActor === 'cow'
                ? 'cow_run'
                : 'goat_run';

          const panicLine =
            fleeingActor === 'goat'
              ? 'মে-এ্যা-এ্যা! বাঁচাও!'
              : fleeingActor === 'cow'
                ? 'হাম্বাআ! পালাও!'
                : 'ওরে বাবা রে, বাঁচাও!';
          const chaserLine =
            chaserActor === 'farhan' ? 'এই দাঁড়া! আজকে ধরছি!' : '';

          // Pass 1: Right -> Left (or Left -> Right if Farhan chases) with >= 0.40 separation
          const pass1Rightward = farhanChasesAnimal;
          const pass1Chars: Array<Record<string, unknown>> = [
            buildCanonicalActor({
              actorId: fleeingActor,
              spriteId: fleeingSprite,
              action: 'flee',
              expression: 'shocked',
              speech: pass1Rightward ? '' : panicLine,
              voiceEffect: fleeingActor === 'goat' ? 'cartoon_high' : 'panicked',
              side: pass1Rightward ? 'right' : 'left',
              keyframes: pass1Rightward
                ? [
                    { t: 0, x: 0.72, y: 0, facing: 1, scale: 1, expression: 'shocked' },
                    { t: 0.5, x: 1.00, y: 0, facing: 1, scale: 1, expression: 'shocked' },
                    { t: 1, x: 1.28, y: 0, facing: 1, scale: 1, expression: 'shocked' },
                  ]
                : [
                    { t: 0, x: 0.24, y: 0, facing: -1, scale: 1, expression: 'shocked' },
                    { t: 0.5, x: -0.01, y: 0, facing: -1, scale: 1, expression: 'shocked' },
                    { t: 1, x: -0.26, y: 0, facing: -1, scale: 1, expression: 'shocked' },
                  ],
            }),
            buildCanonicalActor({
              actorId: chaserActor,
              spriteId: chaserSprite,
              action: 'chasing',
              expression: 'angry',
              speech: chaserLine,
              voiceEffect: chaserActor === 'cow' ? 'dramatic_boss' : 'normal',
              side: pass1Rightward ? 'left' : 'right',
              keyframes: pass1Rightward
                ? [
                    { t: 0, x: 0.28, y: 0, facing: 1, scale: 1.02, expression: 'angry' },
                    { t: 0.5, x: 0.58, y: 0, facing: 1, scale: 1.02, expression: 'angry' },
                    { t: 1, x: 0.88, y: 0, facing: 1, scale: 1.02, expression: 'angry' },
                  ]
                : [
                    { t: 0, x: 0.66, y: 0, facing: -1, scale: 1.03, expression: 'angry' },
                    { t: 0.5, x: 0.37, y: 0, facing: -1, scale: 1.04, expression: 'angry' },
                    { t: 1, x: 0.08, y: 0, facing: -1, scale: 1.04, expression: 'angry' },
                  ],
            }),
          ];

          if (thirdActor) {
            pass1Chars.push(
              buildCanonicalActor({
                actorId: thirdActor,
                spriteId:
                  thirdActor === 'farhan'
                    ? 'farhan_run'
                    : thirdActor === 'cow'
                      ? 'cow_run'
                      : 'goat_run',
                action: 'run',
                expression: 'angry',
                speech: '',
                side: 'right',
                keyframes: pass1Rightward
                  ? [
                      { t: 0, x: -0.04, y: 0, facing: 1, scale: 0.94, expression: 'shocked' },
                      { t: 0.5, x: 0.24, y: 0, facing: 1, scale: 0.94, expression: 'shocked' },
                      { t: 1, x: 0.54, y: 0, facing: 1, scale: 0.94, expression: 'shocked' },
                    ]
                  : [
                      { t: 0, x: 0.98, y: 0, facing: -1, scale: 0.94, expression: 'angry' },
                      { t: 0.5, x: 0.68, y: 0, facing: -1, scale: 0.94, expression: 'angry' },
                      { t: 1, x: 0.38, y: 0, facing: -1, scale: 0.94, expression: 'angry' },
                    ],
              })
            );
          }

          localScenes.push({
            sceneIndex: localScenes.length,
            durationSec: 3.4,
            theme: mainBgId,
            backgroundAssetId: mainBgId,
            parallax: pass1Rightward ? 0.75 : -0.75,
            camera: 'shake',
            sfx: 'scream_sting',
            captionTop: `${chaserName} রেগে ${fleeingName}কে দৌড়ানি দিল!`,
            effects: [
              { t: 0.12, duration: 0.45, type: 'impact_star', x: 0.48, y: 0.52, targetCharIndex: 0 },
              { t: 0.1, duration: 0.85, type: 'speed_lines', x: 0.5, y: 0.5 },
              { t: 0.25, duration: 0.65, type: 'dust_puff', x: 0.35, y: 0.72, targetCharIndex: 0 },
            ],
            sfxCues: [{ t: 0.1, sfx: 'scream_sting' }],
            characters: pass1Chars,
          });

          // Pass 2: Enter from Left -> Sprint Across Road to Right Exit with clear spacing!
          const pass2Chars: Array<Record<string, unknown>> = [
            buildCanonicalActor({
              actorId: fleeingActor,
              spriteId: fleeingSprite,
              action: 'flee',
              expression: 'crying',
              speech: fleeingActor === 'farhan' ? 'আর এমন করব না ভাই, বাঁচাও!' : panicLine,
              voiceEffect: fleeingActor === 'goat' ? 'cartoon_high' : 'panicked',
              side: 'right',
              keyframes: [
                { t: 0, x: -0.04, y: 0, facing: 1, scale: 1, expression: 'crying' },
                { t: 0.5, x: 0.60, y: 0, facing: 1, scale: 1, expression: 'crying' },
                { t: 1, x: 1.24, y: 0, facing: 1, scale: 1, expression: 'crying' },
              ],
            }),
            buildCanonicalActor({
              actorId: chaserActor,
              spriteId: chaserSprite,
              action: 'chasing',
              expression: 'angry',
              speech: chaserActor === 'farhan' ? 'পালাবি কই, দাঁড়া আজকে!' : '',
              voiceEffect: chaserActor === 'cow' ? 'dramatic_boss' : 'normal',
              side: 'left',
              keyframes: [
                { t: 0, x: -0.46, y: 0, facing: 1, scale: 1.03, expression: 'angry' },
                { t: 0.5, x: 0.18, y: 0, facing: 1, scale: 1.04, expression: 'angry' },
                { t: 1, x: 0.82, y: 0, facing: 1, scale: 1.04, expression: 'angry' },
              ],
            }),
          ];

          if (thirdActor) {
            pass2Chars.push(
              buildCanonicalActor({
                actorId: thirdActor,
                spriteId:
                  thirdActor === 'farhan'
                    ? 'farhan_run'
                    : thirdActor === 'cow'
                      ? 'cow_run'
                      : 'goat_run',
                action: 'run',
                expression: 'shocked',
                speech: thirdActor === 'goat' ? 'মে-এ্যা!' : '',
                side: 'left',
                keyframes: [
                  { t: 0, x: -0.78, y: 0, facing: 1, scale: 0.94, expression: 'shocked' },
                  { t: 0.5, x: -0.14, y: 0, facing: 1, scale: 0.94, expression: 'shocked' },
                  { t: 1, x: 0.50, y: 0, facing: 1, scale: 0.94, expression: 'shocked' },
                ],
              })
            );
          }

          localScenes.push({
            sceneIndex: localScenes.length,
            durationSec: 3.6,
            theme: chaseBg2,
            backgroundAssetId: chaseBg2,
            parallax: 0.78,
            camera: 'wide',
            sfx: 'punchline',
            captionTop: `${fleeingName} ভয়ে পালাচ্ছে, পিছে দৌড়াচ্ছে ${chaserName}!`,
            effects: [
              { t: 0.05, duration: 0.9, type: 'speed_lines', x: 0.5, y: 0.5 },
              { t: 0.25, duration: 0.65, type: 'dust_puff', x: 0.3, y: 0.72, targetCharIndex: 0 },
              { t: 0.45, duration: 0.65, type: 'dust_puff', x: 0.45, y: 0.72, targetCharIndex: 1 },
            ],
            sfxCues: [
              { t: 0.1, sfx: 'dramatic_boom' },
              { t: 0.78, sfx: 'punchline' },
            ],
            characters: pass2Chars,
          });
        }
      } else {
        // Case B: Bulletproof Multi-Line / Dialogue / General 3-Actor Director
        // Never drops actors or gets stuck on any script format!
        let beats = (rawLines.length > 0 ? rawLines : [cleanedDisplayScript]).slice(0, 8);
        if (beats.length === 1 && !hasDialoguePrefixes && beats[0].includes(',')) {
          const commaParts = beats[0]
            .split(/,+/)
            .map((p) => p.trim())
            .filter((p) => p.length >= 4);
          if (commaParts.length >= 2) {
            beats = commaParts.slice(0, 6);
          }
        }

        for (let bIdx = 0; bIdx < beats.length; bIdx++) {
          const line = beats[bIdx];
          const lineNorm = normalizeScript(line);
          const lineLow = lineNorm.toLowerCase();
          const sceneBg = pickBgId(lineLow, mainBgId);
          const parsedLine = parseDialogueSpeaker(line);
          const lineMentioned = detectMentionedActors(lineNorm);

          const spokenText = parsedLine.spokenText || lineNorm;
          const lineHasChase = /(দৌড়|পালা|তাড়া|ভাগ|আক্রমণ|গুঁতো|chas|\brun(?:ning)?\b|\bflee(?:ing)?\b|\battack(?:ing)?\b)/.test(lineLow);
          const lineHasScared = /(ভয়|চমক|অবাক|বাঁচাও|আতঙ্ক|\bscared\b|\bsurprised\b|\bshocked\b|\bafraid\b|\bhelp\b)/.test(lineLow);
          const lineHasSing = /(গান|গাই|সুর|\bsing(?:ing|s)?\b)/.test(lineLow);
          const lineHasAngry = /(রাগ|রেগে|গর্জন|\bangry\b|\bmad\b)/.test(lineLow);
          const lineHasSit = /(বসে|বসা|শুয়ে|বিশ্রাম|ঘুম|\bsit(?:ting)?\b|\blie(?:s|ing)?\b|\brest(?:ing)?\b)/.test(lineLow);
          const lineHasJump = /(লাফ|পড়ে|\bjump(?:ing)?\b|\bfall(?:ing)?\b|\btrip(?:ping)?\b)/.test(lineLow);
          const lineHasWalk = /(হাঁট|হেঁটে|হেটে|আস[েল]|\bwalk(?:ing)?\b)/.test(lineLow);
          const lineHasEat = /(ঘাস|খা[ইচছ]|\beat(?:ing)?\b|\bgraz(?:e|ing)?\b)/.test(lineLow);

          // Determine speaker cleanly: explicit "speaker:" prefix -> mentioned actor in line -> cycle activeActors
          const speakerActor: CanonicalActorId =
            parsedLine.speakerId ||
            lineMentioned[0] ||
            activeActors[bIdx % activeActors.length] ||
            'farhan';

          // Keep all script-cast actors on stage (or at least the speaker + mentioned actors)
          const stageActorSet = new Set<CanonicalActorId>(activeActors);
          stageActorSet.add(speakerActor);
          for (const m of lineMentioned) stageActorSet.add(m);
          const stageActors = Array.from(stageActorSet).slice(0, 3);

          const stagePositions =
            stageActors.length === 1
              ? [0.48]
              : stageActors.length === 2
                ? [0.3, 0.7]
                : [0.2, 0.5, 0.78];

          const charsInBeat: Array<Record<string, unknown>> = stageActors.map((actorId, aIdx) => {
            const isSpeaker = actorId === speakerActor;
            const baseX = stagePositions[aIdx] ?? 0.5;
            const side: 'left' | 'right' | 'center' =
              stageActors.length === 1
                ? 'center'
                : aIdx === 0
                  ? 'left'
                  : aIdx === stageActors.length - 1
                    ? 'right'
                    : 'center';
            const facingTowardCenter = baseX <= 0.5 ? 1 : -1;

            const actorCustomSprite = customMatchedSprites.find((sp) => {
              const resolved = tryResolveActorId(`${sp.id} ${sp.name} ${sp.keywords.join(' ')}`);
              return resolved === actorId;
            });

            let spriteId =
              actorCustomSprite?.id ||
              (actorId === 'cow'
                ? 'cow_eating'
                : actorId === 'goat'
                  ? 'goat_walk'
                  : 'farhan_walk');
            let action = actorId === 'cow' ? 'grazing' : 'idle';
            let expression = 'happy';
            let voiceEffect =
              actorId === 'cow'
                ? 'dramatic_boss'
                : actorId === 'goat'
                  ? 'cartoon_high'
                  : 'normal';

            if (isSpeaker) {
              if (actorId === 'cow') {
                if (lineHasSit) {
                  spriteId = 'cow_sit_lie_down';
                  action = 'sit';
                } else if (lineHasChase) {
                  spriteId = 'cow_run';
                  action = 'charge_butt';
                  expression = 'angry';
                } else if (lineHasAngry) {
                  spriteId = 'cow_angry';
                  action = 'angry';
                  expression = 'angry';
                } else if (lineHasWalk && !parsedLine.hasSpeakerPrefix) {
                  spriteId = 'cow_walk';
                  action = 'walk';
                } else if (lineHasEat && !parsedLine.hasSpeakerPrefix) {
                  spriteId = 'cow_eating';
                  action = 'grazing';
                } else if (parsedLine.hasSpeakerPrefix || Boolean(spokenText)) {
                  spriteId = 'cow_talking_mooing';
                  action = 'mooing';
                } else {
                  spriteId = 'cow_eating';
                  action = 'grazing';
                }
              } else if (actorId === 'goat') {
                if (lineHasSit) {
                  spriteId = 'goat_sit_lie_down';
                  action = 'sit';
                } else if (lineHasChase) {
                  spriteId = 'goat_run';
                  action = 'chasing';
                  expression = 'angry';
                } else if (lineHasScared) {
                  spriteId = 'goat_scared';
                  action = 'scared';
                  expression = 'shocked';
                } else if (lineHasAngry) {
                  spriteId = 'goat_angry';
                  action = 'angry';
                  expression = 'angry';
                } else if (lineHasEat && !parsedLine.hasSpeakerPrefix) {
                  spriteId = 'goat_eating';
                  action = 'grazing';
                } else if (lineHasWalk && !parsedLine.hasSpeakerPrefix) {
                  spriteId = 'goat_walk';
                  action = 'walk';
                } else if (parsedLine.hasSpeakerPrefix || Boolean(spokenText)) {
                  spriteId = 'goat_talking';
                  action = 'bleat';
                } else {
                  spriteId = 'goat_walk';
                  action = 'idle';
                }
              } else {
                spriteId = lineHasJump
                  ? 'farhan_jump'
                  : lineHasChase
                    ? 'farhan_run'
                    : lineHasScared
                      ? 'farhan_scared_surprised'
                      : 'farhan_walk';
                action = lineHasJump
                  ? 'jump'
                  : lineHasSing
                    ? 'singing'
                    : lineHasChase
                      ? 'flee'
                      : lineHasScared
                        ? 'scared'
                        : 'talk';
                expression = lineHasScared || lineHasChase ? 'shocked' : 'happy';
                if (lineHasChase || lineHasScared) voiceEffect = 'panicked';
              }
            } else if (lineHasChase && actorId === 'farhan') {
              spriteId = 'farhan_scared_surprised';
              action = 'scared';
              expression = 'shocked';
            } else if (lineHasChase && actorId === 'goat') {
              spriteId = 'goat_scared';
              action = 'scared';
              expression = 'shocked';
            }

            const keyframes =
              lineHasChase && isSpeaker
                ? [
                    { t: 0, x: baseX, y: 0, facing: facingTowardCenter, scale: 1.02, expression },
                    {
                      t: 1,
                      x: Math.max(0.06, Math.min(0.92, baseX + facingTowardCenter * 0.24)),
                      y: 0,
                      facing: facingTowardCenter,
                      scale: 1.04,
                      expression,
                    },
                  ]
                : lineHasWalk && !parsedLine.hasSpeakerPrefix
                  ? [
                      {
                        t: 0,
                        x: Math.max(0.12, Math.min(0.88, baseX - facingTowardCenter * 0.08)),
                        y: 0,
                        facing: facingTowardCenter,
                        scale: 1,
                        expression,
                      },
                      { t: 1, x: baseX, y: 0, facing: facingTowardCenter, scale: 1, expression },
                    ]
                  : [
                      { t: 0, x: baseX, y: 0, facing: facingTowardCenter, scale: 1, expression },
                      { t: 1, x: baseX, y: 0, facing: facingTowardCenter, scale: 1, expression },
                    ];

            return buildCanonicalActor({
              actorId,
              spriteId,
              action,
              expression,
              speech: isSpeaker ? spokenText : '',
              voiceEffect,
              side,
              keyframes,
            });
          });

          // If there is an uploaded non-3 custom sprite with no actor link, still support it gracefully
          if (customMatchedSprites.length > 0 && stageActors.length < 3) {
            const unlinkedCustom = customMatchedSprites.find(
              (sp) => tryResolveActorId(`${sp.id} ${sp.name}`) === null
            );
            if (unlinkedCustom) {
              charsInBeat.push({
                id: unlinkedCustom.id,
                name: unlinkedCustom.name,
                kind: 'sprite_actor',
                spriteAssetId: unlinkedCustom.id,
                side: 'right',
                expression: 'happy',
                action: 'idle',
                prop: 'none',
                voiceEffect: 'normal',
                speech: '',
                keyframes: [
                  { t: 0, x: 0.80, y: 0, facing: -1, scale: 1 },
                  { t: 1, x: 0.80, y: 0, facing: -1, scale: 1 },
                ],
              });
            }
          }

          const speakerLabel = getCharacterDisplayName(speakerActor);
          localScenes.push({
            sceneIndex: bIdx,
            durationSec: Math.max(3.0, Math.min(5.5, 2.4 + spokenText.length * 0.06)),
            theme: sceneBg,
            backgroundAssetId: sceneBg,
            parallax: lineHasChase ? -0.7 : lineHasSing || (lineHasWalk && !parsedLine.hasSpeakerPrefix) ? 0.35 : 0,
            camera: lineHasChase ? 'shake' : 'wide',
            sfx: lineHasChase ? 'scream_sting' : 'pop',
            captionTop: parsedLine.hasSpeakerPrefix
              ? `${speakerLabel}: ${spokenText}`.slice(0, 64)
              : normalizeScriptActors(line).slice(0, 64),
            effects: lineHasSing
              ? [
                  {
                    t: 0.15,
                    duration: 0.8,
                    type: 'tickle_sparks',
                    x: 0.35,
                    y: 0.45,
                    text: '♪ ♫',
                    targetCharIndex: 0,
                  },
                ]
              : lineHasChase
                ? [
                    { t: 0.1, duration: 0.85, type: 'speed_lines', x: 0.5, y: 0.5 },
                    { t: 0.25, duration: 0.65, type: 'dust_puff', x: 0.35, y: 0.72, targetCharIndex: 0 },
                  ]
                : [],
            sfxCues: [{ t: 0.1, sfx: lineHasChase ? 'scream_sting' : 'pop' }],
            characters: charsInBeat,
          });
        }
      }

      // Safety net: Guarantee at least 1 valid scene always exists
      if (localScenes.length === 0) {
        const fallbackActors: CanonicalActorId[] = activeActors.length > 0 ? activeActors : ['farhan'];
        localScenes.push({
          sceneIndex: 0,
          durationSec: 4.0,
          theme: mainBgId,
          backgroundAssetId: mainBgId,
          parallax: 0,
          camera: 'wide',
          sfx: 'pop',
          captionTop: cleanedDisplayScript.slice(0, 64) || 'ফারহান, গরু ও ছাগল',
          effects: [],
          sfxCues: [{ t: 0.1, sfx: 'pop' }],
          characters: fallbackActors.map((actorId, idx) =>
            buildCanonicalActor({
              actorId,
              action: actorId === 'cow' ? 'grazing' : 'talk',
              expression: 'happy',
              speech: idx === 0 ? cleanedDisplayScript.slice(0, 90) : '',
              side: idx === 0 ? 'left' : idx === 1 ? 'right' : 'center',
              keyframes: [
                { t: 0, x: idx === 0 ? 0.26 : idx === 1 ? 0.72 : 0.5, y: 0, facing: idx === 1 ? -1 : 1, scale: 1 },
                { t: 1, x: idx === 0 ? 0.26 : idx === 1 ? 0.72 : 0.5, y: 0, facing: idx === 1 ? -1 : 1, scale: 1 },
              ],
            })
          ),
        });
      }

      const audioAttached = attachAudioAssetsToScenesAndMeta(
        localScenes,
        normFull,
        hasSinging ? 'folk' : 'comedy'
      );
      const totalDurationSec = Number(
        localScenes.reduce((acc, s) => acc + Number(s.durationSec || 3.5), 0).toFixed(1)
      );
      const firstLineClean = normalizeScriptActors(rawLines[0] || '').trim();
      const actorTitleNames = activeActors.map((a) => getCharacterDisplayName(a)).join(', ');
      const localTitle =
        firstLineClean.length > 0 && firstLineClean.length <= 36
          ? firstLineClean
          : `${actorTitleNames} — কার্টুন গল্প`;

      return {
        id: `vid_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        title: localTitle,
        hookBanner: localTitle,
        category: 'স্ক্রিপ্ট কার্টুন',
        renderStyle: requestedStyle !== 'auto' ? requestedStyle : 'cartoon_2d',
        aspectRatio: safeAspect,
        musicStyle: audioAttached.musicStyle,
        ...(audioAttached.customBgmUrl ? { customBgmUrl: audioAttached.customBgmUrl } : {}),
        ...(audioAttached.customBgmAssetId
          ? { customBgmAssetId: audioAttached.customBgmAssetId }
          : {}),
        ...(audioAttached.customBgmName ? { customBgmName: audioAttached.customBgmName } : {}),
        ...(audioAttached.attachedSongId ? { attachedSongId: audioAttached.attachedSongId } : {}),
        ...(audioAttached.attachedSongName
          ? { attachedSongName: audioAttached.attachedSongName }
          : {}),
        storyArc: localScenes.length <= 3 ? 'quick_short' : 'viral_story',
        subtitleStyle: 'reels_bold',
        totalDurationSec,
        scenes: localScenes,
        fbCaption: `${localTitle} 😂 #FarhanCowGoat #BanglaCartoon`,
        createdAt: new Date().toISOString(),
        seed: Math.floor(Math.random() * 900000) + 100000,
      };
    };

    if (isLocalScriptMode) {
      return res.json(buildLocalVideoFromScript(rawUserScript, rawHint));
    }

    const availableBackgrounds = hybridCatalog
      .filter((a) => a.category === 'background')
      .map((a) => `${a.id} ("${a.name}" · keywords: ${a.keywords.slice(0, 6).join(', ')})`)
      .join(' | ');
    const availableSpriteActors = hybridCatalog
      .filter((a) => a.category === 'sprite_actor')
      .map((a) => `${a.id} ("${a.name}" · keywords: ${a.keywords.slice(0, 6).join(', ')})`)
      .join(' | ');

    const styleGuidance =
      requestedStyle === 'stick_meme'
        ? `Visual style is locked to "stick_meme" (Black-and-white expressive stick-figure comedy meme on white paper). Still use uploaded sprite_actor assets cleanly whenever the script mentions them.`
        : requestedStyle === 'cartoon_2d'
          ? `Visual style is locked to "cartoon_2d" (Colorful 2D cartoon animation powered by the user's Hybrid Sprite Sheets & SVG Backgrounds!).`
          : `Visual style is "auto": Choose "cartoon_2d" whenever the story uses ANY sprite-sheet character from the catalog, outdoor/colorful settings, or narrative storytelling; choose "stick_meme" only for classic black-and-white human stick-figure indoor/office/room memes.`;

    const dialogueInstruction =
      dialogueMode === 'silent'
        ? 'Silent slapstick mode: set every character speech to "" and convey humor visually + SFX.'
        : 'Spoken Bengali AI Dubbing mode: keep lines punchy, natural, and conversational in Bangladeshi Bengali (or preserve Banglish if written in Banglish). Remove stage-direction parentheses or emojis from spoken "speech" text so TTS reads cleanly. Set "voiceEffect" based on the emotion of each line: "panicked" for shouting, screaming, panic, crying, or panicked dialogue (NEVER use "panicked" for happy singing!); "dramatic_boss" for deep heroic/boss/villain/animal roar lines; "cartoon_high" for silly squeaky punchlines; or "normal" for calm speech or singing.';

    const avoidList =
      Array.isArray(recentTitles) && recentTitles.length > 0
        ? `Avoid repeating these recent stories: ${recentTitles.slice(0, 8).join(' | ')}.`
        : '';

    const coreTaskPrompt = isCustomScriptMode
      ? `THE USER WROTE THIS SCRIPT/STORY FREELY:
"""
${normalizeScriptActors(rawUserScript)}
"""

STRICT 3-CHARACTER CAST RULE & BILINGUAL DICTIONARY:
- This app has ONLY THREE characters:
  1. id="cow" -> "গরু" (aliases: cow, গরু, গুরু, গাভী)
  2. id="goat" -> "ছাগল" (aliases: goat, ছাগল, খাসি)
  3. id="farhan" -> "ফারহান" (aliases: farhan, ফারহান, ছেলে)
- NEVER invent extra characters (no tiger, dog, cat, crow, chacha, boss, etc.). Cast ONLY the mentioned characters from these 3!

YOUR JOB AS AN INDEPENDENT CREATIVE AI ANIMATION DIRECTOR:
1. Build everything 100% faithfully from the user's script and actor interactions!
2. Read EVERY setting/environment detail in the script ("পরিষ্কার আকাশ", "গ্রাম", "বাজার", "মাঠ", "নদী", "চা-দোকান"):
   - Pick the best matching "backgroundAssetId" from the Background catalog below (or provide "backgroundDescription" for a fresh SVG background).
3. ALWAYS set kind="sprite_actor", renderStyle="cartoon_2d", id in ["farhan", "cow", "goat"], and pick the exact matching spriteAssetId per scene action from the 17 PNG sprite sheets:
   - গরু (cow): "cow_eating" (grazing/calm/idle), "cow_walk" (walking), "cow_talking_mooing" (mooing/talking/হাম্বা), "cow_angry" (angry/mad), "cow_run" (running/chasing/charging/তাড়া), "cow_sit_lie_down" (sitting/lying/resting)
   - ছাগল (goat): "goat_eating" (grazing/eating), "goat_walk" (walking/idle), "goat_talking" (talking/bleating/মে-এ্যা), "goat_angry" (angry/mad), "goat_run" (running/chasing/fleeing), "goat_scared" (scared/shocked), "goat_sit_lie_down" (sitting/lying/resting)
   - ফারহান (farhan): "farhan_walk" (walking/singing/talking/idle), "farhan_run" (running/fleeing/chasing), "farhan_jump" (jumping/falling/tripping), "farhan_scared_surprised" (scared/surprised/shocked/crying)
4. MULTI-PASS CARTOON CHASE & PARALLAX: Break the script naturally into 2 to 8 expressive scenes (each 2.5–8.5s) with dynamic parallax (-1..1). Prefer "feild" for fields/meadows and "village" for village scenes.
5. VOICE DISCIPLINE: Use "dramatic_boss" for গরু (cow), "cartoon_high" for ছাগল (goat), and "normal" or "panicked" for ফারহান (farhan).`
      : `CREATE AN ORIGINAL, 100% COPYRIGHT-FREE BENGALI SHORT VIDEO USING ONLY OUR 3 CHARACTERS (ফারহান / গরু / ছাগল):
${
  rawHint
    ? `User idea / prompt: "${normalizeScriptActors(rawHint)}". Build a vivid, entertaining animated video faithfully around this idea using ONLY the matching characters from [farhan, cow, goat].`
    : `Invent a fresh, relatable, hilarious Bangladeshi short animated story starring ফারহান (farhan), গরু (cow), and/or ছাগল (goat) using our sprite-sheet assets and colorful backgrounds.`
}
${avoidList}
1. Choose 2 to 6 scenes freely based on story flow and comedic timing.
2. Cast characters ONLY with id in ["farhan", "cow", "goat"] and kind="sprite_actor", pairing every scene with the best Background ("backgroundAssetId").`;

    const hybridAssetSpec = `
AVAILABLE ASSET CATALOG (USER-UPLOADED + BUILT-IN):
- Backgrounds ("backgroundAssetId"): ${availableBackgrounds || 'none yet (provide backgroundDescription)'}
- Sprite-Sheet Characters ("spriteAssetId" when kind="sprite_actor"): ${availableSpriteActors || 'none'}

ANIMATION & KEYFRAME DIRECTION RULES:
- Canvas coordinates: x = 0.0 (left edge) to 1.0 (right edge), center = 0.5. Keep resting/talking characters stationary inside x = 0.22 to 0.78 (same x at t=0 and t=1, parallax: 0) so dialogue feels calm and grounded; for running/chasing entrances/exits animate x from/to -0.25 or 1.25 and keep at least 0.38 horizontal spacing between Farhan and Cow/Goat.
- Movement continuity: A moving character MUST face the direction it moves (facing: 1 right, -1 left).
- Vertical y: ALWAYS keep y = 0.0 on the ground for standing, talking, grazing, angry, running, fleeing, or cow-butting scenes! Only use y = +0.12 to +0.25 when explicitly jumping (farhan_jump).
- For sprite_actor: ALWAYS leave "spriteFrame" UNSET during walking/running/moving keyframes so all sprite sheet frames animate smoothly!
- Scene "effects": ALWAYS set "targetCharIndex" (0-based index in scene.characters) for character-targeted effects.`;

    try {
      const ai = getGeminiClient();
      const prompt = `${coreTaskPrompt}

${hybridAssetSpec}

${styleGuidance}
${dialogueInstruction}

COPYRIGHT RULE:
Everything must be 100% original and copyright-free. Write original natural Bengali dialogue.

Output JSON with:
- title: short catchy Bengali title
- hookBanner: short viral 3-6 word Bengali hook
- category: short Bengali topic label
- renderStyle: "cartoon_2d"
- musicStyle: "folk" | "comedy" | "quirky" | "dramatic" | "cinematic_parody" | "none"
- fbCaption: engaging Facebook Reels caption with 2-3 hashtags
- scenes: array of 2 to 8 scenes.`;

      const response = await generateJsonWithRetryAndFallback({
        ai,
        contents: prompt,
        systemInstruction:
          'You are an independent 2D cartoon director strictly using the 3 canonical characters: farhan (ফারহান), cow (গরু), and goat (ছাগল) with kind="sprite_actor" and matching spriteAssetId. Return strictly valid JSON matching the schema.',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            hookBanner: { type: Type.STRING },
            category: { type: Type.STRING },
            renderStyle: { type: Type.STRING, enum: ['cartoon_2d', 'stick_meme'] },
            musicStyle: {
              type: Type.STRING,
              enum: ['folk', 'comedy', 'quirky', 'dramatic', 'cinematic_parody', 'none'],
            },
            fbCaption: { type: Type.STRING },
            scenes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  sceneIndex: { type: Type.INTEGER },
                  durationSec: { type: Type.NUMBER },
                  theme: { type: Type.STRING },
                  backgroundAssetId: { type: Type.STRING },
                  backgroundDescription: { type: Type.STRING },
                  parallax: { type: Type.NUMBER },
                  camera: {
                    type: Type.STRING,
                    enum: ['wide', 'zoom_left', 'zoom_right', 'zoom_center', 'shake'],
                  },
                  sfx: {
                    type: Type.STRING,
                    enum: [
                      'none',
                      'knock_door',
                      'dramatic_boom',
                      'scream_sting',
                      'door_creak',
                      'splat_funny',
                      'laugh',
                      'gasp',
                      'thunder',
                      'pour',
                      'punchline',
                      'pop',
                      'sad_trombone',
                    ],
                  },
                  captionTop: { type: Type.STRING },
                  splitScreen: { type: Type.BOOLEAN },
                  effects: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        t: { type: Type.NUMBER },
                        duration: { type: Type.NUMBER },
                        type: {
                          type: Type.STRING,
                          enum: [
                            'impact_star',
                            'speed_lines',
                            'tickle_sparks',
                            'dust_puff',
                            'sweat_burst',
                            'laugh_burst',
                            'screen_shake',
                          ],
                        },
                        x: { type: Type.NUMBER },
                        y: { type: Type.NUMBER },
                        text: { type: Type.STRING },
                        targetCharIndex: { type: Type.INTEGER },
                      },
                      required: ['t', 'type', 'x', 'y'],
                    },
                  },
                  sfxCues: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        t: { type: Type.NUMBER },
                        sfx: {
                          type: Type.STRING,
                          enum: [
                            'none',
                            'knock_door',
                            'dramatic_boom',
                            'scream_sting',
                            'door_creak',
                            'splat_funny',
                            'laugh',
                            'gasp',
                            'thunder',
                            'pour',
                            'punchline',
                            'pop',
                            'sad_trombone',
                          ],
                        },
                      },
                      required: ['t', 'sfx'],
                    },
                  },
                  characters: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        id: { type: Type.STRING, enum: ['farhan', 'cow', 'goat'] },
                        name: { type: Type.STRING },
                        kind: {
                          type: Type.STRING,
                          enum: ['sprite_actor'],
                        },
                        spriteAssetId: { type: Type.STRING },
                        side: { type: Type.STRING, enum: ['left', 'right', 'center'] },
                        expression: {
                          type: Type.STRING,
                          enum: [
                            'happy',
                            'laughing',
                            'shocked',
                            'angry',
                            'deadpan',
                            'confused',
                            'crying',
                            'smug',
                            'wink',
                            'exhausted',
                          ],
                        },
                        action: { type: Type.STRING },
                        prop: { type: Type.STRING },
                        voiceEffect: {
                          type: Type.STRING,
                          enum: ['normal', 'panicked', 'dramatic_boss', 'cartoon_high'],
                        },
                        speech: { type: Type.STRING },
                        keyframes: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              t: { type: Type.NUMBER },
                              x: { type: Type.NUMBER },
                              y: { type: Type.NUMBER },
                              facing: { type: Type.INTEGER },
                              rotationDeg: { type: Type.NUMBER },
                              scale: { type: Type.NUMBER },
                              expression: {
                                type: Type.STRING,
                                enum: [
                                  'happy',
                                  'laughing',
                                  'shocked',
                                  'angry',
                                  'deadpan',
                                  'confused',
                                  'crying',
                                  'smug',
                                  'wink',
                                  'exhausted',
                                ],
                              },
                              spriteFrame: { type: Type.INTEGER },
                            },
                            required: ['t', 'x', 'y', 'facing'],
                          },
                        },
                      },
                      required: ['id', 'name', 'kind', 'side', 'expression', 'action', 'keyframes'],
                    },
                  },
                },
                required: ['sceneIndex', 'durationSec', 'theme', 'camera', 'sfx', 'characters'],
              },
            },
          },
          required: ['title', 'hookBanner', 'renderStyle', 'musicStyle', 'fbCaption', 'scenes'],
        },
      });

      const rawText = response.text?.trim();
      if (!rawText) {
        return res.json(
          buildLocalVideoFromScript(
            rawUserScript || rawHint || 'ফারহান, গরু ও ছাগল সবুজ মাঠে আড্ডা দিচ্ছে',
            rawHint
          )
        );
      }

      const parsed = JSON.parse(rawText);
      const fullStoryContext = `${normalizeScriptActors(rawUserScript)} ${normalizeScriptActors(rawHint)} ${String(parsed.title || '')} ${JSON.stringify(parsed.scenes || [])}`
        .toLowerCase()
        .replace(/গুরু/g, 'গরু');

      const chosenStyle = requestedStyle !== 'auto' ? requestedStyle : 'cartoon_2d';
      const chosenMusic = [
        'folk',
        'comedy',
        'quirky',
        'dramatic',
        'cinematic_parody',
        'none',
      ].includes(String(parsed.musicStyle))
        ? String(parsed.musicStyle)
        : 'comedy';

      const knownAssetIds = new Set(hybridCatalog.map((a) => a.id.toLowerCase()));
      const knownLegacyThemes = new Set<string>([...VALID_VIDEO_THEMES]);
      const autoSvgCache = new Map<string, { assetId?: string; svg: string }>();
      const spriteCatalog = hybridCatalog.filter((a) => a.category === 'sprite_actor');
      const bgCatalog = hybridCatalog.filter((a) => a.category === 'background');

      const scoreAssetMatch = (asset: HybridAssetMeta, queryLower: string, requestedIdLower: string): number => {
        let score = 0;
        const idLow = asset.id.toLowerCase();
        const assetNameLow = asset.name.toLowerCase().replace(/গুরু/g, 'গরু');
        if (requestedIdLower && idLow === requestedIdLower) {
          score += asset.source === 'builtin' ? 5 : 8;
        }
        for (const kw of asset.keywords) {
          const k = kw.toLowerCase().replace(/গুরু/g, 'গরু').trim();
          if (k.length >= 2 && queryLower.includes(k)) {
            score += asset.source === 'builtin' ? 3 : 7;
          }
        }
        for (const word of assetNameLow.split(/[\s,_\-()]+/)) {
          if (word.length >= 2 && queryLower.includes(word)) {
            score += asset.source === 'builtin' ? 2 : 5;
          }
        }
        return score;
      };

      const selectActionAwareActorSprite = (
        actorId: CanonicalActorId,
        charAction: string,
        charExpr: string,
        charSpeech: string,
        requestedId: string,
        sceneCaption: string
      ): HybridAssetMeta | undefined => {
        const spLow = requestedId.toLowerCase();
        const actionLow = charAction.toLowerCase();
        const exprLow = charExpr.toLowerCase();
        const ctxLow = `${actionLow} ${charSpeech} ${sceneCaption}`
          .toLowerCase()
          .replace(/গুতু/g, 'গুঁতো')
          .replace(/দোড়ানি/g, 'দৌড়ানি');

        const findById = (id: string) =>
          spriteCatalog.find((a) => a.id.toLowerCase() === id.toLowerCase());

        if (actorId === 'cow') {
          if (
            spLow === 'cow_sit_lie_down' ||
            /(sit|lie|rest|sleep|বসা|বসে|শুয়ে|বিশ্রাম|ঘুম)/.test(actionLow)
          ) {
            return findById('cow_sit_lie_down');
          }
          if (
            spLow === 'cow_run' ||
            spLow === 'cow_attacking' ||
            /(run|flee|chase|attack|dour|দৌড়|তাড়া|দৌড়ানি)/.test(actionLow) ||
            /(তাড়া|দৌড়ানি|দৌড়|তেড়ে|আক্রমণ|ধাক্কা|\brun(?:ning)?\b|\bchas(?:e|ing)\b)/.test(ctxLow)
          ) {
            return findById('cow_run');
          }
          if (
            spLow === 'cow_angry' ||
            /(angry|mad|butt|charge|গুতো|গুঁতো|রাগ|রেগে)/.test(ctxLow) ||
            exprLow === 'angry'
          ) {
            return findById('cow_angry');
          }
          if (
            spLow === 'cow_talking_mooing' ||
            spLow === 'cow_mooing' ||
            /(moo|talk|speak|হাম্বা|ডাক|কথা)/.test(ctxLow) ||
            charSpeech.trim().length > 0
          ) {
            return findById('cow_talking_mooing');
          }
          if (spLow === 'cow_walk' || /(walk|হাঁট)/.test(actionLow)) {
            return findById('cow_walk');
          }
          return findById('cow_eating');
        }

        if (actorId === 'goat') {
          if (
            spLow === 'goat_sit_lie_down' ||
            /(sit|lie|rest|sleep|বসা|বসে|শুয়ে|বিশ্রাম|ঘুম)/.test(actionLow)
          ) {
            return findById('goat_sit_lie_down');
          }
          if (
            spLow === 'goat_run' ||
            /(run|flee|escape|chase|দৌড়|পালা|ভাগ|তাড়া)/.test(actionLow) ||
            /(দৌড়|পালা|ভাগ|তাড়া|\brun(?:ning)?\b|\bflee(?:ing)?\b|\bchas(?:e|ing)\b)/.test(ctxLow)
          ) {
            return findById('goat_run');
          }
          if (
            spLow === 'goat_scared' ||
            ['shocked', 'crying', 'exhausted'].includes(exprLow) ||
            /(scared|shocked|afraid|fear|panick|ভয়|আতঙ্ক|চমক|বাঁচাও)/.test(ctxLow)
          ) {
            return findById('goat_scared');
          }
          if (
            spLow === 'goat_angry' ||
            exprLow === 'angry' ||
            /(angry|mad|butt|গুতো|গুঁতো|রাগ|রেগে)/.test(ctxLow)
          ) {
            return findById('goat_angry');
          }
          if (
            spLow === 'goat_talking' ||
            /(talk|speak|bleat|মে-এ্যা|ডাক|কথা)/.test(ctxLow) ||
            charSpeech.trim().length > 0
          ) {
            return findById('goat_talking');
          }
          if (spLow === 'goat_eating' || /(eat|graz|ঘাস|খাচ্ছে)/.test(ctxLow)) {
            return findById('goat_eating');
          }
          return findById('goat_walk');
        }

        if (spLow === 'farhan_jump' || /(jump|fall|trip|লাফ|পড়ে)/.test(ctxLow)) {
          return findById('farhan_jump');
        }
        if (
          spLow === 'farhan_run' ||
          spLow === 'farhan_running_away' ||
          spLow === 'rafu_running_away' ||
          /(run|flee|escape|chase|দৌড়|পালা|ভাগ)/.test(ctxLow)
        ) {
          return findById('farhan_run');
        }
        if (
          spLow === 'farhan_scared_surprised' ||
          spLow === 'farhan_scared' ||
          spLow === 'rafu_scared' ||
          spLow === 'boy_scared' ||
          ['shocked', 'crying', 'exhausted', 'confused'].includes(exprLow) ||
          /(scared|surprised|shocked|afraid|fear|panick|scream|jump|cry|ভয়|অবাক|আতঙ্ক|চমক|কান্না|ওরে|বাঁচাও)/.test(ctxLow)
        ) {
          return findById('farhan_scared_surprised');
        }
        return findById('farhan_walk');
      };

      const pickBestBackgroundForContext = (
        sceneText: string,
        requestedBgId: string,
        requestedDesc: string
      ): HybridAssetMeta | undefined => {
        const reqLow = requestedBgId.toLowerCase();
        const exact = bgCatalog.find((a) => a.id.toLowerCase() === reqLow);
        const query = `${sceneText} ${requestedDesc} ${requestedBgId.replace(/_/g, ' ')}`
          .toLowerCase()
          .replace(/গুরু/g, 'গরু');

        let best: HybridAssetMeta | undefined;
        let bestScore = 0;
        for (const asset of bgCatalog) {
          const score = scoreAssetMatch(asset, query, reqLow);
          if (score > bestScore) {
            bestScore = score;
            best = asset;
          }
        }
        if (exact && !requestedDesc && bestScore <= 5) return exact;
        if (bestScore >= 3) return best;
        return exact;
      };

      const rawScenes = (Array.isArray(parsed.scenes) ? parsed.scenes : []).slice(0, 8);
      if (rawScenes.length === 0) {
        return res.json(
          buildLocalVideoFromScript(
            rawUserScript || rawHint || 'ফারহান, গরু ও ছাগল সবুজ মাঠে আড্ডা দিচ্ছে',
            rawHint
          )
        );
      }

      const scenes = [];

      for (let idx = 0; idx < rawScenes.length; idx++) {
        const sc = rawScenes[idx] as Record<string, unknown>;
        const bgId = typeof sc.backgroundAssetId === 'string' ? sc.backgroundAssetId.trim() : '';
        const bgDesc =
          typeof sc.backgroundDescription === 'string' ? sc.backgroundDescription.trim() : '';
        let themeVal = typeof sc.theme === 'string' ? sc.theme.trim() : 'feild';
        let resolvedBgId = bgId || themeVal;
        let backgroundInlineSvg: string | undefined;

        const sceneTextLow = `${String(sc.captionTop || '')} ${bgDesc}`
          .toLowerCase()
          .replace(/গুরু/g, 'গরু');

        const matchedBgAsset = pickBestBackgroundForContext(
          `${sceneTextLow} ${rawUserScript}`,
          resolvedBgId,
          bgDesc
        );

        if (matchedBgAsset && knownAssetIds.has(matchedBgAsset.id.toLowerCase())) {
          if (!bgDesc || knownAssetIds.has(resolvedBgId.toLowerCase())) {
            resolvedBgId = matchedBgAsset.id;
            themeVal = matchedBgAsset.id;
          }
        } else if (
          !resolvedBgId ||
          ['room_door', 'bathroom_rush', 'bedroom_night'].includes(resolvedBgId)
        ) {
          resolvedBgId = 'feild';
          themeVal = 'feild';
        }

        if (
          resolvedBgId &&
          !knownAssetIds.has(resolvedBgId.toLowerCase()) &&
          !knownLegacyThemes.has(resolvedBgId) &&
          (bgDesc || bgId)
        ) {
          const cacheKey = `bg:${resolvedBgId.toLowerCase()}`;
          if (autoSvgCache.has(cacheKey)) {
            const cached = autoSvgCache.get(cacheKey)!;
            if (cached.assetId) resolvedBgId = cached.assetId;
            backgroundInlineSvg = cached.svg;
          } else {
            try {
              const gen = await generateAndSaveHybridSvgAsset({
                prompt: bgDesc || resolvedBgId.replace(/_/g, ' '),
                category: 'background',
                requestedId: resolvedBgId,
                name: bgDesc ? bgDesc.slice(0, 40) : resolvedBgId,
                saveToLibrary: true,
              });
              if (gen.asset) {
                resolvedBgId = gen.asset.id;
                knownAssetIds.add(gen.asset.id.toLowerCase());
              }
              backgroundInlineSvg = gen.svg;
              autoSvgCache.set(cacheKey, { assetId: resolvedBgId, svg: gen.svg });
            } catch {
              resolvedBgId = 'feild';
              themeVal = 'feild';
            }
          }
        }

        const rawChars = Array.isArray(sc.characters)
          ? (sc.characters as Array<Record<string, unknown>>)
          : [];
        const resolvedChars = [];
        for (const ch of rawChars) {
          const nextCh = { ...ch };
          const charNameRaw = String(nextCh.name || '');
          const spId =
            typeof nextCh.spriteAssetId === 'string' ? nextCh.spriteAssetId.trim() : '';

          // Enforce ONLY the 3 canonical actors: farhan | cow | goat
          const canonicalId =
            tryResolveActorId(spId) ||
            tryResolveActorId(charNameRaw) ||
            resolveCanonicalCharacterId(String(nextCh.id || charNameRaw), 'farhan');

          nextCh.id = canonicalId;
          nextCh.name = getCharacterDisplayName(canonicalId);
          nextCh.kind = 'sprite_actor';
          nextCh.action = String(nextCh.action || 'idle');
          nextCh.prop = String(nextCh.prop || 'none');

          const charSpeech = normalizeScriptActors(String(nextCh.speech || ''));
          nextCh.speech = charSpeech;
          const charExpr = String(nextCh.expression || 'happy');

          // Preserve user-uploaded custom sprite if explicitly assigned; otherwise pick action-aware built-in sheet
          const customAssigned = spId
            ? spriteCatalog.find(
                (a) => a.id.toLowerCase() === spId.toLowerCase() && a.source !== 'builtin'
              )
            : undefined;
          const matchedSprite =
            customAssigned ||
            selectActionAwareActorSprite(
              canonicalId,
              String(nextCh.action),
              charExpr,
              charSpeech,
              spId,
              String(sc.captionTop || '')
            );

          if (matchedSprite) {
            nextCh.spriteAssetId = matchedSprite.id;
            if ((matchedSprite.frameCount || 1) > 4 && Array.isArray(nextCh.keyframes)) {
              nextCh.keyframes = nextCh.keyframes.map((kf) => {
                if (kf && typeof kf === 'object') {
                  const copy = { ...(kf as Record<string, unknown>) };
                  delete copy.spriteFrame;
                  return copy;
                }
                return kf;
              });
            }
          }

          if (canonicalId === 'goat') {
            if (!nextCh.voiceEffect || nextCh.voiceEffect === 'normal') {
              nextCh.voiceEffect = 'cartoon_high';
            }
          } else if (canonicalId === 'cow') {
            if (!nextCh.voiceEffect || nextCh.voiceEffect === 'normal') {
              nextCh.voiceEffect = 'dramatic_boss';
            }
          } else if (!nextCh.voiceEffect) {
            nextCh.voiceEffect = 'normal';
          }

          if (Array.isArray(nextCh.keyframes) && nextCh.keyframes.length >= 2) {
            const kfs = nextCh.keyframes as Array<Record<string, unknown>>;
            const firstX = Number(kfs[0]?.x);
            const lastX = Number(kfs[kfs.length - 1]?.x);
            const totalDx = lastX - firstX;
            const spriteIdLow = String(nextCh.spriteAssetId || '').toLowerCase();
            const actLow = String(nextCh.action || '').toLowerCase();
            const isExplicitJump =
              spriteIdLow === 'farhan_jump' || /(jump|leap|লাফ|পড়ে)/.test(actLow);
            const expectedFacing =
              Number.isFinite(totalDx) && Math.abs(totalDx) > 0.14
                ? totalDx > 0
                  ? 1
                  : -1
                : null;
            nextCh.keyframes = kfs.map((kf) => ({
              ...kf,
              // Keep feet planted on ground unless explicitly jumping (never float during flee/butt/run)
              y: isExplicitJump ? Number(kf.y || 0) : 0,
              ...(expectedFacing !== null ? { facing: expectedFacing } : {}),
            }));
          }

          delete nextCh.actorDescription;
          resolvedChars.push(nextCh);
        }

        // Guarantee comfortable horizontal spacing during running/chasing scenes so characters never overlap
        const movingChars = resolvedChars.filter((rc) => {
          const kfs = Array.isArray(rc.keyframes) ? (rc.keyframes as Array<Record<string, unknown>>) : [];
          if (kfs.length < 2) return false;
          const dx = Math.abs(Number(kfs[kfs.length - 1]?.x) - Number(kfs[0]?.x));
          return dx >= 0.3;
        });
        if (movingChars.length >= 2) {
          const leadChar = movingChars[0];
          const leadKfs = leadChar.keyframes as Array<Record<string, unknown>>;
          const leadDir = Math.sign(Number(leadKfs[leadKfs.length - 1]?.x) - Number(leadKfs[0]?.x)) || 1;
          // Sort so lead runner stays ahead in travel direction and followers trail with >= 0.36 gap
          movingChars.sort((a, b) => {
            const ax = Number(((a.keyframes as Array<Record<string, unknown>>)[0] || {}).x || 0);
            const bx = Number(((b.keyframes as Array<Record<string, unknown>>)[0] || {}).x || 0);
            return leadDir > 0 ? bx - ax : ax - bx;
          });
          for (let m = 1; m < movingChars.length; m++) {
            const prevKfs = movingChars[m - 1].keyframes as Array<Record<string, unknown>>;
            const currKfs = movingChars[m].keyframes as Array<Record<string, unknown>>;
            const prevStart = Number(prevKfs[0]?.x || 0);
            const currStart = Number(currKfs[0]?.x || 0);
            const actualGap = (prevStart - currStart) * leadDir;
            if (actualGap < 0.36) {
              const shift = (0.36 - actualGap) * leadDir;
              movingChars[m].keyframes = currKfs.map((kf) => ({
                ...kf,
                x: Number((Number(kf.x || 0) - shift).toFixed(2)),
              }));
            }
          }
        }

        const existingEffects = Array.isArray(sc.effects)
          ? ([...sc.effects] as Array<Record<string, unknown>>)
          : [];

        const maxCharTravel = resolvedChars.reduce((max, rc) => {
          const kfs = Array.isArray(rc.keyframes) ? (rc.keyframes as Array<Record<string, unknown>>) : [];
          if (kfs.length < 2) return max;
          return Math.max(max, Math.abs(Number(kfs[kfs.length - 1]?.x) - Number(kfs[0]?.x)));
        }, 0);
        const safeParallax =
          maxCharTravel < 0.14
            ? 0
            : Math.max(-0.82, Math.min(0.82, Number(sc.parallax || 0)));

        const cleanedScene: Record<string, unknown> = {
          ...sc,
          sceneIndex: idx,
          durationSec: Math.max(2.2, Math.min(9.5, Number(sc.durationSec) || 4.0)),
          theme: themeVal || resolvedBgId || 'feild',
          backgroundAssetId: resolvedBgId || undefined,
          parallax: safeParallax,
          ...(backgroundInlineSvg ? { backgroundInlineSvg } : {}),
          captionTop: normalizeScriptActors(String(sc.captionTop || '')),
          effects: existingEffects,
          characters: resolvedChars,
        };
        delete cleanedScene.backgroundDescription;
        scenes.push(cleanedScene);
      }

      const rawSingingMention = /(গান|গাই|সুর|গুনগুন|\bsing(?:ing|s)?\b)/.test(rawUserScript.toLowerCase());
      if (rawSingingMention && scenes.length > 0) {
        const sc0 = scenes[0] as Record<string, unknown>;
        const sc0Chars = Array.isArray(sc0.characters)
          ? (sc0.characters as Array<Record<string, unknown>>)
          : [];
        const alreadyMarked = scenes.some(
          (s) =>
            Array.isArray(s.characters) &&
            (s.characters as Array<Record<string, unknown>>).some((c) =>
              /(\bsing(?:ing|s)?\b|গান|গাই)/.test(String(c.action || '').toLowerCase())
            )
        );
        if (!alreadyMarked && sc0Chars.length > 0) {
          sc0Chars[0].action = 'singing';
          if (sc0Chars[0].voiceEffect === 'panicked') {
            sc0Chars[0].voiceEffect = 'normal';
          }
          const fxList = Array.isArray(sc0.effects)
            ? (sc0.effects as Array<Record<string, unknown>>)
            : [];
          if (!fxList.some((fx) => fx.type === 'tickle_sparks')) {
            fxList.push({
              t: 0.15,
              duration: 0.85,
              type: 'tickle_sparks',
              x: 0.32,
              y: 0.42,
              text: '♪ ♫',
              targetCharIndex: 0,
            });
            sc0.effects = fxList;
          }
        }
      }

      const audioAttached = attachAudioAssetsToScenesAndMeta(
        scenes,
        fullStoryContext,
        chosenMusic
      );

      const totalDurationSec = Number(
        scenes
          .reduce((acc: number, s) => acc + Number(s.durationSec || 4.0), 0)
          .toFixed(1)
      );

      return res.json({
        id: `vid_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        title: normalizeScriptActors(String(parsed.title || 'ফারহান, গরু ও ছাগলের কাণ্ড')),
        hookBanner: normalizeScriptActors(String(parsed.hookBanner || parsed.title || 'ফারহান, গরু ও ছাগলের মজার কাণ্ড 🤣')),
        category: String(parsed.category || (isCustomScriptMode ? 'নিজস্ব স্ক্রিপ্ট' : 'বাংলা কমেডি')),
        renderStyle: chosenStyle,
        aspectRatio: safeAspect,
        musicStyle: audioAttached.musicStyle,
        ...(audioAttached.customBgmUrl ? { customBgmUrl: audioAttached.customBgmUrl } : {}),
        ...(audioAttached.customBgmAssetId
          ? { customBgmAssetId: audioAttached.customBgmAssetId }
          : {}),
        ...(audioAttached.customBgmName ? { customBgmName: audioAttached.customBgmName } : {}),
        ...(audioAttached.attachedSongId ? { attachedSongId: audioAttached.attachedSongId } : {}),
        ...(audioAttached.attachedSongName
          ? { attachedSongName: audioAttached.attachedSongName }
          : {}),
        storyArc: scenes.length <= 3 ? 'quick_short' : 'viral_story',
        subtitleStyle: chosenStyle === 'stick_meme' ? 'meme_clean' : 'reels_bold',
        totalDurationSec,
        scenes,
        fbCaption: normalizeScriptActors(String(parsed.fbCaption || 'কার সাথে এমন হয়েছে? 😂 #FarhanCowGoat #BanglaCartoon')),
        createdAt: new Date().toISOString(),
        seed: Math.floor(Math.random() * 900000) + 100000,
      });
    } catch (aiErr) {
      // Zero-blocker safety: NEVER let an AI/key/parse error trap the user's script!
      console.warn(
        'AI video generation fallback to local script director:',
        aiErr instanceof Error ? aiErr.message : aiErr
      );
      return res.json(
        buildLocalVideoFromScript(
          rawUserScript || rawHint || 'ফারহান, গরু ও ছাগল সবুজ মাঠে আড্ডা দিচ্ছে',
          rawHint
        )
      );
    }
  } catch (err) {
    const friendly = formatFriendlyGeminiError(err);
    console.error('Generate video error:', err);
    return res.status(friendly.httpStatus).json({ error: friendly.message });
  }
});

/* ============================================================================
 * COPYRIGHT-FREE AI VOICE DUBBING & DRAMATIC FFmpeg VOICE FX
 * ========================================================================== */

const CHARACTER_VOICE_MAP: Record<
  CanonicalActorId,
  { edgeVoice: string; geminiVoice: string; geminiStyle: string }
> = {
  farhan: {
    edgeVoice: 'bn-BD-PradeepNeural',
    geminiVoice: 'Puck',
    geminiStyle: 'Animated, energetic young Bangladeshi male voice',
  },
  cow: {
    edgeVoice: 'bn-BD-PradeepNeural',
    geminiVoice: 'Fenrir',
    geminiStyle: 'Deep roaring comedic cartoon cow voice',
  },
  goat: {
    edgeVoice: 'bn-BD-NabanitaNeural',
    geminiVoice: 'Puck',
    geminiStyle: 'High-pitched funny bleating cartoon goat voice',
  },
};

function resolveVoicePersonaKey(characterId: string, characterName = ''): CanonicalActorId {
  return resolveCanonicalCharacterId(`${characterId || ''} ${characterName || ''}`, 'farhan');
}

function stripEmojisForTts(text: string): string {
  return text
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function getWavDurationSec(buf: Buffer): number {
  if (buf.length < 44) return 2.5;
  const byteRate = buf.readUInt32LE(28);
  const dataSize = buf.readUInt32LE(40);
  if (!byteRate || !dataSize) return 2.5;
  return Math.max(0.6, dataSize / byteRate);
}

async function getAudioDurationWithFfmpeg(buf: Buffer, ext: 'mp3' | 'wav'): Promise<number> {
  const tmpPath = path.join(os.tmpdir(), `dur_${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`);
  await fs.writeFile(tmpPath, buf);
  try {
    const stderr = await new Promise<string>((resolve) => {
      const proc = spawn(FFMPEG_PATH, ['-i', tmpPath]);
      let log = '';
      proc.stderr.on('data', (d) => {
        log += String(d);
      });
      proc.on('close', () => resolve(log));
      proc.on('error', () => resolve(''));
    });
    const m = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (m) {
      return Math.max(0.6, Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
    }
    return 2.6;
  } finally {
    await fs.unlink(tmpPath).catch(() => {});
  }
}

async function applyVoiceFxWithFfmpeg(
  rawBuffer: Buffer,
  inputExt: 'mp3' | 'wav',
  characterId: string,
  voiceEffect: string,
  characterName = ''
): Promise<Buffer> {
  let pitch = 1.0;
  let tempo = 1.0;
  let extraFilters = '';

  const personaKey = resolveVoicePersonaKey(characterId, characterName);

  if (voiceEffect === 'panicked') {
    pitch = personaKey === 'cow' ? 0.92 : personaKey === 'goat' ? 1.24 : 1.07;
    tempo = 1.12;
    extraFilters =
      ',treble=g=3:f=3000,acompressor=threshold=-20dB:ratio=4.2:attack=4:release=55,volume=2.25,alimiter=limit=0.95';
  } else if (voiceEffect === 'cartoon_high') {
    pitch = personaKey === 'goat' ? 1.24 : 1.18;
    tempo = personaKey === 'goat' ? 1.04 : 1.09;
    extraFilters =
      ',treble=g=2.5:f=2800,acompressor=threshold=-19dB:ratio=4:attack=5:release=60,volume=2.15,alimiter=limit=0.95';
  } else if (voiceEffect === 'dramatic_boss' || personaKey === 'cow') {
    pitch = personaKey === 'cow' ? 0.75 : 0.79;
    tempo = 0.92;
    extraFilters =
      ',bass=g=8:f=105,aecho=0.75:0.7:42:0.3,acompressor=threshold=-18dB:ratio=5:attack=4:release=75,volume=2.45,alimiter=limit=0.95';
  } else {
    const defaults: Record<CanonicalActorId, { p: number; t: number }> = {
      farhan: { p: 1.05, t: 1.05 },
      cow: { p: 0.76, t: 0.94 },
      goat: { p: 1.22, t: 1.04 },
    };
    const d = defaults[personaKey] || { p: 1.05, t: 1.05 };
    pitch = d.p;
    tempo = d.t;
    extraFilters =
      ',acompressor=threshold=-20dB:ratio=3.5:attack=5:release=70,volume=1.95,alimiter=limit=0.95';
  }

  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const inPath = path.join(os.tmpdir(), `vfx_in_${id}.${inputExt}`);
  const outPath = path.join(os.tmpdir(), `vfx_out_${id}.mp3`);
  await fs.writeFile(inPath, rawBuffer);

  try {
    const clampedPitch = Math.max(0.72, Math.min(1.32, pitch));
    const compensatingTempo = Math.max(0.65, Math.min(1.6, tempo / clampedPitch));
    const filterChain = `asetrate=24000*${clampedPitch.toFixed(3)},aresample=24000,atempo=${compensatingTempo.toFixed(3)}${extraFilters}`;

    await new Promise<void>((resolve, reject) => {
      const proc = spawn(FFMPEG_PATH, [
        '-y',
        '-i',
        inPath,
        '-ar',
        '24000',
        '-af',
        filterChain,
        '-c:a',
        'libmp3lame',
        '-b:a',
        '96k',
        outPath,
      ]);
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg voice FX exited ${code}`));
      });
    });

    return await fs.readFile(outPath);
  } finally {
    await fs.unlink(inPath).catch(() => {});
    await fs.unlink(outPath).catch(() => {});
  }
}

async function synthesizeWithFreeBengaliTts(
  text: string,
  characterId: string,
  voiceEffect: string,
  characterName = ''
): Promise<{ buffer: Buffer; mime: string; durationSec: number }> {
  const chunksText = text.length <= 180 ? [text] : text.match(/.{1,170}(\s|$)/g) || [text];
  const rawParts: Buffer[] = [];
  for (const part of chunksText) {
    const q = part.trim();
    if (!q) continue;
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(q)}&tl=bn&client=tw-ob`;
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) throw new Error(`Free Bengali TTS HTTP ${res.status}`);
    rawParts.push(Buffer.from(await res.arrayBuffer()));
  }
  const rawBuffer = Buffer.concat(rawParts);
  if (rawBuffer.length < 128) throw new Error('Empty Bengali TTS output');

  let finalBuffer: Buffer = rawBuffer;
  try {
    finalBuffer = Buffer.from(
      await applyVoiceFxWithFfmpeg(rawBuffer, 'mp3', characterId, voiceEffect, characterName)
    );
  } catch {
    finalBuffer = rawBuffer;
  }
  const durationSec = await getAudioDurationWithFfmpeg(finalBuffer, 'mp3');
  return { buffer: finalBuffer, mime: 'audio/mpeg', durationSec };
}

async function synthesizeWithEdgeTts(
  text: string,
  characterId: string,
  voiceEffect: string,
  characterName = ''
): Promise<{ buffer: Buffer; mime: string; durationSec: number }> {
  const persona =
    CHARACTER_VOICE_MAP[resolveVoicePersonaKey(characterId, characterName)] || CHARACTER_VOICE_MAP.farhan;
  const tts = new MsEdgeTTS();
  await tts.setMetadata(persona.edgeVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
  const { audioStream } = tts.toStream(text);
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Edge TTS timeout')), 7000);
    audioStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    audioStream.on('end', () => {
      clearTimeout(timer);
      resolve();
    });
    audioStream.on('error', (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  tts.close();

  const rawBuffer = Buffer.concat(chunks);
  if (rawBuffer.length < 128) throw new Error('Empty Edge TTS audio');

  let finalBuffer: Buffer = rawBuffer;
  try {
    finalBuffer = Buffer.from(
      await applyVoiceFxWithFfmpeg(rawBuffer, 'mp3', characterId, voiceEffect, characterName)
    );
  } catch {
    finalBuffer = rawBuffer;
  }
  const durationSec = await getAudioDurationWithFfmpeg(finalBuffer, 'mp3');
  return { buffer: finalBuffer, mime: 'audio/mpeg', durationSec };
}

async function synthesizeWithGeminiTts(
  text: string,
  characterId: string,
  voiceEffect: string,
  characterName = ''
): Promise<{ buffer: Buffer; mime: string; durationSec: number }> {
  const persona =
    CHARACTER_VOICE_MAP[resolveVoicePersonaKey(characterId, characterName)] || CHARACTER_VOICE_MAP.farhan;
  const styleHint =
    voiceEffect === 'dramatic_boss'
      ? 'Loud, roaring, furious dramatic movie villain shouting in Bangladeshi Bengali with heavy intensity'
      : voiceEffect === 'panicked'
        ? 'Loud, frantic, desperate panicked shouting and crying in Bangladeshi Bengali, urgent high energy'
        : voiceEffect === 'cartoon_high'
          ? 'Loud, excited, animated funny cartoon shouting in Bangladeshi Bengali'
          : `${persona.geminiStyle}, expressive loud comedic Bangladeshi Bengali delivery`;

  const ai = getGeminiClient();
  const useExpressiveModel =
    voiceEffect === 'dramatic_boss' || voiceEffect === 'panicked' || voiceEffect === 'cartoon_high';

  const response = await ai.models.generateContent({
    model: useExpressiveModel ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts',
    contents: [
      {
        role: 'user',
        parts: [
          {
            text,
            speechMetadata: {
              style: styleHint,
            },
          },
        ],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: persona.geminiVoice,
          },
        },
      },
    },
  });

  const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!base64Audio) throw new Error('Empty Gemini TTS audio output');
  const rawBuffer = Buffer.from(base64Audio, 'base64');

  try {
    const fxBuffer = await applyVoiceFxWithFfmpeg(rawBuffer, 'wav', characterId, voiceEffect);
    const durationSec = await getAudioDurationWithFfmpeg(fxBuffer, 'mp3');
    return { buffer: fxBuffer, mime: 'audio/mpeg', durationSec };
  } catch {
    const durationSec = getWavDurationSec(rawBuffer);
    return { buffer: rawBuffer, mime: 'audio/wav', durationSec };
  }
}

app.post('/api/video/synthesize-voices', async (req, res) => {
  try {
    const { scenes = [], voiceEngine = 'auto' } = req.body ?? {};
    if (!Array.isArray(scenes) || scenes.length === 0 || voiceEngine === 'none') {
      return res.json({ voiceClips: [], scenes });
    }

    const voiceClips: Array<{
      sceneIndex: number;
      charIndex: number;
      characterId: string;
      characterName: string;
      text: string;
      audioDataUrl: string;
      durationSec: number;
      offsetInSceneSec: number;
      provider: 'edge_tts' | 'gemini_tts';
    }> = [];

    const updatedScenes = scenes.map((sc: Record<string, unknown>) => ({ ...sc }));

    for (let sIdx = 0; sIdx < updatedScenes.length; sIdx++) {
      const sc = updatedScenes[sIdx] as {
        sceneIndex: number;
        durationSec: number;
        characters?: Array<{
          id: string;
          name: string;
          action?: string;
          speech?: string;
          voiceEffect?: string;
          customAudioDataUrl?: string;
          customAudioUrl?: string;
          customAudioAssetId?: string;
        }>;
      };

      const chars = Array.isArray(sc.characters) ? sc.characters : [];
      let sceneCursor = 0.25;

      for (let cIdx = 0; cIdx < chars.length; cIdx++) {
        const ch = chars[cIdx];
        if (ch.customAudioDataUrl || ch.customAudioUrl || ch.customAudioAssetId) {
          sceneCursor += 1.8;
          continue;
        }
        const rawSpeech = String(ch.speech || '').trim();
        const cleanSpeech = stripEmojisForTts(rawSpeech);
        if (!cleanSpeech) continue;

        const isSingingAction = /(sing|গান|সুর)/i.test(String(ch.action || ''));
        let effect = String(ch.voiceEffect || 'normal');
        if (
          !isSingingAction &&
          effect === 'normal' &&
          (rawSpeech.includes('!') || rawSpeech.includes('?!'))
        ) {
          effect = 'panicked';
        } else if (isSingingAction && effect === 'panicked') {
          effect = 'normal';
        }

        let synth: { buffer: Buffer; mime: string; durationSec: number } | null = null;
        let usedProvider: 'edge_tts' | 'gemini_tts' = 'edge_tts';

        // Keep same character voice engine consistent across scenes in 'auto' mode (Edge TTS bd-BD Bengali + FFmpeg FX)
        const tryGeminiFirst = Boolean(process.env.GEMINI_API_KEY) && voiceEngine === 'gemini_tts';

        if (tryGeminiFirst) {
          try {
            synth = await synthesizeWithGeminiTts(cleanSpeech, ch.id, effect, ch.name);
            usedProvider = 'gemini_tts';
          } catch {
            try {
              synth = await synthesizeWithEdgeTts(cleanSpeech, ch.id, effect, ch.name);
              usedProvider = 'edge_tts';
            } catch {
              synth = await synthesizeWithFreeBengaliTts(cleanSpeech, ch.id, effect, ch.name);
              usedProvider = 'edge_tts';
            }
          }
        } else {
          try {
            synth = await synthesizeWithEdgeTts(cleanSpeech, ch.id, effect, ch.name);
            usedProvider = 'edge_tts';
          } catch {
            synth = await synthesizeWithFreeBengaliTts(cleanSpeech, ch.id, effect, ch.name);
            usedProvider = 'edge_tts';
          }
        }

        if (synth) {
          const roundedDur = Number(synth.durationSec.toFixed(2));
          voiceClips.push({
            sceneIndex: sIdx,
            charIndex: cIdx,
            characterId: ch.id,
            characterName: ch.name,
            text: rawSpeech,
            audioDataUrl: `data:${synth.mime};base64,${synth.buffer.toString('base64')}`,
            durationSec: roundedDur,
            offsetInSceneSec: Number(sceneCursor.toFixed(2)),
            provider: usedProvider,
          });
          sceneCursor += roundedDur + 0.35;
        }
      }

      if (sceneCursor > sc.durationSec) {
        sc.durationSec = Number(Math.min(12.0, sceneCursor + 0.3).toFixed(1));
      }
    }

    return res.json({ voiceClips, scenes: updatedScenes });
  } catch (err) {
    console.error('Voice synthesis error:', err);
    return res.status(500).json({ error: 'ভয়েস ডাবিং তৈরি করা যায়নি।' });
  }
});

/* ============================================================================
 * FFMPEG MP4 TRANSCODING + PERSISTENT VIDEO DISK STORAGE
 * ========================================================================== */

function detectVideoFormat(file: Express.Multer.File): 'mp4' | 'webm' | null {
  const mime = (file.mimetype || '').toLowerCase();
  const name = (file.originalname || '').toLowerCase();
  if (mime.includes('mp4') || name.endsWith('.mp4')) return 'mp4';
  if (mime.includes('webm') || name.endsWith('.webm')) return 'webm';
  return null;
}

async function transcodeBufferToFacebookMp4(
  inputBuffer: Buffer,
  inputExt: 'mp4' | 'webm'
): Promise<Buffer> {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const inPath = path.join(os.tmpdir(), `in_${id}.${inputExt}`);
  const outPath = path.join(os.tmpdir(), `out_${id}.mp4`);
  await fs.writeFile(inPath, inputBuffer);

  try {
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(FFMPEG_PATH, [
        '-y',
        '-i',
        inPath,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        outPath,
      ]);
      let stderr = '';
      proc.stderr.on('data', (d) => {
        stderr += String(d);
      });
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg exited ${code}: ${stderr.slice(-300)}`));
      });
    });
    return await fs.readFile(outPath);
  } finally {
    await fs.unlink(inPath).catch(() => {});
    await fs.unlink(outPath).catch(() => {});
  }
}

app.post('/api/video/transcode-mp4', uploadVideo.single('video'), async (req, res) => {
  try {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'ভিডিও ফাইল পাওয়া যায়নি।' });
    }
    const detected = detectVideoFormat(file) || 'webm';
    const mp4Buffer =
      detected === 'mp4' ? file.buffer : await transcodeBufferToFacebookMp4(file.buffer, detected);

    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Disposition', `attachment; filename="rafu-folk-${Date.now()}.mp4"`);
    return res.send(mp4Buffer);
  } catch (err) {
    console.error('MP4 transcode error:', err);
    return res.status(500).json({ error: 'MP4 কনভার্শন সম্পন্ন করা যায়নি।' });
  }
});

// Persistent Saved Rendered Videos API
app.get('/api/saved-videos', async (_req, res) => {
  try {
    const items = await readSavedVideosIndex();
    return res.json({ videos: items });
  } catch {
    return res.json({ videos: [] });
  }
});

app.post('/api/saved-videos', uploadVideo.single('video'), async (req, res) => {
  try {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'সেইভ করার জন্য ভিডিও ফাইল প্রয়োজন।' });
    }

    await ensureDataDirs();
    const {
      id,
      videoId,
      title = '@@RAFU FOLK@@ ভিডিও',
      category = 'স্টিক ফিগার কমেডি',
      renderStyle = 'stick_meme',
      aspectRatio = '9:16',
      durationSec = '15',
      fbCaption = '',
    } = req.body ?? {};

    const cleanId =
      String(id || `saved_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`).replace(
        /[^a-zA-Z0-9_-]/g,
        ''
      );
    const detected = detectVideoFormat(file) || 'mp4';
    let finalBuffer = file.buffer;
    let ext: 'mp4' | 'webm' = detected;
    let mimeType = detected === 'mp4' ? 'video/mp4' : 'video/webm';

    if (detected !== 'mp4') {
      try {
        finalBuffer = await transcodeBufferToFacebookMp4(file.buffer, detected);
        ext = 'mp4';
        mimeType = 'video/mp4';
      } catch {
        // Keep original WebM if ffmpeg fallback fails
      }
    }

    const fileName = `${cleanId}.${ext}`;
    const filePath = path.join(SAVED_VIDEOS_DIR, fileName);
    await fs.writeFile(filePath, finalBuffer);

    const meta: SavedVideoMeta = {
      id: cleanId,
      videoId: String(videoId || cleanId),
      title: String(title),
      category: String(category),
      renderStyle: renderStyle === 'cartoon_2d' ? 'cartoon_2d' : 'stick_meme',
      aspectRatio: aspectRatio === '1:1' ? '1:1' : '9:16',
      durationSec: Number(durationSec) || 15,
      sizeBytes: finalBuffer.length,
      mimeType,
      createdAt: new Date().toISOString(),
      fbCaption: String(fbCaption || ''),
      fileName,
      serverUrl: `/api/saved-videos/${cleanId}/file`,
    };

    const existing = await readSavedVideosIndex();
    const updated = [meta, ...existing.filter((v) => v.id !== cleanId)];
    await writeSavedVideosIndex(updated);

    return res.json({ saved: meta });
  } catch (err) {
    console.error('Save video error:', err);
    return res.status(500).json({ error: 'ভিডিও সার্ভারে সেইভ করা যায়নি।' });
  }
});

app.get('/api/saved-videos/:id/file', async (req, res) => {
  try {
    const cleanId = String(req.params.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const items = await readSavedVideosIndex();
    const item = items.find((v) => v.id === cleanId);
    if (!item) {
      return res.status(404).json({ error: 'ভিডিও পাওয়া যায়নি।' });
    }
    const filePath = path.join(SAVED_VIDEOS_DIR, item.fileName);
    res.setHeader('Content-Type', item.mimeType || 'video/mp4');
    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="${item.fileName}"`);
    }
    return res.sendFile(filePath);
  } catch {
    return res.status(404).json({ error: 'ভিডিও ফাইল পাওয়া যায়নি।' });
  }
});

app.delete('/api/saved-videos/:id', async (req, res) => {
  try {
    const cleanId = String(req.params.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const items = await readSavedVideosIndex();
    const target = items.find((v) => v.id === cleanId);
    if (target) {
      await fs.unlink(path.join(SAVED_VIDEOS_DIR, target.fileName)).catch(() => {});
    }
    const updated = items.filter((v) => v.id !== cleanId);
    await writeSavedVideosIndex(updated);
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: 'ভিডিও মুছে ফেলা যায়নি।' });
  }
});

// Persistent Video Projects JSON API (Server backup alongside IndexedDB)
app.get('/api/video-projects', async (_req, res) => {
  try {
    await ensureDataDirs();
    const raw = await fs.readFile(SAVED_PROJECTS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return res.json({ projects: Array.isArray(parsed) ? parsed : [] });
  } catch {
    return res.json({ projects: [] });
  }
});

app.post('/api/video-projects', async (req, res) => {
  try {
    await ensureDataDirs();
    const { projects } = req.body ?? {};
    if (!Array.isArray(projects)) {
      return res.status(400).json({ error: 'Invalid projects array' });
    }
    await fs.writeFile(SAVED_PROJECTS_FILE, JSON.stringify(projects.slice(0, 40), null, 2), 'utf8');
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: 'Failed to save video projects' });
  }
});

/* ============================================================================
 * FACEBOOK PAGE & WEBHOOK PUBLISHING
 * ========================================================================== */

app.post('/api/facebook/verify', async (req, res) => {
  try {
    const { pageId, pageAccessToken } = req.body ?? {};
    if (!pageId || !pageAccessToken) {
      return res.status(400).json({ error: 'Page ID এবং Page Access Token দুটিই দিতে হবে।' });
    }
    const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(String(pageId).trim())}?fields=id,name,fan_count,link&access_token=${encodeURIComponent(String(pageAccessToken).trim())}`;
    const fbRes = await fetch(url);
    const data = await fbRes.json();
    if (!fbRes.ok || data.error) {
      return res.status(400).json({
        error: data?.error?.message || 'Facebook Page যাচাই করা যায়নি।',
      });
    }
    return res.json({
      id: data.id,
      name: data.name,
      fanCount: data.fan_count ?? null,
      link: data.link ?? null,
    });
  } catch (err) {
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Facebook verification failed.',
    });
  }
});

app.post('/api/facebook/publish', async (req, res) => {
  try {
    const { pageId, pageAccessToken, caption, imageDataUrl, scheduledPublishTime } =
      req.body ?? {};
    if (!pageId || !pageAccessToken || !imageDataUrl) {
      return res.status(400).json({
        error: 'পোস্ট করার জন্য Page ID, Page Access Token এবং ছবি প্রয়োজন।',
      });
    }
    const match = String(imageDataUrl).match(/^data:(image\/[a-zA-Z+]+);base64,(.+)$/);
    if (!match) return res.status(400).json({ error: 'Invalid image data format.' });

    const buffer = Buffer.from(match[2], 'base64');
    const blob = new Blob([buffer], { type: match[1] });
    const form = new FormData();
    form.append('source', blob, `rafu-folk-${Date.now()}.png`);
    form.append('caption', String(caption || ''));

    if (scheduledPublishTime !== undefined && scheduledPublishTime !== null) {
      const unixSec = Math.floor(Number(scheduledPublishTime));
      const nowSec = Math.floor(Date.now() / 1000);
      if (!Number.isFinite(unixSec) || unixSec < nowSec + 600) {
        return res.status(400).json({
          error: 'Facebook শিডিউল সময় অবশ্যই বর্তমান সময়ের অন্তত ১০ মিনিট পরের হতে হবে।',
        });
      }
      form.append('published', 'false');
      form.append('scheduled_publish_time', String(unixSec));
    } else {
      form.append('published', 'true');
    }
    form.append('access_token', String(pageAccessToken).trim());

    const fbRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(String(pageId).trim())}/photos`,
      { method: 'POST', body: form }
    );
    const data = await fbRes.json();
    if (!fbRes.ok || data.error) {
      return res.status(400).json({
        error: data?.error?.message || 'Facebook Page-এ পোস্ট করা যায়নি।',
      });
    }
    return res.json({
      id: data.id,
      postId: data.post_id || data.id,
      scheduled: Boolean(scheduledPublishTime),
    });
  } catch (err) {
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to publish to Facebook Page.',
    });
  }
});

app.post('/api/facebook/publish-video', uploadVideo.single('video'), async (req, res) => {
  try {
    const { pageId, pageAccessToken, title, description, scheduledPublishTime } = req.body ?? {};
    const file = req.file;
    if (!pageId || !pageAccessToken || !file) {
      return res.status(400).json({
        error: 'ভিডিও পোস্ট করার জন্য Page ID, Page Access Token এবং ভিডিও ফাইল প্রয়োজন।',
      });
    }

    const detected = detectVideoFormat(file) || 'mp4';
    let uploadBuffer = file.buffer;
    if (detected !== 'mp4') {
      uploadBuffer = await transcodeBufferToFacebookMp4(file.buffer, detected);
    }

    const blob = new Blob([new Uint8Array(uploadBuffer)], { type: 'video/mp4' });
    const form = new FormData();
    form.append('source', blob, `rafu-folk-${Date.now()}.mp4`);
    form.append('title', String(title || '@@RAFU FOLK@@ Cartoon').slice(0, 255));
    form.append('description', String(description || ''));

    if (
      scheduledPublishTime !== undefined &&
      scheduledPublishTime !== null &&
      String(scheduledPublishTime).trim() !== ''
    ) {
      const unixSec = Math.floor(Number(scheduledPublishTime));
      const nowSec = Math.floor(Date.now() / 1000);
      if (!Number.isFinite(unixSec) || unixSec < nowSec + 600) {
        return res.status(400).json({
          error: 'Facebook শিডিউল সময় অবশ্যই বর্তমান সময়ের অন্তত ১০ মিনিট পরের হতে হবে।',
        });
      }
      form.append('published', 'false');
      form.append('scheduled_publish_time', String(unixSec));
    } else {
      form.append('published', 'true');
    }
    form.append('access_token', String(pageAccessToken).trim());

    const fbRes = await fetch(
      `https://graph-video.facebook.com/v21.0/${encodeURIComponent(String(pageId).trim())}/videos`,
      { method: 'POST', body: form }
    );
    const data = await fbRes.json();
    if (!fbRes.ok || data.error) {
      return res.status(400).json({
        error: data?.error?.message || 'Facebook Page-এ ভিডিও পোস্ট করা যায়নি।',
      });
    }
    return res.json({
      id: data.id,
      postId: data.id,
      scheduled: Boolean(scheduledPublishTime),
    });
  } catch (err) {
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to publish video to Facebook Page.',
    });
  }
});

app.post('/api/webhook/publish', async (req, res) => {
  try {
    const { webhookUrl, payload } = req.body ?? {};
    if (!webhookUrl) return res.status(400).json({ error: 'Webhook URL দেওয়া হয়নি।' });
    const hookRes = await fetch(String(webhookUrl).trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload ?? {}),
    });
    if (!hookRes.ok) {
      return res.status(400).json({ error: `Webhook HTTP ${hookRes.status}` });
    }
    return res.json({ ok: true, status: hookRes.status });
  } catch (err) {
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Webhook publish failed.',
    });
  }
});

async function startServer() {
  await ensureDataDirs();
  const PORT = Number(process.env.PORT) || 3000;
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
          }
        },
      })
    );
    app.get('/assets/*', (_req, res) => {
      return res.status(404).send('Asset not found');
    });
    app.get('/api/*', (_req, res) => {
      return res.status(404).json({ error: 'API route not found' });
    });
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`@@RAFU FOLK@@ Stick-Meme & Cartoon Studio listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server startup error:', err);
  process.exit(1);
});
