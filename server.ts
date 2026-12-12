import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'path';
import http from 'http';
import fs from 'fs/promises';
import os from 'os';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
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
import { parseActorAssetManifest } from './src/lib/actorAssetManifest';
import type { VideoScene, VideoVoiceClip } from './src/types/comic';
import {
  enforceUniversalSceneSanity,
  enforceSceneContinuity,
  splitCompoundActorClauses,
} from './src/lib/sceneLayoutSanitizer';
import {
  createVideoTimelineEvents,
  deduplicateDialogueEntries,
  deduplicateDirectorTimelineDialogue,
  getDialogueStartTimeAfterActions,
  VOICE_BEAT_BUFFER_SEC,
} from './src/lib/videoTimeline';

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
const PUBLIC_ACTOR_ASSET_MANIFEST = path.join(PUBLIC_ACTORS_DIR, 'manifest.json');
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
  limits: { fileSize: 50 * 1024 * 1024 },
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

const GEMINI_TEXT_MODEL_CHAIN = [
  process.env.GEMINI_TEXT_MODEL?.trim() || 'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
] as readonly string[];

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
        const response = await params.ai.models.generateContent({
          model,
          contents: params.contents,
          config: {
            systemInstruction: params.systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: params.responseSchema as never,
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
        const response = await params.ai.models.generateContent({
          model,
          contents: params.contents,
          config: {
            systemInstruction: params.systemInstruction,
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
    | 'webm'
    | 'mp4'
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
  defaultFacing?: 1 | -1;
  mouthAnchor?: {
    x: number;
    y: number;
    widthScale?: number;
    heightScale?: number;
    skin?: string;
  };
  chromaKey?: 'auto' | 'green' | 'white' | 'none';
  createdAt?: string;
}

async function readActorAssetManifest() {
  let raw: string;
  try {
    raw = await fs.readFile(PUBLIC_ACTOR_ASSET_MANIFEST, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Could not parse ${PUBLIC_ACTOR_ASSET_MANIFEST}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  return parseActorAssetManifest(parsed);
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
  // === COW (গরু) 8-Frame 4x2 PNG Sprite Sheets (naturally facing LEFT: defaultFacing = -1) ===
  {
    id: 'cow_walk_cycle',
    name: 'গরু হাঁটছে / দাঁড়িয়ে কথা বলছে (৮-ফ্রেম PNG)',
    keywords: ['cow', 'walk', 'cycle', 'গরু', 'হাঁট', 'হাঁটছে', 'হেঁটে', 'কথা', 'ঘাস', 'খাচ্ছে', 'talk', 'idle', 'eat', 'grazing'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/cow_walk_cycle.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 8,
    defaultFacing: -1,
    mouthAnchor: { x: 0.205, y: 0.46, widthScale: 1.15, heightScale: 1.15, skin: '#F3A7A1' },
  },
  {
    id: 'cow_run_cycle',
    name: 'গরু দৌড়াচ্ছে / তাড়া করছে (৮-ফ্রেম PNG)',
    keywords: ['cow', 'run', 'cycle', 'chase', 'charge', 'গরু', 'দৌড়', 'দৌড়াচ্ছে', 'তাড়া', 'দৌড়ানি', 'ছুট'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/cow_run_cycle.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 10,
    defaultFacing: -1,
    mouthAnchor: { x: 0.215, y: 0.455, widthScale: 1.15, heightScale: 1.15, skin: '#F3A7A1' },
  },
  {
    id: 'cow_attack_',
    name: 'গরু রেগে গুঁতো / আক্রমণ করছে (৮-ফ্রেম PNG)',
    keywords: ['cow', 'attack', 'angry', 'charge', 'mad', 'গরু', 'রাগ', 'রেগে', 'গুঁতো', 'তেড়ে', 'আক্রমণ'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/cow_attack_.png',
    cols: 4,
    rows: 2,
    frameCount: 8,
    fps: 9,
    defaultFacing: -1,
    mouthAnchor: { x: 0.235, y: 0.465, widthScale: 1.2, heightScale: 1.2, skin: '#F3A7A1' },
  },
  // === GOAT (ছাগল) 8-Frame 4x2 PNG Sprite Sheets ===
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
    defaultFacing: 1,
    mouthAnchor: { x: 0.875, y: 0.365, skin: '#D8A776' },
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
    defaultFacing: 1,
    mouthAnchor: { x: 0.875, y: 0.362, skin: '#D8A776' },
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
    defaultFacing: 1,
    mouthAnchor: { x: 0.875, y: 0.362, skin: '#D8A776' },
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
    defaultFacing: 1,
    mouthAnchor: { x: 0.875, y: 0.362, skin: '#D8A776' },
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
    defaultFacing: 1,
    mouthAnchor: { x: 0.875, y: 0.362, skin: '#D8A776' },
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
    defaultFacing: 1,
    mouthAnchor: { x: 0.875, y: 0.362, skin: '#D8A776' },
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
    defaultFacing: 1,
    mouthAnchor: { x: 0.86, y: 0.44, skin: '#D8A776' },
  },
  // === FARHAN (ফারহান) 12-Frame 4x3 PNG Sprite Sheets ===
  {
    id: 'farhan_walk_cycle',
    name: 'ফারহান হাঁটছে / কথা বলছে (১২-ফ্রেম PNG)',
    keywords: ['farhan', 'walk', 'cycle', 'ফারহান', 'হাঁট', 'হাঁটছে', 'হেঁটে', 'কথা', 'talk', 'idle'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/farhan_walk_cycle.png',
    cols: 4,
    rows: 3,
    frameCount: 12,
    fps: 10,
    defaultFacing: 1,
    mouthAnchor: { x: 0.515, y: 0.208, widthScale: 0.9, heightScale: 0.85, skin: '#C5835F' },
  },
  {
    id: 'farhan_run_cycle',
    name: 'ফারহান দৌড়াচ্ছে / পালাচ্ছে (১২-ফ্রেম PNG)',
    keywords: ['farhan', 'run', 'cycle', 'flee', 'escape', 'ফারহান', 'দৌড়', 'দৌড়াচ্ছে', 'পালা', 'ভাগ', 'তাড়া'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/farhan_run_cycle.png',
    cols: 4,
    rows: 3,
    frameCount: 12,
    fps: 12,
    defaultFacing: 1,
    mouthAnchor: { x: 0.568, y: 0.215, widthScale: 0.9, heightScale: 0.85, skin: '#C5835F' },
  },
  {
    id: 'farhan_scared_reaction',
    name: 'ফারহান ভয় পেয়েছে / চমকে গেছে (১২-ফ্রেম PNG)',
    keywords: ['farhan', 'scared', 'reaction', 'shocked', 'surprised', 'jump', 'ফারহান', 'ভয়', 'চমকে', 'অবাক', 'বাঁচাও', 'লাফ'],
    category: 'sprite_actor',
    format: 'png_spritesheet',
    source: 'builtin',
    url: '/assets/actors/farhan_scared_reaction.png',
    cols: 4,
    rows: 3,
    frameCount: 12,
    fps: 10,
    defaultFacing: 1,
    mouthAnchor: { x: 0.51, y: 0.33, widthScale: 0.95, heightScale: 0.9, skin: '#C5835F' },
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
      const isVideoFile =
        category === 'sprite_actor' && ['.webm', '.mp4', '.mov'].includes(ext);
      const allowedImageExtensions =
        category === 'sprite_actor'
          ? ['.svg', '.png']
          : ['.svg', '.png', '.webp', '.jpg', '.jpeg'];
      if (!allowedImageExtensions.includes(ext) && !isVideoFile) continue;
      const stem = path.basename(entry.name, ext);
      const id = stem.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
      if (builtinIds.has(id)) continue;

      const isSvg = ext === '.svg';
      let cols = 1;
      let rows = 1;
      let frameCount = 1;
      let fps = isVideoFile ? 24 : 1;

      if (category === 'sprite_actor') {
        const gridMatch = stem.match(/_(\d+)x(\d+)(?:_|$)/i);
        if (gridMatch) {
          cols = Math.max(1, Math.min(16, Number(gridMatch[1]) || 4));
          rows = Math.max(1, Math.min(8, Number(gridMatch[2]) || 1));
          frameCount = cols * rows;
          fps = 7;
        } else if (isSvg) {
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
        } else if (ext === '.png') {
          try {
            const fh = await fs.open(path.join(dirPath, entry.name), 'r');
            const hdr = Buffer.alloc(24);
            await fh.read(hdr, 0, 24, 0);
            await fh.close();
            if (hdr.toString('ascii', 1, 4) === 'PNG') {
              const pw = hdr.readUInt32BE(16);
              const ph = hdr.readUInt32BE(20);
              const ratio = ph > 0 ? pw / ph : 0;
              if (pw >= 1400 && ratio >= 3.3) {
                cols = 8;
                rows = 1;
                frameCount = 8;
                fps = 8;
              } else if (pw >= 900 && ph >= 440 && ratio >= 1.55 && ratio <= 2.15) {
                cols = 4;
                rows = 2;
                frameCount = 8;
                fps = 8;
              } else if (pw >= 900 && ph >= 650 && ratio >= 1.24 && ratio <= 1.46) {
                cols = 4;
                rows = 3;
                frameCount = 12;
                fps = 10;
              } else if (pw >= 900 && ratio >= 2.35 && ratio < 3.3) {
                cols = 4;
                rows = 1;
                frameCount = 4;
                fps = 7;
              }
            }
          } catch {
            // ignore unreadable header
          }
        } else if (stem.toLowerCase().includes('spritesheet')) {
          cols = 4;
          rows = 1;
          frameCount = 4;
          fps = 7;
        }
      }

      const format: HybridAssetMeta['format'] =
        isVideoFile
          ? ext === '.mp4' || ext === '.mov'
            ? 'mp4'
            : 'webm'
          : category === 'sprite_actor' && frameCount > 1
            ? isSvg
              ? 'svg_spritesheet'
              : 'png_spritesheet'
            : isSvg
              ? 'svg'
              : 'png';

      const displayName = stem.replace(/[_-]+/g, ' ').replace(/\b\d+x\d+\b/g, '').trim();
      const baseKw = displayName.toLowerCase().split(/\s+/).filter(Boolean);
      const actorAliasExtra: string[] = [];
      if (baseKw.some((w) => ['cow', 'cattle', 'bull'].includes(w))) actorAliasExtra.push('গরু');
      if (baseKw.some((w) => ['goat'].includes(w))) actorAliasExtra.push('ছাগল');
      if (baseKw.some((w) => ['farhan', 'boy'].includes(w))) actorAliasExtra.push('ফারহান');
      if (baseKw.some((w) => ['charge', 'charging', 'attack', 'butt', 'angry'].includes(w))) {
        actorAliasExtra.push('গুঁতো', 'তেড়ে', 'তাড়া', 'দৌড়ানি', 'আক্রমণ', 'রাগ', 'দৌড়', 'run', 'chase', 'attack', 'angry');
      }
      if (baseKw.some((w) => ['walk', 'walking'].includes(w))) {
        actorAliasExtra.push('হাঁট', 'হাঁটছে', 'হেঁটে', 'কথা', 'talk', 'idle');
      }
      if (baseKw.some((w) => ['run', 'running', 'flee'].includes(w))) {
        actorAliasExtra.push('দৌড়', 'দৌড়াচ্ছে', 'পালা', 'ভাগ', 'তাড়া', 'flee', 'escape');
      }
      results.push({
        id,
        name: displayName || id,
        keywords: Array.from(new Set([...baseKw, ...actorAliasExtra])),
        category,
        format,
        source: 'folder',
        url: `${urlPrefix}/${encodeURIComponent(entry.name)}`,
        cols,
        rows,
        frameCount,
        fps,
        ...(isVideoFile ? { chromaKey: 'auto' as const } : {}),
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
  const existingBuiltins = (
    await Promise.all(
      BUILTIN_ASSET_DEFS.map(async (def) => {
        const rel = def.url.replace(/^\/+/, '');
        const diskPath = path.resolve(__dirname, 'public', rel);
        try {
          await fs.access(diskPath);
          return def;
        } catch {
          return null;
        }
      })
    )
  ).filter((item): item is HybridAssetMeta => item !== null);

  const builtinIds = new Set(existingBuiltins.map((a) => a.id));
  const [
    folderBgs,
    folderActors,
    folderRootActors,
    folderSongs,
    folderBgm,
    folderSfx,
    customAssets,
    actorManifest,
  ] = await Promise.all([
    scanFolderAssets(PUBLIC_BACKGROUNDS_DIR, 'background', '/assets/backgrounds', builtinIds),
    scanFolderAssets(PUBLIC_ACTORS_DIR, 'sprite_actor', '/assets/actors', builtinIds),
    scanFolderAssets(PUBLIC_ASSETS_ROOT, 'sprite_actor', '/assets', builtinIds),
    scanAudioFolderAssets(PUBLIC_AUDIO_SONGS_DIR, 'audio_song', '/assets/audio/songs'),
    scanAudioFolderAssets(PUBLIC_AUDIO_BGM_DIR, 'audio_bgm', '/assets/audio/bgm'),
    scanAudioFolderAssets(PUBLIC_AUDIO_SFX_DIR, 'audio_sfx', '/assets/audio/sfx'),
    readCustomAssetsIndex(),
    readActorAssetManifest(),
  ]);

  const discoveredActorsByFile = new Map(
    folderActors.map((asset) => [
      decodeURIComponent(asset.url.slice(asset.url.lastIndexOf('/') + 1)),
      asset,
    ])
  );
  const discoveredActorIdOwners = new Map(
    folderActors.map((asset) => [
      asset.id.toLowerCase(),
      decodeURIComponent(asset.url.slice(asset.url.lastIndexOf('/') + 1)),
    ])
  );
  const normalizedBuiltinIds = new Set(
    Array.from(builtinIds, (id) => id.toLowerCase())
  );
  const manifestIds = new Set<string>();
  const manifestActors = actorManifest.map((entry) => {
    const asset = discoveredActorsByFile.get(entry.fileName);
    if (!asset) {
      throw new Error(
        `Actor asset manifest references missing file: ${entry.fileName}`
      );
    }
    const idKey = entry.id.toLowerCase();
    const existingOwner = discoveredActorIdOwners.get(idKey);
    if (
      normalizedBuiltinIds.has(idKey) ||
      manifestIds.has(idKey) ||
      (existingOwner !== undefined && existingOwner !== entry.fileName)
    ) {
      throw new Error(`Actor asset manifest has a conflicting id: ${entry.id}`);
    }
    manifestIds.add(idKey);
    return {
      ...asset,
      id: entry.id,
      name: entry.name,
      keywords: Array.from(new Set([...asset.keywords, ...entry.keywords])),
      cols: entry.cols,
      rows: entry.rows,
      frameCount: entry.frameCount,
      fps: entry.fps,
      ...(entry.mouthAnchor ? { mouthAnchor: entry.mouthAnchor } : {}),
    };
  });
  const manifestFileNames = new Set(actorManifest.map((entry) => entry.fileName));
  const resolvedFolderActors = [
    ...manifestActors,
    ...folderActors.filter((asset) => {
      const fileName = decodeURIComponent(asset.url.slice(asset.url.lastIndexOf('/') + 1));
      return !manifestFileNames.has(fileName);
    }),
  ];

  const byId = new Map<string, HybridAssetMeta>();
  for (const a of existingBuiltins) byId.set(a.id, a);
  for (const a of folderBgs) byId.set(a.id, a);
  for (const a of resolvedFolderActors) byId.set(a.id, a);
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
  const randSuffix = Math.random().toString(36).slice(2, 6);
  const id = slugBase
    ? `${slugBase}_${Date.now().toString(36).slice(-4)}_${randSuffix}`
    : `ai_${Date.now().toString(36)}_${randSuffix}`;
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
            : ext === '.webm'
              ? 'video/webm'
              : ext === '.mp4'
                ? 'video/mp4'
                : ext === '.mov'
                  ? 'video/quicktime'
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
        error: 'আপলোড করার জন্য একটি SVG, PNG, WebM, MP4, MP3 অথবা WAV ফাইল নির্বাচন করুন।',
      });
    }
    const origExt = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    const isSvg = origExt === '.svg' || mime.includes('svg');
    const isRaster =
      ['.png', '.webp', '.jpg', '.jpeg'].includes(origExt) ||
      ['image/png', 'image/webp', 'image/jpeg'].includes(mime);
    const isVideo =
      ['.webm', '.mp4', '.mov'].includes(origExt) || mime.startsWith('video/');
    const isAudio =
      ['.mp3', '.wav', '.ogg', '.m4a'].includes(origExt) || mime.startsWith('audio/');

    if (!isSvg && !isRaster && !isVideo && !isAudio) {
      return res.status(400).json({
        error:
          'শুধুমাত্র .svg, .png, .webp, .jpg, .webm, .mp4, .mp3, .wav, .ogg অথবা .m4a ফাইল আপলোড করা যাবে।',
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
      chromaKey = 'auto',
    } = req.body ?? {};

    const cleanCategory: HybridAssetMeta['category'] = isAudio
      ? category === 'audio_bgm' || category === 'audio_sfx' || category === 'audio_song'
        ? category
        : 'audio_song'
      : isVideo
        ? 'sprite_actor'
        : category === 'background'
          ? 'background'
          : category === 'prop'
            ? 'prop'
            : 'sprite_actor';

    const hasPngSignature =
      file.buffer.length >= 8 &&
      file.buffer.subarray(0, 8).equals(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      );
    if (
      cleanCategory === 'sprite_actor' &&
      !isVideo &&
      !isSvg &&
      (origExt !== '.png' || !hasPngSignature)
    ) {
      return res.status(400).json({
        error: 'স্বচ্ছতা অক্ষত রাখতে অ্যাক্টর spritesheet অবশ্যই আসল PNG ফাইল হতে হবে।',
      });
    }

    const parsedCols = isVideo ? 1 : Math.max(1, Math.min(16, Number(cols) || 1));
    const parsedRows = isVideo ? 1 : Math.max(1, Math.min(8, Number(rows) || 1));
    const parsedFrames = isVideo ? 1 : Math.max(1, Math.min(64, Number(frameCount) || parsedCols * parsedRows));
    const parsedFps = isVideo ? 24 : Math.max(1, Math.min(24, Number(fps) || 7));
    const cleanChromaKey: HybridAssetMeta['chromaKey'] =
      chromaKey === 'green' || chromaKey === 'white' || chromaKey === 'none'
        ? chromaKey
        : 'auto';

    const baseName = String(
      name || path.basename(file.originalname, origExt) || 'custom_asset'
    ).trim();
    const slug = baseName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32);
    const randSuffix = Math.random().toString(36).slice(2, 6);
    const id = `${slug || 'asset'}_${Date.now().toString(36).slice(-5)}_${randSuffix}`;
    const safeExt = isSvg
      ? '.svg'
      : isVideo
        ? origExt === '.mp4' || mime.includes('mp4')
          ? '.mp4'
          : origExt === '.mov' || mime.includes('quicktime')
            ? '.mp4'
            : '.webm'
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
    const format: HybridAssetMeta['format'] = isVideo
      ? safeExt === '.mp4'
        ? 'mp4'
        : 'webm'
      : isAudio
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
        ? {
            cols: parsedCols,
            rows: parsedRows,
            frameCount: parsedFrames,
            fps: parsedFps,
            ...(isVideo ? { chromaKey: cleanChromaKey } : {}),
          }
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
    if (
      !parsed ||
      !Array.isArray(parsed.scenes) ||
      parsed.scenes.length === 0 ||
      parsed.scenes.length > 24
    ) {
      throw new Error('Invalid video response: scenes are missing or out of bounds.');
    }
    if (!parsed || !Array.isArray(parsed.panels) || parsed.panels.length === 0) {
      throw new Error('Invalid comic response: panels are missing.');
    }
    const allowedExpressions = new Set([
      'happy',
      'laughing',
      'shocked',
      'angry',
      'deadplan',
      'deadpan',
      'confused',
      'crying',
      'smug',
      'wink',
    ]);
    const allowedPoses = new Set([
      'standing',
      'pointing',
      'facepalm',
      'hands_up',
      'shrugging',
      'holding_phone',
      'holding_tea',
      'sitting_desk',
      'running',
    ]);
    const allowedProps = new Set([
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
    ]);
    const sanitizedPanels = (Array.isArray(parsed.panels) ? parsed.panels : [])
      .slice(0, panelCount)
      .map((p: Record<string, unknown>, idx: number) => ({
        ...p,
        panelIndex: idx,
        captionTop: normalizeScriptActors(String(p.captionTop || '')).trim().slice(0, 70),
        sceneProp: allowedProps.has(String(p.sceneProp)) ? p.sceneProp : 'none',
        moodFx: allowedProps.has(String(p.moodFx)) ? p.moodFx : 'none',
        characters: (Array.isArray(p.characters) ? p.characters : []).slice(0, 2).map(
          (c: Record<string, unknown>) => {
            const cid = resolveCanonicalCharacterId(String(c?.id || c?.name || 'farhan'));
            const expression = String(c?.expression || 'happy');
            const pose = String(c?.pose || 'standing');
            const speech = normalizeScriptActors(String(c?.speech || '')).trim();
            return {
              ...c,
              id: cid,
              name: getCharacterDisplayName(cid),
              side: c?.side === 'left' || c?.side === 'right' || c?.side === 'center'
                ? c.side
                : cid === 'farhan'
                  ? 'left'
                  : 'right',
              expression: allowedExpressions.has(expression) ? expression : 'happy',
              pose: allowedPoses.has(pose) ? pose : 'standing',
              speech: speech.slice(0, 56),
            };
          }
        ).filter((c: Record<string, unknown>) =>
          typeof c.id === 'string' && ['farhan', 'cow', 'goat'].includes(c.id)
        ),
      }));

    while (sanitizedPanels.length < panelCount) {
      const idx = sanitizedPanels.length;
      sanitizedPanels.push({
        panelIndex: idx,
        captionTop: idx === panelCount - 1 ? 'শেষে যা হলো...' : 'তারপর...',
        sceneProp: idx === panelCount - 1 ? 'exclamation' : 'none',
        moodFx: idx === panelCount - 1 ? 'sparkles' : 'none',
        characters: [
          {
            id: 'farhan',
            name: 'ফারহান',
            side: 'left',
            expression: 'happy',
            pose: 'standing',
            speech: 'দারুণ ব্যাপার!',
          },
          {
            id: 'cow',
            name: 'গরু',
            side: 'right',
            expression: 'laughing',
            pose: 'pointing',
            speech: 'হাম্বা! হাহাহা!',
          },
        ],
      });
    }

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
          ['svg', 'png', 'png_spritesheet', 'svg_spritesheet', 'webm', 'mp4', 'mp3', 'wav', 'ogg', 'm4a'].includes(
            rawFmt
          )
            ? rawFmt
            : 'png_spritesheet'
        ) as HybridAssetMeta['format'];
        const rawChroma = String(ca.chromaKey || 'auto');
        const chromaKey: HybridAssetMeta['chromaKey'] =
          rawChroma === 'green' || rawChroma === 'white' || rawChroma === 'none'
            ? rawChroma
            : 'auto';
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
          ...(fmt === 'webm' || fmt === 'mp4' ? { chromaKey } : {}),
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
    // 100% SCRIPT-DRIVEN BEAT-BY-BEAT LOCAL DIRECTOR (ZERO HARDCODED TEMPLATES)
    // =========================================================================
    const BILINGUAL_ACTION_SYNONYMS: Array<[RegExp, string[]]> = [
      [/(নাচ|নাচছে|ড্যান্স|\bdanc)/i, ['dance', 'dancing', 'নাচ', 'নাচছে', 'party']],
      [/(ঘুম|ঘুমা|নিদ্রা|\bsleep)/i, ['sleep', 'sleeping', 'nap', 'ঘুম', 'ঘুমা']],
      [/(হাস|খুশি|আনন্দ|\blaugh|\bsmile|\bhappy)/i, ['laugh', 'laughing', 'smile', 'happy', 'হাস', 'খুশি']],
      [/(কান্না|কাঁদ|\bcry|\bweep)/i, ['cry', 'crying', 'sad', 'কান্না', 'কাঁদ']],
      [/(বস|শুয়ে|বিশ্রাম|\bsit|\blie|\brest)/i, ['sit', 'lie', 'rest', 'বস', 'শুয়ে', 'বিশ্রাম']],
      [/(দৌড়|পালা|ভাগ|তাড়া|ছুট|\brun|\bflee|\bchas|\bcharg)/i, ['run', 'running', 'flee', 'chase', 'charge', 'দৌড়', 'পালা', 'তাড়া', 'গুঁতো']],
      [/(লাফ|উড়|\bjump|\bleap|\bfly)/i, ['jump', 'jumping', 'leap', 'fly', 'লাফ', 'উড়']],
      [/(রাগ|রেগে|গুঁতো|তেড়ে|\bangry|\bmad|\bbutt|\bcharg)/i, ['angry', 'mad', 'rage', 'butt', 'charge', 'রাগ', 'রেগে', 'গুঁতো', 'তেড়ে']],
      [/(ভয়|চমক|অবাক|আতঙ্ক|\bscared|\bshock|\bsurpris)/i, ['scared', 'surprised', 'shocked', 'fear', 'ভয়', 'অবাক']],
      [/(খাই|খাচ্ছে|ঘাস|খাবার|\beat|\bgraz)/i, ['eat', 'eating', 'grazing', 'খাই', 'খাচ্ছে', 'ঘাস']],
      [/(কথা|বল|ডাক|হাম্বা|মে-এ্যা|\btalk|\bspeak|\bmoo|\bbleat)/i, ['talk', 'talking', 'moo', 'bleat', 'কথা', 'ডাক']],
      [/(হাঁট|হেঁটে|চলা|\bwalk)/i, ['walk', 'walking', 'হাঁট', 'হেঁটে']],
      [/(সাইকেল|বাইক|গাড়ি|নৌকা|\bbike|\bcycle|\bcar|\bboat|\bride|\bdriv)/i, ['cycle', 'bike', 'ride', 'car', 'boat', 'drive', 'সাইকেল', 'গাড়ি', 'নৌকা']],
      [/(ছাতা|বৃষ্টি|\bumbrella|\brain)/i, ['umbrella', 'rain', 'ছাতা', 'বৃষ্টি']],
      [/(পড়ে|আছাড়|ধপাস|\bfall|\btrip)/i, ['fall', 'falling', 'trip', 'পড়ে', 'আছাড়']],
    ];

    const expandBilingualQueryTokens = (rawText: string): string => {
      let expanded = rawText
        .toLowerCase()
        .replace(/গুরু/g, 'গরু')
        .replace(/রফু|রাফু/g, 'ফারহান')
        .replace(/গুতু/g, 'গুঁতো')
        .replace(/দোড়ানি/g, 'দৌড়ানি');
      for (const [pat, syns] of BILINGUAL_ACTION_SYNONYMS) {
        if (pat.test(expanded)) {
          expanded += ` ${syns.join(' ')}`;
        }
      }
      return expanded;
    };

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

      const rawDisplayScript = normalizeScriptActors(
        sourceScript || sourceHint || 'ফারহান, গরু ও ছাগল সবুজ মাঠে কথা বলছে'
      )
        .replace(/গুতু/g, 'গুঁতো')
        .replace(/দোড়ানি/g, 'দৌড়ানি')
        .replace(/হাঠতে/g, 'হাঁটতে')
        .trim();

      const normFull = normalizeScript(rawDisplayScript);
      const normLow = normFull.toLowerCase();

      const hasExplicitLocationCue = (clause: string): boolean =>
        /(মাঠ|ঘাস|চারণ|ক্ষেত|বাগান|গ্রাম|বাড়ি|উঠান|কুঁড়েঘর|রাস্তা|সড়ক|মেঠোপথ|(?<![\u0980-\u09FF])পথ(?:ে|ঘাট|ঘাটে)?(?![\u0980-\u09FF])|নদী|পুকুর|ঘাট|নৌকা|বাজার|(?<![\u0980-\u09FF])হাট(?:ে|বাজার|বাজারে)?(?![\u0980-\u09FF])|দোকান|(?<![\u0980-\u09FF])(?:চা|চায়ের\s*(?:দোকান|টং)|টি[\s-]*স্টল|টং(?:\s*দোকান)?)(?![\u0980-\u09FF])|(?<![\u0980-\u09FF])রাত(?:ে|ের)?(?![\u0980-\u09FF])|সন্ধ্যা|অন্ধকার|বৃষ্টি|ঝড়|আকাশ|অফিস|স্কুল|মরুভূমি|\bfield\b|\bmeadow\b|\bvillage\b|\broad\b|\bstreet\b|\briver\b|\bpond\b|\bmarket\b|\bbazar\b|\btea\b|\bnight\b|\brain\b|\bstorm\b|\boffice\b|\bdesert\b)/i.test(
          clause
        );

      const pickBgId = (clause: string, fallbackBg = 'feild'): string => {
        const q = `${clause}`.toLowerCase().replace(/গুরু/g, 'গরু');
        if (!hasExplicitLocationCue(q) && fallbackBg) {
          return fallbackBg;
        }
        const mentionsMeadow = /(মাঠ|ঘাস|চারণ|ক্ষেত|বাগান|field|feild|meadow|grass)/.test(q);
        const mentionsVillageRoad =
          /(রাস্তা|সড়ক|মেঠোপথ|(?<![\u0980-\u09FF])পথ(?:ে|ঘাট|ঘাটে)?(?![\u0980-\u09FF])|road|path)/.test(q);
        const mentionsVillageHut = /(গ্রাম|বাড়ি|উঠান|কুঁড়েঘর|village|rural|home)/.test(q);
        if (/((?<![\u0980-\u09FF])রাত(?:ে|ের)?(?![\u0980-\u09FF])|অন্ধকার|চাঁদ|সন্ধ্যা|\bnight\b)/.test(q)) {
          return 'street_night';
        }
        if (/(বৃষ্টি|ঝড়|মেঘ|বজ্র|\brain\b|\bstorm\b)/.test(q)) return 'rain_storm';
        if (/(নদী|পুকুর|ঘাট|নৌকা|পানি|\briver\b|\bpond\b|\bboat\b)/.test(q)) return 'river_ghat';
        if (/(?<![\u0980-\u09FF])(?:চা|চায়ের\s*(?:দোকান|টং)|টি[\s-]*স্টল|টং(?:\s*দোকান)?)(?![\u0980-\u09FF])|\btea\b/.test(q)) {
          return 'tea_stall_day';
        }
        if (/(বাজার|(?<![\u0980-\u09FF])হাট(?:ে|বাজার|বাজারে)?(?![\u0980-\u09FF])|দোকান|\bbazar\b|\bmarket\b|\bshop\b)/.test(q)) {
          return 'bazar_street';
        }
        if (/(অফিস|স্কুল|ক্লাস|\boffice\b|\bschool\b)/.test(q)) return 'office_drama';
        if (/(মরুভূমি|রোদ|\bdesert\b)/.test(q)) return 'desert_sun';

        let bestId = '';
        let bestScore = 0;
        for (const bg of bgCatalog) {
          let score = 0;
          const idLow = bg.id.toLowerCase();
          if (q.includes(idLow)) score += 9;
          for (const kw of bg.keywords) {
            const k = kw.toLowerCase().trim();
            if (k.length >= 2 && q.includes(k)) {
              score += bg.source !== 'builtin' ? 8 : 5;
            }
          }
          for (const w of bg.name.toLowerCase().split(/[\s,_\-।()]+/)) {
            if (w.length >= 2 && q.includes(w)) {
              score += bg.source !== 'builtin' ? 6 : 3;
            }
          }
          if (bg.id === 'village' && (mentionsVillageHut || mentionsVillageRoad)) score += 6;
          if (bg.id === 'feild' && mentionsMeadow && !mentionsVillageRoad) score += 5;
          if (bg.id === 'village_road' && mentionsVillageRoad) score += 2;
          if (bg.format === 'png') score += 3;
          if (score > bestScore) {
            bestScore = score;
            bestId = bg.id;
          }
        }
        if (bestId && bestScore >= 4) return bestId;
        if (mentionsVillageRoad) return 'village';
        if (mentionsMeadow) return 'feild';
        if (mentionsVillageHut) return 'village';
        return fallbackBg;
      };

      const pickExistingActorAsset = (
        actorId: CanonicalActorId,
        preferredIds: string[]
      ): HybridAssetMeta | undefined => {
        for (const pid of preferredIds) {
          const found = spriteCatalog.find((s) => s.id.toLowerCase() === pid.toLowerCase());
          if (found) return found;
        }
        const actorAssets = spriteCatalog.filter((sp) => {
          const ident = `${sp.id} ${sp.name} ${sp.keywords.join(' ')}`.toLowerCase();
          return tryResolveActorId(ident) === actorId;
        });
        if (actorAssets.length === 0) return undefined;
        return (
          actorAssets.find((a) => /(walk|eat|talk|idle|sit)/i.test(a.id)) || actorAssets[0]
        );
      };

      const pickSpriteForActorInBeat = (
        actorId: CanonicalActorId,
        beatQuery: string,
        isMoving: boolean,
        isSpeaking: boolean,
        actionName: string,
        exprName: string
      ): HybridAssetMeta | undefined => {
        const expandedQ = expandBilingualQueryTokens(`${beatQuery} ${actionName} ${exprName}`);
        const bareActorWords = new Set(['farhan', 'cow', 'goat', 'ফারহান', 'গরু', 'ছাগল', 'boy', 'rafu', 'video', 'clip']);

        // 1. Score ALL non-builtin (custom/folder/video/AI) sprites belonging to this actor first!
        let bestCustom: HybridAssetMeta | undefined;
        let bestCustomScore = 0;
        for (const sp of spriteCatalog) {
          if (sp.source === 'builtin') continue;
          const spIdentity = `${sp.id} ${sp.name} ${sp.keywords.join(' ')}`.toLowerCase();
          const spActor = tryResolveActorId(spIdentity);
          if (spActor && spActor !== actorId) continue;

          let score = 0;
          if (sp.id.length >= 3 && expandedQ.includes(sp.id.toLowerCase())) score += 20;
          for (const kw of sp.keywords) {
            const k = kw.toLowerCase().replace(/গুরু/g, 'গরু').trim();
            if (k.length < 2) continue;
            if (expandedQ.includes(k)) {
              score += bareActorWords.has(k) ? 1 : 11;
            }
          }
          for (const w of sp.name.toLowerCase().split(/[\s,_\-।()]+/)) {
            if (w.length >= 2 && expandedQ.includes(w)) {
              score += bareActorWords.has(w) ? 1 : 7;
            }
          }
          if (score >= 7 && score > bestCustomScore) {
            bestCustomScore = score;
            bestCustom = sp;
          }
        }
        if (bestCustom) return bestCustom;

        // 2. Pick best existing asset from live spriteCatalog
        if (actorId === 'cow') {
          if (/(বস|বসে|শুয়ে|বিশ্রাম|ঘুম|\bsit|\blie|\brest|\bsleep)/.test(expandedQ)) {
            return pickExistingActorAsset('cow', ['cow_sit_lie_down', 'cow_walk_cycle']);
          }
          if (
            (isMoving || actionName === 'chasing' || actionName === 'run') &&
            /(দৌড়|তাড়া|দৌড়ানি|পালা|ভাগ|ছুট|\brun|\bchas|\bflee|\bcharg)/.test(expandedQ)
          ) {
            return pickExistingActorAsset('cow', ['cow_run_cycle', 'cow_attack_', 'cow_walk_cycle']);
          }
          if (/(রাগ|রেগে|গুঁতো|তেড়ে|আক্রমণ|\bangry|\bmad|\bbutt|\battack)/.test(expandedQ) || exprName === 'angry') {
            return pickExistingActorAsset('cow', ['cow_attack_', 'cow_run_cycle', 'cow_walk_cycle']);
          }
          if (/(দৌড়|তাড়া|দৌড়ানি|পালা|ভাগ|ছুট|\brun|\bchas|\bflee|\bcharg)/.test(expandedQ)) {
            return pickExistingActorAsset('cow', ['cow_run_cycle', 'cow_attack_', 'cow_walk_cycle']);
          }
          if (isSpeaking || isMoving || /(হাম্বা|ডাক|বল|কথা|হাঁট|হেঁটে|ঘাস|\bmoo|\btalk|\bspeak|\bwalk|\beat)/.test(expandedQ)) {
            return pickExistingActorAsset('cow', ['cow_walk_cycle', 'cow_run_cycle', 'cow_attack_']);
          }
          return pickExistingActorAsset('cow', ['cow_walk_cycle', 'cow_run_cycle', 'cow_attack_']);
        }

        if (actorId === 'goat') {
          if (/(বস|বসে|শুয়ে|বিশ্রাম|ঘুম|\bsit|\blie|\brest|\bsleep)/.test(expandedQ)) {
            return pickExistingActorAsset('goat', ['goat_sit_lie_down', 'goat_eating', 'goat_walk']);
          }
          if (
            (isMoving || actionName === 'run' || actionName === 'flee' || actionName === 'chasing') &&
            /(দৌড়|পালা|ভাগ|তাড়া|ছুট|\brun|\bflee|\bchas)/.test(expandedQ)
          ) {
            return pickExistingActorAsset('goat', ['goat_run', 'goat_angry', 'goat_walk']);
          }
          if (
            /(ভয়|চমক|অবাক|আতঙ্ক|বাঁচাও|বাচাও|\bscared|\bshock|\bsurpris)/.test(expandedQ) ||
            ['shocked', 'crying'].includes(exprName)
          ) {
            return pickExistingActorAsset('goat', ['goat_scared', 'goat_talking', 'goat_walk']);
          }
          if (/(রাগ|রেগে|গুঁতো|\bangry|\bmad)/.test(expandedQ) || exprName === 'angry') {
            return pickExistingActorAsset('goat', ['goat_angry', 'goat_run', 'goat_walk']);
          }
          if (isSpeaking && !isMoving) {
            return pickExistingActorAsset('goat', ['goat_talking', 'goat_walk', 'goat_eating']);
          }
          if ((actionName === 'grazing' || /(ঘাস|খা[ইচছ]্?ছ|\beat|\bgraz)/.test(expandedQ)) && !isMoving) {
            return pickExistingActorAsset('goat', ['goat_eating', 'goat_walk']);
          }
          if (isMoving || /(হাঁট|হেঁটে|হেটে|যা[চছ]্ছ|আস|\bwalk)/.test(expandedQ)) {
            return pickExistingActorAsset('goat', ['goat_walk', 'goat_eating']);
          }
          return pickExistingActorAsset('goat', ['goat_walk', 'goat_eating']);
        }

        // Farhan — check active run/flee BEFORE stationary scared reaction so "(দৌড়ে পালাবে)" uses run cycle!
        if (
          (isMoving || actionName === 'flee' || actionName === 'run' || /(দৌড়|পালা|ভাগ|ছুট|\brun|\bflee|\bescape)/.test(expandedQ)) &&
          /(দৌড়|পালা|ভাগ|তাড়া|ছুট|\brun|\bflee|\bchas|\bescape)/.test(expandedQ)
        ) {
          return pickExistingActorAsset('farhan', ['farhan_run_cycle', 'farhan_walk_cycle', 'farhan_scared_reaction']);
        }
        if (
          /(ভয়|চমক|অবাক|আতঙ্ক|কান্না|কাঁদ|বাঁচাও|বাচাও|ওরে|লাফ|উড়|পড়ে|আছাড়|ধপাস|\bscared|\bshock|\bsurpris|\bcry|\bjump|\bleap|\bfall|\btrip)/.test(expandedQ) ||
          ['shocked', 'crying', 'confused'].includes(exprName)
        ) {
          return pickExistingActorAsset('farhan', ['farhan_scared_reaction', 'farhan_run_cycle', 'farhan_walk_cycle']);
        }
        return pickExistingActorAsset('farhan', ['farhan_walk_cycle', 'farhan_run_cycle', 'farhan_scared_reaction']);
      };

      const defaultVoiceFxByActor: Record<CanonicalActorId, string> = {
        farhan: 'normal',
        cow: 'dramatic_boss',
        goat: 'cartoon_high',
      };

      const extractStageAndSpeech = (rawBeat: string) => {
        const parsedLine = parseDialogueSpeaker(rawBeat);
        const quoteMatch = rawBeat.match(/[“"‘']([^”"’'\n]{2,140})[”"’']/);
        const explicitQuote = quoteMatch?.[1] ? normalizeScriptActors(quoteMatch[1].trim()) : '';

        // Strip quoted dialogue before scanning stage actors & locations so spoken words like "ঘাস খাওয়া কেমন হয়েছে" don't switch background or spawn extra actors!
        let stageRaw = rawBeat.replace(/[()[\]]/g, ' ').trim();
        if (parsedLine.hasSpeakerPrefix) {
          const colonIdx = rawBeat.search(/(?::|：|—|–|\s-\s)/);
          const prefixRaw = colonIdx !== -1 ? rawBeat.slice(0, colonIdx) : parsedLine.speakerLabel || rawBeat;
          stageRaw = [prefixRaw, parsedLine.stageDirections || ''].filter(Boolean).join(' ').trim();
        } else if (quoteMatch) {
          stageRaw = rawBeat.replace(quoteMatch[0], ' ').replace(/[()[\]]/g, ' ').trim();
        }

        const speechVerbRegex =
          /^(.*?)(\s+(?:বলে\s*উঠল|হাসতে\s*হাসতে\s*বলল|হেসে\s*বলল|ভয়ে\s*বলল|রেগে\s*বলল|জিজ্ঞেস\s*করল|উত্তর\s*দিল|চিৎকার\s*করে\s*বলল|চেঁচিয়ে\s*(?:বলল|উঠল)|ডাক\s*দিল|বলল|বললো|ডাকল|গাইল|গাইছে|সুর\s*ধরল|said|asked|shouted|yelled|sang))(?:[:,\-]|\s+|$)(.*)$/i;

        let indirectSpeech = '';
        let indirectSpeakerHint = '';
        const verbMatch = !parsedLine.hasSpeakerPrefix && !explicitQuote ? stageRaw.match(speechVerbRegex) : null;
        if (verbMatch) {
          indirectSpeakerHint = verbMatch[1] || '';
          const afterVerb = normalizeScriptActors((verbMatch[3] || '').replace(/^[,:।\s-]+/, '').trim());
          stageRaw = `${indirectSpeakerHint} ${verbMatch[2]}`;
          if (afterVerb.length >= 2 && !/^(আর|এবং|তারপর|তখন|যে)\s*$/.test(afterVerb)) {
            indirectSpeech = afterVerb.replace(/^যে\s+/, '').trim();
          }
        }

        const stageNorm = normalizeScript(stageRaw);
        const stageMentioned = detectMentionedActors(stageNorm);
        const fullNorm = normalizeScript(rawBeat);
        const fallbackMentioned = detectMentionedActors(fullNorm);
        const beatMentioned = parsedLine.hasSpeakerPrefix
          ? stageMentioned.length > 0
            ? stageMentioned
            : parsedLine.speakerId
              ? [parsedLine.speakerId]
              : []
          : stageMentioned.length > 0
            ? stageMentioned
            : fallbackMentioned;

        // If verb had no explicit trailing dialogue clause, infer natural expressive speech from action cue
        let finalSpeech = parsedLine.hasSpeakerPrefix
          ? parsedLine.spokenText
          : explicitQuote || indirectSpeech;

        const beatLow = fullNorm.toLowerCase();
        const hasVocalVerb =
          /(হাম্বা|মে-এ্যা|ম্যা|গান|গাই|সুর|বলল|বললো|জিজ্ঞেস|চিৎকার|চেঁচি|ডাকল|উত্তর|\bsaid\b|\basked\b|\bshouted\b|\bsang\b)/.test(
            beatLow
          );

        if (!finalSpeech && !parsedLine.hasSpeakerPrefix && hasVocalVerb) {
          if (/(হাম্বা|\bmoo)/.test(beatLow)) finalSpeech = 'হাম্বাআআ!';
          else if (/(মে-এ্যা|ম্যা|\bbleat)/.test(beatLow)) finalSpeech = 'মে-এ্যা-এ্যা!';
          else if (/(বাঁচাও|বাচাও|চিৎকার|\bscream)/.test(beatLow)) finalSpeech = 'ওরে বাবা রে, বাঁচাও!';
          else if (/(গান|গাই|সুর|\bsing|\bsong)/.test(beatLow)) finalSpeech = 'লা লা লা, আজ কী মজার দিন!';
        }

        let explicitSpeaker: CanonicalActorId | null = null;
        if (parsedLine.hasSpeakerPrefix && parsedLine.speakerId) {
          explicitSpeaker = parsedLine.speakerId;
        } else if (finalSpeech) {
          const preVerbActors = indirectSpeakerHint ? detectMentionedActors(normalizeScript(indirectSpeakerHint)) : [];
          explicitSpeaker = preVerbActors[0] || beatMentioned[0] || null;
        }

        return {
          parsedLine,
          beatNorm: fullNorm,
          beatLow,
          stageLow: stageNorm.toLowerCase(),
          beatMentioned,
          spokenText: finalSpeech,
          explicitSpeaker,
        };
      };

      // Split user's script cleanly along lines, sentences, and distinct narrative connector clauses (1 to 24 beats)
      const unwrapped = rawDisplayScript.replace(/\r\n/g, '\n').trim();
      const newlineChunks = unwrapped
        .split(/\n+/)
        .map((l) => l.trim())
        .filter(Boolean);

      const beats: string[] = [];
      for (const chunk of newlineChunks) {
        if (parseDialogueSpeaker(chunk).hasSpeakerPrefix) {
          beats.push(chunk);
          continue;
        }
        const sentences = chunk
          .split(/(?<=[।!?;])\s+|[\n।!?;]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        for (const sent of sentences) {
          // Split long multi-event sentences at sequential connectors (, হঠাৎ / , তারপর / , এরপর / এবং তারপর)
          if (sent.length >= 44) {
            const connectorParts = sent
              .split(/\s*(?:,\s*(?=হঠাৎ|তারপর|এরপর|তখন|হঠাত)|,\s+(?=(?:ফারহান|গরু|ছাগল|farhan|cow|goat))|(?:\s+(?:এবং|আর)\s+(?=তারপর|এরপর|হঠাৎ|তখন)))\s*/i)
              .map((p) => p.replace(/^[,\s]+|[,\s]+$/g, '').trim())
              .filter((p) => p.length >= 6);
            if (
              connectorParts.length >= 2 &&
              connectorParts.every((p) => p.split(/\s+/).length >= 2)
            ) {
              beats.push(...connectorParts);
              continue;
            }
          }
          if (sentences.length === 1 && newlineChunks.length === 1 && sent.includes(',')) {
            const parts = sent
              .split(/,+/)
              .map((p) => p.trim())
              .filter((p) => p.length >= 6);
            if (parts.length >= 2 && parts.some((p, i) => i > 0 && detectMentionedActors(p).length > 0)) {
              beats.push(...parts);
              continue;
            }
          }
          beats.push(sent);
        }
      }

      const safeBeats = (beats.length > 0 ? beats : [normFull || 'ফারহান, গরু ও ছাগল']).slice(0, 24);
      const allScriptActors = detectMentionedActors(normFull);
      const initialCast: CanonicalActorId[] =
        allScriptActors.length > 0 ? allScriptActors : ['farhan'];

      const buildCanonicalActor = (opts: {
        actorId: CanonicalActorId;
        spriteId?: string;
        action: string;
        expression: string;
        speech: string;
        voiceEffect: string;
        side: 'left' | 'right' | 'center';
        keyframes: Array<Record<string, unknown>>;
      }): Record<string, unknown> => {
        const resolvedSpriteId =
          opts.spriteId ||
          pickExistingActorAsset(
            opts.actorId,
            opts.actorId === 'cow'
              ? ['cow_walk_cycle', 'cow_run_cycle', 'cow_attack_']
              : opts.actorId === 'goat'
                ? ['goat_walk', 'goat_eating', 'goat_talking']
                : ['farhan_walk_cycle', 'farhan_run_cycle', 'farhan_scared_reaction']
          )?.id;

        return {
          id: opts.actorId,
          name: getCharacterDisplayName(opts.actorId),
          side: opts.side,
          expression: opts.expression,
          action: opts.action,
          prop: 'none',
          speech: opts.speech,
          voiceEffect: opts.voiceEffect,
          kind: resolvedSpriteId ? 'sprite_actor' : 'human_rig',
          ...(resolvedSpriteId ? { spriteAssetId: resolvedSpriteId } : {}),
          keyframes: opts.keyframes,
        };
      };

      const defaultSlotsForCount = (count: number): number[] =>
        count <= 1 ? [0.5] : count === 2 ? [0.27, 0.73] : [0.16, 0.51, 0.84];

      let runningBg = pickBgId(safeBeats[0] || normLow, 'feild');
      let presentActors: CanonicalActorId[] = [];
      const actorLastX = new Map<CanonicalActorId, number>();
      const localScenes: Array<Record<string, unknown>> = [];

      for (let bIdx = 0; bIdx < safeBeats.length; bIdx++) {
        const rawBeat = safeBeats[bIdx];
        const info = extractStageAndSpeech(rawBeat);
        const { parsedLine, beatNorm, beatLow, stageLow, beatMentioned, spokenText, explicitSpeaker } = info;

        const prevBg = runningBg;
        // On Beat 0, use full line to establish initial setting; after Beat 0 ONLY stage narration / bracketed directions can change location, never spoken dialogue words like "ঘাস খাওয়া"!
        runningBg = pickBgId(bIdx === 0 ? `${stageLow} ${beatLow}` : stageLow, runningBg);
        const bgChanged = bIdx > 0 && runningBg !== prevBg;

        const isSoloBeat = /(একা|একাই|নিজেই|একাকী|\balone\b|\bby\s+(?:himself|itself)\b)/.test(stageLow);
        const isExitBeat = /(চলে\s*গেল|চলে\s*যা[চছ]্ছ|পালিয়ে\s*গেল|বেরিয়ে\s*গেল|বিদায়|\bleft\b|\bleaves\b|\bexits\b|\bran\s*away\b)/.test(stageLow);
        const isEntryBeat = /(এলো|আসল|এসে\s*(?:দাঁড়াল|পৌঁছাল|পড়ল)|ঢুকল|প্রবেশ|\benter|\barriv|\bcame|\bappear)/.test(stageLow);
        const groupCueText = parsedLine.hasSpeakerPrefix ? stageLow : `${stageLow} ${beatLow}`;
        const hasGroupCue = /(সবাই|তিনজন|দুজনে|দুজন|দুজনের|একসাথে|সাথে|তারা|ওরা|তাড়া|দৌড়ানি|\bboth\b|\btogether\b|\ball\b)/.test(
          groupCueText
        );
        const hasCompanionStageCue = hasGroupCue || /(সামনে|মুখোমুখি|কাছে|পাশে)/.test(groupCueText);

        const prevPresentSet = new Set(presentActors);

        // Determine chronological cast on stage for THIS beat (never dropping conversation companions on spoken dialogue!)
        let stageActors: CanonicalActorId[];
        if (bIdx === 0) {
          if (beatMentioned.length > 0) {
            stageActors = beatMentioned.slice(0, 3);
          } else if (parsedLine.speakerId) {
            stageActors = [parsedLine.speakerId];
          } else {
            stageActors = [initialCast[0]];
          }
        } else if (isSoloBeat && beatMentioned.length > 0) {
          stageActors = [beatMentioned[0]];
        } else if (bgChanged && !hasCompanionStageCue && beatMentioned.length > 0 && !parsedLine.hasSpeakerPrefix) {
          // New location on pure narration beat without bringing prior offscreen companions
          stageActors = beatMentioned.slice(0, 3);
        } else {
          const merged = new Set<CanonicalActorId>(presentActors);
          if (parsedLine.speakerId) merged.add(parsedLine.speakerId);
          for (const m of beatMentioned) merged.add(m);
          if (merged.size === 0) {
            for (const c of initialCast) merged.add(c);
          }
          stageActors = Array.from(merged).slice(0, 3);
        }

        const newlyEntered = new Set<CanonicalActorId>(
          bIdx > 0 && isEntryBeat
            ? stageActors.filter((id) => !prevPresentSet.has(id) || beatMentioned.includes(id))
            : []
        );

        const defaultSlots = defaultSlotsForCount(stageActors.length);
        const stageCharScale = stageActors.length >= 3 ? 0.86 : 1;

        // Split compound narration into per-actor clauses so multi-actor sentences give each actor their own action/emotion!
        const stageSegments = splitCompoundActorClauses(stageLow);
        const actorClauseMap = new Map<CanonicalActorId, string>();
        let lastSegActors: CanonicalActorId[] = [];
        for (const seg of stageSegments) {
          const segActors = detectMentionedActors(seg);
          const owners = segActors.length > 0 ? segActors : lastSegActors;
          if (segActors.length > 0) lastSegActors = segActors;
          for (const owner of owners) {
            actorClauseMap.set(owner, `${actorClauseMap.get(owner) || ''} ${seg}`.trim());
          }
        }
        const getActorClause = (actorId: CanonicalActorId): string => {
          const specific = actorClauseMap.get(actorId);
          if (specific && !hasGroupCue) return specific;
          if (specific && beatMentioned.length >= 2 && !/(সবাই|একসাথে|তিনজন|দুজনে|তারা|ওরা|\bboth\b|\btogether\b|\ball\b)/.test(groupCueText)) {
            return specific;
          }
          // If this beat specifically names active actor(s) without a group cue, unmentioned bystanders on stage must NOT inherit the subject's run/jump/flee clause!
          if (actorClauseMap.size > 0 && !specific && !hasGroupCue) {
            return '';
          }
          return stageLow;
        };

        // Parse per-beat action cues:
        // Physical choreography on dialogue beats ONLY parses stageLow (prefix + parenthetical stage directions), NEVER spoken lines!
        const actionSource = parsedLine.hasSpeakerPrefix ? stageLow : beatLow;
        const walkRegex = /(হাঁট|হেঁটে|হেটে|এগিয়ে|যা[চছ]্ছ|এলো|আস[েল]|চলে|\bwalk)/;
        const chaseRegex =
          /(তাড়া|দৌড়ানি|দৌড়ে\s*(?:পালা|যা|আস|গেল)|পালা|ভাগ|আক্রমণ|গুঁতো|গুতো|\bchas(?:e|es|ing)\b|\brun(?:ning)?\b|\bflee)/;
        const approachRegex = /(কাছে|দিকে|সামনে|approach|toward|towards|meet|join)/i;
        const grazingRegex = /(ঘাস|খা[ইচছ]্?ছ|\beat|\bgraz)/;
        const jumpRegex = /(লাফ|ঝাঁপ|উড়|উপরে|গাছে|\bjump|\bleap|\bfly)/;
        const fallRegex = /(পড়ে\s*গেল|আছাড়|ধপাস|উল্টে|\bfall|\btrip)/;
        const rollRegex = /(গড়িয়ে|পাক|\broll)/;
        const sitRegex = /(বস|বসে|শুয়ে|বিশ্রাম|ঘুম|\bsit|\blie|\brest|\bsleep)/;
        const scaredRegex = /(ভয়|চমক|অবাক|আতঙ্ক|বাঁচাও|বাচাও|কাঁপ|\bscared|\bshock|\bsurpris)/;
        const angryRegex = /(রাগ|রেগে|গর্জন|হুঁশিয়ার|দেখাচ্ছি\s*মজা|দাড়াও|দাঁড়াও|\bangry|\bmad)/;
        const singRegex = /(গান\s*(?:গাই|গাইল|ধর|হচ্ছে)|সুর\s*ধর|গুনগুন|\bsing(?:ing)?\b|\bsang\b)/;
        const laughRegex = /(হাস|খুশি|আনন্দ|হাহা|হা\s+হা|\blaugh|\bhappy)/;
        const beatHasChase = chaseRegex.test(actionSource);
        const beatHasWalk = walkRegex.test(actionSource);
        const beatHasJump = jumpRegex.test(actionSource);
        const beatHasFall = fallRegex.test(actionSource);
        const beatHasRoll = rollRegex.test(actionSource);
        const beatHasSit = sitRegex.test(actionSource);
        const beatHasScared = scaredRegex.test(beatLow);
        const beatHasAngry = angryRegex.test(beatLow);
        const beatHasSing = singRegex.test(stageLow);
        const beatHasLaugh = laughRegex.test(beatLow);
        const beatHasGrazing = grazingRegex.test(actionSource);
        const beatHasLeftToRight = /(বাম\s*থেকে\s*ডান|ডান\s*দিক|সামনে\s*দিক)/.test(actionSource);
        const beatHasRightToLeft = /(ডান\s*থেকে\s*বাম|বাম\s*দিক|পেছন\s*দিক)/.test(actionSource);

        const primarySubject: CanonicalActorId =
          explicitSpeaker || beatMentioned[0] || stageActors[0];
        const secondaryActor: CanonicalActorId | undefined =
          beatMentioned.find((a) => a !== primarySubject) ||
          stageActors.find((a) => a !== primarySubject);

        // Check if one actor is explicitly chasing/attacking another in THIS sentence
        const chasePair = (() => {
          if (!beatHasChase || stageActors.length < 2) return null;
          const actPat = '(?:ফারহান|গরু|ছাগল|farhan|cow|goat)';
          const matchTarget = actionSource.match(
            new RegExp(`(${actPat}).{0,35}?(?:(${actPat})(?:কে|টিকে|টাকে)?).{0,25}?(?:তাড়া|দৌড়ানি|গুঁতো|গুতো|ধাক্কা|আক্রমণ|chas|attack)`)
          );
          if (matchTarget) {
            const chaser = tryResolveActorId(matchTarget[1]);
            const target = tryResolveActorId(matchTarget[2]);
            if (chaser && target && chaser !== target) return { chaser, target };
          }
          const explicitPursuit = /(তাড়া|দৌড়ানি|গুঁতো|গুতো|ধাক্কা|আক্রমণ|\bchas(?:e|es|ing)?\b|\battack)/.test(
            actionSource
          );
          if (!explicitPursuit && beatMentioned.length <= 1) {
            return null;
          }
          if (/(পালা|ভাগ|ভয়ে\s*দৌড়|flee)/.test(actionSource)) {
            return {
              chaser: secondaryActor || stageActors.find((a) => a !== primarySubject) || primarySubject,
              target: primarySubject,
            };
          }
          return {
            chaser: primarySubject,
            target: secondaryActor || stageActors.find((a) => a !== primarySubject) || primarySubject,
          };
        })();

        const spokenSpeaker: CanonicalActorId | null =
          spokenText && explicitSpeaker ? explicitSpeaker : spokenText ? primarySubject : null;

        // Compute clean non-overlapping slot assignment for actors on stage
        const resolvedSlots = stageActors.map((actorId, aIdx) => {
          const prevX = actorLastX.get(actorId);
          if (
            prevX !== undefined &&
            prevX >= 0.14 &&
            prevX <= 0.86 &&
            stageActors.length === prevPresentSet.size
          ) {
            return prevX;
          }
          return defaultSlots[aIdx] ?? 0.5;
        });

        // If any pair would sit closer than 0.23 horizontally, reset to crisp balanced slots
        let tooClose = false;
        for (let i = 0; i < resolvedSlots.length; i++) {
          for (let j = i + 1; j < resolvedSlots.length; j++) {
            if (Math.abs(resolvedSlots[i] - resolvedSlots[j]) < 0.23) {
              tooClose = true;
            }
          }
        }
        const safeSlots = tooClose ? defaultSlots : resolvedSlots;

        const speakerIdx = spokenSpeaker ? stageActors.indexOf(spokenSpeaker) : -1;
        const speakerSlotX = speakerIdx >= 0 ? safeSlots[speakerIdx] : safeSlots[0] ?? 0.5;
        const listenerIdx =
          stageActors.length >= 2
            ? stageActors.findIndex((_, idx) => idx !== (speakerIdx >= 0 ? speakerIdx : 0))
            : -1;
        const listenerSlotX = listenerIdx >= 0 ? safeSlots[listenerIdx] : speakerSlotX;

        const bothMoveTogether =
          !chasePair &&
          (beatHasWalk || beatHasChase) &&
          /(সবাই|তিনজন|দুজনে|একসাথে|সাথে|তারা|ওরা|\bboth\b|\btogether\b|\ball\b)/.test(
            `${stageLow} ${beatLow}`
          );

        let maxSceneTravel = 0;
        const exitedActors: CanonicalActorId[] = [];

        const beatChars: Array<Record<string, unknown>> = stageActors.map((actorId, aIdx) => {
          const baseSlotX = safeSlots[aIdx] ?? 0.5;
          const actorClause = getActorClause(actorId);
          const hasSpecificClause = actorClauseMap.has(actorId) && actorClause !== stageLow;
          const isChaser = chasePair?.chaser === actorId;
          const isFleeTarget = chasePair?.target === actorId;
          // Bystanders watching a chase (e.g. Goat during "(গরু ফারহানকে তাড়া দিবে)") stay still & scared unless they have their own movement clause
          const isBystanderDuringChase = Boolean(chasePair && !isChaser && !isFleeTarget);
          const actorHasWalk = isBystanderDuringChase
            ? hasSpecificClause && walkRegex.test(actorClause)
            : walkRegex.test(actorClause) || (actorId === primarySubject && beatHasWalk);
          const actorHasChase = isBystanderDuringChase
            ? hasSpecificClause && chaseRegex.test(actorClause)
            : chaseRegex.test(actorClause);
          const actorHasGrazing =
            !isBystanderDuringChase &&
            (grazingRegex.test(actorClause) ||
              (!actorHasWalk && !hasSpecificClause && beatHasGrazing && (actorId === 'cow' || actorId === 'goat')));
          const actorObjSuffixRegex =
            actorId === 'farhan'
              ? /(?:ফারহান|রাফু|farhan|rafu)(?:কে|টিকে|টাকে)/
              : actorId === 'cow'
                ? /(?:গরু|গুরু|cow)(?:কে|টিকে|টাকে)/
                : /(?:ছাগল|goat)(?:কে|টিকে|টাকে)/;
          const isClauseSubject =
            actorId === primarySubject ||
            (stageSegments.length <= 1 &&
              beatMentioned.includes(actorId) &&
              !actorObjSuffixRegex.test(actionSource));
          const actorHasJump = hasSpecificClause ? jumpRegex.test(actorClause) : (isClauseSubject && beatHasJump);
          const actorHasFall = hasSpecificClause ? fallRegex.test(actorClause) : (isClauseSubject && beatHasFall);
          const actorHasRoll = hasSpecificClause ? rollRegex.test(actorClause) : (isClauseSubject && beatHasRoll);
          const actorHasSit = hasSpecificClause ? sitRegex.test(actorClause) : ((isClauseSubject || bothMoveTogether) && beatHasSit);
          const actorHasAngry = hasSpecificClause ? angryRegex.test(actorClause) : (isClauseSubject && beatHasAngry);
          const actorHasScared =
            isBystanderDuringChase ||
            (hasSpecificClause
              ? scaredRegex.test(actorClause)
              : beatHasScared && (isClauseSubject || (stageActors.length > 1 && actorId !== 'cow' && !actorHasAngry)));
          const actorHasSing = hasSpecificClause ? singRegex.test(actorClause) : (isClauseSubject && beatHasSing);
          const actorHasLaugh = hasSpecificClause ? laughRegex.test(actorClause) : (isClauseSubject && beatHasLaugh);
          const isSubject =
            actorId === primarySubject ||
            (bothMoveTogether && beatMentioned.includes(actorId)) ||
            actorHasWalk ||
            actorHasChase ||
            actorHasJump ||
            actorHasFall ||
            actorHasRoll;
          const isSpeaking = spokenSpeaker === actorId && Boolean(spokenText);
          const isEntering = newlyEntered.has(actorId) && !chasePair;
          const isExiting = isExitBeat && (actorId === primarySubject || beatMentioned.includes(actorId));

          let action = 'idle';
          let expression = 'happy';
          let voiceEffect = defaultVoiceFxByActor[actorId];
          let actorMoving = false;
          let keyframes: Array<Record<string, unknown>>;

          if (chasePair && (isChaser || isFleeTarget)) {
            actorMoving = true;
            const chaserIndex = stageActors.indexOf(chasePair.chaser);
            const targetIndex = stageActors.indexOf(chasePair.target);
            const chaserStartX = safeSlots[chaserIndex] ?? baseSlotX;
            const targetStartX = safeSlots[targetIndex] ?? baseSlotX;
            const dir: 1 | -1 = beatHasRightToLeft
              ? -1
              : beatHasLeftToRight
                ? 1
                : targetStartX >= chaserStartX
                  ? 1
                  : -1;
            if (isFleeTarget) {
              action = 'flee';
              expression = 'shocked';
              if (actorId === 'farhan') voiceEffect = 'panicked';
              const x0 = targetStartX;
              const x1 = dir > 0 ? 1.16 : -0.16;
              maxSceneTravel = Math.max(maxSceneTravel, Math.abs(x1 - x0));
              keyframes = [
                { t: 0, x: x0, y: 0, facing: dir, scale: stageCharScale, expression },
                { t: 1, x: x1, y: 0, facing: dir, scale: stageCharScale, expression },
              ];
            } else {
              action = 'chasing';
              expression = 'angry';
              const x0 = chaserStartX;
              const x1 = Math.max(-0.16, Math.min(1.16, targetStartX + dir * 0.12));
              maxSceneTravel = Math.max(maxSceneTravel, Math.abs(x1 - x0));
              keyframes = [
                { t: 0, x: x0, y: 0, facing: dir, scale: Number((stageCharScale * 1.03).toFixed(2)), expression },
                { t: 1, x: x1, y: 0, facing: dir, scale: Number((stageCharScale * 1.03).toFixed(2)), expression },
              ];
            }
            actorLastX.set(
              actorId,
              isFleeTarget
                ? dir > 0 ? 0.86 : 0.14
                : Math.max(0.14, Math.min(0.86, targetStartX + dir * 0.12))
            );
          } else if (isExiting) {
            actorMoving = true;
            const exitDir: 1 | -1 = beatHasRightToLeft ? -1 : baseSlotX < 0.4 ? -1 : 1;
            const endX = exitDir > 0 ? 1.14 : -0.14;
            maxSceneTravel = Math.max(maxSceneTravel, Math.abs(endX - baseSlotX));
            action = beatHasChase ? 'flee' : 'walk';
            expression = actorHasScared ? 'shocked' : 'happy';
            keyframes = [
              { t: 0, x: baseSlotX, y: 0, facing: exitDir, scale: stageCharScale, expression },
              { t: 1, x: endX, y: 0, facing: exitDir, scale: stageCharScale, expression },
            ];
            exitedActors.push(actorId);
            actorLastX.delete(actorId);
          } else if (isEntering) {
            actorMoving = true;
            const startX = baseSlotX <= 0.5 ? -0.06 : 1.06;
            const enterDir: 1 | -1 = baseSlotX >= startX ? 1 : -1;
            maxSceneTravel = Math.max(maxSceneTravel, Math.abs(baseSlotX - startX));
            action = beatHasChase ? 'run' : 'walk_in';
            expression = actorHasAngry ? 'angry' : actorHasScared ? 'shocked' : 'happy';
            keyframes = [
              { t: 0, x: startX, y: 0, facing: enterDir, scale: stageCharScale, expression },
              { t: 1, x: baseSlotX, y: 0, facing: enterDir, scale: stageCharScale, expression },
            ];
            actorLastX.set(actorId, baseSlotX);
          } else if (actorHasJump || actorHasFall || actorHasRoll) {
            actorMoving = true;
            const facingDir: 1 | -1 = beatHasRightToLeft ? -1 : baseSlotX > 0.65 ? -1 : 1;
            const endX = Math.max(0.14, Math.min(0.86, baseSlotX + facingDir * 0.14));
            maxSceneTravel = Math.max(maxSceneTravel, Math.abs(endX - baseSlotX));
            if (actorHasRoll) {
              action = 'run';
              expression = 'laughing';
              keyframes = [
                { t: 0, x: baseSlotX, y: 0, facing: facingDir, rotationDeg: 0, scale: stageCharScale, expression },
                { t: 1, x: endX, y: 0, facing: facingDir, rotationDeg: facingDir * 720, scale: stageCharScale, expression },
              ];
            } else if (actorHasFall) {
              action = 'fall';
              expression = 'shocked';
              keyframes = [
                { t: 0, x: baseSlotX, y: 0.08, facing: facingDir, rotationDeg: 0, scale: stageCharScale, expression },
                { t: 0.6, x: endX, y: 0.16, facing: facingDir, rotationDeg: -35, scale: stageCharScale, expression },
                { t: 1, x: endX, y: 0, facing: facingDir, rotationDeg: -75, scale: stageCharScale, expression },
              ];
            } else {
              action = 'jump';
              expression = 'happy';
              keyframes = [
                { t: 0, x: baseSlotX, y: 0, facing: facingDir, scale: stageCharScale, expression },
                { t: 0.5, x: (baseSlotX + endX) / 2, y: 0.25, facing: facingDir, scale: stageCharScale, expression },
                { t: 1, x: endX, y: 0, facing: facingDir, scale: stageCharScale, expression },
              ];
            }
            actorLastX.set(actorId, endX);
          } else if ((actorHasChase || actorHasWalk || (isSubject && bothMoveTogether)) && !actorHasGrazing) {
            actorMoving = true;
            const isSoloFleeCue = actorHasChase || /(পালা|ভাগ|ছুট|\bflee|\bescape)/.test(actorClause);
            const moveDir: 1 | -1 = beatHasRightToLeft
              ? -1
              : beatHasLeftToRight
                ? 1
                : isSoloFleeCue && stageActors.length >= 2
                  ? baseSlotX <= 0.5
                    ? -1
                    : 1
                  : stageActors.length === 1
                    ? 1
                    : baseSlotX > 0.62
                      ? -1
                      : 1;
            let startX: number;
            let endX: number;
            if (bothMoveTogether) {
              const stepSpan = 0.24;
              const laneShift = aIdx * 0.16;
              startX = moveDir > 0 ? Math.min(0.42, 0.14 + laneShift) : Math.max(0.58, 0.86 - laneShift);
              endX = Math.max(0.14, Math.min(0.86, startX + moveDir * stepSpan));
            } else if (isSoloFleeCue && stageActors.length >= 2) {
              // Dedicated flee sprint (e.g., "ফারহান: বাচাও বাচাও (দৌড়ে পালাবে)"): visibly sprint across away from threat while staying visible long enough to deliver spoken dialogue
              startX = moveDir < 0 ? Math.max(0.34, Math.min(0.48, baseSlotX)) : Math.min(0.66, Math.max(0.52, baseSlotX));
              endX = moveDir < 0 ? 0.06 : 0.94;
            } else if (stageActors.length >= 2) {
              const approachesAnotherActor = approachRegex.test(`${actorClause} ${actionSource}`);
              if (approachesAnotherActor) {
                const targetIdx = stageActors.findIndex((otherId) => otherId !== actorId);
                const targetX = safeSlots[targetIdx] ?? baseSlotX - moveDir * 0.3;
                const approachDir: 1 | -1 = targetX >= baseSlotX ? 1 : -1;
                startX = baseSlotX;
                endX = Math.max(0.08, Math.min(0.92, targetX - approachDir * 0.24));
              } else {
                startX = Math.max(0.05, Math.min(0.95, baseSlotX - moveDir * 0.24));
                endX = baseSlotX;
              }
            } else {
              startX = beatHasLeftToRight
                ? 0.14
                : beatHasRightToLeft
                  ? 0.86
                  : Math.max(0.14, Math.min(0.86, baseSlotX - moveDir * 0.14));
              endX = beatHasLeftToRight
                ? 0.78
                : beatHasRightToLeft
                  ? 0.22
                  : Math.max(0.14, Math.min(0.86, baseSlotX + moveDir * 0.16));
            }
            maxSceneTravel = Math.max(maxSceneTravel, Math.abs(endX - startX));
            action = isSoloFleeCue ? 'flee' : actorHasChase || beatHasChase ? 'run' : actorHasSing ? 'singing' : 'walk_in';
            expression = actorHasAngry ? 'angry' : actorHasScared ? 'shocked' : 'happy';
            if (isSoloFleeCue && actorId === 'farhan') voiceEffect = 'panicked';
            keyframes = [
              { t: 0, x: startX, y: 0, facing: moveDir, scale: stageCharScale, expression },
              { t: 1, x: endX, y: 0, facing: moveDir, scale: stageCharScale, expression },
            ];
            actorLastX.set(actorId, endX);
          } else {
            // Stationary expressive stance: accurately face active conversation partner (or chase threat)!
            let facingDir: 1 | -1 = baseSlotX <= 0.5 ? 1 : -1;
            if (chasePair && isBystanderDuringChase) {
              const chaserIdx = stageActors.indexOf(chasePair.chaser);
              const chaserX = chaserIdx >= 0 ? safeSlots[chaserIdx] : 0.3;
              if (Math.abs(chaserX - baseSlotX) > 0.04) {
                facingDir = chaserX >= baseSlotX ? 1 : -1;
              }
            } else if (stageActors.length >= 2) {
              const targetX = isSpeaking ? listenerSlotX : speakerSlotX;
              if (Math.abs(targetX - baseSlotX) > 0.04) {
                facingDir = targetX >= baseSlotX ? 1 : -1;
              }
            }
            action = actorHasSit
              ? 'sit'
              : actorHasAngry
                ? 'angry'
                : actorHasScared
                  ? 'scared'
                  : actorHasSing
                    ? 'singing'
                    : actorHasLaugh
                      ? 'laugh'
                      : isSpeaking
                        ? 'talk'
                        : actorHasGrazing
                          ? 'grazing'
                          : 'idle';
            expression = actorHasAngry
              ? 'angry'
              : actorHasScared
                ? 'shocked'
                : actorHasLaugh
                  ? 'laughing'
                  : 'happy';
            if (actorHasScared && actorId === 'farhan') voiceEffect = 'panicked';
            keyframes = [
              { t: 0, x: baseSlotX, y: 0, facing: facingDir, scale: stageCharScale, expression },
              { t: 1, x: baseSlotX, y: 0, facing: facingDir, scale: stageCharScale, expression },
            ];
            actorLastX.set(actorId, baseSlotX);
          }

          const pickedSprite = pickSpriteForActorInBeat(
            actorId,
            actorClause || (isSubject ? beatNorm : action),
            actorMoving,
            isSpeaking,
            action,
            expression
          );

          const speechText = isSpeaking ? spokenText : '';

          return buildCanonicalActor({
            actorId,
            spriteId: pickedSprite?.id,
            action,
            expression,
            speech: speechText,
            voiceEffect,
            side: baseSlotX < 0.36 ? 'left' : baseSlotX > 0.64 ? 'right' : 'center',
            keyframes,
          });
        });

        presentActors = stageActors.filter((id) => !exitedActors.includes(id));

        const subjectCharIdx = Math.max(0, stageActors.indexOf(primarySubject));
        const hasMovingAction = maxSceneTravel > 0.14;
        const shouldAutoCloseup =
          Boolean(spokenText) &&
          !hasMovingAction &&
          (localScenes.length % 2 === 1 || /[!！?]/.test(spokenText) || beatHasAngry || beatHasScared);
        const beatCamera =
          chasePair || /(ধাক্কা|আছাড়|বজ্র|কাঁপ|শেক)/.test(beatLow)
            ? 'shake'
            : /(ক্লোজআপ|জুম|কাছ\s*থেকে)/.test(beatLow) || shouldAutoCloseup
              ? subjectCharIdx === 0 && stageActors.length > 1
                ? 'zoom_left'
                : stageActors.length > 1 && subjectCharIdx === stageActors.length - 1
                  ? 'zoom_right'
                  : 'zoom_center'
              : 'wide';

        const beatSfx = /(হাস|হাহা|\blaugh)/.test(beatLow)
          ? 'laugh'
          : /(বজ্র|মেঘ|ঝড়|\bthunder)/.test(beatLow)
            ? 'thunder'
            : /(দরজা|কড়া|\bknock|\bdoor)/.test(beatLow)
              ? 'knock_door'
              : /(পানি|বৃষ্টি|ঢাল|\bpour|\brain)/.test(beatLow)
                ? 'pour'
                : /(ধপাস|আছাড়|পড়ে|\bfall|\bsplat)/.test(beatLow)
                  ? 'splat_funny'
                  : /(বাঁচাও|বাচাও|চিৎকার|\bscream)/.test(beatLow) || Boolean(chasePair)
                    ? 'scream_sting'
                    : /(অবাক|চমক|\bgasp|\bsurpris)/.test(beatLow)
                      ? 'gasp'
                      : beatHasAngry
                        ? 'dramatic_boom'
                        : 'pop';

        const beatEffects: Array<Record<string, unknown>> = [];
        if (beatHasSing) {
          beatEffects.push({
            t: 0.15,
            duration: 0.85,
            type: 'tickle_sparks',
            x: 0.35,
            y: 0.42,
            text: '♪ ♫',
            targetCharIndex: subjectCharIdx,
          });
        } else if (beatHasLaugh) {
          beatEffects.push({
            t: 0.15,
            duration: 0.7,
            type: 'laugh_burst',
            x: 0.5,
            y: 0.4,
            text: 'হা হা!',
            targetCharIndex: subjectCharIdx,
          });
        } else if (chasePair) {
          beatEffects.push({ t: 0.1, duration: 0.85, type: 'speed_lines', x: 0.5, y: 0.5 });
          beatEffects.push({
            t: 0.25,
            duration: 0.65,
            type: 'dust_puff',
            x: 0.38,
            y: 0.72,
            targetCharIndex: Math.max(0, stageActors.indexOf(chasePair.target)),
          });
        } else if (beatHasScared) {
          beatEffects.push({
            t: 0.2,
            duration: 0.6,
            type: 'sweat_burst',
            x: 0.4,
            y: 0.45,
            targetCharIndex: subjectCharIdx,
          });
        }

        const parallaxDir = beatHasRightToLeft ? -0.45 : maxSceneTravel >= 0.16 ? 0.45 : 0;
        const captionText =
          parsedLine.hasSpeakerPrefix && parsedLine.speakerId
            ? ''
            : normalizeScriptActors(rawBeat).replace(/^\s*[([](.+)[)\]]\s*$/, '$1').trim().slice(0, 72);

        const baseDur = Math.max(
          2.6,
          Math.min(6.5, 2.5 + Math.max(spokenText.length, captionText.length * 0.6) * 0.055)
        );

        localScenes.push({
          sceneIndex: localScenes.length,
          durationSec: Number(baseDur.toFixed(1)),
          theme: runningBg,
          backgroundAssetId: runningBg,
          parallax: parallaxDir,
          camera: beatCamera,
          sfx: beatSfx,
          captionTop: captionText || undefined,
          effects: beatEffects,
          sfxCues: [{ t: 0.1, sfx: beatSfx }],
          characters: beatChars,
        });
      }

      const sanitizedLocalScenes = enforceSceneContinuity(
        enforceUniversalSceneSanity(localScenes, hybridCatalog)
      );

      const audioAttached = attachAudioAssetsToScenesAndMeta(
        sanitizedLocalScenes,
        normFull,
        /(গান|গাই|সুর|ফোক|\bsing|\bfolk)/.test(normLow) ? 'folk' : 'comedy'
      );
      const totalDurationSec = Number(
        sanitizedLocalScenes.reduce((acc, s) => acc + Number(s.durationSec || 3.5), 0).toFixed(1)
      );
      const firstBeatClean = normalizeScriptActors(safeBeats[0] || '').trim();
      const actorTitleNames = initialCast.map((a) => getCharacterDisplayName(a)).join(', ');
      const localTitle =
        firstBeatClean.length > 0 && firstBeatClean.length <= 42
          ? firstBeatClean
          : `${actorTitleNames} — স্ক্রিপ্ট গল্প`;

      return {
        id: `vid_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        title: localTitle,
        hookBanner: localTitle,
        category: 'স্ক্রিপ্ট কার্টুন',
        engineUsed: 'local_script',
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
        storyArc: sanitizedLocalScenes.length <= 3 ? 'quick_short' : 'viral_story',
        subtitleStyle: 'reels_bold',
        totalDurationSec,
        scenes: sanitizedLocalScenes,
        timelineEvents: createVideoTimelineEvents(
          sanitizedLocalScenes as unknown as VideoScene[]
        ),
        fbCaption: `${localTitle} 😂 #FarhanCowGoat #BanglaCartoon`,
        createdAt: new Date().toISOString(),
        seed: Math.floor(Math.random() * 900000) + 100000,
      };
    };

    const buildAutoLocalStoryScript = (hint: string): string => {
      const cleanHint = normalizeScriptActors(hint || '').trim();
      const lower = cleanHint.toLowerCase();
      if (cleanHint.length >= 12 && detectMentionedActors(cleanHint).length > 0) {
        return cleanHint;
      }
      const pool: string[] = [
        `সবুজ মাঠে ফারহান হেঁটে আসছে।
গরু আর ছাগল মজা করে ঘাস খাচ্ছে।
ফারহান: বাহ! তোমরা তো একসাথে খুব ভালো আড্ডা দিচ্ছ!
ছাগল: মে-এ্যা! ফারহান ভাই, আমার ঘাসের ভাগ কিন্তু গরু নিয়ে নিচ্ছে!
গরু: হাম্বাআআ! কী বললি তুই? আমি কখন নিলাম!
গরু রেগে গিয়ে ফারহান ও ছাগলকে তাড়া দিল!
ফারহান: ওরে বাবা রে, গরু রেগে গেছে, বাঁচাও!`,
        `গ্রামের রাস্তায় ফারহান হাঁটতে হাঁটতে বাজারে যাচ্ছে।
গরু: হাম্বা! ফারহান ভাই, বাজারে গেলে আমার জন্য কচি পাতা এনো!
ছাগল: মে-এ্যা! আমার জন্যও কাঠালপাতা আনবে কিন্তু!
ফারহান: হাহাহা! আচ্ছা দুইজনের জন্যই আনব!
হঠাৎ ছাগল খুশিতে লাফ দিয়ে উঠল।`,
        `চা দোকানের পাশে ফারহান দাঁড়িয়ে গান গাইছে।
গরু: হাম্বাআ! বাহ ফারহান, তোর গানের গলা তো দারুণ!
ছাগল: মে-এ্যা-এ্যা! এবার আমিও নাচব আর গাইব!
ফারহান: চলো আজ তিনজন মিলে জমিয়ে আড্ডা দিই!`,
      ];
      if (/(বাজার|রাস্তা|হাট|market|bazar)/.test(lower)) return pool[1];
      if (/(চা|দোকান|গান|tea|sing)/.test(lower)) return pool[2];
      return pool[Math.floor(Math.random() * pool.length)];
    };

    if (isLocalScriptMode) {
      return res.json(buildLocalVideoFromScript(rawUserScript, rawHint));
    }

    if (!process.env.GEMINI_API_KEY) {
      return res.json(
        buildLocalVideoFromScript(rawUserScript || buildAutoLocalStoryScript(rawHint), rawHint)
      );
    }

    const availableBackgrounds = hybridCatalog
      .filter((a) => a.category === 'background')
      .map((a) => `${a.id} ("${a.name}" · keywords: ${a.keywords.slice(0, 6).join(', ')})`)
      .join(' | ');
    const availableSpriteActors = hybridCatalog
      .filter((a) => a.category === 'sprite_actor')
      .map((a) => {
        const isVid = a.format === 'webm' || a.format === 'mp4';
        const kindTag = isVid
          ? `VIDEO CLIP ${a.format.toUpperCase()}`
          : `${a.cols || 1}x${a.rows || 1}`;
        return `${a.id} (${a.source !== 'builtin' ? 'CUSTOM ' : ''}"${a.name}" · ${kindTag} · keywords: ${a.keywords.slice(0, 8).join(', ')})`;
      })
      .join(' | ');

    const styleGuidance =
      requestedStyle === 'stick_meme'
        ? `Visual style is locked to "stick_meme" (Black-and-white expressive stick-figure comedy meme on white paper). Still use sprite_actor assets whenever appropriate.`
        : requestedStyle === 'cartoon_2d'
          ? `Visual style is locked to "cartoon_2d" (Colorful 2D cartoon animation powered by the user's Sprite Sheets & Backgrounds!).`
          : `Visual style is "auto": Use "cartoon_2d" for colorful sprite-sheet storytelling; choose "stick_meme" only if explicitly writing an indoor office/paper stick-figure meme.`;

    const dialogueInstruction =
      dialogueMode === 'silent'
        ? 'Silent slapstick mode: set every character speech to "" and convey humor visually + SFX.'
        : 'Spoken Bengali AI Dubbing mode: Preserve exact user dialogue lines when provided; if writing dialogue for narration-driven scenes, keep lines punchy and natural in Bangladeshi Bengali. Remove stage directions/emojis from "speech". Set "voiceEffect" cleanly ("dramatic_boss" for cow, "cartoon_high" for goat, "normal" or "panicked" for farhan).';

    const avoidList =
      Array.isArray(recentTitles) && recentTitles.length > 0
        ? `Avoid repeating these recent stories: ${recentTitles.slice(0, 8).join(' | ')}.`
        : '';

    const coreTaskPrompt = isCustomScriptMode
      ? `THE USER WROTE THIS SCRIPT/STORY FREELY (FOLLOW EVERY LINE CHRONOLOGICALLY WITHOUT INVENTING UNRELATED TEMPLATES OR EXTRA CHASES):
"""
${normalizeScriptActors(rawUserScript)}
"""

STRICT 3-CHARACTER CAST RULE & BILINGUAL DICTIONARY:
- This app uses ONLY THREE actors:
  1. id="cow" -> "গরু" (aliases: cow, গরু, গুরু, গাভী)
  2. id="goat" -> "ছাগল" (aliases: goat, ছাগল, খাসি)
  3. id="farhan" -> "ফারহান" (aliases: farhan, ফারহান, ছেলে)
- NEVER invent a 4th actor (no tiger, dog, cat, chacha, boss, etc.). Cast ONLY whichever of these 3 appear in the script!

YOUR JOB AS A 100% SCRIPT-FAITHFUL ANIMATION DIRECTOR:
1. Convert the user's exact script into 1 to 20 chronological scenes matching every story beat/line — DO NOT force a generic chase/ending if the script didn't ask for it!
2. Pick the best "backgroundAssetId" from the Background catalog below for EACH scene's setting (or set "backgroundDescription" if a brand new setting is needed).
3. ALWAYS set kind="sprite_actor", renderStyle="cartoon_2d", id in ["farhan", "cow", "goat"], and pick the BEST matching "spriteAssetId" from the FULL Sprite-Sheet Catalog below (including ALL custom/uploaded sheets—prefer custom action sheets whenever they match the script's action, mood, prop, or costume better than generic sheets!).
4. Animate keyframe paths (x, y, facing, rotationDeg, scale), camera ("wide", "zoom_left", "zoom_right", "zoom_center", "shake"), parallax, and effects directly from what happens in that scene.
5. Treat narrative action descriptions as choreography, even when they are not in parentheses: approach the named character, stop to talk, show the reply, then begin any agreed action in the following scene. Never infer that a spoken invitation is already being performed.
6. Keep simultaneous actions visible and separated: if two named characters walk together, animate both in the same direction with clear spacing; if a third character laughs while watching, keep all three on screen and give the watcher a laughing expression/effect. Do not have the characters enter from the same edge unless the script says so.`
      : `CREATE AN ORIGINAL, 100% COPYRIGHT-FREE BENGALI SHORT VIDEO USING ONLY OUR 3 CHARACTERS (ফারহান / গরু / ছাগল):
${
  rawHint
    ? `User idea / prompt: "${normalizeScriptActors(rawHint)}". Build a vivid, entertaining animated video faithfully around this idea using ONLY the matching characters from [farhan, cow, goat].`
    : `Invent a fresh, relatable, hilarious Bangladeshi short animated story starring ফারহান (farhan), গরু (cow), and/or ছাগল (goat) using our sprite-sheet assets and colorful backgrounds.`
}
${avoidList}
1. Choose 2 to 10 scenes freely based on story flow and comedic timing.
2. Cast characters ONLY with id in ["farhan", "cow", "goat"] and kind="sprite_actor", picking any fitting spriteAssetId from the FULL Sprite-Sheet Catalog and pairing every scene with the best Background.`;

    const hybridAssetSpec = `
AVAILABLE ASSET CATALOG (USER-UPLOADED + BUILT-IN — UNLIMITED CUSTOM SHEETS SUPPORTED):
- Backgrounds ("backgroundAssetId"): ${availableBackgrounds || 'none yet (provide backgroundDescription)'}
- FULL Sprite-Sheet Catalog ("spriteAssetId" when kind="sprite_actor"): ${availableSpriteActors || 'none'}

ANIMATION & KEYFRAME DIRECTION RULES:
- Canvas coordinates: x = 0.0 (left edge) to 1.0 (right edge), center = 0.5. Keep stationary/talking characters calm at fixed x between 0.20 and 0.80 (same x at t=0 and t=1, parallax: 0); keep their centers at least 0.42 apart so faces and bodies do not overlap. For walking/running/flying/entrances animate x smoothly and leave comfortable spacing (>= 0.35) between chasing actors except for an explicitly described physical interaction.
- Keep each scene captionTop accurate for the entire shot; omit it if the action or setting changes within the shot. Use a short visual description, not a stale narration label or stage direction.
- Movement continuity: A moving character faces the direction it travels (facing: 1 right, -1 left).
- Vertical y: Use y = 0.0 for ground actions (standing, sitting, walking, running); use positive y (+0.12 to +0.55) for jumping, climbing, flying, or elevated surfaces, and rotationDeg when rolling/falling.
- For sprite_actor: Leave "spriteFrame" UNSET unless intentionally holding a single frozen pose.
- Scene "effects": Set "targetCharIndex" (0-based index in scene.characters) for character-targeted effects.`;

    try {
      const ai = getGeminiClient();
      const prompt = `${coreTaskPrompt}

${hybridAssetSpec}

${styleGuidance}
${dialogueInstruction}

COPYRIGHT RULE:
Everything must be 100% original and copyright-free. Keep user-written Bengali dialogue faithful.

Output JSON with:
- title: short catchy Bengali title
- hookBanner: short viral 3-6 word Bengali hook
- category: short Bengali topic label
- renderStyle: "cartoon_2d"
- musicStyle: "folk" | "comedy" | "quirky" | "dramatic" | "cinematic_parody" | "none"
- fbCaption: engaging Facebook Reels caption with 2-3 hashtags
- scenes: array of 1 to 20 scenes
- timelineEvents: a strict JSON array of chronological scene-relative director beats. Every beat has sceneIndex, startTime, endTime, character ("farhan" | "cow" | "goat"), action ("idle" | "walk" | "run" | "scared_reaction" | "eating" | "angry" | "talking" | "attack" | "sit_lie_down" | "step_back" | "stand_up" | "happy_laugh" | "pointing" | "sit_fall" | "happy"), startX and endX as percentages from -20 to 120, facing ("left" | "right"), and dialogue (Bengali text or an empty string). Use percentage coordinates, not normalized decimals. Give each spoken line its own talking beat and include the exact dialogue to synthesize. Keep events chronological and non-overlapping for the same character. Never invent audio URLs.

DIRECTING RULES:
- Preserve the user's story and event order. Do not replace a requested interaction with unrelated action.
- Make characters share a scene and move together when the script says they act together; keep an observer in view for the reaction.
- A character approaches before speaking, stays present through its response, and returns to idle when its action beat ends.
- Keep silent walk/run/backstep and other action beats between 1.5 and 2.0 seconds; avoid idle padding. Start dialogue 0.1 seconds after the speaker's last movement/action ends.
- Use walk or run whenever startX differs from endX, except use step_back for Farhan or the cow when the script calls for stepping backward. Use stand_up only when the goat rises from sitting. Use idle/talking or the requested stationary action when the coordinates are equal. Set facing to the direction the character should look.
- Every approach or chase must translate: moving beats need distinct startX and endX. For an attack/chase, make the grammatical attacker the chaser (run toward the target) and the named target flee away, preferably ending off-screen at -20 or 120 according to direction.
- Never repeat the same dialogue line for a character within a scene; give each unique spoken line one talking beat.
- Use happy_laugh for Farhan laughing, angry for Farhan's angry reaction, pointing for Farhan indicating something, sit_fall when Farhan sits or falls, eating/happy/sit_lie_down for the corresponding cow actions.
- Use only the canonical actors and spriteAssetIds from the supplied catalog.`;

      const response = await generateJsonWithRetryAndFallback({
        ai,
        contents: prompt,
        systemInstruction:
          'You are a script-faithful 2D cartoon director using ONLY the 3 canonical actors: farhan (ফারহান), cow (গরু), and goat (ছাগল) with kind="sprite_actor" and choosing spriteAssetId freely from the provided sprite-sheet catalog. Return strictly valid JSON matching the schema.',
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
            timelineEvents: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  sceneIndex: { type: Type.INTEGER },
                  character: { type: Type.STRING, enum: ['farhan', 'cow', 'goat'] },
                  action: {
                    type: Type.STRING,
                    enum: [
                      'idle',
                      'walk',
                      'run',
                      'scared_reaction',
                      'eating',
                      'angry',
                      'talking',
                      'attack',
                      'sit_lie_down',
                      'step_back',
                      'stand_up',
                      'happy_laugh',
                      'pointing',
                      'sit_fall',
                      'happy',
                    ],
                  },
                  startTime: { type: Type.NUMBER },
                  endTime: { type: Type.NUMBER },
                  startX: { type: Type.NUMBER, minimum: -20, maximum: 120 },
                  endX: { type: Type.NUMBER, minimum: -20, maximum: 120 },
                  facing: { type: Type.STRING, enum: ['left', 'right'] },
                  dialogue: { type: Type.STRING },
                },
                required: [
                  'sceneIndex',
                  'character',
                  'action',
                  'startTime',
                  'endTime',
                  'startX',
                  'endX',
                  'facing',
                  'dialogue',
                ],
              },
            },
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
          required: [
            'title',
            'hookBanner',
            'renderStyle',
            'musicStyle',
            'fbCaption',
            'scenes',
            'timelineEvents',
          ],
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

      const bareActorWords = new Set([
        'farhan',
        'cow',
        'goat',
        'ফারহান',
        'গরু',
        'ছাগল',
        'boy',
        'rafu',
        'video',
        'clip',
      ]);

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
            if (bareActorWords.has(k)) {
              score += 1;
            } else {
              score += asset.source === 'builtin' ? 3 : 7;
            }
          }
        }
        for (const word of assetNameLow.split(/[\s,_\-()]+/)) {
          if (word.length >= 2 && queryLower.includes(word)) {
            if (bareActorWords.has(word)) {
              score += 1;
            } else {
              score += asset.source === 'builtin' ? 2 : 5;
            }
          }
        }
        if (asset.category === 'background' && asset.format === 'png') {
          score += 2;
        }
        return score;
      };

      const pickExistingInCatalog = (
        actorId: CanonicalActorId,
        preferredIds: string[]
      ): HybridAssetMeta | undefined => {
        for (const pid of preferredIds) {
          const found = spriteCatalog.find((a) => a.id.toLowerCase() === pid.toLowerCase());
          if (found) return found;
        }
        const actorAssets = spriteCatalog.filter((sp) => {
          const ident = `${sp.id} ${sp.name} ${sp.keywords.join(' ')}`.toLowerCase();
          return tryResolveActorId(ident) === actorId;
        });
        if (actorAssets.length === 0) return undefined;
        return (
          actorAssets.find((a) => /(walk|eat|talk|idle|sit)/i.test(a.id)) || actorAssets[0]
        );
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

        let bestScored: HybridAssetMeta | undefined;
        let bestScore = 0;
        for (const sp of spriteCatalog) {
          const ident = `${sp.id} ${sp.name} ${sp.keywords.join(' ')}`.toLowerCase();
          const spActor = tryResolveActorId(ident);
          if (spActor && spActor !== actorId) continue;
          const sc = scoreAssetMatch(sp, ctxLow, spLow);
          if (sc >= 6 && sc > bestScore) {
            bestScore = sc;
            bestScored = sp;
          }
        }
        if (bestScored) return bestScored;

        if (actorId === 'cow') {
          if (
            spLow === 'cow_sit_lie_down' ||
            /(sit|lie|rest|sleep|বসা|বসে|শুয়ে|বিশ্রাম|ঘুম)/.test(actionLow)
          ) {
            return pickExistingInCatalog('cow', ['cow_sit_lie_down', 'cow_walk_cycle']);
          }
          if (
            spLow === 'cow_angry' ||
            spLow === 'cow_attack_' ||
            spLow === 'cow_attacking' ||
            /(angry|mad|butt|গুতো|গুঁতো|রাগ|রেগে|আক্রমণ|তেড়ে)/.test(ctxLow) ||
            exprLow === 'angry'
          ) {
            return pickExistingInCatalog('cow', ['cow_attack_', 'cow_run_cycle', 'cow_walk_cycle']);
          }
          if (
            spLow === 'cow_run' ||
            spLow === 'cow_run_cycle' ||
            spLow === 'cow_charge_video' ||
            /(run|flee|chase|charge|dour|দৌড়|তাড়া|দৌড়ানি)/.test(actionLow) ||
            /(তাড়া|দৌড়ানি|দৌড়|ধাক্কা|\brun(?:ning)?\b|\bchas(?:e|ing)\b|\bcharg)/.test(ctxLow)
          ) {
            return pickExistingInCatalog('cow', ['cow_run_cycle', 'cow_attack_', 'cow_walk_cycle']);
          }
          if (
            spLow === 'cow_talking_mooing' ||
            spLow === 'cow_mooing' ||
            spLow === 'cow_eating' ||
            spLow === 'cow_walk' ||
            spLow === 'cow_walk_cycle' ||
            spLow === 'cow_walk_video' ||
            /(moo|talk|speak|হাম্বা|ডাক|কথা|walk|হাঁট|eat|ঘাস)/.test(ctxLow) ||
            charSpeech.trim().length > 0
          ) {
            return pickExistingInCatalog('cow', ['cow_walk_cycle', 'cow_run_cycle', 'cow_attack_']);
          }
          return pickExistingInCatalog('cow', ['cow_walk_cycle', 'cow_run_cycle', 'cow_attack_']);
        }

        if (actorId === 'goat') {
          if (
            spLow === 'goat_sit_lie_down' ||
            /(sit|lie|rest|sleep|বসা|বসে|শুয়ে|বিশ্রাম|ঘুম)/.test(actionLow)
          ) {
            return pickExistingInCatalog('goat', ['goat_sit_lie_down', 'goat_eating', 'goat_walk']);
          }
          if (
            spLow === 'goat_run' ||
            /(run|flee|escape|chase|দৌড়|পালা|ভাগ|তাড়া)/.test(actionLow) ||
            /(দৌড়|পালা|ভাগ|তাড়া|\brun(?:ning)?\b|\bflee(?:ing)?\b|\bchas(?:e|ing)\b)/.test(ctxLow)
          ) {
            return pickExistingInCatalog('goat', ['goat_run', 'goat_angry', 'goat_walk']);
          }
          if (
            spLow === 'goat_scared' ||
            ['shocked', 'crying', 'exhausted'].includes(exprLow) ||
            /(scared|shocked|afraid|fear|panick|ভয়|আতঙ্ক|চমক|বাঁচাও)/.test(ctxLow)
          ) {
            return pickExistingInCatalog('goat', ['goat_scared', 'goat_talking', 'goat_walk']);
          }
          if (
            spLow === 'goat_angry' ||
            exprLow === 'angry' ||
            /(angry|mad|butt|গুতো|গুঁতো|রাগ|রেগে)/.test(ctxLow)
          ) {
            return pickExistingInCatalog('goat', ['goat_angry', 'goat_run', 'goat_walk']);
          }
          const isSpeakingGoat =
            charSpeech.trim().length > 0 ||
            /(talk|speak|bleat|মে-এ্যা|ডাক|কথা)/.test(actionLow);
          if (isSpeakingGoat) {
            return pickExistingInCatalog('goat', ['goat_talking', 'goat_walk', 'goat_eating']);
          }
          if (spLow === 'goat_eating' || /(eat|graz|ঘাস|খা[ইচছ]্?ছ)/.test(ctxLow)) {
            return pickExistingInCatalog('goat', ['goat_eating', 'goat_walk']);
          }
          return pickExistingInCatalog('goat', ['goat_walk', 'goat_eating']);
        }

        if (
          spLow === 'farhan_scared_reaction' ||
          spLow === 'farhan_scared_surprised' ||
          spLow === 'farhan_scared' ||
          spLow === 'rafu_scared' ||
          spLow === 'boy_scared' ||
          spLow === 'farhan_jump' ||
          ['shocked', 'crying', 'exhausted', 'confused'].includes(exprLow) ||
          /(scared|surprised|shocked|afraid|fear|panick|scream|jump|fall|trip|cry|ভয়|অবাক|আতঙ্ক|চমক|কান্না|ওরে|বাঁচাও|লাফ|পড়ে)/.test(ctxLow)
        ) {
          return pickExistingInCatalog('farhan', ['farhan_scared_reaction', 'farhan_run_cycle', 'farhan_walk_cycle']);
        }
        if (
          spLow === 'farhan_run' ||
          spLow === 'farhan_run_cycle' ||
          spLow === 'farhan_run_clip' ||
          spLow === 'farhan_running_away' ||
          spLow === 'rafu_running_away' ||
          /(run|flee|escape|chase|দৌড়|পালা|ভাগ)/.test(ctxLow)
        ) {
          return pickExistingInCatalog('farhan', ['farhan_run_cycle', 'farhan_walk_cycle', 'farhan_scared_reaction']);
        }
        return pickExistingInCatalog('farhan', ['farhan_walk_cycle', 'farhan_run_cycle', 'farhan_scared_reaction']);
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

      const rawScenes = (Array.isArray(parsed.scenes) ? parsed.scenes : []).slice(0, 20);
      if (rawScenes.length === 0) {
        return res.json(
          buildLocalVideoFromScript(rawUserScript || buildAutoLocalStoryScript(rawHint), rawHint)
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
          `${sceneTextLow}`,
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

          // Preserve ANY valid spriteAssetId AI picked from the full catalog — EXCEPT silent non-talking goat_talking!
          const isSilentNonTalkingGoat =
            canonicalId === 'goat' &&
            spId.toLowerCase() === 'goat_talking' &&
            !charSpeech.trim() &&
            !/(talk|speak|bleat|মে-এ্যা|ডাক|কথা)/i.test(String(nextCh.action || ''));
          const validExplicitSprite =
            spId && !isSilentNonTalkingGoat
              ? spriteCatalog.find((a) => a.id.toLowerCase() === spId.toLowerCase())
              : undefined;
          const validSameActor =
            validExplicitSprite &&
            (tryResolveActorId(
              `${validExplicitSprite.id} ${validExplicitSprite.name} ${validExplicitSprite.keywords.join(' ')}`
            ) ?? canonicalId) === canonicalId
              ? validExplicitSprite
              : undefined;

          const matchedSprite =
            validSameActor ||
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
          } else {
            nextCh.kind = 'human_rig';
            delete nextCh.spriteAssetId;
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
            const expectedFacing =
              Number.isFinite(totalDx) && Math.abs(totalDx) > 0.14
                ? totalDx > 0
                  ? 1
                  : -1
                : null;
            let lastValidFacing: 1 | -1 = expectedFacing ?? 1;
            nextCh.keyframes = kfs.map((kf) => {
              const rawY = Number(kf.y);
              const safeY = Number.isFinite(rawY) ? Math.max(-0.35, Math.min(0.85, rawY)) : 0;
              const rawFacing = Number(kf.facing);
              const facing: 1 | -1 =
                rawFacing === 1 || rawFacing === -1
                  ? rawFacing
                  : lastValidFacing;
              lastValidFacing = facing;
              return {
                ...kf,
                y: safeY,
                facing,
              };
            });
          }

          delete nextCh.actorDescription;
          resolvedChars.push(nextCh);
        }

        // Preserve comfortable spacing when multiple characters sprint together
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
            if (actualGap < 0.34) {
              const shift = (0.34 - actualGap) * leadDir;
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

        const rawParallax = Number(sc.parallax);
        const safeParallax = Number.isFinite(rawParallax)
          ? Math.max(-1, Math.min(1, rawParallax))
          : 0;

        const cleanedScene: Record<string, unknown> = {
          ...sc,
          sceneIndex: idx,
          durationSec: Math.max(2.0, Math.min(10.0, Number(sc.durationSec) || 4.0)),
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

      const sanitizedAiScenes = enforceSceneContinuity(
        enforceUniversalSceneSanity(scenes, hybridCatalog)
      );

      const audioAttached = attachAudioAssetsToScenesAndMeta(
        sanitizedAiScenes,
        fullStoryContext,
        chosenMusic
      );

      const totalDurationSec = Number(
        sanitizedAiScenes
          .reduce((acc: number, s) => acc + Number(s.durationSec || 4.0), 0)
          .toFixed(1)
      );
      const timelineEvents = createVideoTimelineEvents(
        sanitizedAiScenes as unknown as VideoScene[],
        [],
        Array.isArray(parsed.timelineEvents) ? parsed.timelineEvents : []
      );

      return res.json({
        id: `vid_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        title: normalizeScriptActors(String(parsed.title || 'ফারহান, গরু ও ছাগলের গল্প')),
        hookBanner: normalizeScriptActors(String(parsed.hookBanner || parsed.title || 'ফারহান, গরু ও ছাগলের গল্প')),
        category: String(parsed.category || (isCustomScriptMode ? 'নিজস্ব স্ক্রিপ্ট' : 'বাংলা কমেডি')),
        engineUsed: 'ai',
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
        storyArc: sanitizedAiScenes.length <= 3 ? 'quick_short' : 'viral_story',
        subtitleStyle: chosenStyle === 'stick_meme' ? 'meme_clean' : 'reels_bold',
        totalDurationSec,
        scenes: sanitizedAiScenes,
        timelineEvents,
        fbCaption: normalizeScriptActors(String(parsed.fbCaption || 'কেমন লাগলো গল্পটি? #FarhanCowGoat #BanglaCartoon')),
        createdAt: new Date().toISOString(),
        seed: Math.floor(Math.random() * 900000) + 100000,
      });
    } catch (aiErr) {
      console.warn(
        'Generate video AI fallback -> local script engine:',
        aiErr instanceof Error ? aiErr.message : aiErr
      );
      return res.json(
        buildLocalVideoFromScript(rawUserScript || buildAutoLocalStoryScript(rawHint), rawHint)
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
  characterName = '',
  sourceGender: 'male' | 'female' = 'male'
): Promise<Buffer> {
  let pitch = 1.0;
  let tempo = 1.0;
  let extraFilters = '';

  const personaKey = resolveVoicePersonaKey(characterId, characterName);

  // Compensate when an upstream fallback engine (like Google Translate bn TTS) provides a female voice for a male character
  const needsFemaleToMaleShift =
    sourceGender === 'female' && (personaKey === 'farhan' || personaKey === 'cow');

  if (needsFemaleToMaleShift) {
    if (personaKey === 'cow') {
      pitch = 0.65;
      tempo = 0.96;
      extraFilters =
        ',bass=g=8:f=105,aecho=0.45:0.4:22:0.12,acompressor=threshold=-18dB:ratio=5:attack=4:release=75,volume=2.45,alimiter=limit=0.95';
    } else {
      // Farhan male voice lock even on female fallback audio
      pitch = voiceEffect === 'panicked' ? 0.81 : 0.78;
      tempo = voiceEffect === 'panicked' ? 1.11 : 1.04;
      extraFilters =
        ',equalizer=f=180:width_type=h:width=140:g=3,acompressor=threshold=-20dB:ratio=3.8:attack=5:release=65,volume=2.05,alimiter=limit=0.95';
    }
  } else if (voiceEffect === 'panicked') {
    pitch = personaKey === 'cow' ? 0.92 : personaKey === 'goat' ? 1.24 : 1.05;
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
    tempo = 0.96;
    extraFilters =
      ',bass=g=8:f=105,aecho=0.45:0.4:22:0.12,acompressor=threshold=-18dB:ratio=5:attack=4:release=75,volume=2.45,alimiter=limit=0.95';
  } else {
    const defaults: Record<CanonicalActorId, { p: number; t: number }> = {
      farhan: { p: 1.03, t: 1.05 },
      cow: { p: 0.76, t: 0.96 },
      goat: { p: 1.22, t: 1.05 },
    };
    const d = defaults[personaKey] || { p: 1.03, t: 1.05 };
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
    const clampedPitch = Math.max(0.64, Math.min(1.32, pitch));
    const compensatingTempo = Math.max(0.65, Math.min(1.65, tempo / clampedPitch));
    const trimSilenceIn =
      'silenceremove=start_periods=1:start_duration=0.01:start_threshold=-42dB:detection=peak,areverse,silenceremove=start_periods=1:start_duration=0.03:start_threshold=-42dB:detection=peak,areverse';
    const trimSilenceTail =
      ',areverse,silenceremove=start_periods=1:start_duration=0.03:start_threshold=-42dB:detection=peak,areverse';
    const filterChain = `${trimSilenceIn},asetrate=24000*${clampedPitch.toFixed(3)},aresample=24000,atempo=${compensatingTempo.toFixed(3)}${extraFilters}${trimSilenceTail}`;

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
    // Google Translate Bengali TTS is inherently female — pass 'female' so Farhan/Cow pitch down cleanly to consistent male voices!
    finalBuffer = Buffer.from(
      await applyVoiceFxWithFfmpeg(rawBuffer, 'mp3', characterId, voiceEffect, characterName, 'female')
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
  const personaKey = resolveVoicePersonaKey(characterId, characterName);
  const persona = CHARACTER_VOICE_MAP[personaKey] || CHARACTER_VOICE_MAP.farhan;
  const sourceGender: 'male' | 'female' = personaKey === 'goat' ? 'female' : 'male';

  let rawBuffer: Buffer | null = null;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const tts = new MsEdgeTTS();
    try {
      await tts.setMetadata(persona.edgeVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(text);
      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Edge TTS timeout')), 9500);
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
      const candidate = Buffer.concat(chunks);
      if (candidate.length >= 128) {
        rawBuffer = candidate;
        break;
      }
      lastErr = new Error('Empty Edge TTS audio');
    } catch (err) {
      lastErr = err;
    } finally {
      try {
        tts.close();
      } catch {
        // Ignore close errors on aborted websocket streams
      }
    }
  }
  if (!rawBuffer) throw lastErr || new Error('Edge TTS synthesis failed');

  let finalBuffer: Buffer = rawBuffer;
  try {
    finalBuffer = Buffer.from(
      await applyVoiceFxWithFfmpeg(rawBuffer, 'mp3', characterId, voiceEffect, characterName, sourceGender)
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
  const personaKey = resolveVoicePersonaKey(characterId, characterName);
  const persona = CHARACTER_VOICE_MAP[personaKey] || CHARACTER_VOICE_MAP.farhan;
  const sourceGender: 'male' | 'female' = personaKey === 'goat' ? 'female' : 'male';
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
    const fxBuffer = await applyVoiceFxWithFfmpeg(rawBuffer, 'wav', characterId, voiceEffect, characterName, sourceGender);
    const durationSec = await getAudioDurationWithFfmpeg(fxBuffer, 'mp3');
    return { buffer: fxBuffer, mime: 'audio/mpeg', durationSec };
  } catch {
    const durationSec = getWavDurationSec(rawBuffer);
    return { buffer: rawBuffer, mime: 'audio/wav', durationSec };
  }
}

app.post('/api/video/synthesize-voices', async (req, res) => {
  try {
    const { scenes = [], voiceEngine = 'auto', timelineEvents = [] } = req.body ?? {};
    if (!Array.isArray(scenes) || scenes.length === 0) {
      return res.json({ voiceClips: [], scenes, timelineEvents: [] });
    }
    const directorPlan: Record<string, unknown>[] = Array.isArray(timelineEvents)
      ? timelineEvents.filter(
          (event): event is Record<string, unknown> =>
            Boolean(event) &&
            typeof event === 'object' &&
            !Array.isArray(event) &&
            !String((event as Record<string, unknown>).audioUrl || '').trim()
        )
      : [];
    const directorSceneOffsets: number[] = [];
    let directorSceneCursor = 0;
    for (const scene of scenes as Array<{ durationSec?: number }>) {
      directorSceneOffsets.push(directorSceneCursor);
      directorSceneCursor += Math.max(1.5, Number(scene.durationSec) || 0);
    }
    const sceneRelativeDirectorPlan = deduplicateDirectorTimelineDialogue(
      directorPlan.map((event) => {
      if (!event || typeof event !== 'object') return event;
      const item = event as Record<string, unknown>;
      const sceneIndex = Number(item.sceneIndex);
      const sceneOffset = directorSceneOffsets[sceneIndex];
      if (!Number.isFinite(sceneOffset)) return event;
      return {
        ...item,
        startTime: Number(item.startTime) - sceneOffset,
        endTime: Number(item.endTime) - sceneOffset,
      };
      })
    );
    if (voiceEngine === 'none') {
      return res.json({
        voiceClips: [],
        scenes,
        timelineEvents: createVideoTimelineEvents(
          scenes as VideoScene[],
          [],
          sceneRelativeDirectorPlan,
          'normalized'
        ),
      });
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
      const plannedDialogueBeats = sceneRelativeDirectorPlan
        .filter(
          (event): event is Record<string, unknown> =>
            Boolean(event) && typeof event === 'object'
        )
        .filter(
          (event) =>
            Number(event.sceneIndex) === sIdx &&
          !String(event.audioUrl || '').trim() &&
            String(event.dialogueText ?? event.dialogue ?? '').trim().length > 0
        )
        .sort((a, b) => Number(a.startTime) - Number(b.startTime))
        .map((event) => {
          const characterIndex = chars.findIndex(
            (character) => character.id === String(event.character || '')
          );
          if (characterIndex < 0) {
            throw new Error(
              `Director dialogue beat references missing character "${String(event.character || '')}" in scene ${sIdx}.`
            );
          }
          return {
            charIndex: characterIndex,
            text: String(event.dialogueText ?? event.dialogue).trim(),
            startTime: getDialogueStartTimeAfterActions(
              sceneRelativeDirectorPlan,
              sIdx,
              String(event.character || ''),
              Number(event.startTime),
              sc.durationSec
            ),
          };
        });
      const speechEntries = deduplicateDialogueEntries(
        plannedDialogueBeats.length > 0
          ? plannedDialogueBeats
          : chars.map((character, charIndex) => ({
              charIndex,
              text: String(character.speech || '').trim(),
              startTime: Number.NaN,
            }))
      );
      let sceneCursor = 0.1;

      for (const speechEntry of speechEntries) {
        const cIdx = speechEntry.charIndex;
        const ch = chars[cIdx];
        if (ch.customAudioDataUrl || ch.customAudioUrl || ch.customAudioAssetId) {
          sceneCursor += VOICE_BEAT_BUFFER_SEC;
          continue;
        }
        const rawSpeech = speechEntry.text;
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
          const requestedStart = Number.isFinite(speechEntry.startTime)
            ? Math.max(0, speechEntry.startTime)
            : sceneCursor;
          const clipStart = Math.max(sceneCursor, requestedStart);
          voiceClips.push({
            sceneIndex: sIdx,
            charIndex: cIdx,
            characterId: ch.id,
            characterName: ch.name,
            text: rawSpeech,
            audioDataUrl: `data:${synth.mime};base64,${synth.buffer.toString('base64')}`,
            durationSec: roundedDur,
            offsetInSceneSec: Number(clipStart.toFixed(2)),
            provider: usedProvider,
          });
          sceneCursor = clipStart + roundedDur + VOICE_BEAT_BUFFER_SEC;
        }
      }

      const hasSpokenClip = voiceClips.some((clip) => clip.sceneIndex === sIdx);
      if (hasSpokenClip) {
        const latestSilentActionEnd = sceneRelativeDirectorPlan
          .filter(
            (event): event is Record<string, unknown> =>
              Boolean(event) &&
              typeof event === 'object' &&
              Number(event.sceneIndex) === sIdx &&
              !String(event.audioUrl || '').trim() &&
              !String(event.dialogueText ?? event.dialogue ?? '').trim() &&
              !['idle', 'talking'].includes(String(event.action || '').toLowerCase())
          )
          .map((event) => Number(event.endTime))
          .filter(Number.isFinite)
          .reduce((latest, endTime) => Math.max(latest, endTime), 0);
        sc.durationSec = Number(
          Math.max(1.8, sceneCursor, latestSilentActionEnd).toFixed(1)
        );
      } else if (sceneCursor > sc.durationSec) {
        sc.durationSec = Number(sceneCursor.toFixed(1));
      }
    }

    return res.json({
      voiceClips,
      scenes: updatedScenes,
      timelineEvents: createVideoTimelineEvents(
        updatedScenes as unknown as VideoScene[],
        voiceClips as VideoVoiceClip[],
        sceneRelativeDirectorPlan,
        'normalized'
      ),
    });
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
        '-fflags',
        '+genpts',
        '-i',
        inPath,
        '-r',
        '30',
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
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.query.download === '1') {
      return res.download(filePath, item.fileName);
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
  const httpServer = http.createServer(app);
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
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
        hmr: hmrDisabled ? false : true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`@@RAFU FOLK@@ Stick-Meme & Cartoon Studio listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server startup error:', err);
  process.exit(1);
});
