import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Film,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Music,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  HybridAssetCategory,
  HybridAssetItem,
  VideoChromaKeyMode,
} from '../types/comic';
import {
  getCachedAssetCatalog,
  getProcessedVideoActorFrame,
  getSpriteSheetMetrics,
  isAudioAssetCategory,
  isVideoAssetFormat,
  loadImageFromUrl,
  loadVideoFromUrl,
  refreshAssetCatalog,
  resolveAssetUrlWithBackup,
} from '../lib/hybridSpriteCatalog';
import {
  deleteCustomAssetFromVault,
  saveCustomAssetToVault,
} from '../lib/videoStorage';

function isVideoFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return (
    file.type.startsWith('video/') ||
    ['.webm', '.mp4', '.mov'].some((ext) => lower.endsWith(ext))
  );
}

function isAudioFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return (
    file.type.startsWith('audio/') ||
    ['.mp3', '.wav', '.ogg', '.m4a'].some((ext) => lower.endsWith(ext))
  );
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('File read error'));
    reader.readAsDataURL(file);
  });
}

function svgTextToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

interface SpritePreviewCanvasProps {
  asset: HybridAssetItem;
  animate?: boolean;
}

function SpritePreviewCanvas({ asset, animate = true }: SpritePreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let rafId: number | null = null;
    let cancelled = false;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const isVideo = isVideoAssetFormat(asset.format);
    const isSheet =
      !isVideo && asset.category === 'sprite_actor' && (asset.frameCount || 1) > 1;
    const cols = Math.max(1, asset.cols || 1);
    const rows = Math.max(1, asset.rows || 1);
    const frameCount = Math.max(1, asset.frameCount || cols * rows);
    const fps = Math.max(1, asset.fps || 7);

    let loadedImg: HTMLImageElement | null = null;
    let loadedVid: HTMLVideoElement | null = null;
    const startWall = performance.now();

    const drawBackdrop = (w: number, h: number) => {
      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(0, 0, w, h);
      if (isVideo) {
        ctx.fillStyle = '#EEF2F7';
        const cell = 12;
        for (let y = 0; y < h; y += cell) {
          for (let x = ((y / cell) % 2) * cell; x < w; x += cell * 2) {
            ctx.fillRect(x, y, cell, cell);
          }
        }
      }
      if (asset.category === 'sprite_actor') {
        ctx.strokeStyle = '#CBD5E1';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, h - 16);
        ctx.lineTo(w, h - 16);
        ctx.stroke();
      }
    };

    const drawFrame = () => {
      if (cancelled || !canvas) return;
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      drawBackdrop(w, h);

      if (isVideo) {
        if (!loadedVid || !loadedVid.videoWidth) {
          ctx.fillStyle = '#94A3B8';
          ctx.font = '12px "Hind Siliguri", sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('ভিডিও লোড হচ্ছে...', w / 2, h / 2);
          return;
        }
        const elapsed = (performance.now() - startWall) / 1000;
        const frame = getProcessedVideoActorFrame(asset, elapsed, true, animate);
        if (frame) {
          const pad = 10;
          const scale = Math.min((w - pad * 2) / frame.sw, (h - pad * 2) / frame.sh);
          const dw = frame.sw * scale;
          const dh = frame.sh * scale;
          const footTrim = dh * (1 - frame.bottomRatio);
          ctx.drawImage(
            frame.source,
            frame.sx,
            frame.sy,
            frame.sw,
            frame.sh,
            (w - dw) / 2,
            h - 14 - dh + footTrim,
            dw,
            dh
          );
        }
        if (animate) {
          rafId = requestAnimationFrame(drawFrame);
        }
        return;
      }

      if (!loadedImg || !loadedImg.naturalWidth) {
        ctx.fillStyle = '#94A3B8';
        ctx.font = '12px "Hind Siliguri", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('লোড হচ্ছে...', w / 2, h / 2);
        return;
      }

      if (asset.category === 'background') {
        const scale = Math.max(w / loadedImg.naturalWidth, h / loadedImg.naturalHeight);
        const dw = loadedImg.naturalWidth * scale;
        const dh = loadedImg.naturalHeight * scale;
        ctx.drawImage(loadedImg, (w - dw) / 2, (h - dh) / 2, dw, dh);
      } else if (isSheet) {
        const elapsed = (performance.now() - startWall) / 1000;
        const frameIdx = animate ? Math.floor(elapsed * fps) % frameCount : 0;
        const metrics = getSpriteSheetMetrics(loadedImg);
        const frameRect =
          metrics?.frameRects && metrics.frameRects.length > 0
            ? metrics.frameRects[frameIdx % metrics.frameRects.length]
            : null;
        const col = frameIdx % cols;
        const row = Math.floor(frameIdx / cols);
        const sx = frameRect ? frameRect.sx : col * (loadedImg.naturalWidth / cols);
        const sy = frameRect ? frameRect.sy : row * (loadedImg.naturalHeight / rows);
        const cw = frameRect ? frameRect.sw : loadedImg.naturalWidth / cols;
        const ch = frameRect ? frameRect.sh : loadedImg.naturalHeight / rows;
        const pad = 10;
        const scale = Math.min((w - pad * 2) / cw, (h - pad * 2) / ch);
        const dw = cw * scale;
        const dh = ch * scale;
        ctx.drawImage(
          loadedImg,
          sx,
          sy,
          cw,
          ch,
          (w - dw) / 2,
          h - 14 - dh,
          dw,
          dh
        );
      } else {
        const pad = 10;
        const scale = Math.min(
          (w - pad * 2) / loadedImg.naturalWidth,
          (h - pad * 2) / loadedImg.naturalHeight
        );
        const dw = loadedImg.naturalWidth * scale;
        const dh = loadedImg.naturalHeight * scale;
        ctx.drawImage(loadedImg, (w - dw) / 2, (h - dh) / 2, dw, dh);
      }

      if (isSheet && animate) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    if (isVideo) {
      drawFrame();
      loadVideoFromUrl(asset.url, asset).then((vid) => {
        if (cancelled) {
          if (vid && asset.id === 'preview_tmp') vid.pause();
          return;
        }
        loadedVid = vid;
        drawFrame();
      });
    } else {
      loadImageFromUrl(asset.url, asset).then((img) => {
        if (cancelled) return;
        loadedImg = img;
        drawFrame();
      });
    }

    return () => {
      cancelled = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (loadedVid && asset.id === 'preview_tmp') {
        loadedVid.pause();
      }
    };
  }, [asset, animate]);

  return (
    <canvas
      ref={canvasRef}
      width={280}
      height={asset.category === 'background' ? 200 : 168}
      className="h-40 w-full rounded-lg border border-slate-200 bg-slate-50 object-contain"
    />
  );
}

function inferSpriteGridFromFile(
  file: File,
  fallbackCols: number,
  fallbackRows: number
): Promise<{ cols: number; rows: number; frameCount: number }> {
  const nameMatch = file.name.toLowerCase().match(/_(\d+)x(\d+)(?:_|\.)/);
  if (nameMatch) {
    const c = Math.max(1, Math.min(16, Number(nameMatch[1]) || fallbackCols));
    const r = Math.max(1, Math.min(8, Number(nameMatch[2]) || fallbackRows));
    return Promise.resolve({ cols: c, rows: r, frameCount: c * r });
  }
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.svg') || !file.type.startsWith('image/')) {
    return Promise.resolve({ cols: fallbackCols, rows: fallbackRows, frameCount: fallbackCols * fallbackRows });
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const w = img.naturalWidth || 0;
      const h = img.naturalHeight || 0;
      if (w > 0 && h > 0) {
        const ratio = w / h;
        if (ratio >= 3.3 && w >= 1200) {
          resolve({ cols: 8, rows: 1, frameCount: 8 });
          return;
        }
        if (ratio >= 1.55 && ratio <= 2.15 && w >= 900 && h >= 440) {
          resolve({ cols: 4, rows: 2, frameCount: 8 });
          return;
        }
        if (ratio >= 1.24 && ratio <= 1.46 && w >= 900 && h >= 650) {
          resolve({ cols: 4, rows: 3, frameCount: 12 });
          return;
        }
        if (ratio >= 2.35 && ratio < 3.3) {
          resolve({ cols: 4, rows: 1, frameCount: 4 });
          return;
        }
      }
      resolve({ cols: fallbackCols, rows: fallbackRows, frameCount: fallbackCols * fallbackRows });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({ cols: fallbackCols, rows: fallbackRows, frameCount: fallbackCols * fallbackRows });
    };
    img.src = url;
  });
}

const ACTOR_TAG_ALIASES: Record<'auto' | 'farhan' | 'cow' | 'goat' | 'all', string[]> = {
  auto: [],
  farhan: ['farhan', 'ফারহান', 'ছেলে'],
  cow: ['cow', 'গরু'],
  goat: ['goat', 'ছাগল'],
  all: ['farhan', 'ফারহান', 'cow', 'গরু', 'goat', 'ছাগল'],
};

interface AssetLibraryViewProps {
  onAssetsUpdated?: (assets: HybridAssetItem[]) => void;
}

export function AssetLibraryView({ onAssetsUpdated }: AssetLibraryViewProps) {
  const [assets, setAssets] = useState<HybridAssetItem[]>(() => getCachedAssetCatalog());
  const [filterCat, setFilterCat] = useState<'all' | 'background' | 'sprite_actor' | 'audio'>('all');
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Upload form state (supports single or 100+ batch uploads)
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [uploadPreviewUrl, setUploadPreviewUrl] = useState<string>('');
  const [uploadName, setUploadName] = useState('');
  const [uploadCategory, setUploadCategory] = useState<HybridAssetCategory>('sprite_actor');
  const [uploadActorTag, setUploadActorTag] = useState<'auto' | 'farhan' | 'cow' | 'goat' | 'all'>('auto');
  const [uploadKeywords, setUploadKeywords] = useState('');
  const [uploadCols, setUploadCols] = useState(4);
  const [uploadRows, setUploadRows] = useState(1);
  const [uploadFrameCount, setUploadFrameCount] = useState(4);
  const [uploadFps, setUploadFps] = useState(7);
  const [uploadChromaKey, setUploadChromaKey] = useState<VideoChromaKeyMode>('auto');
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const [isUploading, setIsUploading] = useState(false);

  // AI SVG Generator state
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiCategory, setAiCategory] = useState<'background' | 'sprite_actor'>('sprite_actor');
  const [aiName, setAiName] = useState('');
  const [isGeneratingSvg, setIsGeneratingSvg] = useState(false);

  const reloadAssets = useCallback(async () => {
    const fresh = await refreshAssetCatalog();
    setAssets(fresh);
    onAssetsUpdated?.(fresh);
  }, [onAssetsUpdated]);

  useEffect(() => {
    void reloadAssets();
  }, [reloadAssets]);

  useEffect(() => {
    return () => {
      if (uploadPreviewUrl) URL.revokeObjectURL(uploadPreviewUrl);
    };
  }, [uploadPreviewUrl]);

  const handleSelectFiles = (fileList: FileList | null) => {
    if (uploadPreviewUrl) URL.revokeObjectURL(uploadPreviewUrl);
    const files = fileList ? Array.from(fileList) : [];
    if (files.length === 0) {
      setUploadFiles([]);
      setUploadPreviewUrl('');
      return;
    }
    const first = files[0];
    setUploadFiles(files);
    setUploadPreviewUrl(files.length === 1 ? URL.createObjectURL(first) : '');
    const firstIsAudio = isAudioFile(first);
    const firstIsVideo = isVideoFile(first);
    if (firstIsAudio && !isAudioAssetCategory(uploadCategory)) {
      setUploadCategory('audio_song');
    } else if (firstIsVideo) {
      setUploadCategory('sprite_actor');
      setUploadCols(1);
      setUploadRows(1);
      setUploadFrameCount(1);
      setUploadFps(24);
    } else if (!firstIsAudio && isAudioAssetCategory(uploadCategory)) {
      setUploadCategory('sprite_actor');
      setUploadCols(4);
      setUploadRows(1);
      setUploadFrameCount(4);
    }
    if (!firstIsAudio && !firstIsVideo && files.length === 1) {
      void inferSpriteGridFromFile(first, uploadCols, uploadRows).then((g) => {
        setUploadCols(g.cols);
        setUploadRows(g.rows);
        setUploadFrameCount(g.frameCount);
      });
    }
    if (files.length === 1 && !uploadName.trim()) {
      setUploadName(first.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
    } else if (files.length > 1) {
      setUploadName('');
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uploadFiles.length === 0) {
      setStatusMsg({
        type: 'err',
        text: 'অনুগ্রহ করে অন্তত একটি SVG, PNG, WebM/MP4 অথবা MP3/WAV ফাইল নির্বাচন করুন।',
      });
      return;
    }
    setIsUploading(true);
    setUploadProgress({ done: 0, total: uploadFiles.length });
    setStatusMsg(null);
    let uploadedCount = 0;
    let lastUploadedName = '';
    try {
      for (let i = 0; i < uploadFiles.length; i++) {
        const file = uploadFiles[i];
        const fileIsAudio = isAudioFile(file);
        const fileIsVideo = isVideoFile(file);
        const itemCategory: HybridAssetCategory = fileIsAudio
          ? isAudioAssetCategory(uploadCategory)
            ? uploadCategory
            : 'audio_song'
          : fileIsVideo
            ? 'sprite_actor'
            : isAudioAssetCategory(uploadCategory)
              ? 'sprite_actor'
              : uploadCategory;

        const cleanName =
          uploadFiles.length === 1 && uploadName.trim()
            ? uploadName.trim()
            : file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || file.name;

        const grid = fileIsVideo
          ? { cols: 1, rows: 1, frameCount: 1 }
          : itemCategory === 'sprite_actor'
            ? uploadFiles.length === 1
              ? { cols: uploadCols, rows: uploadRows, frameCount: uploadFrameCount }
              : await inferSpriteGridFromFile(file, uploadCols, uploadRows)
            : { cols: 1, rows: 1, frameCount: 1 };

        const actorAliases =
          itemCategory === 'sprite_actor' ? ACTOR_TAG_ALIASES[uploadActorTag] : [];
        const fileTokens = cleanName
          .toLowerCase()
          .split(/[\s,_\-।()]+/)
          .map((w) => w.trim())
          .filter((w) => w.length >= 2);
        const userKwTokens = uploadKeywords
          .split(/[,।\n]+/)
          .map((k) => k.trim())
          .filter(Boolean);
        const mergedKeywords = Array.from(
          new Set([...actorAliases, ...userKwTokens, ...fileTokens, cleanName.toLowerCase()])
        );

        const dataUrl = await fileToDataUrl(file).catch(() => '');
        const form = new FormData();
        form.append('file', file);
        form.append('name', cleanName);
        form.append('category', itemCategory);
        form.append('keywords', mergedKeywords.join(', '));
        form.append('cols', String(grid.cols));
        form.append('rows', String(grid.rows));
        form.append('frameCount', String(grid.frameCount));
        form.append('fps', String(fileIsVideo ? 24 : uploadFps));
        if (fileIsVideo) {
          form.append('chromaKey', uploadChromaKey);
        }

        const res = await fetch('/api/assets/upload', {
          method: 'POST',
          body: form,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `"${file.name}" আপলোড ব্যর্থ হয়েছে।`);

        if (data.asset && dataUrl) {
          await saveCustomAssetToVault(data.asset, dataUrl);
        }
        uploadedCount++;
        lastUploadedName = data.asset?.name || cleanName;
        setUploadProgress({ done: uploadedCount, total: uploadFiles.length });
      }

      setUploadFiles([]);
      if (uploadPreviewUrl) URL.revokeObjectURL(uploadPreviewUrl);
      setUploadPreviewUrl('');
      setUploadName('');
      setUploadKeywords('');
      await reloadAssets();
      setStatusMsg({
        type: 'ok',
        text:
          uploadedCount === 1
            ? `"${lastUploadedName}" হাইব্রিড লাইব্রেরিতে যুক্ত হয়েছে (ব্রাউজার ব্যাকআপসহ)!`
            : `${uploadedCount}টি ফাইল একসাথে হাইব্রিড লাইব্রেরিতে যুক্ত হয়েছে (ব্রাউজার ব্যাকআপসহ)!`,
      });
    } catch (err) {
      await reloadAssets().catch(() => {});
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'আপলোড করা যায়নি।',
      });
    } finally {
      setIsUploading(false);
      setUploadProgress(null);
    }
  };

  const handleGenerateAiSvg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!aiPrompt.trim()) {
      setStatusMsg({
        type: 'err',
        text: 'AI দিয়ে বানাতে চাইলে দৃশ্য বা প্রাণীর বর্ণনা লিখুন।',
      });
      return;
    }
    setIsGeneratingSvg(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/assets/generate-svg', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: aiPrompt.trim(),
          category: aiCategory,
          name: aiName.trim() || aiPrompt.trim().slice(0, 36),
          saveToLibrary: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'AI দিয়ে SVG বানানো যায়নি।');

      if (data.asset && typeof data.svg === 'string' && data.svg) {
        await saveCustomAssetToVault(data.asset, svgTextToDataUrl(data.svg));
      }

      setAiPrompt('');
      setAiName('');
      await reloadAssets();
      setStatusMsg({
        type: 'ok',
        text: `ফ্রি AI দিয়ে "${data.asset?.name || 'নতুন SVG'}" তৈরি ও সংরক্ষণ সম্পন্ন হয়েছে!`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'SVG তৈরি ব্যর্থ হয়েছে।',
      });
    } finally {
      setIsGeneratingSvg(false);
    }
  };

  const handleDeleteAsset = async (asset: HybridAssetItem) => {
    if (asset.source === 'builtin') return;
    try {
      const res = await fetch(`/api/assets/${encodeURIComponent(asset.id)}`, {
        method: 'DELETE',
      });
      if (!res.ok && res.status !== 404) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'মুছে ফেলা যায়নি।');
      }
      await deleteCustomAssetFromVault(asset.id);
      await reloadAssets();
      setStatusMsg({ type: 'ok', text: `"${asset.name}" লাইব্রেরি থেকে সরানো হয়েছে।` });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'মুছে ফেলা যায়নি।',
      });
    }
  };

  const filteredAssets = assets.filter((a) =>
    filterCat === 'all'
      ? true
      : filterCat === 'audio'
        ? isAudioAssetCategory(a.category)
        : a.category === filterCat
  );
  const bgCount = assets.filter((a) => a.category === 'background').length;
  const actorCount = assets.filter((a) => a.category === 'sprite_actor').length;
  const audioCount = assets.filter((a) => isAudioAssetCategory(a.category)).length;
  const isUploadingAudio = isAudioAssetCategory(uploadCategory);
  const hasSelectedVideo = uploadFiles.some(isVideoFile);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            হাইব্রিড স্প্রাইট, ভিডিও ক্লিপ, ব্যাকগ্রাউন্ড ও অডিও লাইব্রেরি
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            স্প্রাইট শিট, ওয়াক-সাইকেল ভিডিও (WebM/MP4), ব্যাকগ্রাউন্ড ও MP3/WAV অডিও একসাথে পরিচালনা করুন
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setFilterCat('all')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              filterCat === 'all' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            সব ({assets.length})
          </button>
          <button
            type="button"
            onClick={() => setFilterCat('background')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              filterCat === 'background' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            ব্যাকগ্রাউন্ড ({bgCount})
          </button>
          <button
            type="button"
            onClick={() => setFilterCat('sprite_actor')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              filterCat === 'sprite_actor'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600'
            }`}
          >
            প্রাণী ও স্প্রাইট ({actorCount})
          </button>
          <button
            type="button"
            onClick={() => setFilterCat('audio')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              filterCat === 'audio' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            গান ও মিউজিক ({audioCount})
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          className={`rounded-lg border px-4 py-3 text-sm font-medium ${
            statusMsg.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Top Tools: Upload Custom Sprite Sheet / Audio + Free AI SVG Generator */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Upload SVG / PNG / MP3 / WAV Card */}
        <form
          onSubmit={handleUploadSubmit}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <div className="flex items-center gap-2">
            <Upload className="h-4 w-4 text-slate-800" />
            <h2 className="text-base font-bold text-slate-900">
              স্প্রাইট শিট / ওয়াক-সাইকেল ভিডিও / ব্যাকগ্রাউন্ড / MP3 আপলোড
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">ধরন</label>
              <select
                value={uploadCategory}
                onChange={(e) => {
                  const cat = e.target.value as HybridAssetCategory;
                  setUploadCategory(cat);
                  if (cat === 'background' || isAudioAssetCategory(cat) || hasSelectedVideo) {
                    setUploadCols(1);
                    setUploadRows(1);
                    setUploadFrameCount(1);
                  } else {
                    setUploadCols(4);
                    setUploadRows(1);
                    setUploadFrameCount(4);
                  }
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              >
                <option value="sprite_actor">অ্যাক্টর স্প্রাইট / ভিডিও ক্লিপ (গরু / ছাগল / ফারহান)</option>
                <option value="background">দৃশ্য / ব্যাকগ্রাউন্ড (৭২০x১২৮০)</option>
                <option value="audio_song">গান / ভোকাল (MP3/WAV)</option>
                <option value="audio_bgm">ব্যাকগ্রাউন্ড মিউজিক (BGM)</option>
                <option value="audio_sfx">সাউন্ড ইফেক্ট (হাম্বা/মে-এ্যা/দৌড়)</option>
              </select>
            </div>

            {uploadCategory === 'sprite_actor' ? (
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  কোন চরিত্রের স্প্রাইট (ব্যাচ ট্যাগ)
                </label>
                <select
                  value={uploadActorTag}
                  onChange={(e) =>
                    setUploadActorTag(
                      e.target.value as 'auto' | 'farhan' | 'cow' | 'goat' | 'all'
                    )
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                >
                  <option value="auto">অটো (ফাইলের নাম থেকে)</option>
                  <option value="farhan">ফারহান (Farhan)</option>
                  <option value="cow">গরু (Cow)</option>
                  <option value="goat">ছাগল (Goat)</option>
                  <option value="all">সবার জন্য (সাধারণ)</option>
                </select>
              </div>
            ) : (
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">নাম</label>
                <input
                  type="text"
                  value={uploadName}
                  onChange={(e) => setUploadName(e.target.value)}
                  placeholder={
                    isUploadingAudio
                      ? 'যেমন: ফারহানের মজার গান'
                      : 'যেমন: গ্রামের বাজার'
                  }
                  disabled={uploadFiles.length > 1}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 disabled:bg-slate-50"
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {uploadCategory === 'sprite_actor' && (
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  নাম {uploadFiles.length > 1 ? '(একাধিক ফাইলে ফাইলের নামই ব্যবহার হবে)' : ''}
                </label>
                <input
                  type="text"
                  value={uploadName}
                  onChange={(e) => setUploadName(e.target.value)}
                  placeholder="যেমন: ফারহান নাচছে বা ছাগল লাফাচ্ছে"
                  disabled={uploadFiles.length > 1}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 disabled:bg-slate-50"
                />
              </div>
            )}

            <div className={uploadCategory === 'sprite_actor' ? '' : 'sm:col-span-2'}>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                স্ক্রিপ্ট ম্যাচিং কীওয়ার্ড (কমা দিয়ে লিখুন)
              </label>
              <input
                type="text"
                value={uploadKeywords}
                onChange={(e) => setUploadKeywords(e.target.value)}
                placeholder={
                  isUploadingAudio
                    ? 'যেমন: গান, ফারহান গান, গরু, ছাগল'
                    : 'যেমন: নাচ, dance, লাফ, বসা'
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
              />
            </div>
          </div>

          {uploadCategory === 'sprite_actor' && hasSelectedVideo && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                ভিডিও ব্যাকগ্রাউন্ড রিমুভ মোড (Chroma Key)
              </label>
              <select
                value={uploadChromaKey}
                onChange={(e) => setUploadChromaKey(e.target.value as VideoChromaKeyMode)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              >
                <option value="auto">অটো শনাক্ত (স্বচ্ছ WebM / গ্রিন / হোয়াইট স্ক্রিন)</option>
                <option value="green">গ্রিন স্ক্রিন রিমুভ (Green Screen)</option>
                <option value="white">সাদা ব্যাকগ্রাউন্ড রিমুভ (White Screen)</option>
                <option value="none">রিমুভ ছাড়া (যেমন আছে তেমন)</option>
              </select>
            </div>
          )}

          {uploadCategory === 'sprite_actor' && !hasSelectedVideo && (
            <div className="grid grid-cols-4 gap-2">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  কলাম (Cols)
                </label>
                <input
                  type="number"
                  min={1}
                  max={16}
                  value={uploadCols}
                  onChange={(e) => {
                    const c = Math.max(1, Number(e.target.value) || 1);
                    setUploadCols(c);
                    setUploadFrameCount(c * uploadRows);
                  }}
                  className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono-tabular text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  সারি (Rows)
                </label>
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={uploadRows}
                  onChange={(e) => {
                    const r = Math.max(1, Number(e.target.value) || 1);
                    setUploadRows(r);
                    setUploadFrameCount(uploadCols * r);
                  }}
                  className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono-tabular text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  মোট ফ্রেম
                </label>
                <input
                  type="number"
                  min={1}
                  max={64}
                  value={uploadFrameCount}
                  onChange={(e) => setUploadFrameCount(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono-tabular text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">FPS</label>
                <input
                  type="number"
                  min={1}
                  max={24}
                  value={uploadFps}
                  onChange={(e) => setUploadFps(Math.max(1, Number(e.target.value) || 7))}
                  className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono-tabular text-xs"
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0">
              {isUploadingAudio ? (
                <Music className="h-4 w-4" />
              ) : hasSelectedVideo ? (
                <Film className="h-4 w-4" />
              ) : (
                <ImageIcon className="h-4 w-4" />
              )}
              <span>
                {uploadFiles.length === 0
                  ? 'SVG / PNG / WebM-MP4 ভিডিও / MP3 বেছে নিন'
                  : uploadFiles.length === 1
                    ? uploadFiles[0].name
                    : `${uploadFiles.length}টি ফাইল নির্বাচিত হয়েছে`}
              </span>
              <input
                type="file"
                multiple
                accept={
                  uploadCategory === 'sprite_actor'
                    ? '.svg,.png,.webm,.mp4,.mov,.mp3,.wav,.ogg,.m4a,image/svg+xml,image/png,video/*,audio/*'
                    : '.svg,.png,.webp,.jpg,.jpeg,.webm,.mp4,.mov,.mp3,.wav,.ogg,.m4a,image/*,video/*,audio/*'
                }
                className="hidden"
                onChange={(e) => handleSelectFiles(e.target.files)}
              />
            </label>

            <button
              type="submit"
              disabled={isUploading || uploadFiles.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>
                {isUploading && uploadProgress
                  ? `সেইভ হচ্ছে (${uploadProgress.done}/${uploadProgress.total})...`
                  : uploadFiles.length > 1
                    ? `${uploadFiles.length}টি একসাথে যোগ করুন`
                    : 'লাইব্রেরিতে যোগ করুন'}
              </span>
            </button>
          </div>

          {uploadFiles.length > 1 && (
            <div className="max-h-28 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-2 text-[11px] text-slate-700">
              <div className="font-semibold text-slate-800 mb-1">
                নির্বাচিত ফাইল ({uploadFiles.length}টি) — গ্রিড, ভিডিও ও অ্যাক্টর অটো শনাক্ত হবে:
              </div>
              <div className="flex flex-wrap gap-1">
                {uploadFiles.slice(0, 30).map((f, idx) => (
                  <span
                    key={`${f.name}-${idx}`}
                    className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono-tabular"
                  >
                    {f.name}
                  </span>
                ))}
                {uploadFiles.length > 30 && (
                  <span className="px-1.5 py-0.5 font-semibold text-slate-500">
                    +{uploadFiles.length - 30} আরও...
                  </span>
                )}
              </div>
            </div>
          )}

          {uploadPreviewUrl &&
            uploadFiles.length === 1 &&
            (isUploadingAudio ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <audio controls src={uploadPreviewUrl} className="w-full" />
              </div>
            ) : (
              <SpritePreviewCanvas
                asset={{
                  id: 'preview_tmp',
                  name: uploadName || 'প্রিভিউ',
                  keywords: [],
                  category: uploadCategory,
                  format: hasSelectedVideo
                    ? uploadFiles[0].name.toLowerCase().endsWith('.webm')
                      ? 'webm'
                      : 'mp4'
                    : uploadFrameCount > 1
                      ? 'png_spritesheet'
                      : 'png',
                  source: 'uploaded',
                  url: uploadPreviewUrl,
                  cols: hasSelectedVideo ? 1 : uploadCols,
                  rows: hasSelectedVideo ? 1 : uploadRows,
                  frameCount: hasSelectedVideo ? 1 : uploadFrameCount,
                  fps: hasSelectedVideo ? 24 : uploadFps,
                  chromaKey: hasSelectedVideo ? uploadChromaKey : undefined,
                }}
              />
            ))}
        </form>

        {/* Free AI SVG & Sprite Generator + PC Folder Tip */}
        <div className="flex flex-col justify-between gap-4">
          <form
            onSubmit={handleGenerateAiSvg}
            className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
          >
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-slate-800" />
              <h2 className="text-base font-bold text-slate-900">
                ফ্রি AI দিয়ে নতুন SVG / ৪-ফ্রেম স্প্রাইট শিট বানান
              </h2>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">কী বানাবেন</label>
                <select
                  value={aiCategory}
                  onChange={(e) =>
                    setAiCategory(e.target.value as 'background' | 'sprite_actor')
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                >
                  <option value="sprite_actor">৪-ফ্রেম স্প্রাইট অ্যাক্টর (গরু / ছাগল / ফারহান)</option>
                  <option value="background">৭২০x১২৮০ কার্টুন ব্যাকগ্রাউন্ড</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  সংক্ষিপ্ত নাম (ঐচ্ছিক)
                </label>
                <input
                  type="text"
                  value={aiName}
                  onChange={(e) => setAiName(e.target.value)}
                  placeholder="যেমন: ছাগল নাচছে / গ্রামের বাজার"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                বাংলা বা ইংরেজিতে বর্ণনা দিন
              </label>
              <input
                type="text"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="যেমন: ফারহান ছাতা হাতে হাঁটছে, অথবা গরু ও ছাগলের জন্য সবুজ গ্রামের মাঠ"
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-xs text-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={isGeneratingSvg}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>
                {isGeneratingSvg
                  ? 'ফ্রি AI SVG আঁকছে...'
                  : 'ফ্রি AI দিয়ে বানিয়ে লাইব্রেরিতে সেইভ করুন'}
              </span>
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-start gap-2.5">
              <FolderOpen className="mt-0.5 h-4 w-4 shrink-0 text-slate-700" />
              <div className="space-y-1.5 text-xs text-slate-600">
                <p className="font-bold text-slate-900">স্থায়ী ফোল্ডার ও Render ফ্রি প্ল্যান নোট</p>
                <p>
                  অ্যাপ থেকে আপলোড করা স্প্রাইট ও MP3 আপনার ব্রাউজারের IndexedDB-তেও সংরক্ষিত থাকে। তবে সব ডিভাইস থেকে স্থায়ীভাবে পেতে চাইলে ফাইলগুলো GitHub রিপোর{' '}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono-tabular text-slate-800">
                    public/assets/actors/
                  </code>
                  ,{' '}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono-tabular text-slate-800">
                    public/assets/backgrounds/
                  </code>{' '}
                  এবং অডিওর জন্য{' '}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono-tabular text-slate-800">
                    public/assets/audio/songs/
                  </code>
                  ,{' '}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono-tabular text-slate-800">
                    bgm/
                  </code>{' '}
                  ও{' '}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono-tabular text-slate-800">
                    sfx/
                  </code>{' '}
                  ফোল্ডারে রাখুন — ভবিষ্যতে কোনো কোড বদলাতে হবে না।
                </p>
                <p>
                  একই প্রাণীর একাধিক ভঙ্গির স্প্রাইট আলাদা ফাইলে দিলে নামের শেষে গ্রিড সাইজ ও অবস্থার নাম দিন:{' '}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono-tabular">
                    cow_grazing_4x1.png
                  </code>
                  ,{' '}
                  <code className="rounded bg-slate-100 px-1 py-0.5 font-mono-tabular">
                    cow_angry_4x1.png
                  </code>
                  —তাহলে দৃশ্য অনুযায়ী সঠিক স্প্রাইট শিট ও গান/সাউন্ড স্বয়ংক্রিয়ভাবে যুক্ত হবে।
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Asset Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {filteredAssets.map((asset) => {
          const isAudio = isAudioAssetCategory(asset.category);
          const isVideo = isVideoAssetFormat(asset.format);
          const isSheet = !isVideo && asset.category === 'sprite_actor' && (asset.frameCount || 1) > 1;
          const catLabel =
            asset.category === 'background'
              ? 'ব্যাকগ্রাউন্ড'
              : asset.category === 'audio_song'
                ? 'গান / ভোকাল'
                : asset.category === 'audio_bgm'
                  ? 'ব্যাকগ্রাউন্ড মিউজিক'
                  : asset.category === 'audio_sfx'
                    ? 'সাউন্ড ইফেক্ট'
                    : isVideo
                      ? 'ভিডিও ক্লিপ'
                      : 'স্প্রাইট অ্যাক্টর';
          const metaLine = [
            catLabel,
            isVideo
              ? `${asset.format.toUpperCase()} (${asset.chromaKey || 'auto'})`
              : isSheet
                ? `${asset.frameCount} ফ্রেম · ${asset.fps || 7} FPS`
                : asset.format.toUpperCase(),
            asset.source === 'builtin'
              ? 'বিল্ট-ইন'
              : asset.source === 'folder'
                ? 'ফোল্ডার'
                : asset.source === 'ai_generated'
                  ? 'AI SVG'
                  : 'আপলোড',
          ].join(' · ');

          return (
            <div
              key={asset.id}
              className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4"
            >
              <div>
                {isAudio ? (
                  <div className="flex h-40 flex-col items-center justify-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3">
                    <Music className="h-8 w-8 text-slate-700" />
                    <audio
                      controls
                      preload="metadata"
                      src={resolveAssetUrlWithBackup(asset.url, asset.id)}
                      className="w-full"
                    />
                  </div>
                ) : (
                  <SpritePreviewCanvas asset={asset} animate />
                )}
                <div className="mt-3 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-bold text-slate-900">{asset.name}</h3>
                    <p className="mt-0.5 font-mono-tabular text-[11px] text-slate-500">
                      {metaLine}
                    </p>
                  </div>
                  {asset.source !== 'builtin' && (
                    <button
                      type="button"
                      onClick={() => handleDeleteAsset(asset)}
                      title="মুছে ফেলুন"
                      className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2 text-[11px] text-slate-500">
                <span className="inline-flex items-center gap-1 truncate">
                  <Layers className="h-3 w-3 shrink-0" />
                  <span className="truncate">ID: {asset.id}</span>
                </span>
                <span className="truncate max-w-[52%] text-right">
                  {asset.keywords.slice(0, 3).join(', ')}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
