import type {
  HybridAssetItem,
  VideoChromaKeyMode,
  VideoCharacterState,
  VideoScript,
} from '../types/comic';
import {
  type CanonicalActorId,
  resolveCanonicalCharacterId,
  tryResolveActorId,
} from './characterDictionary';
import { loadCustomAssetsFromVault, saveCustomAssetToVault } from './videoStorage';

export const BUILTIN_HYBRID_ASSETS: HybridAssetItem[] = [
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
  // === COW (গরু) Live Video Clips ===
  {
    id: 'cow_walk_video',
    name: 'cow walk video',
    keywords: ['cow', 'walk', 'video', 'গরু', 'হাঁট', 'হাঁটছে', 'হেঁটে', 'কথা', 'talk', 'idle'],
    category: 'sprite_actor',
    format: 'mp4',
    source: 'folder',
    url: '/assets/actors/cow_walk_video.mp4',
    cols: 1,
    rows: 1,
    frameCount: 1,
    fps: 24,
    chromaKey: 'auto',
  },
  {
    id: 'cow_charge_video',
    name: 'cow charge video',
    keywords: ['cow', 'charge', 'video', 'গরু', 'গুঁতো', 'তেড়ে', 'তাড়া', 'দৌড়ানি', 'আক্রমণ', 'রাগ', 'দৌড়', 'run', 'chase', 'attack', 'angry'],
    category: 'sprite_actor',
    format: 'mp4',
    source: 'folder',
    url: '/assets/actors/cow_charge_video.mp4',
    cols: 1,
    rows: 1,
    frameCount: 1,
    fps: 24,
    chromaKey: 'auto',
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
  // === FARHAN (ফারহান) Live Video Clips ===
  {
    id: 'farhan_walk_clip',
    name: 'farhan walk clip',
    keywords: ['farhan', 'walk', 'clip', 'ফারহান', 'হাঁট', 'হাঁটছে', 'হেঁটে', 'কথা', 'talk', 'idle'],
    category: 'sprite_actor',
    format: 'mp4',
    source: 'folder',
    url: '/assets/actors/farhan_walk_clip.mp4',
    cols: 1,
    rows: 1,
    frameCount: 1,
    fps: 24,
    chromaKey: 'auto',
  },
  {
    id: 'farhan_run_clip',
    name: 'farhan run clip',
    keywords: ['farhan', 'run', 'clip', 'ফারহান', 'দৌড়', 'দৌড়াচ্ছে', 'পালা', 'ভাগ', 'তাড়া', 'flee', 'escape'],
    category: 'sprite_actor',
    format: 'mp4',
    source: 'folder',
    url: '/assets/actors/farhan_run_clip.mp4',
    cols: 1,
    rows: 1,
    frameCount: 1,
    fps: 24,
    chromaKey: 'auto',
  },
];

export interface SpriteFrameRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export interface SpriteSheetMetrics {
  cols: number;
  rows: number;
  cellBottomRatios: number[];
  maxBottomRatio: number;
  minBottomRatio: number;
  rowMaxBottomRatios?: number[];
  rowSpans?: number[];
  frameRects?: SpriteFrameRect[];
}

let cachedCatalog: HybridAssetItem[] = [...BUILTIN_HYBRID_ASSETS];
const imageCache = new Map<string, HTMLImageElement>();
const spriteMetricsByImg = new WeakMap<HTMLImageElement, SpriteSheetMetrics>();
const fallbackDataUrlByAssetUrl = new Map<string, string>();
const pendingLoads = new Map<string, Promise<HTMLImageElement | null>>();
const imageLoadListeners = new Set<() => void>();

function notifyImageLoadListeners() {
  imageLoadListeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // ignore listener errors
    }
  });
}

export function subscribeAssetImageLoads(listener: () => void): () => void {
  imageLoadListeners.add(listener);
  return () => {
    imageLoadListeners.delete(listener);
  };
}

export function isAudioAssetCategory(cat?: HybridAssetItem['category']): boolean {
  return cat === 'audio_song' || cat === 'audio_bgm' || cat === 'audio_sfx';
}

export function isVideoAssetFormat(fmt?: HybridAssetItem['format']): boolean {
  return fmt === 'webm' || fmt === 'mp4';
}

function registerAssetBackupKeys(asset: HybridAssetItem, dataUrl: string) {
  if (!dataUrl) return;
  fallbackDataUrlByAssetUrl.set(asset.id, dataUrl);
  if (asset.url) {
    fallbackDataUrlByAssetUrl.set(asset.url, dataUrl);
    try {
      const decodedUrl = decodeURIComponent(asset.url);
      fallbackDataUrlByAssetUrl.set(decodedUrl, dataUrl);
      const base = decodedUrl.split('/').pop() || '';
      if (base) {
        fallbackDataUrlByAssetUrl.set(base, dataUrl);
        fallbackDataUrlByAssetUrl.set(base.replace(/\.[^.]+$/, ''), dataUrl);
      }
    } catch {
      // ignore malformed uri
    }
  }
  if (asset.fileName) {
    fallbackDataUrlByAssetUrl.set(`/api/assets/file/${asset.fileName}`, dataUrl);
    fallbackDataUrlByAssetUrl.set(asset.fileName, dataUrl);
  }
}

export async function saveUploadedAssetLocally(
  asset: HybridAssetItem,
  dataUrl: string
): Promise<void> {
  if (dataUrl) {
    registerAssetBackupKeys(asset, dataUrl);
  }
  const byId = new Map<string, HybridAssetItem>();
  for (const item of cachedCatalog) byId.set(item.id, item);
  byId.set(asset.id, { ...asset, url: asset.url || dataUrl });
  cachedCatalog = Array.from(byId.values());
  if (dataUrl) {
    await saveCustomAssetToVault(asset, dataUrl).catch(() => {});
  }
}

export function resolveAssetUrlWithBackup(url?: string, assetId?: string): string | undefined {
  if (url && url.startsWith('data:')) {
    return url;
  }
  if (assetId && fallbackDataUrlByAssetUrl.has(assetId)) {
    const byId = fallbackDataUrlByAssetUrl.get(assetId);
    const inCatalog = findAssetByIdOrTheme(assetId);
    // If catalog already resolved to IndexedDB dataUrl (server disk missing), return it directly
    if (inCatalog?.url?.startsWith('data:')) return inCatalog.url;
    if (url && !url.startsWith('data:')) return url;
    if (byId) return byId;
  }
  if (url) {
    return url;
  }
  if (assetId) {
    const asset = findAssetByIdOrTheme(assetId);
    return asset?.url || fallbackDataUrlByAssetUrl.get(assetId);
  }
  return undefined;
}

export function getAudioBackupDataUrl(url?: string, assetId?: string): string | undefined {
  if (assetId && fallbackDataUrlByAssetUrl.has(assetId)) {
    return fallbackDataUrlByAssetUrl.get(assetId);
  }
  if (url) {
    if (fallbackDataUrlByAssetUrl.has(url)) {
      return fallbackDataUrlByAssetUrl.get(url);
    }
    try {
      const decoded = decodeURIComponent(url);
      if (fallbackDataUrlByAssetUrl.has(decoded)) {
        return fallbackDataUrlByAssetUrl.get(decoded);
      }
      const base = decoded.split('/').pop() || '';
      if (base && fallbackDataUrlByAssetUrl.has(base)) {
        return fallbackDataUrlByAssetUrl.get(base);
      }
      const stem = base.replace(/\.[^.]+$/, '');
      if (stem && fallbackDataUrlByAssetUrl.has(stem)) {
        return fallbackDataUrlByAssetUrl.get(stem);
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

export function getSpriteSheetMetrics(
  img: HTMLImageElement | null | undefined
): SpriteSheetMetrics | undefined {
  if (!img) return undefined;
  return spriteMetricsByImg.get(img);
}

export function getCachedAssetCatalog(): HybridAssetItem[] {
  return cachedCatalog;
}

export function getClientCustomAssetSummaries(): Array<{
  id: string;
  name: string;
  keywords: string[];
  category: HybridAssetItem['category'];
  format: HybridAssetItem['format'];
  cols?: number;
  rows?: number;
  frameCount?: number;
  fps?: number;
  chromaKey?: VideoChromaKeyMode;
}> {
  return cachedCatalog
    .filter((a) => a.source !== 'builtin')
    .map((a) => ({
      id: a.id,
      name: a.name,
      keywords: a.keywords,
      category: a.category,
      format: a.format,
      cols: a.cols,
      rows: a.rows,
      frameCount: a.frameCount,
      fps: a.fps,
      ...(a.chromaKey ? { chromaKey: a.chromaKey } : {}),
    }));
}

export function setCachedAssetCatalog(items: HybridAssetItem[]) {
  const byId = new Map<string, HybridAssetItem>();
  if (items.length === 0) {
    for (const b of BUILTIN_HYBRID_ASSETS) byId.set(b.id, b);
  }
  for (const item of items) byId.set(item.id, item);
  cachedCatalog = Array.from(byId.values());
}

export async function refreshAssetCatalog(): Promise<HybridAssetItem[]> {
  let serverAssets: HybridAssetItem[] = [];
  try {
    const res = await fetch('/api/assets');
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.assets)) {
        serverAssets = data.assets;
      }
    }
  } catch {
    // Keep offline fallback
  }

  const vaultRecords = await loadCustomAssetsFromVault().catch(() => []);
  const byId = new Map<string, HybridAssetItem>();
  if (serverAssets.length === 0) {
    for (const b of BUILTIN_HYBRID_ASSETS) byId.set(b.id, b);
  }

  // Register IndexedDB backups first (in case Render free disk slept/reset)
  for (const rec of vaultRecords) {
    if (!rec?.asset?.id) continue;
    if (rec.dataUrl) {
      registerAssetBackupKeys(rec.asset, rec.dataUrl);
    }
    byId.set(rec.asset.id, {
      ...rec.asset,
      url: rec.dataUrl || rec.asset.url,
    });
  }

  // Merge live server assets (preferring server URL if available, while keeping vault dataUrl fallback)
  for (const sa of serverAssets) {
    if (!sa?.id) continue;
    const vaultBackup = fallbackDataUrlByAssetUrl.get(sa.id);
    if (vaultBackup) {
      registerAssetBackupKeys(sa, vaultBackup);
    }
    byId.set(sa.id, sa);
  }

  cachedCatalog = Array.from(byId.values());
  return cachedCatalog;
}

export function findAssetByIdOrTheme(idOrTheme?: string): HybridAssetItem | undefined {
  if (!idOrTheme) return undefined;
  const normalized = idOrTheme.trim().toLowerCase();
  const exact = cachedCatalog.find((a) => a.id.toLowerCase() === normalized);
  if (exact) return exact;

  const aliasCandidates: Record<string, string[]> = {
    boy_scared: ['farhan_scared_surprised', 'farhan_walk_clip', 'farhan_run_clip'],
    rafu_scared: ['farhan_scared_surprised', 'farhan_walk_clip', 'farhan_run_clip'],
    farhan_scared: ['farhan_scared_surprised', 'farhan_walk_clip', 'farhan_run_clip'],
    farhan_scared_surprised: ['farhan_walk_clip', 'farhan_run_clip', 'farhan_walk'],
    farhan_jump: ['farhan_run_clip', 'farhan_walk_clip', 'farhan_walk'],
    rafu_walk_talk: ['farhan_walk', 'farhan_walk_clip'],
    farhan_walk_talk: ['farhan_walk', 'farhan_walk_clip'],
    farhan_walk: ['farhan_walk_clip', 'farhan_run_clip'],
    rafu_running_away: ['farhan_run', 'farhan_run_clip'],
    farhan_running_away: ['farhan_run', 'farhan_run_clip'],
    farhan_run: ['farhan_run_clip', 'farhan_walk_clip'],
    cow: ['cow_eating', 'cow_walk_video', 'cow_charge_video'],
    cow_grass_eating: ['cow_eating', 'cow_walk_video'],
    cow_eating: ['cow_walk_video', 'cow_charge_video'],
    cow_walk: ['cow_walk_video', 'cow_charge_video'],
    cow_sit_lie_down: ['cow_walk_video', 'cow_charge_video'],
    cow_mooing: ['cow_talking_mooing', 'cow_walk_video'],
    cow_talking_mooing: ['cow_walk_video', 'cow_charge_video'],
    cow_angry: ['cow_charge_video', 'cow_walk_video'],
    cow_run: ['cow_charge_video', 'cow_walk_video'],
    cow_attacking: ['cow_run', 'cow_charge_video'],
    goat: ['goat_walk', 'goat_eating', 'goat_talking'],
    field: ['feild', 'field_meadow'],
  };

  const candidates = aliasCandidates[normalized];
  if (candidates) {
    for (const c of candidates) {
      const hit = cachedCatalog.find((a) => a.id.toLowerCase() === c.toLowerCase());
      if (hit) return hit;
    }
  }
  return undefined;
}

function hashKey(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `svg_${(h >>> 0).toString(16)}`;
}

function isNearWhitePixel(data: Uint8ClampedArray, idx4: number, minLum = 212): boolean {
  const a = data[idx4 + 3];
  if (a < 25) return false;
  const r = data[idx4];
  const g = data[idx4 + 1];
  const b = data[idx4 + 2];
  const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
  const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
  return minC >= minLum && maxC - minC <= 26;
}

function findBestHorizontalCuts(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  cols: number
): number[] {
  const safeCols = Math.max(1, cols);
  const cellW = w / safeCols;
  const colAlpha = new Int32Array(w);
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = 0; y < h; y++) {
      const a = data[(y * w + x) * 4 + 3];
      if (a >= 40) sum += a;
    }
    colAlpha[x] = sum;
  }
  const cuts = [0];
  for (let k = 1; k < safeCols; k++) {
    const nominal = Math.round(k * cellW);
    const minCut = Math.max(cuts[cuts.length - 1] + 50, nominal - Math.round(cellW * 0.45));
    const maxCut = Math.min(w - (safeCols - k) * 50, nominal + Math.round(cellW * 0.45));
    let bestX = nominal;
    let bestScore = Infinity;
    for (let x = minCut; x <= maxCut; x++) {
      const score = colAlpha[x] + Math.abs(x - nominal) * 0.05;
      if (score < bestScore) {
        bestScore = score;
        bestX = x;
      }
    }
    cuts.push(bestX);
  }
  cuts.push(w);
  return cuts;
}

function measureCellBottomMetrics(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  cols: number,
  rows: number
): SpriteSheetMetrics {
  const safeCols = Math.max(1, cols);
  const safeRows = Math.max(1, rows);
  const cellBottomRatios: number[] = [];
  const frameRects: SpriteFrameRect[] | undefined =
    safeRows === 1 && safeCols >= 4 ? [] : undefined;
  const cuts = frameRects ? findBestHorizontalCuts(data, w, h, safeCols) : null;

  let maxBottomRatio = 0;
  let minBottomRatio = 1;
  const rowMaxBottomRatios: number[] = [];
  const rowSpans: number[] = [];

  for (let r = 0; r < safeRows; r++) {
    const y0 = Math.floor((r * h) / safeRows);
    const y1 = Math.floor(((r + 1) * h) / safeRows);
    const cellH = Math.max(1, y1 - y0);
    let rowMax = 0;
    let rowMin = 1;
    for (let c = 0; c < safeCols; c++) {
      const x0 = cuts ? cuts[c] : Math.floor((c * w) / safeCols);
      const x1 = cuts ? cuts[c + 1] : Math.floor(((c + 1) * w) / safeCols);
      if (frameRects) {
        frameRects.push({ sx: x0, sy: y0, sw: Math.max(1, x1 - x0), sh: cellH });
      }

      let bottomY = -1;
      for (let py = y1 - 2; py >= y0 + 2; py--) {
        let opaqueCount = 0;
        const rowOffset = py * w;
        for (let px = x0 + 2; px < x1 - 2; px++) {
          if (data[(rowOffset + px) * 4 + 3] >= 80) {
            opaqueCount++;
            if (opaqueCount >= 2) {
              bottomY = py;
              break;
            }
          }
        }
        if (bottomY !== -1) break;
      }

      const ratio = bottomY !== -1 ? (bottomY - y0 + 1) / cellH : 0.94;
      cellBottomRatios.push(ratio);
      if (ratio > maxBottomRatio) maxBottomRatio = ratio;
      if (ratio < minBottomRatio) minBottomRatio = ratio;
      if (ratio > rowMax) rowMax = ratio;
      if (ratio < rowMin) rowMin = ratio;
    }
    rowMaxBottomRatios.push(rowMax || 0.94);
    rowSpans.push(rowMax > rowMin ? rowMax - rowMin : 0);
  }

  return {
    cols: safeCols,
    rows: safeRows,
    cellBottomRatios,
    maxBottomRatio: maxBottomRatio || 0.94,
    minBottomRatio: minBottomRatio <= 1 ? minBottomRatio : 0.94,
    rowMaxBottomRatios,
    rowSpans,
    frameRects,
  };
}

function cleanOpaqueSpriteSheetWhiteBg(
  img: HTMLImageElement,
  cols: number,
  rows: number,
  cleanLowerEnclosedPockets = false
): Promise<HTMLImageElement> {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (w <= 0 || h <= 0 || typeof document === 'undefined') {
    return Promise.resolve(img);
  }

  try {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return Promise.resolve(img);

    ctx.drawImage(img, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;

    // Quick corner check: only strip outer background if corners are opaque near-white (e.g. PNG-traced SVGs)
    const sampleCoords = [
      [0, 0],
      [w - 1, 0],
      [0, h - 1],
      [w - 1, h - 1],
    ];
    let opaqueWhiteCorners = 0;
    for (const [sx, sy] of sampleCoords) {
      const idx = (sy * w + sx) * 4;
      if (data[idx + 3] >= 200 && isNearWhitePixel(data, idx, 224)) {
        opaqueWhiteCorners++;
      }
    }
    if (opaqueWhiteCorners === 0 && !cleanLowerEnclosedPockets) {
      spriteMetricsByImg.set(img, measureCellBottomMetrics(data, w, h, cols, rows));
      return Promise.resolve(img);
    }

    const safeCols = Math.max(1, cols);
    const safeRows = Math.max(1, rows);
    const visited = new Uint8Array(w * h);
    let clearedAnyPixel = false;

    if (opaqueWhiteCorners > 0) {
      const maxCellW = Math.ceil(w / safeCols) + 2;
      const maxCellH = Math.ceil(h / safeRows) + 2;
      const queue = new Int32Array(maxCellW * maxCellH);

      for (let r = 0; r < safeRows; r++) {
        const y0 = Math.floor((r * h) / safeRows);
        const y1 = Math.floor(((r + 1) * h) / safeRows);
        for (let c = 0; c < safeCols; c++) {
          const x0 = Math.floor((c * w) / safeCols);
          const x1 = Math.floor(((c + 1) * w) / safeCols);

          let head = 0;
          let tail = 0;

          const trySeed = (px: number, py: number) => {
            const p = py * w + px;
            if (visited[p]) return;
            if (isNearWhitePixel(data, p * 4, 212)) {
              visited[p] = 1;
              queue[tail++] = p;
            }
          };

          for (let px = x0; px < x1; px++) {
            trySeed(px, y0);
            trySeed(px, y1 - 1);
          }
          for (let py = y0; py < y1; py++) {
            trySeed(x0, py);
            trySeed(x1 - 1, py);
          }

          while (head < tail) {
            const p = queue[head++];
            data[p * 4 + 3] = 0;
            clearedAnyPixel = true;
            const px = p % w;
            const py = (p / w) | 0;

            if (px > x0) {
              const np = p - 1;
              if (!visited[np] && isNearWhitePixel(data, np * 4, 212)) {
                visited[np] = 1;
                queue[tail++] = np;
              }
            }
            if (px + 1 < x1) {
              const np = p + 1;
              if (!visited[np] && isNearWhitePixel(data, np * 4, 212)) {
                visited[np] = 1;
                queue[tail++] = np;
              }
            }
            if (py > y0) {
              const np = p - w;
              if (!visited[np] && isNearWhitePixel(data, np * 4, 212)) {
                visited[np] = 1;
                queue[tail++] = np;
              }
            }
            if (py + 1 < y1) {
              const np = p + w;
              if (!visited[np] && isNearWhitePixel(data, np * 4, 212)) {
                visited[np] = 1;
                queue[tail++] = np;
              }
            }
          }
        }
      }
    }

    // Farhan wears green shirt / red pants / dark shoes and has no valid white fills in lower body:
    // remove any enclosed opaque white background pockets trapped between trouser legs/shoes.
    if (cleanLowerEnclosedPockets) {
      const yStart = Math.floor(h * 0.56);
      const pocketChecked = new Uint8Array(w * h);
      const isPocketWhite = (pixelIndex: number) => {
        const idx4 = pixelIndex * 4;
        if (data[idx4 + 3] < 200) return false;
        const r = data[idx4];
        const g = data[idx4 + 1];
        const b = data[idx4 + 2];
        const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
        const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
        return minC >= 202 && maxC - minC <= 32;
      };

      for (let py = yStart; py < h; py++) {
        for (let px = 0; px < w; px++) {
          const seed = py * w + px;
          if (visited[seed] || pocketChecked[seed] || !isPocketWhite(seed)) continue;
          const comp: number[] = [seed];
          pocketChecked[seed] = 1;
          let head = 0;
          while (head < comp.length) {
            const p = comp[head++];
            const cx = p % w;
            const cy = (p / w) | 0;
            if (cx > 0) {
              const np = p - 1;
              if (!visited[np] && !pocketChecked[np] && isPocketWhite(np)) {
                pocketChecked[np] = 1;
                comp.push(np);
              }
            }
            if (cx + 1 < w) {
              const np = p + 1;
              if (!visited[np] && !pocketChecked[np] && isPocketWhite(np)) {
                pocketChecked[np] = 1;
                comp.push(np);
              }
            }
            if (cy > yStart) {
              const np = p - w;
              if (!visited[np] && !pocketChecked[np] && isPocketWhite(np)) {
                pocketChecked[np] = 1;
                comp.push(np);
              }
            }
            if (cy + 1 < h) {
              const np = p + w;
              if (!visited[np] && !pocketChecked[np] && isPocketWhite(np)) {
                pocketChecked[np] = 1;
                comp.push(np);
              }
            }
          }

          if (comp.length >= 80) {
            for (let i = 0; i < comp.length; i++) {
              const p = comp[i];
              data[p * 4 + 3] = 0;
              visited[p] = 1;
            }
            clearedAnyPixel = true;
          }
        }
      }
    }

    if (!clearedAnyPixel) {
      spriteMetricsByImg.set(img, measureCellBottomMetrics(data, w, h, safeCols, safeRows));
      return Promise.resolve(img);
    }

    // Softly feather 1px anti-aliased bright-gray edge touching cleared background
    for (let y = 1; y < h - 1; y++) {
      const rowOff = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = rowOff + x;
        if (visited[p]) continue;
        const idx4 = p * 4;
        if (data[idx4 + 3] === 0) continue;
        if (
          !visited[p - 1] &&
          !visited[p + 1] &&
          !visited[p - w] &&
          !visited[p + w]
        ) {
          continue;
        }
        const lum = (data[idx4] + data[idx4 + 1] + data[idx4 + 2]) / 3;
        const spread =
          Math.max(data[idx4], data[idx4 + 1], data[idx4 + 2]) -
          Math.min(data[idx4], data[idx4 + 1], data[idx4 + 2]);
        if (lum >= 175 && spread <= 24) {
          data[idx4 + 3] = lum >= 200 ? 0 : Math.round(((215 - lum) / 40) * 180);
        }
      }
    }

    const metrics = measureCellBottomMetrics(data, w, h, safeCols, safeRows);
    ctx.putImageData(imgData, 0, 0);
    const pngDataUrl = canvas.toDataURL('image/png');
    return new Promise<HTMLImageElement>((resolve) => {
      const cleaned = new Image();
      cleaned.onload = () => {
        spriteMetricsByImg.set(cleaned, metrics);
        resolve(cleaned);
      };
      cleaned.onerror = () => {
        spriteMetricsByImg.set(img, metrics);
        resolve(img);
      };
      cleaned.src = pngDataUrl;
    });
  } catch {
    return Promise.resolve(img);
  }
}

export function loadImageFromUrl(
  url: string,
  metaHint?: Pick<HybridAssetItem, 'category' | 'cols' | 'rows'>
): Promise<HTMLImageElement | null> {
  if (!url) return Promise.resolve(null);
  const existing = imageCache.get(url);
  if (existing && existing.complete && existing.naturalWidth > 0) {
    return Promise.resolve(existing);
  }
  const inflight = pendingLoads.get(url);
  if (inflight) return inflight;

  const catalogEntry = cachedCatalog.find(
    (a) => a.url === url || `/api/assets/file/${a.id}` === url
  );
  const catalogMatch = metaHint || catalogEntry;
  const urlLow = url.toLowerCase();
  const entryIdLow = catalogEntry?.id?.toLowerCase() || '';
  const isFarhanBuiltinPocketAsset = [
    'farhan_walk',
    'farhan_run',
    'farhan_jump',
    'farhan_scared_surprised',
  ].some((id) => entryIdLow === id || urlLow.includes(`${id}.png`));

  const finalizeLoaded = async (loaded: HTMLImageElement): Promise<HTMLImageElement> => {
    const ratio = loaded.naturalHeight > 0 ? loaded.naturalWidth / loaded.naturalHeight : 0;
    const isLikely4x2 =
      loaded.naturalWidth >= 1100 &&
      loaded.naturalHeight >= 550 &&
      ratio >= 1.55 &&
      ratio <= 2.15;
    const isLikely8x1 =
      loaded.naturalWidth >= 1400 &&
      loaded.naturalHeight >= 300 &&
      ratio >= 3.0;
    const isSprite = catalogMatch?.category === 'sprite_actor' || isLikely4x2 || isLikely8x1;
    if (isSprite && catalogMatch?.category !== 'background') {
      const cols = Math.max(1, catalogMatch?.cols || (isLikely8x1 ? 8 : 4));
      const rows = Math.max(1, catalogMatch?.rows || (isLikely4x2 ? 2 : 1));
      return cleanOpaqueSpriteSheetWhiteBg(loaded, cols, rows, isFarhanBuiltinPocketAsset);
    }
    return loaded;
  };

  const p = new Promise<HTMLImageElement | null>((resolve) => {
    const finishSuccess = (loadedImg: HTMLImageElement) => {
      finalizeLoaded(loadedImg)
        .then((readyImg) => {
          imageCache.set(url, readyImg);
          pendingLoads.delete(url);
          notifyImageLoadListeners();
          resolve(readyImg);
        })
        .catch(() => {
          imageCache.set(url, loadedImg);
          pendingLoads.delete(url);
          notifyImageLoadListeners();
          resolve(loadedImg);
        });
    };

    const tryBackupOrNull = () => {
      const backup = fallbackDataUrlByAssetUrl.get(url);
      if (backup && backup !== url) {
        const retryImg = new Image();
        retryImg.onload = () => finishSuccess(retryImg);
        retryImg.onerror = () => {
          pendingLoads.delete(url);
          resolve(null);
        };
        retryImg.src = backup;
        return;
      }
      pendingLoads.delete(url);
      resolve(null);
    };

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => finishSuccess(img);
    img.onerror = () => {
      // Retry without crossOrigin if a proxy/CDN stripped CORS headers on same-origin assets
      if (!url.startsWith('data:') && !url.startsWith('blob:')) {
        const plainImg = new Image();
        plainImg.onload = () => finishSuccess(plainImg);
        plainImg.onerror = () => tryBackupOrNull();
        plainImg.src = url;
        return;
      }
      tryBackupOrNull();
    };
    img.src = url;
  });

  pendingLoads.set(url, p);
  return p;
}

export function getLoadedImageSync(url?: string): HTMLImageElement | null {
  if (!url) return null;
  const img = imageCache.get(url);
  if (img && img.complete && img.naturalWidth > 0) return img;
  if (!pendingLoads.has(url)) {
    void loadImageFromUrl(url);
  }
  return null;
}

export function getInlineSvgDataUrl(svgMarkup?: string): string | null {
  if (!svgMarkup || !svgMarkup.includes('<svg')) return null;
  const key = hashKey(svgMarkup);
  if (!imageCache.has(key)) {
    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
    if (!pendingLoads.has(key)) {
      const p = new Promise<HTMLImageElement | null>((resolve) => {
        const img = new Image();
        img.onload = () => {
          imageCache.set(key, img);
          pendingLoads.delete(key);
          resolve(img);
        };
        img.onerror = () => {
          pendingLoads.delete(key);
          resolve(null);
        };
        img.src = dataUrl;
      });
      pendingLoads.set(key, p);
    }
  }
  return key;
}

export function getLoadedInlineSvgSync(svgMarkup?: string): HTMLImageElement | null {
  const key = getInlineSvgDataUrl(svgMarkup);
  if (!key) return null;
  const img = imageCache.get(key);
  return img && img.complete && img.naturalWidth > 0 ? img : null;
}

export async function preloadScriptAssets(script: VideoScript): Promise<void> {
  await refreshAssetCatalog();
  const tasks: Array<Promise<unknown>> = [];

  for (const sc of script.scenes) {
    const bgAsset =
      findAssetByIdOrTheme(sc.backgroundAssetId) || findAssetByIdOrTheme(sc.theme);
    if (bgAsset?.url) {
      tasks.push(loadImageFromUrl(bgAsset.url));
    }
    if (sc.backgroundInlineSvg) {
      const key = getInlineSvgDataUrl(sc.backgroundInlineSvg);
      if (key && pendingLoads.has(key)) {
        tasks.push(pendingLoads.get(key)!);
      }
    }
    for (const ch of sc.characters) {
      const actorAsset = resolveSpriteAssetForCharacter(ch, sc.captionTop);
      if (actorAsset?.url) {
        if (isVideoAssetFormat(actorAsset.format)) {
          tasks.push(loadVideoFromUrl(actorAsset.url, actorAsset));
        } else {
          tasks.push(loadImageFromUrl(actorAsset.url));
        }
      }
      if (ch.inlineSvg) {
        const key = getInlineSvgDataUrl(ch.inlineSvg);
        if (key && pendingLoads.has(key)) {
          tasks.push(pendingLoads.get(key)!);
        }
      }
    }
  }

  await Promise.all(tasks);
}

function isActionMatch(text: string, patterns: RegExp): boolean {
  return patterns.test(text);
}

const GENERIC_ACTOR_PLACEHOLDERS = new Set([
  'cow',
  'goat',
  'farhan',
  'গরু',
  'ছাগল',
  'ফারহান',
  'boy',
  'rafu',
]);

function normalizeQueryText(input: string): string {
  return String(input || '')
    .toLowerCase()
    .replace(/গুরু/g, 'গরু')
    .replace(/রফু/g, 'ফারহান')
    .replace(/রাফু/g, 'ফারহান')
    .replace(/গুতু/g, 'গুঁতো')
    .replace(/দোড়ানি/g, 'দৌড়ানি');
}

export function findBestCustomSpriteForActor(
  actorId: 'farhan' | 'cow' | 'goat',
  queryText: string
): HybridAssetItem | undefined {
  const q = normalizeQueryText(queryText);
  if (!q.trim()) return undefined;
  const customSprites = cachedCatalog.filter(
    (a) => a.category === 'sprite_actor' && a.source !== 'builtin'
  );
  if (customSprites.length === 0) return undefined;

  let best: HybridAssetItem | undefined;
  let bestScore = 0;

  for (const asset of customSprites) {
    const assetIdentity = normalizeQueryText(
      `${asset.id} ${asset.name} ${asset.keywords.join(' ')}`
    );
    const assetActor = tryResolveActorId(assetIdentity);
    if (assetActor && assetActor !== actorId) continue;

    let score = 0;
    const idLow = asset.id.toLowerCase();
    if (idLow.length >= 3 && q.includes(idLow)) score += 14;

    const actorNames = new Set(['farhan', 'cow', 'goat', 'ফারহান', 'গরু', 'ছাগল', 'boy', 'rafu']);
    for (const kw of asset.keywords) {
      const k = normalizeQueryText(kw).trim();
      if (k.length < 2) continue;
      if (q.includes(k)) {
        score += actorNames.has(k) ? 1 : 9;
      }
    }

    const nameWords = normalizeQueryText(asset.name)
      .split(/[\s,_\-।()]+/)
      .filter((w) => w.length >= 2);
    for (const w of nameWords) {
      if (q.includes(w)) {
        score += actorNames.has(w) ? 1 : 6;
      }
    }

    if (score >= 6 && score > bestScore) {
      bestScore = score;
      best = asset;
    }
  }

  return best;
}

export function selectActionAwareSpriteId(
  char: Pick<VideoCharacterState, 'id' | 'name' | 'action' | 'expression' | 'speech' | 'spriteAssetId'>,
  sceneContext = ''
): string | undefined {
  const rawSpId = (char.spriteAssetId || '').trim();
  const spIdLow = rawSpId.toLowerCase();

  // Respect any explicit valid sprite sheet already chosen by script, AI, or user
  if (rawSpId && !GENERIC_ACTOR_PLACEHOLDERS.has(spIdLow)) {
    const existing = findAssetByIdOrTheme(rawSpId);
    if (existing && existing.category === 'sprite_actor') {
      return existing.id;
    }
  }

  const actionLow = (char.action || '').toLowerCase();
  const expLow = (char.expression || '').toLowerCase();
  const speechLow = (char.speech || '').toLowerCase();
  const normalizedCtx = normalizeQueryText(`${actionLow} ${speechLow} ${sceneContext}`);

  const actorId =
    tryResolveActorId(spIdLow) ||
    tryResolveActorId(char.name) ||
    tryResolveActorId(char.id);

  // Prefer user-uploaded / folder / custom sprites whenever keywords match this beat
  if (actorId) {
    const customMatch = findBestCustomSpriteForActor(actorId, normalizedCtx);
    if (customMatch) {
      return customMatch.id;
    }
  }

  const pickExistingSpriteId = (
    preferredIds: string[],
    targetActor: CanonicalActorId
  ): string | undefined => {
    for (const id of preferredIds) {
      const hit = findAssetByIdOrTheme(id);
      if (hit && hit.category === 'sprite_actor') return hit.id;
    }
    const actorPool = cachedCatalog.filter((a) => {
      if (a.category !== 'sprite_actor') return false;
      const ident = `${a.id} ${a.name} ${a.keywords.join(' ')}`.toLowerCase();
      return tryResolveActorId(ident) === targetActor;
    });
    if (actorPool.length === 0) return undefined;
    return (
      actorPool.find((a) => /(walk|eat|talk|idle|sit)/i.test(a.id))?.id || actorPool[0].id
    );
  };

  // Cow family -> prefer live existing assets
  if (actorId === 'cow') {
    if (
      spIdLow === 'cow_sit_lie_down' ||
      /(sit|lie|rest|sleep|বসা|বসে|শুয়ে|বিশ্রাম|ঘুম)/.test(actionLow)
    ) {
      return pickExistingSpriteId(['cow_sit_lie_down', 'cow_eating', 'cow_walk_video', 'cow_walk'], 'cow');
    }
    if (
      spIdLow === 'cow_run' ||
      spIdLow === 'cow_attacking' ||
      spIdLow === 'cow_charge_video' ||
      /(run|flee|chase|attack|charge|dour|দৌড়|তাড়া|দৌড়ানি)/.test(actionLow) ||
      /(তাড়া|দৌড়ানি|দৌড়|তেড়ে|আক্রমণ|ধাক্কা|\brun(?:ning)?\b|\bchas(?:e|ing)\b|\bcharg)/.test(normalizedCtx)
    ) {
      return pickExistingSpriteId(['cow_run', 'cow_charge_video', 'cow_angry', 'cow_walk_video', 'cow_walk'], 'cow');
    }
    if (
      spIdLow === 'cow_angry' ||
      /(angry|mad|butt|charge|গুতো|গুঁতো|রাগ|রেগে)/.test(normalizedCtx) ||
      expLow === 'angry'
    ) {
      return pickExistingSpriteId(['cow_angry', 'cow_charge_video', 'cow_run', 'cow_walk_video', 'cow_walk'], 'cow');
    }
    if (
      spIdLow === 'cow_talking_mooing' ||
      spIdLow === 'cow_mooing' ||
      /(moo|talk|speak|হাম্বা|ডাক|কথা)/.test(normalizedCtx) ||
      speechLow.trim().length > 0
    ) {
      return pickExistingSpriteId(['cow_talking_mooing', 'cow_walk_video', 'cow_walk', 'cow_eating'], 'cow');
    }
    if (spIdLow === 'cow_walk' || spIdLow === 'cow_walk_video' || /(walk|হাঁট)/.test(actionLow)) {
      return pickExistingSpriteId(['cow_walk', 'cow_walk_video', 'cow_eating'], 'cow');
    }
    return pickExistingSpriteId(['cow_eating', 'cow_walk_video', 'cow_walk'], 'cow');
  }

  // Goat family -> live existing sheets
  if (actorId === 'goat') {
    if (
      spIdLow === 'goat_sit_lie_down' ||
      /(sit|lie|rest|sleep|বসা|বসে|শুয়ে|বিশ্রাম|ঘুম)/.test(actionLow)
    ) {
      return pickExistingSpriteId(['goat_sit_lie_down', 'goat_eating', 'goat_walk'], 'goat');
    }
    if (
      spIdLow === 'goat_run' ||
      /(run|flee|escape|chase|দৌড়|পালা|ভাগ|তাড়া)/.test(actionLow) ||
      /(দৌড়|পালা|ভাগ|তাড়া|\brun(?:ning)?\b|\bflee(?:ing)?\b|\bchas(?:e|ing)\b)/.test(normalizedCtx)
    ) {
      return pickExistingSpriteId(['goat_run', 'goat_angry', 'goat_walk'], 'goat');
    }
    if (
      spIdLow === 'goat_scared' ||
      ['shocked', 'crying', 'exhausted'].includes(expLow) ||
      /(scared|shocked|afraid|fear|panick|ভয়|আতঙ্ক|চমক|বাঁচাও)/.test(normalizedCtx)
    ) {
      return pickExistingSpriteId(['goat_scared', 'goat_talking', 'goat_walk'], 'goat');
    }
    if (
      spIdLow === 'goat_angry' ||
      expLow === 'angry' ||
      /(angry|mad|butt|গুতো|গুঁতো|রাগ|রেগে)/.test(normalizedCtx)
    ) {
      return pickExistingSpriteId(['goat_angry', 'goat_run', 'goat_walk'], 'goat');
    }
    if (
      spIdLow === 'goat_talking' ||
      /(talk|speak|bleat|মে-এ্যা|ডাক|কথা)/.test(normalizedCtx) ||
      speechLow.trim().length > 0
    ) {
      return pickExistingSpriteId(['goat_talking', 'goat_walk', 'goat_eating'], 'goat');
    }
    if (
      spIdLow === 'goat_eating' ||
      /(eat|graz|ঘাস|খাচ্ছে)/.test(normalizedCtx)
    ) {
      return pickExistingSpriteId(['goat_eating', 'goat_walk'], 'goat');
    }
    return pickExistingSpriteId(['goat_walk', 'goat_eating', 'goat_talking'], 'goat');
  }

  // Farhan family -> prefer live existing assets
  if (actorId === 'farhan') {
    if (
      spIdLow === 'farhan_jump' ||
      /(jump|fall|trip|লাফ|পড়ে)/.test(normalizedCtx)
    ) {
      return pickExistingSpriteId(['farhan_jump', 'farhan_run_clip', 'farhan_walk_clip', 'farhan_walk'], 'farhan');
    }
    if (
      spIdLow === 'farhan_run' ||
      spIdLow === 'farhan_run_clip' ||
      spIdLow === 'farhan_running_away' ||
      spIdLow === 'rafu_running_away' ||
      isActionMatch(
        `${actionLow} ${speechLow} ${sceneContext.toLowerCase()}`,
        /(run|flee|escape|chase|দৌড়|পালা|ভাগ)/
      )
    ) {
      return pickExistingSpriteId(['farhan_run', 'farhan_run_clip', 'farhan_walk_clip', 'farhan_walk'], 'farhan');
    }
    if (
      spIdLow === 'farhan_scared_surprised' ||
      spIdLow === 'farhan_scared' ||
      spIdLow === 'rafu_scared' ||
      spIdLow === 'boy_scared' ||
      ['shocked', 'crying', 'exhausted', 'confused'].includes(expLow) ||
      isActionMatch(
        `${actionLow} ${speechLow} ${sceneContext.toLowerCase()}`,
        /(scared|surprised|shocked|afraid|fear|panick|scream|cry|ভয়|অবাক|আতঙ্ক|চমক|কান্না|ওরে|বাঁচাও)/
      )
    ) {
      return pickExistingSpriteId(['farhan_scared_surprised', 'farhan_walk_clip', 'farhan_run_clip', 'farhan_walk'], 'farhan');
    }
    return pickExistingSpriteId(['farhan_walk', 'farhan_walk_clip', 'farhan_run_clip'], 'farhan');
  }

  return undefined;
}

export function shouldCharacterUseSpriteSheet(
  char: VideoCharacterState
): boolean {
  const usesLegacyStickPropScene =
    ['knock_door', 'desperate_squeeze', 'scream_jaw', 'dramatic_closeup', 'collapsed_mess', 'pour_water'].includes(
      String(char.action || '')
    ) || Boolean(char.prop && char.prop !== 'none');

  if (char.kind === 'sprite_actor' || Boolean(char.spriteAssetId)) return true;
  if (usesLegacyStickPropScene) return false;

  return (
    tryResolveActorId(char.name) !== null ||
    tryResolveActorId(char.id) !== null
  );
}

export function resolveSpriteAssetForCharacter(
  char: VideoCharacterState,
  sceneContext = ''
): HybridAssetItem | undefined {
  if (char.kind === 'human_rig' && !shouldCharacterUseSpriteSheet(char)) {
    return undefined;
  }

  // Always honor any explicit sprite sheet ID present in the catalog (built-in or 100+ custom sheets)
  if (char.spriteAssetId) {
    const rawLow = char.spriteAssetId.trim().toLowerCase();
    const exact = findAssetByIdOrTheme(char.spriteAssetId);
    if (exact && exact.category === 'sprite_actor' && !GENERIC_ACTOR_PLACEHOLDERS.has(rawLow)) {
      return exact;
    }
  }

  // Next, select action-aware sheet (checking custom uploaded sheets first, then defaults)
  const smartId = selectActionAwareSpriteId(char, sceneContext);
  if (smartId) {
    const smartAsset = findAssetByIdOrTheme(smartId);
    if (smartAsset) return smartAsset;
  }

  if (char.spriteAssetId) {
    const exact = findAssetByIdOrTheme(char.spriteAssetId);
    if (exact) return exact;
  }

  const canonical = resolveCanonicalCharacterId(char.name || char.id);
  const hay = normalizeQueryText(
    char.kind === 'sprite_actor'
      ? `${char.name || ''} ${char.action || ''} ${char.speech || ''} ${sceneContext || ''} ${canonical}`
      : `${char.name || ''} ${canonical}`
  );

  if (!hay.trim()) return undefined;

  const spriteActors = cachedCatalog.filter((a) => a.category === 'sprite_actor');
  let best: HybridAssetItem | undefined;
  let bestScore = 0;

  for (const asset of spriteActors) {
    let score = 0;
    const nameLower = normalizeQueryText(asset.name);
    const idLower = asset.id.toLowerCase();
    const charNameLow = normalizeQueryText(char.name || '').trim();
    const multiFrameBonus = (asset.frameCount || 1) >= 4 ? 3 : 0;

    if (charNameLow && (nameLower.includes(charNameLow) || idLower === charNameLow)) {
      score += 6 + multiFrameBonus;
    }
    for (const kw of asset.keywords) {
      const k = normalizeQueryText(kw).trim();
      if (k && hay.includes(k)) {
        score += (asset.source === 'builtin' ? 3 : 6) + multiFrameBonus;
      }
    }
    for (const word of nameLower.split(/[\s,_\-()]+/)) {
      if (word.length >= 2 && hay.includes(word)) {
        score += asset.source === 'builtin' ? 2 : 4;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = asset;
    }
  }

  return bestScore > 0 ? best : undefined;
}

/* ============================================================================
 * VIDEO ACTOR LOADER & REAL-TIME GREEN/WHITE SCREEN CHROMA-KEY PROCESSOR
 * ========================================================================== */

const videoCache = new Map<string, HTMLVideoElement>();
const pendingVideoLoads = new Map<string, Promise<HTMLVideoElement | null>>();

interface VideoKeyScratchState {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  lastTime: number;
  lastMode: VideoChromaKeyMode;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  bottomRatio: number;
  defaultFacing: 1 | -1;
  mouthXNorm: number;
  mouthYNorm: number;
  mouthBgColor: string;
  ready: boolean;
}

const videoKeyStateMap = new WeakMap<HTMLVideoElement, VideoKeyScratchState>();

export function loadVideoFromUrl(
  url: string,
  metaHint?: Pick<HybridAssetItem, 'id' | 'chromaKey'>
): Promise<HTMLVideoElement | null> {
  if (!url) return Promise.resolve(null);
  const resolved = resolveAssetUrlWithBackup(url, metaHint?.id) || url;
  const existing = videoCache.get(resolved) || videoCache.get(url);
  if (existing && existing.readyState >= 2 && existing.videoWidth > 0) {
    return Promise.resolve(existing);
  }
  const inflight = pendingVideoLoads.get(resolved);
  if (inflight) return inflight;

  const p = new Promise<HTMLVideoElement | null>((resolve) => {
    const createAndAttach = (srcUrl: string, useCors: boolean, onFail: () => void) => {
      const vid = document.createElement('video');
      vid.muted = true;
      vid.defaultMuted = true;
      vid.playsInline = true;
      vid.loop = true;
      vid.preload = 'auto';
      if (useCors) vid.crossOrigin = 'anonymous';

      let settled = false;
      const doneOk = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        videoCache.set(resolved, vid);
        videoCache.set(url, vid);
        pendingVideoLoads.delete(resolved);
        notifyImageLoadListeners();
        resolve(vid);
      };

      const doneErr = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        onFail();
      };

      const timer = window.setTimeout(() => {
        if (vid.readyState >= 2 && vid.videoWidth > 0) {
          doneOk();
        } else {
          doneErr();
        }
      }, 9000);

      vid.onloadeddata = () => {
        if (vid.videoWidth > 0) doneOk();
      };
      vid.oncanplay = () => {
        if (vid.videoWidth > 0) doneOk();
      };
      vid.onerror = () => doneErr();
      vid.src = srcUrl;
      vid.load();
    };

    const tryBackup = () => {
      const backup =
        getAudioBackupDataUrl(url, metaHint?.id) ||
        fallbackDataUrlByAssetUrl.get(resolved) ||
        fallbackDataUrlByAssetUrl.get(url);
      if (backup && backup !== resolved) {
        createAndAttach(backup, false, () => {
          pendingVideoLoads.delete(resolved);
          resolve(null);
        });
        return;
      }
      pendingVideoLoads.delete(resolved);
      resolve(null);
    };

    createAndAttach(resolved, !resolved.startsWith('data:') && !resolved.startsWith('blob:'), () => {
      if (!resolved.startsWith('data:') && !resolved.startsWith('blob:')) {
        createAndAttach(resolved, false, tryBackup);
      } else {
        tryBackup();
      }
    });
  });

  pendingVideoLoads.set(resolved, p);
  return p;
}

function clearTopLeftCornerWatermark(data: Uint8ClampedArray, w: number, h: number) {
  const maxX = Math.min(w, Math.floor(w * 0.22));
  const maxY = Math.min(h, Math.floor(h * 0.065));
  for (let y = 0; y < maxY; y++) {
    const rowOff = y * w;
    for (let x = 0; x < maxX; x++) {
      data[(rowOff + x) * 4 + 3] = 0;
    }
  }
}

function measureTightContentBox(
  data: Uint8ClampedArray,
  w: number,
  h: number
): {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  bottomRatio: number;
  defaultFacing: 1 | -1;
  mouthXNorm: number;
  mouthYNorm: number;
  mouthBgColor: string;
} {
  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    let count = 0;
    let rMinX = w;
    let rMaxX = -1;
    for (let x = 0; x < w; x++) {
      if (data[(rowOff + x) * 4 + 3] >= 80) {
        count++;
        if (x < rMinX) rMinX = x;
        if (x > rMaxX) rMaxX = x;
      }
    }
    if (count >= 3) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (rMinX < minX) minX = rMinX;
      if (rMaxX > maxX) maxX = rMaxX;
    }
  }

  if (maxX <= minX || maxY <= minY) {
    return {
      sx: 0,
      sy: 0,
      sw: w,
      sh: h,
      bottomRatio: 0.94,
      defaultFacing: 1,
      mouthXNorm: 0.52,
      mouthYNorm: 0.19,
      mouthBgColor: '#C5835F',
    };
  }

  const pad = 4;
  const sx = Math.max(0, minX - pad);
  const sy = Math.max(0, minY - pad);
  const ex = Math.min(w, maxX + 1 + pad);
  const ey = Math.min(h, maxY + 1 + pad);
  const sw = Math.max(16, ex - sx);
  const sh = Math.max(16, ey - sy);
  const bottomRatio = Math.max(0.7, Math.min(0.99, (maxY + 1 - sy) / sh));

  // For wide quadruped sprites (cow/goat), detect head & muzzle coordinates for accurate facing + lip-sync
  let defaultFacing: 1 | -1 = 1;
  let mouthXNorm = 0.52;
  let mouthYNorm = 0.191;
  let mouthBgColor = '#C5835F';
  const aspect = sw / Math.max(1, sh);

  if (aspect >= 0.72) {
    let pinkX = 0;
    let pinkN = 0;
    let pinkMinX = w;
    let pinkMaxX = 0;
    let pinkMinY = h;
    let pinkMaxY = 0;
    let pinkR = 0;
    let pinkG = 0;
    let pinkB = 0;
    let topX = 0;
    let topN = 0;
    let allX = 0;
    let allN = 0;
    const pinkCutY = minY + Math.floor((maxY - minY + 1) * 0.62);
    const topCutY = minY + Math.floor((maxY - minY + 1) * 0.42);
    for (let y = minY; y <= maxY; y++) {
      const rowOff = y * w;
      for (let x = minX; x <= maxX; x++) {
        const i = (rowOff + x) * 4;
        if (data[i + 3] < 80) continue;
        allX += x;
        allN++;
        if (y <= topCutY) {
          topX += x;
          topN++;
        }
        if (y <= pinkCutY) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          if (r > 180 && r - g > 30 && r - b > 30) {
            pinkX += x;
            pinkN++;
            pinkR += r;
            pinkG += g;
            pinkB += b;
            if (x < pinkMinX) pinkMinX = x;
            if (x > pinkMaxX) pinkMaxX = x;
            if (y < pinkMinY) pinkMinY = y;
            if (y > pinkMaxY) pinkMaxY = y;
          }
        }
      }
    }
    if (pinkN >= 35) {
      const pinkRel = (pinkX / pinkN - sx) / sw;
      if (pinkRel < 0.45) defaultFacing = -1;
      const mX =
        defaultFacing === -1
          ? pinkMinX + (pinkMaxX - pinkMinX) * 0.44
          : pinkMinX + (pinkMaxX - pinkMinX) * 0.56;
      const mY = pinkMaxY - Math.max(2, (pinkMaxY - pinkMinY) * 0.18);
      mouthXNorm = Math.max(0.08, Math.min(0.92, (mX - sx) / sw));
      mouthYNorm = Math.max(0.12, Math.min(0.65, (mY - sy) / sh));
      mouthBgColor = `rgb(${Math.round(pinkR / pinkN)}, ${Math.round(pinkG / pinkN)}, ${Math.round(pinkB / pinkN)})`;
    } else if (topN > 40 && allN > 80) {
      const offsetRatio = (topX / topN - allX / allN) / sw;
      if (offsetRatio < -0.05) defaultFacing = -1;
      mouthXNorm = defaultFacing === -1 ? 0.2 : 0.8;
      mouthYNorm = 0.29;
      mouthBgColor = '#D7A777';
    }
  } else {
    // Tall biped actor (e.g. Farhan): track upper head centroid & sample facial skin tone
    let hairSumX = 0;
    let hairN = 0;
    let skinR = 0;
    let skinG = 0;
    let skinB = 0;
    let skinN = 0;
    const hairMaxY = minY + Math.floor((maxY - minY + 1) * 0.1);
    const faceMinY = minY + Math.floor((maxY - minY + 1) * 0.14);
    const faceMaxY = minY + Math.floor((maxY - minY + 1) * 0.22);
    for (let y = minY; y <= faceMaxY; y++) {
      const rowOff = y * w;
      for (let x = minX; x <= maxX; x++) {
        const i = (rowOff + x) * 4;
        if (data[i + 3] < 120) continue;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (y <= hairMaxY && r < 55 && g < 55 && b < 55) {
          hairSumX += x;
          hairN++;
        }
        if (y >= faceMinY && y <= faceMaxY && r > 120 && r < 225 && r > g && g > b) {
          skinR += r;
          skinG += g;
          skinB += b;
          skinN++;
        }
      }
    }
    if (hairN >= 25) {
      mouthXNorm = Math.max(0.32, Math.min(0.68, (hairSumX / hairN - sx) / sw + 0.01));
    }
    mouthYNorm = 0.191;
    if (skinN >= 20) {
      mouthBgColor = `rgb(${Math.round(skinR / skinN)}, ${Math.round(skinG / skinN)}, ${Math.round(skinB / skinN)})`;
    }
  }

  return {
    sx,
    sy,
    sw,
    sh,
    bottomRatio,
    defaultFacing,
    mouthXNorm,
    mouthYNorm,
    mouthBgColor,
  };
}

function detectBorderChromaMode(
  data: Uint8ClampedArray,
  w: number,
  h: number
): 'alpha' | 'green' | 'white' | 'studio_grey' | 'none' {
  const sampleCoords = [
    [2, 2],
    [w - 3, 2],
    [2, Math.floor(h * 0.25)],
    [w - 3, Math.floor(h * 0.25)],
    [Math.floor(w * 0.5), 2],
    [2, h - 3],
    [w - 3, h - 3],
  ];
  let alphaZeroCount = 0;
  let greenCount = 0;
  let whiteCount = 0;
  let studioGreyCount = 0;
  let samples = 0;

  for (const [sx, sy] of sampleCoords) {
    if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
    const i = (sy * w + sx) * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    samples++;
    if (a < 40) {
      alphaZeroCount++;
      continue;
    }
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    if (g > 65 && g - Math.max(r, b) > 22) {
      greenCount++;
    } else if (minC >= 185 && maxC - minC <= 36) {
      whiteCount++;
    } else if (minC >= 45 && maxC <= 195 && maxC - minC <= 28 && r - b <= 10) {
      studioGreyCount++;
    }
  }

  if (samples > 0 && alphaZeroCount >= Math.ceil(samples * 0.5)) return 'alpha';
  if (greenCount >= 3) return 'green';
  if (whiteCount >= 3) return 'white';
  if (studioGreyCount >= 4) return 'studio_grey';
  return 'none';
}

function applyGreenScreenRemoval(data: Uint8ClampedArray, w: number, h: number) {
  const total = w * h;
  for (let p = 0; p < total; p++) {
    const i = p * 4;
    const a = data[i + 3];
    if (a === 0) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const maxRB = r > b ? r : b;
    const excess = g - maxRB;
    if (g > 62 && excess > 16) {
      const strength = Math.min(1, (excess - 16) / 38);
      data[i + 3] = Math.round(a * (1 - strength));
      data[i + 1] = Math.max(0, Math.round(g - excess * 0.88));
    }
  }
}

function applyWhiteBorderFloodRemoval(data: Uint8ClampedArray, w: number, h: number) {
  const isWhiteSeed = (idx4: number): boolean => {
    const a = data[idx4 + 3];
    if (a < 30) return true;
    const r = data[idx4];
    const g = data[idx4 + 1];
    const b = data[idx4 + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    return minC >= 188 && maxC - minC <= 34;
  };

  const total = w * h;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const pushIfWhite = (p: number) => {
    if (visited[p]) return;
    if (isWhiteSeed(p * 4)) {
      visited[p] = 1;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < w; x++) {
    pushIfWhite(x);
    pushIfWhite((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    pushIfWhite(y * w);
    pushIfWhite(y * w + (w - 1));
  }

  while (head < tail) {
    const p = queue[head++];
    data[p * 4 + 3] = 0;
    const x = p % w;
    const y = (p - x) / w;
    if (x > 0) pushIfWhite(p - 1);
    if (x + 1 < w) pushIfWhite(p + 1);
    if (y > 0) pushIfWhite(p - w);
    if (y + 1 < h) pushIfWhite(p + w);
  }

  // Smooth 1px anti-aliased fringe adjacent to removed white background
  for (let y = 1; y < h - 1; y++) {
    const rowOff = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = rowOff + x;
      if (visited[p]) continue;
      if (!visited[p - 1] && !visited[p + 1] && !visited[p - w] && !visited[p + w]) {
        continue;
      }
      const i = p * 4;
      const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
      const spread = Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
      if (lum >= 170 && spread <= 28) {
        data[i + 3] = lum >= 198 ? 0 : Math.round(((210 - lum) / 40) * 180);
      }
    }
  }
}

function applyStudioGreyBackdropRemoval(data: Uint8ClampedArray, w: number, h: number) {
  const isNeutralStudio = (idx4: number): boolean => {
    const a = data[idx4 + 3];
    if (a < 30) return true;
    const r = data[idx4];
    const g = data[idx4 + 1];
    const b = data[idx4 + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const lum = (r + g + b) / 3;
    return lum >= 48 && lum <= 206 && maxC - minC <= 28 && r - b <= 8;
  };

  const total = w * h;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const pushIfStudio = (p: number) => {
    if (visited[p]) return;
    if (isNeutralStudio(p * 4)) {
      visited[p] = 1;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < w; x++) {
    pushIfStudio(x);
    pushIfStudio((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    pushIfStudio(y * w);
    pushIfStudio(y * w + (w - 1));
  }

  while (head < tail) {
    const p = queue[head++];
    data[p * 4 + 3] = 0;
    const x = p % w;
    const y = (p - x) / w;
    if (x > 0) pushIfStudio(p - 1);
    if (x + 1 < w) pushIfStudio(p + 1);
    if (y > 0) pushIfStudio(p - w);
    if (y + 1 < h) pushIfStudio(p + w);
  }
}

export interface ProcessedVideoActorFrame {
  source: CanvasImageSource;
  width: number;
  height: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  bottomRatio: number;
  defaultFacing: 1 | -1;
  mouthXNorm?: number;
  mouthYNorm?: number;
  mouthBgColor?: string;
}

export function getProcessedVideoActorFrame(
  asset: HybridAssetItem,
  globalT: number,
  shouldPlayLoop: boolean,
  isAnimating: boolean
): ProcessedVideoActorFrame | null {
  const url = resolveAssetUrlWithBackup(asset.url, asset.id) || asset.url;
  if (!url) return null;

  const vid = videoCache.get(url) || videoCache.get(asset.url);
  if (!vid) {
    void loadVideoFromUrl(url, asset);
    return null;
  }
  if (vid.readyState < 2 || !vid.videoWidth || !vid.videoHeight) {
    return null;
  }

  const dur = Number.isFinite(vid.duration) && vid.duration > 0.08 ? vid.duration : 2.0;
  if (!shouldPlayLoop) {
    if (!vid.paused) vid.pause();
    const holdTime = Math.min(0.05, dur * 0.1);
    if (Math.abs(vid.currentTime - holdTime) > 0.08 && !vid.seeking) {
      vid.currentTime = holdTime;
    }
  } else if (isAnimating) {
    vid.loop = true;
    if (vid.paused) {
      vid.play().catch(() => {});
    }
  } else {
    if (!vid.paused) vid.pause();
    const targetT = ((globalT % dur) + dur) % dur;
    if (Math.abs(vid.currentTime - targetT) > 0.07 && !vid.seeking) {
      const onSeeked = () => {
        vid.removeEventListener('seeked', onSeeked);
        notifyImageLoadListeners();
      };
      vid.addEventListener('seeked', onSeeked, { once: true });
      vid.currentTime = targetT;
    }
  }

  const mode: VideoChromaKeyMode = asset.chromaKey || 'auto';
  if (mode === 'none') {
    return {
      source: vid,
      width: vid.videoWidth,
      height: vid.videoHeight,
      sx: 0,
      sy: 0,
      sw: vid.videoWidth,
      sh: vid.videoHeight,
      bottomRatio: 0.94,
      defaultFacing: 1,
    };
  }

  let scratch = videoKeyStateMap.get(vid);
  const scale = Math.min(1, 460 / Math.max(vid.videoWidth, vid.videoHeight));
  const cw = Math.max(32, Math.round(vid.videoWidth * scale));
  const ch = Math.max(32, Math.round(vid.videoHeight * scale));

  if (!scratch) {
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return {
        source: vid,
        width: vid.videoWidth,
        height: vid.videoHeight,
        sx: 0,
        sy: 0,
        sw: vid.videoWidth,
        sh: vid.videoHeight,
        bottomRatio: 0.94,
        defaultFacing: 1,
      };
    }
    scratch = {
      canvas,
      ctx,
      lastTime: -1,
      lastMode: mode,
      sx: 0,
      sy: 0,
      sw: cw,
      sh: ch,
      bottomRatio: 0.94,
      defaultFacing: 1,
      mouthXNorm: 0.52,
      mouthYNorm: 0.191,
      mouthBgColor: '#C5835F',
      ready: false,
    };
    videoKeyStateMap.set(vid, scratch);
  } else if (scratch.canvas.width !== cw || scratch.canvas.height !== ch) {
    scratch.canvas.width = cw;
    scratch.canvas.height = ch;
    scratch.ready = false;
  }

  if (
    scratch.ready &&
    scratch.lastMode === mode &&
    Math.abs(vid.currentTime - scratch.lastTime) < 0.015
  ) {
    return {
      source: scratch.canvas,
      width: cw,
      height: ch,
      sx: scratch.sx,
      sy: scratch.sy,
      sw: scratch.sw,
      sh: scratch.sh,
      bottomRatio: scratch.bottomRatio,
      defaultFacing: scratch.defaultFacing,
      mouthXNorm: scratch.mouthXNorm,
      mouthYNorm: scratch.mouthYNorm,
      mouthBgColor: scratch.mouthBgColor,
    };
  }

  try {
    scratch.ctx.clearRect(0, 0, cw, ch);
    scratch.ctx.drawImage(vid, 0, 0, cw, ch);
    const imgData = scratch.ctx.getImageData(0, 0, cw, ch);
    const data = imgData.data;

    const effectiveMode =
      mode === 'auto' ? detectBorderChromaMode(data, cw, ch) : mode;

    if (effectiveMode === 'green') {
      clearTopLeftCornerWatermark(data, cw, ch);
      applyGreenScreenRemoval(data, cw, ch);
      scratch.ctx.putImageData(imgData, 0, 0);
    } else if (effectiveMode === 'white') {
      clearTopLeftCornerWatermark(data, cw, ch);
      applyWhiteBorderFloodRemoval(data, cw, ch);
      scratch.ctx.putImageData(imgData, 0, 0);
    } else if (effectiveMode === 'studio_grey') {
      clearTopLeftCornerWatermark(data, cw, ch);
      applyStudioGreyBackdropRemoval(data, cw, ch);
      scratch.ctx.putImageData(imgData, 0, 0);
    }

    const box = measureTightContentBox(data, cw, ch);
    scratch.sx = box.sx;
    scratch.sy = box.sy;
    scratch.sw = box.sw;
    scratch.sh = box.sh;
    scratch.bottomRatio = box.bottomRatio;
    scratch.defaultFacing = box.defaultFacing;
    scratch.mouthXNorm = box.mouthXNorm;
    scratch.mouthYNorm = box.mouthYNorm;
    scratch.mouthBgColor = box.mouthBgColor;
    scratch.lastTime = vid.currentTime;
    scratch.lastMode = mode;
    scratch.ready = true;

    return {
      source: scratch.canvas,
      width: cw,
      height: ch,
      sx: scratch.sx,
      sy: scratch.sy,
      sw: scratch.sw,
      sh: scratch.sh,
      bottomRatio: scratch.bottomRatio,
      defaultFacing: scratch.defaultFacing,
      mouthXNorm: scratch.mouthXNorm,
      mouthYNorm: scratch.mouthYNorm,
      mouthBgColor: scratch.mouthBgColor,
    };
  } catch {
    return {
      source: vid,
      width: vid.videoWidth,
      height: vid.videoHeight,
      sx: 0,
      sy: 0,
      sw: vid.videoWidth,
      sh: vid.videoHeight,
      bottomRatio: 0.94,
      defaultFacing: 1,
    };
  }
}
