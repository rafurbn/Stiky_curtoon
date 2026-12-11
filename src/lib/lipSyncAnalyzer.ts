import type { VideoScript } from '../types/comic';
import { getAudioBackupDataUrl, resolveAssetUrlWithBackup } from './hybridSpriteCatalog';
import { getCustomAudioOffsetSec, getVoiceClipStartSec } from './videoComposition';

export type MouthViseme =
  | 'closed'
  | 'mbp'
  | 'fv'
  | 'consonant'
  | 'mid_vowel'
  | 'open_ah'
  | 'round_o'
  | 'wide_shout';

export interface LipSyncSample {
  openness: number; // 0..1
  width: number; // 0.6..1.25
  viseme: MouthViseme;
  jawDrop?: number; // 0..1 vertical jaw travel
  lipRound?: number; // 0..1 lip rounding (0=wide smile/spread, 1=puckered O/U)
  energy?: number; // 0..1 vocal energy for head/brow emphasis
  speechActive?: boolean;
}

interface AnalyzedClip {
  fps: number;
  durationSec: number;
  samples: LipSyncSample[];
}

const analyzedCache = new Map<string, AnalyzedClip>();
const pendingDecode = new Map<string, Promise<AnalyzedClip | null>>();
const lipSyncListeners = new Set<() => void>();

function notifyLipSyncListeners() {
  lipSyncListeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // ignore listener errors
    }
  });
}

export function subscribeLipSyncUpdates(listener: () => void): () => void {
  lipSyncListeners.add(listener);
  return () => {
    lipSyncListeners.delete(listener);
  };
}

function cacheKeyForClip(
  audioDataUrl: string,
  sceneIndex: number,
  charIndex: number,
  hintText = ''
): string {
  const cleanHint = hintText.trim().slice(0, 40);
  return `${sceneIndex}:${charIndex}:${audioDataUrl.length}:${audioDataUrl.slice(-48)}:${cleanHint}`;
}

function goertzelMagnitude(
  channel: Float32Array,
  start: number,
  end: number,
  sampleRate: number,
  targetHz: number,
  stride = 1
): number {
  const n = Math.floor((end - start) / stride);
  if (n < 8) return 0;
  const effRate = sampleRate / stride;
  if (targetHz >= effRate * 0.48) return 0;

  const omega = (2 * Math.PI * targetHz) / effRate;
  const coeff = 2 * Math.cos(omega);
  let q1 = 0;
  let q2 = 0;

  for (let i = start, k = 0; i < end && k < n; i += stride, k++) {
    const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (n - 1));
    const q0 = coeff * q1 - q2 + channel[i] * win;
    q2 = q1;
    q1 = q0;
  }

  const power = Math.max(0, q1 * q1 + q2 * q2 - q1 * q2 * coeff);
  return Math.sqrt(power) / n;
}

function measureBandEnergy(
  channel: Float32Array,
  start: number,
  end: number,
  sampleRate: number,
  freqs: number[]
): number {
  const stride = sampleRate > 28000 ? 2 : 1;
  let sum = 0;
  let count = 0;
  for (const f of freqs) {
    sum += goertzelMagnitude(channel, start, end, sampleRate, f, stride);
    count++;
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Phoneme-aware Bengali + English text-to-viseme mapper.
 * Maps Unicode Bengali vowels, matras, bilabials (প ফ ব ভ ম), fricatives, and English letters
 * to expressive Preston-Blair cartoon mouth shapes for audio-aligned & silent lip-sync.
 */
interface PhonemeBeat {
  viseme: MouthViseme;
  openness: number;
  width: number;
  jawDrop: number;
  lipRound: number;
  weight: number;
  isClosure?: boolean;
}

const CLOSED_SAMPLE: LipSyncSample = {
  openness: 0,
  width: 1,
  viseme: 'closed',
  jawDrop: 0,
  lipRound: 0,
  energy: 0,
  speechActive: false,
};

function charToPhonemeBeat(ch: string, prevWasVirama: boolean): PhonemeBeat | null {
  if (!ch) return null;
  if (/[\s,;:|।!?'"“”‘’()\-—–]/.test(ch)) {
    return {
      viseme: 'closed',
      openness: 0,
      width: 1,
      jawDrop: 0,
      lipRound: 0,
      weight: 0.7,
      isClosure: true,
    };
  }
  // Ignore combining virama / candrabindu / nukta modifiers as separate beats
  if (ch === '\u09CD' || ch === '\u0981' || ch === '\u09BC') {
    return null;
  }

  // Open A / AA vowels: অ আ া
  if ('আঅা'.includes(ch)) {
    return {
      viseme: 'open_ah',
      openness: 0.88,
      width: 1.06,
      jawDrop: 0.9,
      lipRound: 0.12,
      weight: 1.35,
    };
  }
  // Rounded O / U vowels: উ ঊ ও ঔ ু ূ ো ৌ o u
  if ('উঊওঔুূোৌouOU'.includes(ch)) {
    return {
      viseme: 'round_o',
      openness: 0.64,
      width: 0.68,
      jawDrop: 0.68,
      lipRound: 0.92,
      weight: 1.25,
    };
  }
  // Mid / front vowels: ই ঈ এ ঐ ি ী ে ৈ য় a e i y
  if ('ইঈএঐিীেৈয়aeiyAEIY'.includes(ch)) {
    const isWideA = ch === 'a' || ch === 'A';
    return {
      viseme: isWideA ? 'open_ah' : 'mid_vowel',
      openness: isWideA ? 0.8 : 0.56,
      width: isWideA ? 1.05 : 1.15,
      jawDrop: isWideA ? 0.8 : 0.5,
      lipRound: 0.05,
      weight: 1.15,
    };
  }
  // Bilabial closures (প ব ভ ম p b m) -> lips press cleanly
  if ('পবভমpbmPBM'.includes(ch)) {
    return {
      viseme: 'mbp',
      openness: 0.09,
      width: 0.94,
      jawDrop: 0.06,
      lipRound: 0.18,
      weight: prevWasVirama ? 0.52 : 0.72,
      isClosure: true,
    };
  }
  // Labiodentals (ফ, f, v); other Bengali consonants use the general consonant shape.
  if ('ফfvFV'.includes(ch)) {
    return {
      viseme: 'fv',
      openness: 0.25,
      width: 1.08,
      jawDrop: 0.2,
      lipRound: 0.1,
      weight: prevWasVirama ? 0.58 : 0.84,
    };
  }
  // Dental / alveolar / general consonants
  if (/[\u0995-\u09B9\u09DC-\u09DFa-zA-Z]/.test(ch)) {
    return {
      viseme: 'consonant',
      openness: 0.36,
      width: 1.04,
      jawDrop: 0.3,
      lipRound: 0.15,
      weight: prevWasVirama ? 0.54 : 0.8,
    };
  }

  return null;
}

const textTimelineCache = new Map<string, PhonemeBeat[]>();

function buildTextPhonemeTimeline(text: string): PhonemeBeat[] {
  const clean = String(text || '').trim();
  if (!clean) return [];
  const cached = textTimelineCache.get(clean);
  if (cached) return cached;

  const beats: PhonemeBeat[] = [];
  const chars = Array.from(clean);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const prevWasVirama = i > 0 && chars[i - 1] === '\u09CD';
    const beat = charToPhonemeBeat(ch, prevWasVirama);
    if (!beat) continue;

    // Bangla consonant without explicit vowel matra/virama carries an inherent vowel ('অ'/'ও')
    const isBanglaConsonant = /[\u0995-\u09B9\u09DC-\u09DF]/.test(ch);
    const nextCh = chars[i + 1] || '';
    const hasExplicitSignOrVirama = /[\u09BE-\u09CC\u09CD\u09D7]/.test(nextCh);
    beats.push(beat);
    if (isBanglaConsonant && !hasExplicitSignOrVirama && nextCh && !/[\s,;:|।!?]/.test(nextCh)) {
      beats.push({
        viseme: 'mid_vowel',
        openness: 0.5,
        width: 0.98,
        jawDrop: 0.46,
        lipRound: 0.22,
        weight: 0.72,
      });
    }
  }

  if (/[!！]/.test(clean)) {
    for (let i = beats.length - 1; i >= 0; i--) {
      if (beats[i].openness >= 0.45) {
        beats[i] = {
          ...beats[i],
          viseme: 'wide_shout',
          openness: 0.96,
          jawDrop: 0.96,
          width: 1.15,
        };
        break;
      }
    }
  }

  if (textTimelineCache.size > 160) {
    textTimelineCache.clear();
  }
  textTimelineCache.set(clean, beats);
  return beats;
}

export function sampleTextGuidedLipSync(
  text: string,
  tInClip: number,
  durationSec: number
): LipSyncSample {
  const beats = buildTextPhonemeTimeline(text);
  if (beats.length === 0 || tInClip < 0 || tInClip > durationSec) {
    return CLOSED_SAMPLE;
  }

  const safeDur = Math.max(0.35, durationSec);
  const progress = Math.max(0, Math.min(0.999, tInClip / safeDur));
  const sample = samplePhonemeBeatAtProgress(beats, progress);
  if (!sample) return CLOSED_SAMPLE;
  const active = sample.viseme !== 'closed' || sample.openness > 0.05;

  return {
    openness: sample.openness,
    width: sample.width,
    viseme: sample.viseme,
    jawDrop: sample.jawDrop,
    lipRound: sample.lipRound,
    energy: active ? Math.min(1, 0.35 + sample.openness * 0.65) : 0,
    speechActive: active,
  };
}

function samplePhonemeBeatAtProgress(
  beats: PhonemeBeat[],
  progress: number
): PhonemeBeat | null {
  if (beats.length === 0) return null;
  let totalW = 0;
  for (const b of beats) totalW += b.weight;
  if (totalW <= 0) return null;
  const target = Math.max(0, Math.min(0.999, progress)) * totalW;
  let acc = 0;
  for (let i = 0; i < beats.length; i++) {
    const current = beats[i];
    if (acc + current.weight >= target || i === beats.length - 1) {
      const localProgress = Math.max(
        0,
        Math.min(1, (target - acc) / Math.max(0.01, current.weight))
      );
      const next = beats[Math.min(beats.length - 1, i + 1)];
      const blend = localProgress > 0.68 ? (localProgress - 0.68) / 0.32 : 0;
      const mix = (from: number, to: number) => from * (1 - blend) + to * blend;
      return {
        ...current,
        viseme: blend >= 0.5 ? next.viseme : current.viseme,
        openness: mix(current.openness, next.openness),
        width: mix(current.width, next.width),
        jawDrop: mix(current.jawDrop, next.jawDrop),
        lipRound: mix(current.lipRound, next.lipRound),
        isClosure: blend >= 0.5 ? next.isClosure : current.isClosure,
      };
    }
    acc += current.weight;
  }
  return beats[beats.length - 1];
}

async function analyzeAudioDataUrl(
  key: string,
  audioDataUrl: string,
  backupUrl?: string,
  hintText = ''
): Promise<AnalyzedClip | null> {
  if (analyzedCache.has(key)) {
    return analyzedCache.get(key)!;
  }
  if (pendingDecode.has(key)) {
    return pendingDecode.get(key)!;
  }

  const job = (async (): Promise<AnalyzedClip | null> => {
    try {
      const fetchAudioBytes = async (u: string) => {
        const res = await fetch(u);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (
          !u.startsWith('data:') &&
          (ct.includes('text/html') || ct.includes('text/plain') || ct.includes('application/json'))
        ) {
          throw new Error(`Unexpected content-type: ${ct}`);
        }
        return await res.arrayBuffer();
      };
      let arr: ArrayBuffer;
      try {
        arr = await fetchAudioBytes(audioDataUrl);
      } catch (err) {
        if (backupUrl && backupUrl !== audioDataUrl) {
          arr = await fetchAudioBytes(backupUrl);
        } else {
          throw err;
        }
      }
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      let audioBuf: AudioBuffer;
      try {
        audioBuf = await ctx.decodeAudioData(arr);
      } finally {
        ctx.close().catch(() => {});
      }

      const channel = audioBuf.getChannelData(0);
      const sampleRate = audioBuf.sampleRate;
      const fps = 60;
      const step = Math.max(1, Math.floor(sampleRate / fps));
      const winSize = Math.max(step * 2, Math.floor(sampleRate * 0.028));
      const frameCount = Math.max(1, Math.ceil(channel.length / step));

      const rawRms: number[] = new Array(frameCount);
      const rawZcr: number[] = new Array(frameCount);
      const bandLow: number[] = new Array(frameCount);
      const bandF1: number[] = new Array(frameCount);
      const bandF2: number[] = new Array(frameCount);
      const bandFric: number[] = new Array(frameCount);

      for (let f = 0; f < frameCount; f++) {
        const center = f * step + Math.floor(step * 0.5);
        const start = Math.max(0, center - Math.floor(winSize / 2));
        const end = Math.min(channel.length, start + winSize);
        let sumSq = 0;
        let hpSumSq = 0;
        let crossings = 0;
        let prev = channel[start] || 0;
        for (let i = start; i < end; i++) {
          const v = channel[i];
          const diff = v - prev;
          sumSq += v * v;
          hpSumSq += diff * diff;
          if ((v >= 0 && prev < 0) || (v < 0 && prev >= 0)) {
            crossings++;
          }
          prev = v;
        }
        const len = Math.max(1, end - start);
        const rms = Math.sqrt(sumSq / len);
        const hpRms = Math.sqrt(hpSumSq / len);
        // Blend broadband RMS with first-difference articulation energy so low-end echo doesn't hold mouth open
        rawRms[f] = rms * 0.65 + hpRms * 0.45;
        rawZcr[f] = crossings / len;

        if (rms > 0.008) {
          bandLow[f] = measureBandEnergy(channel, start, end, sampleRate, [150, 260, 380]);
          bandF1[f] = measureBandEnergy(channel, start, end, sampleRate, [460, 680, 920]);
          bandF2[f] = measureBandEnergy(channel, start, end, sampleRate, [1180, 1750, 2350]);
          bandFric[f] = measureBandEnergy(channel, start, end, sampleRate, [3100, 4200, 5200]);
        } else {
          bandLow[f] = 0;
          bandF1[f] = 0;
          bandF2[f] = 0;
          bandFric[f] = 0;
        }
      }

      const sortedRms = [...rawRms].sort((a, b) => a - b);
      const p15 = sortedRms[Math.floor(sortedRms.length * 0.15)] || 0;
      const p92 = sortedRms[Math.floor(sortedRms.length * 0.92)] || 0.04;
      const noiseFloor = Math.min(0.025, p15 * 1.45 + 0.004);
      const refPeak = Math.max(0.04, p92 * 0.9);

      // Compute normalized frame energies & pitch-normalized spectral balance across active speech
      const normE: number[] = new Array(frameCount);
      const f1NormArr: number[] = new Array(frameCount);
      const lowNormArr: number[] = new Array(frameCount);
      const fricNormArr: number[] = new Array(frameCount);
      const activeLowRatios: number[] = [];
      const activeF1Ratios: number[] = [];

      for (let f = 0; f < frameCount; f++) {
        const nextRms = rawRms[Math.min(frameCount - 1, f + 1)];
        const eff = rawRms[f] * 0.72 + nextRms * 0.28;
        const lin = Math.min(1, Math.max(0, eff - noiseFloor) / Math.max(0.02, refPeak - noiseFloor));
        normE[f] = Math.pow(lin, 0.78);

        const totalSpec = Math.max(1e-6, bandLow[f] + bandF1[f] + bandF2[f] + bandFric[f]);
        lowNormArr[f] = bandLow[f] / totalSpec;
        f1NormArr[f] = bandF1[f] / totalSpec;
        fricNormArr[f] = bandFric[f] / totalSpec;
        if (normE[f] > 0.22) {
          activeLowRatios.push(lowNormArr[f]);
          activeF1Ratios.push(f1NormArr[f]);
        }
      }

      // Speaker baseline ratios compensate automatically for Cow (0.76x pitch) and Goat (1.22x pitch)
      const avgLowBaseline =
        activeLowRatios.length > 0
          ? activeLowRatios.reduce((a, b) => a + b, 0) / activeLowRatios.length
          : 0.28;
      const avgF1Baseline =
        activeF1Ratios.length > 0
          ? activeF1Ratios.reduce((a, b) => a + b, 0) / activeF1Ratios.length
          : 0.28;

      // Filter active speech frames and build cumulative voiced energy timeline for text-phoneme alignment
      const phonemeBeats = buildTextPhonemeTimeline(hintText);
      const nonPausedBeats = phonemeBeats.filter((b) => b.viseme !== 'closed');
      const cumActiveEnergy: number[] = new Array(frameCount).fill(0);
      let runningActiveE = 0;
      for (let f = 0; f < frameCount; f++) {
        if (normE[f] >= 0.085) {
          runningActiveE += 0.25 + normE[f];
        }
        cumActiveEnergy[f] = runningActiveE;
      }

      const rawSamples: LipSyncSample[] = new Array(frameCount);
      let prevViseme: MouthViseme = 'closed';
      let mbpHold = 0;

      for (let f = 0; f < frameCount; f++) {
        const energy = normE[f];
        const nextRms = rawRms[Math.min(frameCount - 1, f + 1)];
        const prevRms = rawRms[Math.max(0, f - 1)];
        const zcr = rawZcr[f];

        if (energy < 0.075) {
          mbpHold = 0;
          prevViseme = 'closed';
          rawSamples[f] = CLOSED_SAMPLE;
          continue;
        }

        const relLow = lowNormArr[f] - avgLowBaseline;
        const relF1 = f1NormArr[f] - avgF1Baseline;
        const fricRatio = fricNormArr[f];

        const isSyllableOnsetDip =
          rawRms[f] > noiseFloor &&
          nextRms > rawRms[f] * 1.55 &&
          prevRms < rawRms[f] * 1.15 &&
          energy < 0.28;

        // If we know the spoken Bengali/English words, align the phoneme sequence strictly along active voiced audio energy!
        const alignedBeat =
          nonPausedBeats.length > 0 && runningActiveE > 0.2
            ? samplePhonemeBeatAtProgress(nonPausedBeats, cumActiveEnergy[f] / runningActiveE)
            : null;

        let viseme: MouthViseme = 'mid_vowel';
        let width = 1.0;
        let jawDrop = energy;
        let lipRound = 0.14;

        if (alignedBeat) {
          viseme = alignedBeat.viseme;
          if (viseme === 'mbp' || (isSyllableOnsetDip && prevViseme !== 'mbp')) {
            viseme = 'mbp';
            width = 0.94;
            jawDrop = 0.08;
            lipRound = 0.18;
            mbpHold = 2;
          } else if (mbpHold > 0) {
            mbpHold--;
            viseme = 'mbp';
            width = 0.94;
            jawDrop = 0.1;
            lipRound = 0.18;
          } else if (viseme === 'fv' && (fricRatio > 0.29 || zcr > 0.22) && energy < 0.42) {
            viseme = 'fv';
            width = 1.08;
            jawDrop = energy * 0.48;
            lipRound = 0.08;
          } else if (energy > 0.8 && (viseme === 'open_ah' || viseme === 'mid_vowel' || viseme === 'wide_shout')) {
            viseme = 'wide_shout';
            width = 1.16;
            jawDrop = Math.min(1, energy * 1.06);
            lipRound = 0.1;
          } else {
            width = alignedBeat.width;
            // Drive exact jaw openness from the REAL audio energy modulated by phoneme target!
            jawDrop = Math.max(0.16, Math.min(1, energy * 0.72 + alignedBeat.jawDrop * 0.34));
            lipRound = alignedBeat.lipRound;
          }
        } else {
          // Pure acoustic pitch-normalized formant classification (for custom songs / wordless MP3s)
          if (isSyllableOnsetDip && prevViseme !== 'mbp') {
            viseme = 'mbp';
            width = 0.94;
            jawDrop = 0.08;
            lipRound = 0.18;
          } else if (energy > 0.78) {
            viseme = 'wide_shout';
            width = 1.16;
            jawDrop = Math.min(1, energy * 1.06);
            lipRound = 0.1;
          } else if ((fricRatio > 0.27 || zcr > 0.21) && energy < 0.45) {
            viseme = 'fv';
            width = 1.08;
            jawDrop = energy * 0.45;
            lipRound = 0.08;
          } else if (relLow > 0.09 && relF1 < 0.02 && energy > 0.24) {
            viseme = 'round_o';
            width = 0.7;
            jawDrop = energy * 0.84;
            lipRound = 0.9;
          } else if (relF1 > 0.04 || energy >= 0.46) {
            viseme = 'open_ah';
            width = 1.05;
            jawDrop = Math.min(1, energy * 1.02);
            lipRound = 0.14;
          } else if (energy < 0.26 || zcr > 0.15) {
            viseme = 'consonant';
            width = 1.06;
            jawDrop = energy * 0.65;
            lipRound = 0.12;
          } else {
            viseme = 'mid_vowel';
            width = 1.1;
            jawDrop = energy * 0.82;
            lipRound = 0.12;
          }
        }

        prevViseme = viseme;
        rawSamples[f] = {
          openness: Math.max(0.06, Math.min(1, jawDrop)),
          width,
          viseme,
          jawDrop: Math.max(0.06, Math.min(1, jawDrop)),
          lipRound,
          energy,
          speechActive: true,
        };
      }

      // Asymmetric co-articulated smoothing on openness/width/roundness (fast attack, smooth natural release)
      const samples: LipSyncSample[] = new Array(frameCount);
      let sOpen = 0;
      let sWidth = 1;
      let sRound = 0;
      let sEnergy = 0;
      for (let f = 0; f < frameCount; f++) {
        const cur = rawSamples[f];
        const aOpen = cur.openness > sOpen ? 0.72 : 0.42;
        sOpen = sOpen * (1 - aOpen) + cur.openness * aOpen;
        sWidth = sWidth * 0.55 + cur.width * 0.45;
        sRound = sRound * 0.55 + (cur.lipRound ?? 0.12) * 0.45;
        sEnergy = sEnergy * 0.6 + (cur.energy ?? 0) * 0.4;

        const isClosed = cur.viseme === 'closed' && sOpen < 0.065;
        samples[f] = isClosed
          ? CLOSED_SAMPLE
          : {
              openness: sOpen,
              width: sWidth,
              viseme: cur.viseme === 'closed' ? 'mbp' : cur.viseme,
              jawDrop: sOpen,
              lipRound: sRound,
              energy: sEnergy,
              speechActive: true,
            };
      }

      const analyzed: AnalyzedClip = {
        fps,
        durationSec: audioBuf.duration,
        samples,
      };
      analyzedCache.set(key, analyzed);
      notifyLipSyncListeners();
      return analyzed;
    } catch {
      return null;
    } finally {
      pendingDecode.delete(key);
    }
  })();

  pendingDecode.set(key, job);
  return job;
}

export async function prepareLipSyncForScript(script: VideoScript): Promise<void> {
  if (typeof window === 'undefined') return;
  const tasks: Array<Promise<unknown>> = [];

  if (Array.isArray(script.voiceClips)) {
    for (const clip of script.voiceClips) {
      if (clip.audioDataUrl) {
        const key = cacheKeyForClip(
          clip.audioDataUrl,
          clip.sceneIndex,
          clip.charIndex,
          clip.text || ''
        );
        tasks.push(analyzeAudioDataUrl(key, clip.audioDataUrl, undefined, clip.text || ''));
      }
    }
  }

  script.scenes.forEach((sc, sIdx) => {
    sc.characters.forEach((ch, cIdx) => {
      const customSrc =
        ch.customAudioDataUrl ||
        resolveAssetUrlWithBackup(ch.customAudioUrl, ch.customAudioAssetId);
      if (customSrc) {
        const backup = getAudioBackupDataUrl(ch.customAudioUrl, ch.customAudioAssetId);
        const key = cacheKeyForClip(customSrc, sIdx, cIdx, ch.speech || '');
        tasks.push(analyzeAudioDataUrl(key, customSrc, backup, ch.speech || ''));
      }
    });
  });

  await Promise.all(tasks);
}

export function getAnalyzedLipSyncDuration(
  audioDataUrl: string,
  sceneIndex: number,
  charIndex: number,
  hintText = ''
): number | undefined {
  return analyzedCache.get(cacheKeyForClip(audioDataUrl, sceneIndex, charIndex, hintText))
    ?.durationSec;
}

export function sampleCharacterLipSync(
  script: VideoScript,
  sceneIndex: number,
  charIndex: number,
  localT: number,
  isFallbackSpeaking: boolean
): LipSyncSample {
  const scene = script.scenes[sceneIndex];
  const char = scene?.characters?.[charIndex];
  const spokenText = (char?.speech || '').trim();

  // 1. Custom uploaded/mic/library audio takes priority (synced exactly with videoAudioEngine offsets)
  const customSrc =
    char?.customAudioDataUrl ||
    resolveAssetUrlWithBackup(char?.customAudioUrl, char?.customAudioAssetId);
  if (customSrc) {
    const key = cacheKeyForClip(customSrc, sceneIndex, charIndex, spokenText);
    const analyzed = analyzedCache.get(key);
    const sceneDur = Math.max(1.5, scene?.durationSec || 4);
    const offset = getCustomAudioOffsetSec(sceneDur, charIndex);
    const tInClip = localT - offset;
    if (analyzed && tInClip >= 0 && tInClip <= analyzed.durationSec) {
      const idx = Math.min(
        analyzed.samples.length - 1,
        Math.max(0, Math.floor(tInClip * analyzed.fps))
      );
      return analyzed.samples[idx];
    }
    if (analyzed) {
      return CLOSED_SAMPLE;
    }
    const backup = getAudioBackupDataUrl(char?.customAudioUrl, char?.customAudioAssetId);
    analyzeAudioDataUrl(key, customSrc, backup, spokenText).catch(() => {});
  }

  // 2. Synthesized AI voice clip matching this character in this scene
  const clip = Array.isArray(script.voiceClips)
    ? script.voiceClips.find(
        (c) => c.sceneIndex === sceneIndex && c.charIndex === charIndex
      )
    : undefined;

  if (clip && clip.audioDataUrl) {
    const clipText = (clip.text || spokenText).trim();
    const key = cacheKeyForClip(clip.audioDataUrl, sceneIndex, charIndex, clipText);
    const analyzed = analyzedCache.get(key);
    const start = getVoiceClipStartSec(clip);
    const tInClip = localT - start;

    if (analyzed) {
      if (tInClip < 0 || tInClip > analyzed.durationSec) {
        return CLOSED_SAMPLE;
      }
      const idx = Math.min(
        analyzed.samples.length - 1,
        Math.max(0, Math.floor(tInClip * analyzed.fps))
      );
      return analyzed.samples[idx];
    }

    analyzeAudioDataUrl(key, clip.audioDataUrl, undefined, clipText).catch(() => {});
    if (tInClip >= 0 && tInClip <= clip.durationSec) {
      return sampleTextGuidedLipSync(clipText, tInClip, clip.durationSec);
    }
    return CLOSED_SAMPLE;
  }

  // 3. Phoneme-guided Bengali fallback when voice is silent or pre-synthesis
  if (!isFallbackSpeaking) {
    return CLOSED_SAMPLE;
  }
  const sceneDur = Math.max(1.5, scene?.durationSec || 3.5);
  if (spokenText.length > 0) {
    return sampleTextGuidedLipSync(spokenText, localT, sceneDur);
  }
  const wave = Math.abs(Math.sin(localT * 16) * Math.cos(localT * 6.3));
  return {
    openness: wave,
    width: 1,
    viseme: wave > 0.68 ? 'wide_shout' : wave > 0.3 ? 'open_ah' : 'consonant',
    jawDrop: wave,
    lipRound: 0.15,
    energy: wave,
    speechActive: wave > 0.06,
  };
}
