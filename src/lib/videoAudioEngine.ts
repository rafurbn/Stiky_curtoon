import type { VideoMusicStyle, VideoScript, VideoSfx, VideoVoiceClip } from '../types/comic';
import {
  getAudioBackupDataUrl,
  refreshAssetCatalog,
  resolveAssetUrlWithBackup,
} from './hybridSpriteCatalog';
import { getCustomAudioOffsetSec, getVoiceClipStartSec } from './videoComposition';

export interface AudioSession {
  stream: MediaStream;
  stop: () => void;
  getCurrentTime: () => number;
  activeCustomAudioCount?: number;
  failedCustomAudioCount?: number;
}

function createNoiseBuffer(ctx: AudioContext, seconds = 2): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);
  let lastOut = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    data[i] = (lastOut + 0.04 * white) / 1.04;
    lastOut = data[i];
    data[i] *= 2.5;
  }
  return buffer;
}

/**
 * 100% Copyright-Free Synthesized Sound Effects (Web Audio API)
 */
export function triggerSfx(
  ctx: AudioContext,
  target: AudioNode,
  sfx: VideoSfx,
  startTime: number
) {
  if (sfx === 'none') return;

  if (sfx === 'knock_door') {
    // 4 crisp hollow wooden door knocks
    [0, 0.22, 0.44, 0.72].forEach((offset) => {
      const t = startTime + offset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(165, t);
      osc.frequency.exponentialRampToValueAtTime(58, t + 0.07);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.42, t + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
      osc.connect(gain).connect(target);
      osc.start(t);
      osc.stop(t + 0.1);
    });
    return;
  }

  if (sfx === 'dramatic_boom') {
    // Copyright-free deep cinematic bass impact + metallic sting
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(125, startTime);
    sub.frequency.exponentialRampToValueAtTime(34, startTime + 0.85);
    subGain.gain.setValueAtTime(0.001, startTime);
    subGain.gain.linearRampToValueAtTime(0.48, startTime + 0.02);
    subGain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.95);
    sub.connect(subGain).connect(target);
    sub.start(startTime);
    sub.stop(startTime + 1.0);

    const brass = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(950, startTime);
    lp.frequency.exponentialRampToValueAtTime(180, startTime + 0.9);
    const bGain = ctx.createGain();
    brass.type = 'sawtooth';
    brass.frequency.setValueAtTime(110, startTime);
    bGain.gain.setValueAtTime(0.001, startTime);
    bGain.gain.linearRampToValueAtTime(0.2, startTime + 0.04);
    bGain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.95);
    brass.connect(lp).connect(bGain).connect(target);
    brass.start(startTime);
    brass.stop(startTime + 1.0);
    return;
  }

  if (sfx === 'scream_sting') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(240, startTime);
    osc.frequency.exponentialRampToValueAtTime(860, startTime + 0.35);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1800;
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(0.18, startTime + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.45);
    osc.connect(lp).connect(gain).connect(target);
    osc.start(startTime);
    osc.stop(startTime + 0.48);
    return;
  }

  if (sfx === 'door_creak') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(290, startTime);
    osc.frequency.linearRampToValueAtTime(420, startTime + 0.25);
    osc.frequency.linearRampToValueAtTime(240, startTime + 0.52);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 650;
    bp.Q.value = 4;
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(0.16, startTime + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.55);
    osc.connect(bp).connect(gain).connect(target);
    osc.start(startTime);
    osc.stop(startTime + 0.58);
    return;
  }

  if (sfx === 'splat_funny') {
    const noise = ctx.createBufferSource();
    noise.buffer = createNoiseBuffer(ctx, 0.5);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(620, startTime);
    filter.frequency.exponentialRampToValueAtTime(160, startTime + 0.35);
    filter.Q.value = 2.4;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.32, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.38);
    noise.connect(filter).connect(gain).connect(target);
    noise.start(startTime);
    noise.stop(startTime + 0.4);

    // Funny boing sting
    const osc = ctx.createOscillator();
    const oGain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(190, startTime + 0.15);
    osc.frequency.exponentialRampToValueAtTime(520, startTime + 0.32);
    oGain.gain.setValueAtTime(0.2, startTime + 0.15);
    oGain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.45);
    osc.connect(oGain).connect(target);
    osc.start(startTime + 0.15);
    osc.stop(startTime + 0.48);
    return;
  }

  if (sfx === 'pop') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(340, startTime);
    osc.frequency.exponentialRampToValueAtTime(980, startTime + 0.08);
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(0.22, startTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.13);
    osc.connect(gain).connect(target);
    osc.start(startTime);
    osc.stop(startTime + 0.14);
    return;
  }

  if (sfx === 'laugh') {
    const pitches = [420, 480, 450, 510, 460];
    pitches.forEach((freq, idx) => {
      const t = startTime + 0.12 + idx * 0.14;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.72, t + 0.1);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.16, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
      osc.connect(gain).connect(target);
      osc.start(t);
      osc.stop(t + 0.12);
    });
    return;
  }

  if (sfx === 'gasp') {
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(140, startTime);
    sub.frequency.exponentialRampToValueAtTime(42, startTime + 0.35);
    subGain.gain.setValueAtTime(0.32, startTime);
    subGain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.38);
    sub.connect(subGain).connect(target);
    sub.start(startTime);
    sub.stop(startTime + 0.4);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(320, startTime + 0.05);
    osc.frequency.exponentialRampToValueAtTime(920, startTime + 0.24);
    gain.gain.setValueAtTime(0.001, startTime + 0.05);
    gain.gain.linearRampToValueAtTime(0.14, startTime + 0.1);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.3);
    osc.connect(gain).connect(target);
    osc.start(startTime + 0.05);
    osc.stop(startTime + 0.32);
    return;
  }

  if (sfx === 'thunder') {
    const noise = ctx.createBufferSource();
    noise.buffer = createNoiseBuffer(ctx, 2.0);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(480, startTime);
    filter.frequency.exponentialRampToValueAtTime(75, startTime + 1.5);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(0.32, startTime + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 1.6);
    noise.connect(filter).connect(gain).connect(target);
    noise.start(startTime);
    noise.stop(startTime + 1.65);
    return;
  }

  if (sfx === 'pour') {
    const noise = ctx.createBufferSource();
    noise.buffer = createNoiseBuffer(ctx, 1.4);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1100, startTime);
    filter.frequency.linearRampToValueAtTime(1900, startTime + 1.1);
    filter.Q.value = 3.2;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(0.18, startTime + 0.12);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 1.2);
    noise.connect(filter).connect(gain).connect(target);
    noise.start(startTime);
    noise.stop(startTime + 1.25);
    return;
  }

  if (sfx === 'punchline') {
    [0, 0.14].forEach((offset, idx) => {
      const t = startTime + offset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(idx === 0 ? 190 : 140, t);
      osc.frequency.exponentialRampToValueAtTime(60, t + 0.1);
      gain.gain.setValueAtTime(0.28, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      osc.connect(gain).connect(target);
      osc.start(t);
      osc.stop(t + 0.13);
    });
    const cymbal = ctx.createBufferSource();
    cymbal.buffer = createNoiseBuffer(ctx, 0.6);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 3800;
    const cGain = ctx.createGain();
    cGain.gain.setValueAtTime(0.18, startTime + 0.3);
    cGain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.72);
    cymbal.connect(hp).connect(cGain).connect(target);
    cymbal.start(startTime + 0.3);
    cymbal.stop(startTime + 0.75);
    return;
  }

  if (sfx === 'sad_trombone') {
    const notes = [311.13, 293.66, 277.18, 261.63];
    notes.forEach((freq, idx) => {
      const t = startTime + idx * 0.28;
      const dur = idx === 3 ? 0.62 : 0.22;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, t);
      if (idx === 3) {
        osc.frequency.linearRampToValueAtTime(freq * 0.88, t + dur);
      }
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1100;
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.12, t + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(lp).connect(gain).connect(target);
      osc.start(t);
      osc.stop(t + dur + 0.05);
    });
  }
}

function scheduleBackgroundMusic(
  ctx: AudioContext,
  musicTarget: GainNode,
  style: VideoMusicStyle,
  totalSec: number,
  startOffsetSec: number,
  baseTime: number
) {
  if (style === 'none') return;

  if (style === 'cinematic_parody') {
    // 100% original copyright-free heroic bass pulse + tension strings pattern
    const tempo = 0.36;
    const bassNotes = [98.0, 98.0, 116.54, 98.0, 130.81, 116.54, 98.0, 87.31];
    const remaining = Math.max(0, totalSec - startOffsetSec);
    const steps = Math.floor(remaining / tempo);
    for (let i = 0; i < steps; i++) {
      const absTime = startOffsetSec + i * tempo;
      const t = baseTime + (absTime - startOffsetSec);
      const freq = bassNotes[i % bassNotes.length];
      const osc = ctx.createOscillator();
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 420;
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.08, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t + tempo * 0.82);
      osc.connect(lp).connect(gain).connect(musicTarget);
      osc.start(t);
      osc.stop(t + tempo * 0.88);
    }
    return;
  }

  if (style === 'folk') {
    // 100% original copyright-free Bengali rural folk Dotara pluck + soft Bansuri pentatonic melody
    const tempo = 0.29;
    const dotaraNotes = [261.63, 293.66, 329.63, 392.0, 440.0, 392.0, 329.63, 293.66];
    const bansuriNotes = [523.25, 0, 587.33, 659.25, 0, 783.99, 659.25, 587.33];
    const remaining = Math.max(0, totalSec - startOffsetSec);
    const steps = Math.floor(remaining / tempo);

    for (let i = 0; i < steps; i++) {
      const absTime = startOffsetSec + i * tempo;
      const t = baseTime + (absTime - startOffsetSec);
      const dFreq = dotaraNotes[i % dotaraNotes.length];

      const pluck = ctx.createOscillator();
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1150;
      const pGain = ctx.createGain();
      pluck.type = 'triangle';
      pluck.frequency.setValueAtTime(dFreq, t);
      pGain.gain.setValueAtTime(0.001, t);
      pGain.gain.linearRampToValueAtTime(0.085, t + 0.014);
      pGain.gain.exponentialRampToValueAtTime(0.001, t + tempo * 0.72);
      pluck.connect(lp).connect(pGain).connect(musicTarget);
      pluck.start(t);
      pluck.stop(t + tempo * 0.78);

      const bFreq = bansuriNotes[i % bansuriNotes.length];
      if (bFreq > 0 && i % 2 === 0) {
        const flute = ctx.createOscillator();
        const fGain = ctx.createGain();
        flute.type = 'sine';
        flute.frequency.setValueAtTime(bFreq, t);
        flute.frequency.linearRampToValueAtTime(bFreq * 1.01, t + tempo * 0.9);
        fGain.gain.setValueAtTime(0.001, t);
        fGain.gain.linearRampToValueAtTime(0.04, t + 0.08);
        fGain.gain.exponentialRampToValueAtTime(0.001, t + tempo * 1.65);
        flute.connect(fGain).connect(musicTarget);
        flute.start(t);
        flute.stop(t + tempo * 1.75);
      }
    }
    return;
  }

  const tempo = style === 'dramatic' ? 0.34 : style === 'quirky' ? 0.25 : 0.28;
  const scales: Record<'comedy' | 'quirky' | 'dramatic', number[]> = {
    comedy: [261.63, 329.63, 392.0, 329.63, 293.66, 349.23, 392.0, 440.0],
    quirky: [293.66, 349.23, 440.0, 415.3, 349.23, 392.0, 493.88, 349.23],
    dramatic: [196.0, 233.08, 261.63, 233.08, 196.0, 185.0, 196.0, 146.83],
  };

  const notes = scales[style];
  const remaining = Math.max(0, totalSec - startOffsetSec);
  const steps = Math.floor(remaining / tempo);

  for (let i = 0; i < steps; i++) {
    const absTime = startOffsetSec + i * tempo;
    const t = baseTime + (absTime - startOffsetSec);
    const freq = notes[i % notes.length];
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = style === 'dramatic' ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.001, t);
    gain.gain.linearRampToValueAtTime(0.055, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t + tempo * 0.78);
    osc.connect(gain).connect(musicTarget);
    osc.start(t);
    osc.stop(t + tempo * 0.85);
  }
}

function dataUrlToArrayBuffer(dataUrl: string): ArrayBuffer | null {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const header = dataUrl.slice(0, commaIdx).toLowerCase();
  if (!header.includes(';base64')) return null;
  const b64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
  const binStr = atob(b64);
  const len = binStr.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return bytes.buffer;
}

async function fetchValidAudioArrayBuffer(urlOrDataUrl: string): Promise<ArrayBuffer> {
  if (urlOrDataUrl.startsWith('data:')) {
    const decoded = dataUrlToArrayBuffer(urlOrDataUrl);
    if (decoded && decoded.byteLength > 0) {
      return decoded;
    }
  }
  const res = await fetch(urlOrDataUrl);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (
    !urlOrDataUrl.startsWith('data:') &&
    (ct.includes('text/html') || ct.includes('text/plain') || ct.includes('application/json'))
  ) {
    throw new Error(`Unexpected non-audio content-type: ${ct}`);
  }
  return await res.arrayBuffer();
}

async function decodeAudioDataUrl(
  ctx: AudioContext,
  urlOrDataUrl: string,
  backupDataUrl?: string
): Promise<AudioBuffer | null> {
  try {
    const arr = await fetchValidAudioArrayBuffer(urlOrDataUrl);
    return await ctx.decodeAudioData(arr);
  } catch {
    if (backupDataUrl && backupDataUrl !== urlOrDataUrl) {
      try {
        const arr2 = await fetchValidAudioArrayBuffer(backupDataUrl);
        return await ctx.decodeAudioData(arr2);
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function startVideoAudioSession(
  script: VideoScript,
  startOffsetSec = 0,
  muteSpeaker = false
): Promise<AudioSession> {
  await refreshAssetCatalog().catch(() => {});

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => {});
  }

  const dest = ctx.createMediaStreamDestination();
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -16;
  compressor.knee.value = 12;
  compressor.ratio.value = 4.5;
  compressor.attack.value = 0.004;
  compressor.release.value = 0.14;

  const masterGain = ctx.createGain();
  masterGain.gain.value = 1.0;
  compressor.connect(masterGain);
  masterGain.connect(dest);

  if (!muteSpeaker) {
    masterGain.connect(ctx.destination);
  }

  const musicGain = ctx.createGain();
  musicGain.gain.value = 0.36;
  musicGain.connect(compressor);

  const sfxGain = ctx.createGain();
  sfxGain.gain.value = 0.88;
  sfxGain.connect(compressor);

  const voiceGain = ctx.createGain();
  voiceGain.gain.value = 1.65;
  voiceGain.connect(compressor);

  const totalSec = script.scenes.reduce((acc, s) => acc + Math.max(1.5, s.durationSec), 0);

  // 1. Pre-calculate scene offsets & merge consecutive scenes sharing the same uploaded song/audio
  const sceneOffsets: number[] = [];
  let cursor = 0;
  for (const sc of script.scenes) {
    sceneOffsets.push(cursor);
    cursor += Math.max(1.5, sc.durationSec);
  }

  interface CustomAudioSpan {
    key: string;
    src: string;
    backup?: string;
    absStart: number;
    absEnd: number;
    buf: AudioBuffer | null;
  }

  const customSpans: CustomAudioSpan[] = [];
  for (let sIdx = 0; sIdx < script.scenes.length; sIdx++) {
    const sc = script.scenes[sIdx];
    const sceneStart = sceneOffsets[sIdx];
    const sceneDur = Math.max(1.5, sc.durationSec);
    const sceneEnd = sceneStart + sceneDur;

    for (let cIdx = 0; cIdx < sc.characters.length; cIdx++) {
      const ch = sc.characters[cIdx];
      const customCharAudio =
        ch.customAudioDataUrl ||
        resolveAssetUrlWithBackup(ch.customAudioUrl, ch.customAudioAssetId);
      if (!customCharAudio) continue;

      const backup = getAudioBackupDataUrl(ch.customAudioUrl, ch.customAudioAssetId);
      const spanKey = ch.customAudioAssetId || ch.customAudioUrl || customCharAudio;
      const offsetInScene = getCustomAudioOffsetSec(sceneDur, cIdx);
      const absStart = sceneStart + offsetInScene;

      const prevSpan = customSpans[customSpans.length - 1];
      // If consecutive scenes play the exact same uploaded song/audio, extend the continuous span
      // rather than restarting the MP3 from 0:00 on every scene cut!
      if (
        prevSpan &&
        prevSpan.key === spanKey &&
        absStart - prevSpan.absEnd < sceneDur + 0.5 &&
        sceneStart >= prevSpan.absStart
      ) {
        prevSpan.absEnd = sceneEnd + 0.3;
      } else {
        customSpans.push({
          key: spanKey,
          src: customCharAudio,
          backup,
          absStart,
          absEnd: sceneEnd + 0.3,
          buf: null,
        });
      }
    }
  }

  // 2. Pre-decode ALL BGM, custom character MP3s, and TTS voiceClips BEFORE reading ctx.currentTime
  //    so slow MP3 decoding (0.5-3s) NEVER pushes baseTime into the past!
  const customBgmSrc = resolveAssetUrlWithBackup(script.customBgmUrl, script.customBgmAssetId);
  const bgmBackup = getAudioBackupDataUrl(script.customBgmUrl, script.customBgmAssetId);
  const decodedCache = new Map<string, AudioBuffer | null>();

  const decodeCached = async (src: string, backup?: string): Promise<AudioBuffer | null> => {
    const cacheKey = `${src}::${backup || ''}`;
    if (decodedCache.has(cacheKey)) return decodedCache.get(cacheKey) || null;
    const buf = await decodeAudioDataUrl(ctx, src, backup);
    decodedCache.set(cacheKey, buf);
    return buf;
  };

  const clips: VideoVoiceClip[] = Array.isArray(script.voiceClips) ? script.voiceClips : [];
  const clipBuffers: Array<AudioBuffer | null> = new Array(clips.length).fill(null);

  const bgmPromise =
    customBgmSrc && script.musicStyle !== 'none'
      ? decodeCached(customBgmSrc, bgmBackup)
      : Promise.resolve(null);

  await Promise.all([
    bgmPromise.then(() => undefined),
    ...customSpans.map(async (sp) => {
      sp.buf = await decodeCached(sp.src, sp.backup);
    }),
    ...clips.map(async (clip, idx) => {
      const sc = script.scenes[clip.sceneIndex];
      const ch = sc?.characters?.[clip.charIndex];
      if (ch?.customAudioDataUrl || ch?.customAudioUrl || ch?.customAudioAssetId) return;
      if (!clip.audioDataUrl) return;
      clipBuffers[idx] = await decodeCached(clip.audioDataUrl);
    }),
  ]);

  const bgmBuf = await bgmPromise;

  // Ensure AudioContext is awake right before scheduling
  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => {});
  }

  // 3. NOW capture synchronized baseTime so playback & recorder frame 0 align cleanly!
  const baseTime = ctx.currentTime + 0.06;

  let playedCustomBgm = false;
  if (bgmBuf && bgmBuf.duration > 0.2) {
    const remaining = Math.max(0.2, totalSec - startOffsetSec);
    const bgmSrcNode = ctx.createBufferSource();
    bgmSrcNode.buffer = bgmBuf;
    bgmSrcNode.loop = true;
    bgmSrcNode.connect(musicGain);
    const loopOffset = startOffsetSec % bgmBuf.duration;
    bgmSrcNode.start(baseTime, loopOffset, remaining);
    playedCustomBgm = true;
  }

  if (!playedCustomBgm) {
    scheduleBackgroundMusic(ctx, musicGain, script.musicStyle, totalSec, startOffsetSec, baseTime);
  }

  const duckWindows: Array<{ start: number; end: number; level: number }> = [];
  let activeCustomAudioCount = playedCustomBgm ? 1 : 0;
  let failedCustomAudioCount = customBgmSrc && !bgmBuf ? 1 : 0;

  for (let sIdx = 0; sIdx < script.scenes.length; sIdx++) {
    const sc = script.scenes[sIdx];
    const sceneStart = sceneOffsets[sIdx];
    const sceneDur = Math.max(1.5, sc.durationSec);

    if (sceneStart + 0.4 >= startOffsetSec) {
      const when = baseTime + Math.max(0, sceneStart - startOffsetSec + 0.08);
      triggerSfx(ctx, sfxGain, sc.sfx, when);
    }

    if (Array.isArray(sc.sfxCues)) {
      for (const cue of sc.sfxCues) {
        const tNorm = Math.max(0, Math.min(1, Number(cue.t) || 0));
        const absCueTime = sceneStart + tNorm * sceneDur;
        if (absCueTime + 0.25 >= startOffsetSec && cue.sfx && cue.sfx !== 'none') {
          const when = baseTime + Math.max(0, absCueTime - startOffsetSec);
          triggerSfx(ctx, sfxGain, cue.sfx, when);
        }
      }
    }
  }

  // Schedule continuous custom MP3/audio spans
  for (const sp of customSpans) {
    const buf = sp.buf;
    if (!buf || buf.duration <= 0.05) {
      failedCustomAudioCount++;
      continue;
    }
    const spanMaxEnd = Math.min(totalSec, sp.absEnd);
    const effectiveEnd = Math.min(spanMaxEnd, sp.absStart + buf.duration);
    if (effectiveEnd <= startOffsetSec) continue;

    const delay = Math.max(0, sp.absStart - startOffsetSec);
    const trimStart = Math.max(0, startOffsetSec - sp.absStart);
    const playDur = Math.max(0.15, effectiveEnd - Math.max(startOffsetSec, sp.absStart));

    const spanGain = ctx.createGain();
    const tStart = baseTime + delay;
    const tEnd = tStart + playDur;
    spanGain.gain.setValueAtTime(1.12, tStart);
    if (playDur > 0.35) {
      spanGain.gain.setValueAtTime(1.12, Math.max(tStart, tEnd - 0.28));
      spanGain.gain.linearRampToValueAtTime(0.02, tEnd);
    }
    spanGain.connect(voiceGain);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(spanGain);
    src.start(tStart, trimStart, Math.min(buf.duration - trimStart, playDur));
    activeCustomAudioCount++;
    duckWindows.push({
      start: tStart,
      end: tEnd,
      // Mute synthesized BGM during a real uploaded song so notes don't clash; gently duck custom BGM
      level: playedCustomBgm ? 0.07 : 0.006,
    });
  }

  // Schedule synthesized TTS voice clips
  for (let idx = 0; idx < clips.length; idx++) {
    const clip = clips[idx];
    const buf = clipBuffers[idx];
    if (!buf) continue;
    const sStart = sceneOffsets[clip.sceneIndex] ?? 0;
    const absStart = sStart + getVoiceClipStartSec(clip);

    if (absStart + buf.duration > startOffsetSec) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(voiceGain);
      const delay = Math.max(0, absStart - startOffsetSec);
      const trimStart = Math.max(0, startOffsetSec - absStart);
      src.start(baseTime + delay, trimStart);
      duckWindows.push({
        start: baseTime + delay,
        end: baseTime + delay + Math.max(0.2, buf.duration - trimStart),
        level: 0.09,
      });
    }
  }

  // Auto-duck background music whenever someone is singing, speaking, or shouting
  for (const w of duckWindows) {
    const t0 = Math.max(ctx.currentTime, w.start - 0.08);
    const t1 = Math.max(t0 + 0.05, w.end + 0.12);
    musicGain.gain.setValueAtTime(0.36, t0);
    musicGain.gain.linearRampToValueAtTime(w.level, t0 + 0.08);
    musicGain.gain.setValueAtTime(w.level, t1);
    musicGain.gain.linearRampToValueAtTime(0.36, t1 + 0.22);
  }

  // Keep WebAudio MediaStreamDestination continuously active during recording even across silent pauses
  let keepaliveOsc: OscillatorNode | null = null;
  if (muteSpeaker) {
    try {
      keepaliveOsc = ctx.createOscillator();
      const keepaliveGain = ctx.createGain();
      keepaliveOsc.frequency.value = 18;
      keepaliveGain.gain.value = 0.00001;
      keepaliveOsc.connect(keepaliveGain).connect(dest);
      keepaliveOsc.start(baseTime);
    } catch {
      keepaliveOsc = null;
    }
  }

  let stopped = false;
  return {
    stream: dest.stream,
    activeCustomAudioCount,
    failedCustomAudioCount,
    getCurrentTime: () => startOffsetSec + Math.max(0, ctx.currentTime - baseTime),
    stop: () => {
      if (stopped) return;
      stopped = true;
      try {
        keepaliveOsc?.stop();
        keepaliveOsc?.disconnect();
      } catch {
        // ignore
      }
      ctx.close().catch(() => {});
    },
  };
}
