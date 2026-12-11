import type {
  BrandingConfig,
  CharacterId,
  VideoAction,
  VideoAspectRatio,
  VideoCharacterState,
  VideoProp,
  VideoScene,
  VideoScript,
  VideoTheme,
} from '../types/comic';
import { startVideoAudioSession } from './videoAudioEngine';
import {
  findActiveTimelineEvent,
  getTimelineXAtTime,
  VOICE_BEAT_BUFFER_SEC,
} from './videoTimeline';
import {
  getAnalyzedLipSyncDuration,
  prepareLipSyncForScript,
  sampleCharacterLipSync,
  type LipSyncSample,
} from './lipSyncAnalyzer';
import {
  drawAnimatedMouth,
  drawArticulatedRigCharacter,
  drawLipSyncMouthGuide,
  drawSceneVisualEffects,
  drawSpriteSheetActor,
  drawVideoActor,
  interpolateCharacterKeyframes,
} from './keyframeRigRenderer';
import {
  findActiveVoiceClip,
  getCustomAudioOffsetSec,
  getLipSyncMouthSettings,
  getOutroFadeAlpha,
  getPortraitCharacterScale,
  getVoiceClipDurationSec,
  getVoiceClipStartSec,
  shouldRenderSceneCaption,
} from './videoComposition';
import {
  BUILTIN_HYBRID_ASSETS,
  findAssetByIdOrTheme,
  getLoadedImageSync,
  getLoadedInlineSvgSync,
  getLoadedVideoSync,
  isVideoAssetFormat,
  loadImageFromUrl,
  preloadScriptAssets,
  refreshAssetCatalog,
  resolveAssetUrlWithBackup,
  resolveSpriteAssetForCharacter,
} from './hybridSpriteCatalog';
import {
  getActorSpriteFallbackId,
  getActorVideoAsset,
  normalizeDirectorAction,
} from './actorVideoAssets';

export interface RenderedVideoResult {
  blob: Blob;
  mimeType: string;
  extension: 'mp4' | 'webm';
  durationSec: number;
}

export function getVideoDimensions(aspectRatio: VideoAspectRatio): {
  width: number;
  height: number;
} {
  if (aspectRatio === '1:1') {
    return { width: 720, height: 720 };
  }
  return { width: 720, height: 1280 };
}

export async function preloadThemeBackgrounds(): Promise<void> {
  await refreshAssetCatalog();
  await Promise.all(BUILTIN_HYBRID_ASSETS.map((a) => loadImageFromUrl(a.url)));
}

function easeInOutCubic(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = test;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

export function getSceneAtTime(
  script: VideoScript,
  elapsedSec: number
): {
  scene: VideoScene;
  sceneIndex: number;
  localT: number;
  totalDurationSec: number;
} {
  const scenes = script.scenes.length > 0 ? script.scenes : [];
  const totalDurationSec = scenes.reduce(
    (sum, s) => sum + Math.max(1.5, s.durationSec),
    0
  );
  if (scenes.length === 0) {
    return {
      scene: {
        sceneIndex: 0,
        durationSec: 4,
        theme: 'room_door',
        camera: 'wide',
        sfx: 'none',
        characters: [],
      },
      sceneIndex: 0,
      localT: 0,
      totalDurationSec: 4,
    };
  }

  const clamped = Math.max(0, Math.min(elapsedSec, Math.max(0.01, totalDurationSec - 0.001)));
  let acc = 0;
  for (let i = 0; i < scenes.length; i++) {
    const dur = Math.max(1.5, scenes[i].durationSec);
    if (clamped < acc + dur || i === scenes.length - 1) {
      return {
        scene: scenes[i],
        sceneIndex: i,
        localT: clamped - acc,
        totalDurationSec,
      };
    }
    acc += dur;
  }

  return {
    scene: scenes[0],
    sceneIndex: 0,
    localT: 0,
    totalDurationSec,
  };
}

function getActiveSpeakerInScene(
  script: VideoScript,
  sceneIndex: number,
  localT: number,
  scene: VideoScene,
  elapsedSec: number
): { charIndex: number; speech: string } | null {
  const sceneStart = script.scenes
    .slice(0, sceneIndex)
    .reduce((sum, item) => sum + Math.max(1.5, item.durationSec), 0);
  const currentTime = sceneStart + localT;
  const timelineSpeechEvents = Array.isArray(script.timelineEvents)
    ? script.timelineEvents.filter(
        (event) => event.dialogueText.trim().length > 0 && Boolean(event.audioUrl)
      )
    : [];
  if (Array.isArray(script.timelineEvents) && script.timelineEvents.length > 0) {
    const activeEvent = findActiveTimelineEvent(
      timelineSpeechEvents,
      currentTime,
      sceneIndex,
      true
    );
    if (!activeEvent) return null;
    const charIndex = scene.characters.findIndex(
      (character) => character.id === activeEvent.character
    );
    return charIndex >= 0
      ? { charIndex, speech: activeEvent.dialogueText }
      : null;
  }

  const clips = Array.isArray(script.voiceClips)
    ? script.voiceClips.filter((c) => c.sceneIndex === sceneIndex)
    : [];

  if (clips.length > 0) {
    const activeClip = findActiveVoiceClip(clips, sceneIndex, localT);
    if (activeClip && scene.characters[activeClip.charIndex]) {
      return { charIndex: activeClip.charIndex, speech: activeClip.text };
    }

    for (let charIndex = 0; charIndex < scene.characters.length; charIndex++) {
      const char = scene.characters[charIndex];
      const customSrc =
        char.customAudioDataUrl ||
        resolveAssetUrlWithBackup(char.customAudioUrl, char.customAudioAssetId);
      if (!customSrc) continue;

      const duration = getAnalyzedLipSyncDuration(
        customSrc,
        sceneIndex,
        charIndex,
        char.speech || ''
      );
      if (duration === undefined) continue;
      const start = getCustomAudioOffsetSec(scene.durationSec, charIndex);
      if (localT >= start && localT < start + duration) {
        return { charIndex, speech: char.speech || '' };
      }
    }

    return null;
  }

  if (
    scene.characters.some(
      (char) => char.customAudioDataUrl || char.customAudioUrl || char.customAudioAssetId
    )
  ) {
    for (let charIndex = 0; charIndex < scene.characters.length; charIndex++) {
      const char = scene.characters[charIndex];
      const customSrc =
        char.customAudioDataUrl ||
        resolveAssetUrlWithBackup(char.customAudioUrl, char.customAudioAssetId);
      if (!customSrc) continue;

      const duration = getAnalyzedLipSyncDuration(
        customSrc,
        sceneIndex,
        charIndex,
        char.speech || ''
      );
      if (duration === undefined) continue;
      const start = getCustomAudioOffsetSec(scene.durationSec, charIndex);
      if (localT >= start && localT < start + duration) {
        return { charIndex, speech: char.speech || '' };
      }
    }
    return null;
  }

  if (elapsedSec < 0) return null;
  const speakingChars = scene.characters
    .map((c, idx) => ({
      idx,
      speech: (c.speech || '').trim(),
      hasCustomAudio: Boolean(c.customAudioDataUrl || c.customAudioUrl || c.customAudioAssetId),
    }))
    .filter((x) => x.speech.length > 0 || x.hasCustomAudio);

  if (speakingChars.length === 0) return null;
  if (speakingChars.length === 1) {
    return { charIndex: speakingChars[0].idx, speech: speakingChars[0].speech };
  }

  const half = Math.max(1.5, scene.durationSec) / speakingChars.length;
  const slot = Math.min(speakingChars.length - 1, Math.floor(localT / half));
  return {
    charIndex: speakingChars[slot].idx,
    speech: speakingChars[slot].speech,
  };
}

/* ============================================================================
 * 1. STICK-FIGURE MEME RENDERER (White Background + Black Ink + Viral Meme Expressions)
 * ========================================================================== */

function drawStickRoomBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  theme: VideoTheme,
  splitScreen: boolean,
  groundY: number
) {
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);

  // Subtle paper texture specks
  ctx.fillStyle = 'rgba(15, 23, 42, 0.025)';
  for (let i = 0; i < 65; i++) {
    const px = ((i * 197) % w);
    const py = ((i * 313) % h);
    ctx.fillRect(px, py, 2, 2);
  }

  ctx.save();
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (splitScreen) {
    // Vertical crisp divider for split-screen dual rooms
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(w / 2, 180);
    ctx.lineTo(w / 2, h - 140);
    ctx.stroke();

    // Left room floor & corner
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(20, groundY);
    ctx.lineTo(w / 2 - 14, groundY);
    ctx.moveTo(w / 2 + 14, groundY);
    ctx.lineTo(w - 20, groundY);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Minimalist room perspective walls
  if (theme === 'bathroom_rush') {
    const boxLeft = w * 0.16;
    const boxRight = w * 0.84;
    const boxTop = h * 0.22;
    const boxBottom = groundY - 35;

    ctx.lineWidth = 2.5;
    ctx.strokeRect(boxLeft, boxTop, boxRight - boxLeft, boxBottom - boxTop);

    // Corner ceiling perspective lines
    ctx.beginPath();
    ctx.moveTo(0, h * 0.08);
    ctx.lineTo(boxLeft, boxTop);
    ctx.moveTo(w, h * 0.08);
    ctx.lineTo(boxRight, boxTop);
    ctx.stroke();

    // Raised tile platform
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(boxLeft + 6, boxBottom - 26, boxRight - boxLeft - 12, 34);
    ctx.strokeRect(boxLeft + 6, boxBottom - 26, boxRight - boxLeft - 12, 34);

    // Wall tap on left wall
    const tapX = boxLeft + 46;
    const tapY = boxBottom - 165;
    ctx.beginPath();
    ctx.moveTo(tapX - 24, tapY);
    ctx.lineTo(tapX + 8, tapY);
    ctx.arc(tapX + 8, tapY + 12, 12, -Math.PI / 2, Math.PI / 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(tapX - 8, tapY - 12, 7, 0, Math.PI * 2);
    ctx.stroke();
  } else if (theme === 'room_door') {
    // Hallway wall and floor perspective
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(0, groundY - 260);
    ctx.lineTo(w * 0.24, groundY - 340);
    ctx.lineTo(w, groundY - 340);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, groundY + 30);
    ctx.lineTo(w * 0.24, groundY - 30);
    ctx.lineTo(w, groundY - 30);
    ctx.stroke();
  } else {
    // Clean minimalist horizon ground line
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(28, groundY);
    ctx.lineTo(w - 28, groundY);
    ctx.stroke();
  }

  ctx.restore();
}

function drawStickProp(
  ctx: CanvasRenderingContext2D,
  prop: VideoProp,
  x: number,
  groundY: number,
  t: number,
  isKnocking: boolean
) {
  if (prop === 'none') return;
  ctx.save();
  ctx.strokeStyle = '#111827';
  ctx.fillStyle = '#FFFFFF';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (prop === 'door_closed') {
    const shake = isKnocking ? Math.sin(t * 48) * 3 : 0;
    const dw = 185;
    const dh = 410;
    const dx = x - dw / 2 + shake;
    const dy = groundY - dh;

    ctx.lineWidth = 4;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(dx, dy, dw, dh);
    ctx.strokeRect(dx, dy, dw, dh);

    // Door handle
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(dx + dw - 30, dy + dh * 0.52, 9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(dx + dw - 30, dy + dh * 0.52);
    ctx.lineTo(dx + dw - 46, dy + dh * 0.52);
    ctx.stroke();

    // Knock vibration lines when knocking
    if (isKnocking) {
      ctx.lineWidth = 2.5;
      const pulse = Math.abs(Math.sin(t * 14));
      if (pulse > 0.35) {
        const kx = dx + 38;
        const ky = dy + dh * 0.38;
        for (let a = -1; a <= 1; a++) {
          ctx.beginPath();
          ctx.moveTo(kx + 18, ky + a * 16);
          ctx.lineTo(kx + 38, ky + a * 26);
          ctx.stroke();
        }
      }
    }
  } else if (prop === 'door_open') {
    const dw = 175;
    const dh = 390;
    const frameX = x - dw / 2;
    const frameY = groundY - dh;

    // Doorway black/white frame
    ctx.lineWidth = 3.5;
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(frameX, frameY, dw, dh);
    ctx.strokeRect(frameX, frameY, dw, dh);

    // Swung-open door panel angled left
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.moveTo(frameX, frameY);
    ctx.lineTo(frameX - 115, frameY + 26);
    ctx.lineTo(frameX - 115, frameY + dh + 22);
    ctx.lineTo(frameX, frameY + dh);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Handle on swung door
    ctx.beginPath();
    ctx.arc(frameX - 92, frameY + dh * 0.53, 8, 0, Math.PI * 2);
    ctx.stroke();
  } else if (prop === 'toilet_squat') {
    ctx.lineWidth = 3.5;
    ctx.fillStyle = '#FFFFFF';
    drawRoundedRect(ctx, x - 58, groundY - 38, 116, 36, 12);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(x, groundY - 22, 34, 10, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (prop === 'splat_mess') {
    // Classic comic black ink splat around floor
    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.ellipse(x - 18, groundY - 4, 48, 13, 0.08, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x - 62, groundY - 12, 8, 0, Math.PI * 2);
    ctx.arc(x + 36, groundY - 9, 6, 0, Math.PI * 2);
    ctx.arc(x - 42, groundY - 24, 5, 0, Math.PI * 2);
    ctx.fill();
  } else if (prop === 'tea_cup') {
    ctx.lineWidth = 3;
    ctx.fillRect(x - 16, groundY - 118, 30, 26);
    ctx.strokeRect(x - 16, groundY - 118, 30, 26);
    ctx.beginPath();
    ctx.arc(x + 14, groundY - 105, 8, -Math.PI / 2, Math.PI / 2);
    ctx.stroke();
  } else if (prop === 'smartphone') {
    ctx.lineWidth = 3;
    drawRoundedRect(ctx, x - 14, groundY - 145, 28, 46, 5);
    ctx.fill();
    ctx.stroke();
  } else if (prop === 'money') {
    ctx.lineWidth = 3;
    ctx.fillRect(x - 24, groundY - 135, 48, 26);
    ctx.strokeRect(x - 24, groundY - 135, 48, 26);
    ctx.fillStyle = '#111827';
    ctx.font = 'bold 18px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('৳', x, groundY - 122);
  } else if (prop === 'clock') {
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, groundY - 190, 28, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x, groundY - 190);
    ctx.lineTo(x, groundY - 208);
    ctx.moveTo(x, groundY - 190);
    ctx.lineTo(x + 14, groundY - 190);
    ctx.stroke();
  }

  ctx.restore();
}


function drawStickMemeCharacter(
  ctx: CanvasRenderingContext2D,
  char: VideoCharacterState,
  baseX: number,
  groundY: number,
  facing: 1 | -1,
  globalT: number,
  localT: number,
  sceneDur: number,
  lip: LipSyncSample,
  scale = 1,
  showLipSyncGuide = false
) {
  ctx.save();
  ctx.strokeStyle = '#111827';
  ctx.fillStyle = '#FFFFFF';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const action = char.action;

  // Dramatic close-up fills center with an intense face
  if (action === 'dramatic_closeup') {
    const cx = baseX;
    const cy = groundY - 250;

    // Big shoulders + stick neck with subtle speech-loudness shake
    const isAudible = lip.openness > 0.12;
    const shakeX = isAudible ? Math.sin(globalT * 32) * (2 + lip.openness * 4) : 0;
    const shakeY = lip.viseme === 'wide_shout' ? Math.cos(globalT * 26) * 2.5 : 0;
    ctx.translate(cx + shakeX, cy + shakeY);
    ctx.lineWidth = 5;

    ctx.beginPath();
    ctx.moveTo(-88, 220);
    ctx.quadraticCurveTo(-78, 120, -14, 108);
    ctx.lineTo(14, 108);
    ctx.quadraticCurveTo(78, 120, 88, 220);
    ctx.stroke();

    // Big intense bald head
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.ellipse(0, 0, 96, 112, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Ears
    ctx.beginPath();
    ctx.arc(-96, 8, 16, Math.PI * 0.5, Math.PI * 1.5);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(96, 8, 16, -Math.PI * 0.5, Math.PI * 0.5);
    ctx.stroke();

    // Angry furrowed eyebrows reacting to shout loudness
    const browDip = lip.openness * 6;
    ctx.lineWidth = 5.5;
    ctx.beginPath();
    ctx.moveTo(-64, -44 - browDip * 0.4);
    ctx.lineTo(-16, -24 + browDip);
    ctx.moveTo(64, -44 - browDip * 0.4);
    ctx.lineTo(16, -24 + browDip);
    ctx.stroke();

    // Intense glare eyes
    ctx.lineWidth = 4;
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.ellipse(-38, -14, 24, 18, 0, 0, Math.PI * 2);
    ctx.ellipse(38, -14, 24, 18, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.arc(-34, -13, 6.5, 0, Math.PI * 2);
    ctx.arc(34, -13, 6.5, 0, Math.PI * 2);
    ctx.fill();

    // Nose wrinkle lines
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-8, 16);
    ctx.quadraticCurveTo(0, 6, 8, 16);
    ctx.stroke();

    // Audio-reactive dramatic shouting mouth
    const mouthSettings = getLipSyncMouthSettings(char);
    const mouthX = mouthSettings.offsetX * 192;
    const mouthY = 56 + mouthSettings.offsetY * 224;
    const mouthW = 36 * mouthSettings.scale;
    const mouthH = 44 * mouthSettings.scale;
    drawAnimatedMouth(
      ctx,
      mouthX,
      mouthY,
      lip,
      'angry',
      mouthW,
      mouthH
    );
    if (showLipSyncGuide) drawLipSyncMouthGuide(ctx, mouthX, mouthY, mouthW, mouthH);

    ctx.restore();
    return;
  }

  let x = baseX;
  let yOffset = 0;
  let tilt = 0;

  if (action === 'walk_in') {
    const p = easeInOutCubic(Math.min(1, localT / Math.min(1.4, sceneDur * 0.5)));
    x = baseX + facing * -180 * (1 - p);
    yOffset = -Math.abs(Math.sin(localT * 10)) * 10 * (1 - p);
  } else if (action === 'run') {
    const p = Math.min(1, localT / Math.max(0.8, sceneDur));
    x = baseX - facing * p * 160;
    yOffset = -Math.abs(Math.sin(localT * 18)) * 15;
    tilt = -facing * 0.14;
  } else if (action === 'desperate_squeeze') {
    x += Math.sin(globalT * 38) * 3.5;
    yOffset = Math.abs(Math.sin(globalT * 18)) * 5;
    tilt = facing * 0.08;
  } else if (action === 'shocked_jump') {
    const jumpP = Math.sin(Math.min(1, localT * 2.4) * Math.PI);
    yOffset = -jumpP * 60;
  } else if (action === 'laugh' || action === 'point_laugh') {
    yOffset = -Math.abs(Math.sin(globalT * 12)) * 8;
  }

  ctx.translate(x, groundY + yOffset);
  ctx.scale(scale, scale);
  ctx.rotate(tilt);

  // Collapsed sitting on floor pose
  if (action === 'collapsed_mess') {
    ctx.lineWidth = 4.5;
    // Wide bent legs sitting on ground
    ctx.beginPath();
    ctx.moveTo(-16, -24);
    ctx.lineTo(-44, -46);
    ctx.lineTo(-32, -8);
    ctx.moveTo(16, -24);
    ctx.lineTo(44, -46);
    ctx.lineTo(32, -8);
    ctx.stroke();

    // Big oval shoes
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.ellipse(-34, -6, 16, 8, -0.2, 0, Math.PI * 2);
    ctx.ellipse(34, -6, 16, 8, 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Round sitting torso
    ctx.beginPath();
    ctx.ellipse(0, -52, 26, 32, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Flailing/resting stick arms
    ctx.beginPath();
    ctx.moveTo(-22, -64);
    ctx.lineTo(-50, -34);
    ctx.moveTo(22, -64);
    ctx.lineTo(50, -34);
    ctx.stroke();

    // Huge shocked round head
    ctx.beginPath();
    ctx.arc(0, -112, 42, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Giant popping cartoon eyes
    ctx.beginPath();
    ctx.arc(-15, -122, 16, 0, Math.PI * 2);
    ctx.arc(15, -122, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.arc(-13, -122, 4.5, 0, Math.PI * 2);
    ctx.arc(13, -122, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // Wide open comical mouth
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.ellipse(0, -90, 22, 15, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.ellipse(0, -88, 16, 9, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
    return;
  }

  // Standard stick figure legs & cartoon shoes
  ctx.lineWidth = 4.5;
  const walkSwing =
    action === 'walk_in' || action === 'run'
      ? Math.sin(globalT * 14) * 20
      : 0;

  if (action === 'desperate_squeeze') {
    // Crossed/squeezed knees
    ctx.beginPath();
    ctx.moveTo(-10, -82);
    ctx.lineTo(6, -42);
    ctx.lineTo(-14, -10);
    ctx.moveTo(10, -82);
    ctx.lineTo(-6, -42);
    ctx.lineTo(14, -10);
    ctx.stroke();
  } else if (action === 'scream_jaw' && char.prop === 'toilet_squat') {
    // Squatting pose
    ctx.beginPath();
    ctx.moveTo(-14, -76);
    ctx.lineTo(-48, -56);
    ctx.lineTo(-34, -12);
    ctx.moveTo(14, -76);
    ctx.lineTo(48, -56);
    ctx.lineTo(34, -12);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(-12, -88);
    ctx.lineTo(-16 + walkSwing, -10);
    ctx.moveTo(12, -88);
    ctx.lineTo(16 - walkSwing, -10);
    ctx.stroke();
  }

  // Cartoon rounded shoes
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.ellipse(-18 + walkSwing, -8, 16, 8, 0, 0, Math.PI * 2);
  ctx.ellipse(20 - walkSwing, -8, 16, 8, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Slim white/ink cartoon torso (classic @oianimation style oval stick body)
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.ellipse(0, -128, 22, 46, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Arms based on action
  ctx.beginPath();
  if (action === 'knock_door') {
    const knockBump = Math.abs(Math.sin(globalT * 16)) * 22;
    // Left hand behind back / hip
    ctx.moveTo(-18, -158);
    ctx.lineTo(-36, -120);
    ctx.lineTo(-16, -98);
    // Right fist knocking forward
    ctx.moveTo(18, -158);
    ctx.lineTo(48, -182);
    ctx.lineTo(66 + knockBump, -206);
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(68 + knockBump, -208, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (action === 'desperate_squeeze') {
    ctx.moveTo(-18, -156);
    ctx.lineTo(-34, -110);
    ctx.lineTo(-8, -94);
    ctx.moveTo(18, -156);
    ctx.lineTo(34, -110);
    ctx.lineTo(8, -94);
    ctx.stroke();
  } else if (action === 'hands_up' || action === 'shocked_jump') {
    ctx.moveTo(-18, -158);
    ctx.lineTo(-48, -210);
    ctx.moveTo(18, -158);
    ctx.lineTo(48, -210);
    ctx.stroke();
  } else if (action === 'facepalm') {
    ctx.moveTo(-18, -156);
    ctx.lineTo(-40, -116);
    ctx.moveTo(18, -156);
    ctx.lineTo(36, -196);
    ctx.lineTo(14, -226);
    ctx.stroke();
  } else if (action === 'point_laugh') {
    ctx.moveTo(-18, -156);
    ctx.lineTo(-42, -126);
    ctx.moveTo(18, -156);
    ctx.lineTo(68 * facing, -168);
    ctx.stroke();
  } else {
    ctx.moveTo(-18, -156);
    ctx.lineTo(-36, -112);
    ctx.moveTo(18, -156);
    ctx.lineTo(36, -112);
    ctx.stroke();
  }

  // Head! Special audio-reactive elongated jaw for 'scream_jaw'
  if (action === 'scream_jaw') {
    const audioDrop = lip.openness > 0.08 ? lip.openness * 38 : Math.abs(Math.sin(globalT * 18)) * 18;
    const jawDrop = 28 + audioDrop;
    ctx.save();
    ctx.translate(0, -228);

    // Tall screaming head outline
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.roundRect(-34, -68, 68, 92 + jawDrop, 32);
    ctx.fill();
    ctx.stroke();

    // Popping panicked eyes at very top
    ctx.beginPath();
    ctx.arc(-14, -52, 13, 0, Math.PI * 2);
    ctx.arc(14, -52, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.arc(-12, -52, 4, 0, Math.PI * 2);
    ctx.arc(12, -52, 4, 0, Math.PI * 2);
    ctx.fill();

    // Giant open audio-reactive screaming mouth
    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.ellipse(0, -4 + jawDrop * 0.3, 24 * lip.width, 20 + jawDrop * 0.36, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(-16, -22, 32, 7);
    ctx.restore();
    ctx.restore();
    return;
  }

  // Normal expressive meme head
  const headY = -216;
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.ellipse(0, headY, 40, 44, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Ear
  ctx.beginPath();
  ctx.arc(-40 * facing, headY + 4, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Expressive Eyes
  const eyeOffsetX = facing * 6;
  const pop = action === 'eye_pop' || char.expression === 'shocked' ? 1.35 : 1;

  if (char.expression === 'crying' || action === 'desperate_squeeze') {
    // Tightly squeezed shut >< crying eyes + sweat drops
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(-20 + eyeOffsetX, headY - 12);
    ctx.lineTo(-8 + eyeOffsetX, headY - 6);
    ctx.lineTo(-20 + eyeOffsetX, headY);
    ctx.moveTo(20 + eyeOffsetX, headY - 12);
    ctx.lineTo(8 + eyeOffsetX, headY - 6);
    ctx.lineTo(20 + eyeOffsetX, headY);
    ctx.stroke();

    // Sweat drop
    ctx.fillStyle = '#FFFFFF';
    ctx.lineWidth = 2.5;
    const dropY = headY - 26 + ((globalT * 24) % 14);
    ctx.beginPath();
    ctx.moveTo(32, dropY);
    ctx.quadraticCurveTo(40, dropY + 12, 32, dropY + 14);
    ctx.quadraticCurveTo(24, dropY + 12, 32, dropY);
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.lineWidth = 3.5;
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(-13 + eyeOffsetX, headY - 8, 12 * pop, 0, Math.PI * 2);
    ctx.arc(13 + eyeOffsetX, headY - 8, 12 * pop, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.arc(-11 + eyeOffsetX, headY - 8, 3.8, 0, Math.PI * 2);
    ctx.arc(15 + eyeOffsetX, headY - 8, 3.8, 0, Math.PI * 2);
    ctx.fill();

    // Eyebrows
    ctx.beginPath();
    if (char.expression === 'angry') {
      ctx.moveTo(-26 + eyeOffsetX, headY - 24);
      ctx.lineTo(-4 + eyeOffsetX, headY - 16);
      ctx.moveTo(26 + eyeOffsetX, headY - 24);
      ctx.lineTo(4 + eyeOffsetX, headY - 16);
    } else if (char.expression === 'shocked' || char.expression === 'confused') {
      ctx.moveTo(-22 + eyeOffsetX, headY - 26);
      ctx.lineTo(-4 + eyeOffsetX, headY - 26);
      ctx.moveTo(4 + eyeOffsetX, headY - 22);
      ctx.lineTo(22 + eyeOffsetX, headY - 22);
    }
    ctx.stroke();
  }

  // Audio-reactive multi-viseme mouth + subtle speech bounce
  const talkHeadLift = lip.openness > 0.15 ? -lip.openness * 3.5 : 0;
  const mouthSettings = getLipSyncMouthSettings(char);
  const mouthX = eyeOffsetX + mouthSettings.offsetX * 76;
  const mouthY = headY + 20 + talkHeadLift + mouthSettings.offsetY * 76;
  const mouthW = 15 * mouthSettings.scale;
  const mouthH = 19 * mouthSettings.scale;
  drawAnimatedMouth(
    ctx,
    mouthX,
    mouthY,
    lip,
    char.expression,
    mouthW,
    mouthH
  );
  if (showLipSyncGuide) drawLipSyncMouthGuide(ctx, mouthX, mouthY, mouthW, mouthH);

  ctx.restore();
}

/* ============================================================================
 * 2. 2D COLORED CARTOON RENDERER (Procedural Vibrant Backdrops + Colored Characters)
 * ========================================================================== */

function drawImageFittedToFrame(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  w: number,
  h: number,
  groundY: number,
  panProgress = 0.5
) {
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  if (iw <= 0 || ih <= 0) return;

  // Builtin backgrounds are authored with horizon at 72% height; preserve aspect ratio and horizon alignment in 9:16 & 1:1
  if (Math.abs(iw / ih - w / h) < 0.08) {
    ctx.drawImage(img, 0, 0, w, h);
    return;
  }

  const clampedPan = Math.max(0, Math.min(1, panProgress));
  const srcHorizon = Math.round(ih * 0.72);
  if (iw / ih < w / h) {
    const scaleX = w / iw;
    const neededSrcAbove = groundY / scaleX;
    const neededSrcBelow = (h - groundY) / scaleX;
    if (neededSrcAbove <= srcHorizon && neededSrcBelow <= ih - srcHorizon) {
      const srcAboveStart = Math.max(0, Math.round(srcHorizon - neededSrcAbove));
      const srcAboveH = srcHorizon - srcAboveStart;
      const srcBelowH = Math.min(ih - srcHorizon, Math.round(neededSrcBelow));
      ctx.drawImage(img, 0, srcAboveStart, iw, srcAboveH, 0, 0, w, groundY);
      ctx.drawImage(img, 0, srcHorizon, iw, srcBelowH, 0, groundY, w, h - groundY);
      return;
    }
  } else {
    const srcW = Math.min(iw, Math.round(ih * (w / h)));
    const maxSrcX = Math.max(0, iw - srcW);
    const srcX = Math.max(0, Math.min(maxSrcX, Math.round(maxSrcX * clampedPan)));
    ctx.drawImage(img, srcX, 0, srcW, srcHorizon, 0, 0, w, groundY);
    ctx.drawImage(img, srcX, srcHorizon, srcW, ih - srcHorizon, 0, groundY, w, h - groundY);
    return;
  }

  ctx.drawImage(img, 0, 0, iw, srcHorizon, 0, 0, w, groundY);
  ctx.drawImage(img, 0, srcHorizon, iw, ih - srcHorizon, 0, groundY, w, h - groundY);
}

function drawHybridBackgroundImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  w: number,
  h: number,
  groundY: number,
  parallaxOffsetPx = 0
) {
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  if (iw <= 0 || ih <= 0) return;

  const imgRatio = iw / ih;
  const frameRatio = w / h;

  // Wide landscape backgrounds (e.g. feild.png 1408x768, village.png 1376x768) have plenty of offscreen width:
  // pan smoothly across the actual artwork without mirror-flipping or slicing trees horizontally!
  if (imgRatio > frameRatio + 0.08) {
    if (Math.abs(parallaxOffsetPx) < 0.5) {
      drawImageFittedToFrame(ctx, img, w, h, groundY, 0.5);
      return;
    }
    const maxPanWidth = Math.max(w * 0.42, 1);
    const panProgress = Math.max(0.02, Math.min(0.98, 0.5 - parallaxOffsetPx / maxPanWidth));
    drawImageFittedToFrame(ctx, img, w, h, groundY, panProgress);
    return;
  }

  if (Math.abs(parallaxOffsetPx) < 0.5) {
    drawImageFittedToFrame(ctx, img, w, h, groundY, 0.5);
    return;
  }

  // Fallback for narrow/square backgrounds: subtle camera pan with slight overscan (zero sky seam tear)
  const clampedShift = Math.max(-w * 0.05, Math.min(w * 0.05, parallaxOffsetPx * 0.35));
  ctx.save();
  ctx.translate(w / 2 + clampedShift, h / 2);
  ctx.scale(1.1, 1.1);
  ctx.translate(-w / 2, -h / 2);
  drawImageFittedToFrame(ctx, img, w, h, groundY, 0.5);
  ctx.restore();
}

function computeSceneParallaxOffsetPx(
  scene: VideoScene,
  localT: number,
  w: number
): number {
  const dur = Math.max(0.5, scene.durationSec || 3.5);
  const tNorm = Math.max(0, Math.min(1, localT / dur));
  // Smooth ease-in-out curve centered around midpoint so background pans gracefully
  const easedT = tNorm * tNorm * (3 - 2 * tNorm);
  const centeredProgress = easedT - 0.5;

  let maxTravel = 0;
  let totalTravel = 0;
  for (const ch of scene.characters) {
    const kfs = Array.isArray(ch.keyframes) ? ch.keyframes : [];
    if (kfs.length >= 2) {
      const dx = kfs[kfs.length - 1].x - kfs[0].x;
      if (Math.abs(dx) > Math.abs(maxTravel)) {
        maxTravel = dx;
      }
      totalTravel += dx;
    }
  }

  if (typeof scene.parallax === 'number' && Math.abs(scene.parallax) > 0.02) {
    // Only pan when scene actually has motion/parallax intent
    const clampedParallax = Math.max(-1, Math.min(1, scene.parallax));
    return -clampedParallax * centeredProgress * (w * 0.34);
  }

  if (Math.abs(maxTravel) >= 0.28) {
    const dir = Math.sign(totalTravel || maxTravel);
    return -dir * centeredProgress * (w * 0.28);
  }
  return 0;
}

function drawCartoonAtmosphereLayer(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  scene: VideoScene,
  globalT: number,
  groundY: number
) {
  const theme = String(scene.backgroundAssetId || scene.theme || '').toLowerCase();
  const isRain = theme.includes('rain');
  const isNight = theme.includes('night');
  const isIndoor =
    theme.includes('room') ||
    theme.includes('bathroom') ||
    theme.includes('office') ||
    theme.includes('exam');

  ctx.save();

  // Soft depth shadow along horizon line so foreground actors seat naturally into the world
  const horizonGrad = ctx.createLinearGradient(0, groundY - 26, 0, groundY + 34);
  horizonGrad.addColorStop(0, 'rgba(15, 23, 42, 0)');
  horizonGrad.addColorStop(0.55, 'rgba(15, 23, 42, 0.12)');
  horizonGrad.addColorStop(1, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = horizonGrad;
  ctx.fillRect(0, groundY - 26, w, 60);

  if (isRain) {
    // Wind-slanted rain streaks + bouncing ground splashes
    ctx.strokeStyle = 'rgba(186, 230, 253, 0.44)';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    for (let i = 0; i < 42; i++) {
      const rx = ((i * 91 + globalT * 170) % (w + 90)) - 45;
      const ry = ((i * 127 + globalT * 780) % (groundY + 30)) - 20;
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(rx - 9, ry + 26);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(224, 242, 254, 0.48)';
    ctx.lineWidth = 1.6;
    for (let i = 0; i < 10; i++) {
      const phase = (globalT * 2.4 + i * 0.37) % 1;
      const sx = ((i * 137 + 45) % (w - 60)) + 30;
      const sy = groundY + 10 + (i % 3) * 14;
      ctx.globalAlpha = (1 - phase) * 0.55;
      ctx.beginPath();
      ctx.ellipse(sx, sy, 6 + phase * 18, 2 + phase * 5, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  if (isNight) {
    // Twinkling stars + drifting golden fireflies
    for (let i = 0; i < 18; i++) {
      const sx = ((i * 173 + 29) % (w - 40)) + 20;
      const sy = ((i * 79 + 18) % Math.max(80, groundY * 0.42)) + 16;
      const tw = 0.25 + 0.55 * Math.abs(Math.sin(globalT * 2.2 + i));
      ctx.globalAlpha = tw;
      ctx.fillStyle = '#FEF9C3';
      ctx.beginPath();
      ctx.arc(sx, sy, 1.8 + (i % 2), 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < 12; i++) {
      const fx = ((i * 149 + Math.sin(globalT * 0.9 + i) * 35) % (w - 40)) + 20;
      const fy = groundY - 40 - ((i * 61) % 180) + Math.cos(globalT * 1.4 + i * 2) * 18;
      ctx.globalAlpha = 0.3 + 0.45 * Math.abs(Math.sin(globalT * 3 + i));
      ctx.fillStyle = '#FACC15';
      ctx.beginPath();
      ctx.arc(fx, fy, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  if (!isIndoor) {
    // Warm sunlight shafts sweeping gently from top-left
    ctx.globalAlpha = 0.11;
    for (let s = 0; s < 3; s++) {
      const offset = Math.sin(globalT * 0.45 + s) * 14;
      const rayGrad = ctx.createLinearGradient(w * (0.08 + s * 0.22), 0, w * (0.45 + s * 0.2), groundY);
      rayGrad.addColorStop(0, 'rgba(254, 240, 138, 0.85)');
      rayGrad.addColorStop(1, 'rgba(254, 240, 138, 0)');
      ctx.fillStyle = rayGrad;
      ctx.beginPath();
      ctx.moveTo(w * (0.04 + s * 0.22) + offset, 0);
      ctx.lineTo(w * (0.18 + s * 0.22) + offset, 0);
      ctx.lineTo(w * (0.56 + s * 0.2) + offset, groundY);
      ctx.lineTo(w * (0.34 + s * 0.2) + offset, groundY);
      ctx.closePath();
      ctx.fill();
    }

    // Soft drifting sky clouds in upper sky zone
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = '#FFFFFF';
    for (let c = 0; c < 3; c++) {
      const cx = (((c * 280 + globalT * (10 + c * 4)) % (w + 220)) - 110);
      const cy = h * (0.11 + c * 0.055);
      ctx.beginPath();
      ctx.ellipse(cx, cy, 52 + c * 10, 18, 0, 0, Math.PI * 2);
      ctx.ellipse(cx - 26, cy + 5, 32, 13, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + 28, cy + 6, 30, 12, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Floating warm pollen / golden dust motes
    ctx.fillStyle = '#FEF08A';
    for (let i = 0; i < 14; i++) {
      const mx = ((i * 157 + globalT * (14 + (i % 4) * 5)) % (w - 30)) + 15;
      const my = groundY - 28 - ((i * 89) % Math.max(120, Math.round(groundY * 0.6))) + Math.sin(globalT * 1.8 + i) * 14;
      ctx.globalAlpha = 0.16 + 0.24 * Math.abs(Math.sin(globalT * 1.9 + i * 1.3));
      ctx.beginPath();
      ctx.arc(mx, my, 2 + (i % 2), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

function drawColoredCartoonBackground(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  scene: VideoScene,
  globalT: number,
  localT: number,
  groundY: number
) {
  const bgImg =
    getLoadedInlineSvgSync(scene.backgroundInlineSvg) ||
    getLoadedImageSync(findAssetByIdOrTheme(scene.backgroundAssetId)?.url) ||
    getLoadedImageSync(findAssetByIdOrTheme(scene.theme)?.url);

  if (bgImg) {
    const parallaxPx = computeSceneParallaxOffsetPx(scene, localT, w);
    drawHybridBackgroundImage(ctx, bgImg, w, h, groundY, parallaxPx);
    drawCartoonAtmosphereLayer(ctx, w, h, scene, globalT, groundY);
    return;
  }

  const theme = scene.theme;
  const grad = ctx.createLinearGradient(0, 0, 0, groundY);
  let groundColor = '#1E293B';

  if (theme === 'rain_storm') {
    grad.addColorStop(0, '#0F172A');
    grad.addColorStop(1, '#334155');
  } else if (theme === 'desert_sun') {
    grad.addColorStop(0, '#EA580C');
    grad.addColorStop(1, '#FDE047');
    groundColor = '#D97706';
  } else if (theme === 'office_drama' || theme === 'exam_hall' || theme === 'room_door' || theme === 'bathroom_rush') {
    grad.addColorStop(0, '#E2E8F0');
    grad.addColorStop(1, '#CBD5E1');
    groundColor = '#64748B';
  } else if (theme === 'tea_stall' || theme === 'tea_stall_day') {
    grad.addColorStop(0, '#38BDF8');
    grad.addColorStop(1, '#FDE68A');
    groundColor = '#475569';
  } else if (theme === 'street_night' || theme === 'bedroom_night') {
    grad.addColorStop(0, '#0F172A');
    grad.addColorStop(1, '#1E293B');
  } else {
    // Daylight default fallback (never black void!)
    grad.addColorStop(0, '#38BDF8');
    grad.addColorStop(1, '#E0F2FE');
    groundColor = '#22C55E';
  }

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, groundY);

  ctx.fillStyle = groundColor;
  ctx.fillRect(0, groundY, w, h - groundY);

  if (theme === 'desert_sun') {
    ctx.save();
    ctx.fillStyle = '#FEF08A';
    ctx.beginPath();
    ctx.arc(w * 0.78, h * 0.22, 54, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  } else if (theme === 'tea_stall' || theme === 'tea_stall_day') {
    ctx.save();
    ctx.fillStyle = '#78350F';
    ctx.fillRect(w * 0.08, groundY - 90, w * 0.84, 90);
    ctx.fillStyle = '#92400E';
    ctx.fillRect(w * 0.05, groundY - 106, w * 0.9, 20);
    ctx.restore();
  }

  drawCartoonAtmosphereLayer(ctx, w, h, scene, globalT, groundY);
}

function getCharacterAppearance(id: CharacterId) {
  const key = String(id || '').toLowerCase();
  if (key === 'cow' || key.startsWith('cow_')) {
    return { skin: '#FEF3C7', shirt: '#78350F', pants: '#451A03' };
  }
  if (key === 'goat' || key.startsWith('goat_')) {
    return { skin: '#F1F5F9', shirt: '#475569', pants: '#334155' };
  }
  return { skin: '#FDBA74', shirt: '#2563EB', pants: '#1E293B' };
}

function drawColoredCartoonCharacter(
  ctx: CanvasRenderingContext2D,
  char: VideoCharacterState,
  baseX: number,
  groundY: number,
  facing: 1 | -1,
  lip: LipSyncSample,
  showLipSyncGuide = false
) {
  const look = getCharacterAppearance(char.id);
  ctx.save();
  ctx.translate(baseX, groundY);
  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Legs
  ctx.fillStyle = look.pants;
  ctx.fillRect(-20, -90, 16, 82);
  ctx.strokeRect(-20, -90, 16, 82);
  ctx.fillRect(4, -90, 16, 82);
  ctx.strokeRect(4, -90, 16, 82);

  // Shirt torso
  ctx.fillStyle = look.shirt;
  drawRoundedRect(ctx, -28, -172, 56, 86, 14);
  ctx.fill();
  ctx.stroke();

  // Head
  ctx.fillStyle = look.skin;
  ctx.beginPath();
  ctx.arc(0, -214, 38, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Eyes
  const ex = facing * 6;
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(-12 + ex, -220, 9, 0, Math.PI * 2);
  ctx.arc(12 + ex, -220, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#0F172A';
  ctx.beginPath();
  ctx.arc(-10 + ex, -220, 3.5, 0, Math.PI * 2);
  ctx.arc(14 + ex, -220, 3.5, 0, Math.PI * 2);
  ctx.fill();

  // Audio-reactive viseme mouth
  const mouthSettings = getLipSyncMouthSettings(char);
  const mouthX = ex + mouthSettings.offsetX * 76;
  const mouthY = -196 + mouthSettings.offsetY * 76;
  const mouthW = 13 * mouthSettings.scale;
  const mouthH = 16 * mouthSettings.scale;
  drawAnimatedMouth(
    ctx,
    mouthX,
    mouthY,
    lip,
    char.expression,
    mouthW,
    mouthH
  );
  if (showLipSyncGuide) drawLipSyncMouthGuide(ctx, mouthX, mouthY, mouthW, mouthH);

  ctx.restore();
}

/* ============================================================================
 * 3. UNIFIED VIDEO FRAME RENDERER
 * ========================================================================== */

export function renderVideoFrame(
  ctx: CanvasRenderingContext2D,
  script: VideoScript,
  branding: BrandingConfig,
  elapsedSec: number,
  isLiveAnimating = false,
  isExport = false,
  showLipSyncGuide = false
) {
  const { width: w, height: h } = getVideoDimensions(script.aspectRatio);
  const { scene, sceneIndex, localT } = getSceneAtTime(script, elapsedSec);
  const renderStyle = script.renderStyle || 'stick_meme';
  const isStick = renderStyle === 'stick_meme';
  const groundY = Math.round(
    h * (scene.characters.length === 3 && h > w ? 0.76 : 0.72)
  );
  const tNorm = Math.max(0, Math.min(1, localT / Math.max(0.5, scene.durationSec)));

  // Always paint clean canvas base so camera transforms can never leave edge smear from previous frames
  ctx.fillStyle = isStick ? '#FFFFFF' : '#0F172A';
  ctx.fillRect(0, 0, w, h);

  // Active speaker tracking (used for camera framing + audio subtitles)
  const activeSpeaker = getActiveSpeakerInScene(
    script,
    sceneIndex,
    localT,
    scene,
    elapsedSec
  );
  const activeSpeakerCharacter = activeSpeaker
    ? scene.characters[activeSpeaker.charIndex]
    : undefined;
  const activeSpeakerPose = activeSpeakerCharacter
    ? interpolateCharacterKeyframes(
        activeSpeakerCharacter,
        tNorm,
        activeSpeakerCharacter.side === 'left'
          ? 0.25
          : activeSpeakerCharacter.side === 'right'
            ? 0.75
            : 0.5,
        activeSpeakerCharacter.side === 'right' ? -1 : 1
      )
    : null;
  const sceneStart = script.scenes
    .slice(0, sceneIndex)
    .reduce((sum, item) => sum + Math.max(1.5, item.durationSec), 0);
  const activeSpeakerMovement = activeSpeakerCharacter
    ? findActiveTimelineEvent(
        script.timelineEvents?.filter(
          (event) => event.character === activeSpeakerCharacter.id && !event.audioUrl
        ),
        sceneStart + localT,
        sceneIndex
      )
    : null;
  const activeSpeakerX = activeSpeakerMovement
    ? getTimelineXAtTime(activeSpeakerMovement, sceneStart + localT)
    : activeSpeakerPose?.x;
  const clampedSpeakerFocusX =
    activeSpeakerX !== undefined
      ? Math.max(w * 0.4, Math.min(w * 0.6, activeSpeakerX * w))
    : w * 0.5;

  // Camera zoom / shake transforms with smooth eased push-in + subtle Ken Burns drift
  const camEase = easeInOutCubic(Math.min(1, localT / 0.55));
  const kenBurnsDrift = 0.03 * easeInOutCubic(tNorm);
  let targetCamScale = 1 + kenBurnsDrift;
  let targetFocusX = w / 2;
  let targetFocusY = h / 2;
  let shakeX = 0;
  let shakeY = 0;

  const hasDualStage = scene.characters.length >= 2;
  if (scene.camera === 'zoom_left') {
    targetCamScale = (hasDualStage ? 1.11 : 1.18) + kenBurnsDrift * 0.8;
    targetFocusX = activeSpeakerX !== undefined ? clampedSpeakerFocusX : hasDualStage ? w * 0.46 : w * 0.42;
    targetFocusY = h * 0.54;
  } else if (scene.camera === 'zoom_right') {
    targetCamScale = (hasDualStage ? 1.11 : 1.18) + kenBurnsDrift * 0.8;
    targetFocusX = activeSpeakerX !== undefined ? clampedSpeakerFocusX : hasDualStage ? w * 0.54 : w * 0.58;
    targetFocusY = h * 0.54;
  } else if (scene.camera === 'zoom_center') {
    targetCamScale = 1.12 + kenBurnsDrift * 0.8;
    targetFocusX = activeSpeakerX !== undefined ? clampedSpeakerFocusX : w * 0.5;
    targetFocusY = h * 0.54;
  } else if (scene.camera === 'shake') {
    shakeX = Math.sin(elapsedSec * 42) * 8;
    shakeY = Math.cos(elapsedSec * 36) * 6;
  }
  if (
    activeSpeakerX !== undefined &&
    scene.camera !== 'zoom_left' &&
    scene.camera !== 'zoom_right' &&
    scene.camera !== 'zoom_center' &&
    scene.camera !== 'shake'
  ) {
    targetCamScale = 1.045 + kenBurnsDrift * 0.7;
    targetFocusX = activeSpeakerX * w;
    targetFocusY = h * 0.54;
  }

  let camScale = 1 + (targetCamScale - 1) * camEase;
  const rawFocusX = w / 2 + (targetFocusX - w / 2) * camEase;
  const rawFocusY = h / 2 + (targetFocusY - h / 2) * camEase;

  const hasEffectShake = Array.isArray(scene.effects)
    ? scene.effects.some((fx) => {
        if (fx.type !== 'screen_shake') return false;
        const dur = fx.duration ?? 0.25;
        return tNorm >= fx.t && tNorm <= fx.t + dur;
      })
    : false;
  if (hasEffectShake) {
    shakeX += Math.sin(elapsedSec * 58) * 14;
    shakeY += Math.cos(elapsedSec * 49) * 11;
  }

  if (Math.abs(shakeX) > 0.1 || Math.abs(shakeY) > 0.1) {
    camScale = Math.max(camScale, 1.06);
  }

  // Clamp focus center so background [0, w] x [0, h] strictly fills 100% of canvas after zoom + shake
  const safePadX = (Math.abs(shakeX) + 2) / camScale;
  const minFocusX = Math.min(w / 2, w / (2 * camScale) + safePadX);
  const maxFocusX = Math.max(w / 2, w - w / (2 * camScale) - safePadX);
  const camFocusX = Math.max(minFocusX, Math.min(maxFocusX, rawFocusX));

  const safePadY = (Math.abs(shakeY) + 2) / camScale;
  const minFocusY = Math.min(h / 2, h / (2 * camScale) + safePadY);
  const maxFocusY = Math.max(h / 2, h - h / (2 * camScale) - safePadY);
  const camFocusY = Math.max(minFocusY, Math.min(maxFocusY, rawFocusY));

  ctx.save();
  ctx.translate(w / 2 + shakeX, h / 2 + shakeY);
  ctx.scale(camScale, camScale);
  ctx.translate(-camFocusX, -camFocusY);

  if (isStick) {
    drawStickRoomBackdrop(
      ctx,
      w,
      h,
      scene.theme,
      Boolean(scene.splitScreen),
      groundY
    );
  } else {
    drawColoredCartoonBackground(ctx, w, h, scene, elapsedSec, localT, groundY);
  }

  // Active subtitle derived from tracked activeSpeaker above
  const activeSubtitleText = activeSpeaker?.speech
    ? activeSpeakerCharacter
      ? `${activeSpeakerCharacter.name}: ${activeSpeaker.speech}`
      : activeSpeaker.speech
    : '';
  const portraitScale = getPortraitCharacterScale(
    w,
    h,
    scene.characters.length,
    Boolean(scene.splitScreen)
  );
  const characterBaseScale = (scene.splitScreen ? 0.9 : 1.05) * portraitScale;

  // Render background props (doors, toilet, splat) behind characters in stick mode
  if (isStick) {
    const isAnyKnocking = scene.characters.some((c) => c.action === 'knock_door');
    scene.characters.forEach((char) => {
      if (char.prop === 'none') return;
      let px = w / 2;
      if (scene.splitScreen) {
        px = char.side === 'left' ? w * 0.25 : w * 0.75;
      } else if (char.side === 'left') {
        px = char.prop === 'door_closed' ? w * 0.44 : w * 0.28;
      } else if (char.side === 'right') {
        px = char.prop === 'door_open' ? w * 0.64 : w * 0.72;
      } else if (char.prop === 'door_closed') {
        px = w * 0.6;
      }
      drawStickProp(ctx, char.prop, px, groundY, elapsedSec, isAnyKnocking);
    });
  }

  // Render characters (Hybrid Sprite Actors for animals/vehicles + Modular Part-Based Rig for talking humans)
  const resolvedCharacterPositions: Array<{ xNorm: number; yPx: number }> = [];

  scene.characters.forEach((char, idx) => {
    let defaultXNorm = 0.5;
    let defaultFacing: 1 | -1 = 1;
    if (scene.splitScreen) {
      defaultXNorm = char.side === 'left' ? 0.25 : 0.75;
      defaultFacing = char.side === 'left' ? 1 : -1;
    } else if (scene.characters.length === 2) {
      defaultXNorm = char.side === 'left' ? 0.28 : 0.72;
      defaultFacing = char.side === 'left' ? 1 : -1;
    } else if (scene.characters.length === 3) {
      if (char.id === 'farhan') {
        defaultXNorm = 0.22;
        defaultFacing = 1;
      } else if (char.id === 'cow') {
        defaultXNorm = 0.50;
        defaultFacing = -1;
      } else if (char.id === 'goat') {
        defaultXNorm = 0.78;
        defaultFacing = -1;
      } else {
        defaultXNorm = char.side === 'left' ? 0.22 : char.side === 'right' ? 0.78 : 0.50;
        defaultFacing = char.side === 'left' ? 1 : -1;
      }
    } else if (char.prop === 'door_closed') {
      defaultXNorm = 0.34;
      defaultFacing = 1;
    } else if (char.side === 'right') {
      defaultFacing = -1;
    }

    const sceneStart = script.scenes
      .slice(0, sceneIndex)
      .reduce((sum, item) => sum + Math.max(1.5, item.durationSec), 0);
    const timelineTime = sceneStart + localT;
    const characterEvents = script.timelineEvents?.filter(
      (event) => event.character === char.id
    ) || [];
    const activeActionEvent = findActiveTimelineEvent(
      characterEvents.filter((event) => !event.audioUrl),
      timelineTime,
      sceneIndex
    );
    const actionEvent = activeActionEvent;
    const actionMoves = Boolean(
      actionEvent && Math.abs(actionEvent.endX - actionEvent.startX) > 0.005
    );
    const plannedAction = normalizeDirectorAction(actionEvent?.action);
    const speechAnimationEvent = characterEvents.find(
      (event) =>
        Boolean(event.audioUrl) &&
        event.dialogueText.trim().length > 0 &&
        timelineTime >= event.startTime &&
        timelineTime < event.endTime + VOICE_BEAT_BUFFER_SEC
    );
    const actionDuringSpeech =
      speechAnimationEvent && !actionMoves
        ? 'talking'
        : actionMoves
          ? plannedAction === 'run'
            ? 'run'
            : plannedAction === 'step_back'
              ? 'step_back'
              : 'walk'
          : actionEvent?.action || char.action;
    const renderChar = { ...char, action: actionDuringSpeech };
    const isActiveSpeaker = activeSpeaker?.charIndex === idx;
    const lip = sampleCharacterLipSync(script, sceneIndex, idx, localT, isActiveSpeaker);
    const isSpeaking = isActiveSpeaker || Boolean(lip.speechActive);
    let rigPose =
      renderChar.action !== 'dramatic_closeup'
        ? interpolateCharacterKeyframes(renderChar, tNorm, defaultXNorm, defaultFacing)
        : null;

    const hasIntentionalOffscreenMotion =
      (Array.isArray(char.keyframes) &&
        char.keyframes.length >= 2 &&
        (char.keyframes[0].x < 0.05 ||
          char.keyframes[0].x > 0.95 ||
          char.keyframes[char.keyframes.length - 1].x < 0.05 ||
          char.keyframes[char.keyframes.length - 1].x > 0.95)) ||
      Boolean(
        actionEvent &&
          (actionEvent.startX < 0.05 ||
            actionEvent.startX > 0.95 ||
            actionEvent.endX < 0.05 ||
            actionEvent.endX > 0.95)
      );
    if (rigPose && actionEvent) {
      rigPose = {
        ...rigPose,
          x: getTimelineXAtTime(actionEvent, timelineTime),
        facing: actionEvent.facing
          ? actionEvent.facing === 'left'
            ? -1
            : 1
          : actionEvent.endX < actionEvent.startX
            ? -1
            : actionEvent.endX > actionEvent.startX
              ? 1
              : rigPose.facing,
        isMoving: actionMoves,
      };
    }

    if (
      rigPose &&
      scene.characters.length === 3 &&
      !actionEvent &&
      !(/\b(walk|run)\b/.test(String(renderChar.action || '').toLowerCase()))
    ) {
      rigPose = { ...rigPose, x: defaultXNorm };
    }

    // Keep static speaking character visible on stage unless entering/exiting/rolling offscreen
    if (
      rigPose &&
      isSpeaking &&
      !hasIntentionalOffscreenMotion &&
      rigPose.curlBall < 0.5 &&
      (rigPose.x < 0.1 || rigPose.x > 0.9)
    ) {
      rigPose = { ...rigPose, x: Math.max(0.14, Math.min(0.86, rigPose.x)) };
    }

    const effectiveXNorm = rigPose ? rigPose.x : defaultXNorm;
    const transitionAlpha = hasIntentionalOffscreenMotion
      ? Math.min(
          1,
          Math.max(0, Math.min(1, (effectiveXNorm + 0.12) / 0.12)),
          Math.max(0, Math.min(1, (1.12 - effectiveXNorm) / 0.12))
        )
      : 1;
    const effectiveYPx = rigPose ? groundY - Math.max(0, rigPose.y) * (h * 0.42) : groundY;
    resolvedCharacterPositions.push({ xNorm: effectiveXNorm, yPx: effectiveYPx });

    const animationAction = actionMoves
      ? plannedAction === 'run' || plannedAction === 'attack'
        ? 'run'
        : plannedAction === 'step_back'
          ? 'step_back'
          : 'walk'
      : renderChar.action;
    const actorVideoAsset = getActorVideoAsset(renderChar.id, animationAction);
    const loadedActorVideo =
      actorVideoAsset && getLoadedVideoSync(actorVideoAsset.url) ? actorVideoAsset : undefined;
    const fallbackSpriteId = getActorSpriteFallbackId(renderChar.id, animationAction);
    const fallbackSprite = fallbackSpriteId
      ? findAssetByIdOrTheme(fallbackSpriteId)
      : undefined;
    const spriteAsset =
      loadedActorVideo ||
      (fallbackSprite?.url && getLoadedImageSync(fallbackSprite.url)
        ? fallbackSprite
        : undefined) ||
      resolveSpriteAssetForCharacter(renderChar, scene.captionTop);
    const spriteImg = getLoadedImageSync(spriteAsset?.url);
    const inlineSpriteImg = getLoadedInlineSvgSync(renderChar.inlineSvg);
    const isSpriteActor =
      Boolean(
        spriteAsset &&
          (isVideoAssetFormat(spriteAsset.format)
            ? getLoadedVideoSync(spriteAsset.url)
            : spriteImg)
      ) || Boolean(inlineSpriteImg);
    ctx.save();
    ctx.globalAlpha *= transitionAlpha;

    if (isSpriteActor) {
      const effectivePose = rigPose ?? {
        x: defaultXNorm,
        y: 0,
        facing: actionEvent?.facing
          ? actionEvent.facing === 'left'
            ? -1
            : 1
          : defaultFacing,
        rotationDeg: 0,
        curlBall: 0,
        torsoLeanDeg: 0,
        headTiltDeg: 0,
        leftArm: { shoulder: 0, elbow: 0 },
        rightArm: { shoulder: 0, elbow: 0 },
        leftLeg: { hip: 0, knee: 0 },
        rightLeg: { hip: 0, knee: 0 },
        vibrate: 0,
        scale: 1,
        heldProp: 'none' as const,
        expression: renderChar.expression,
        isMoving: false,
      };
      if (spriteAsset && isVideoAssetFormat(spriteAsset.format)) {
        drawVideoActor(
          ctx,
          renderChar,
          spriteAsset,
          effectivePose,
          w,
          groundY,
          h,
          elapsedSec,
          isLiveAnimating,
          characterBaseScale,
          lip,
          isSpeaking,
          showLipSyncGuide,
          actionEvent && plannedAction === 'stand_up'
            ? Math.max(0, timelineTime - actionEvent.startTime)
            : undefined
        );
        ctx.restore();
        return;
      }
      drawSpriteSheetActor(
        ctx,
        renderChar,
        spriteAsset,
        spriteImg,
        effectivePose,
        w,
        groundY,
        h,
        elapsedSec,
        tNorm,
        characterBaseScale,
        lip,
        isSpeaking,
        showLipSyncGuide
      );
      ctx.restore();
      return;
    }

    if (rigPose) {
      drawArticulatedRigCharacter(
        ctx,
        renderChar,
        rigPose,
        w,
        groundY,
        h,
        elapsedSec,
        lip,
        isStick,
        characterBaseScale,
        showLipSyncGuide
      );
      ctx.restore();
      return;
    }

    if (isStick) {
      drawStickMemeCharacter(
        ctx,
        renderChar,
        defaultXNorm * w,
        groundY,
        defaultFacing,
        elapsedSec,
        localT,
        scene.durationSec,
        lip,
        characterBaseScale,
        showLipSyncGuide
      );
    } else {
      drawColoredCartoonCharacter(
        ctx,
        renderChar,
        defaultXNorm * w,
        groundY,
        defaultFacing,
        lip,
        showLipSyncGuide
      );
    }
    ctx.restore();
  });

  const cleanSceneEffects = scene.effects?.filter(
    (effect) => !['speed_lines', 'dust_puff', 'sweat_burst'].includes(effect.type)
  );
  drawSceneVisualEffects(ctx, cleanSceneEffects, w, h, tNorm, isStick, resolvedCharacterPositions);

  ctx.restore();

  // Subtle cinematic edge vignette & 0.20s soft cut dissolve on scene transitions
  if (!isStick) {
    const vig = ctx.createRadialGradient(w / 2, h * 0.48, w * 0.35, w / 2, h * 0.5, Math.max(w, h) * 0.72);
    vig.addColorStop(0, 'rgba(15, 23, 42, 0)');
    vig.addColorStop(1, 'rgba(15, 23, 42, 0.22)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);
  }
  if (sceneIndex > 0 && localT < 0.2) {
    const fadeAlpha = (1 - localT / 0.2) * (isStick ? 0.16 : 0.28);
    ctx.fillStyle = isStick ? `rgba(255, 255, 255, ${fadeAlpha})` : `rgba(15, 23, 42, ${fadeAlpha})`;
    ctx.fillRect(0, 0, w, h);
  }

  // Top Viral Hook Banner (Stick-Meme style: crisp white rounded box with black outline)
  const hookText = (script.hookBanner || script.title || '').trim();
  if (!isExport && hookText) {
    ctx.save();
    ctx.font = '700 28px "Hind Siliguri", "Plus Jakarta Sans", sans-serif';
    const boxW = Math.min(w - 56, Math.max(320, ctx.measureText(hookText).width + 64));
    const boxH = 64;
    const boxX = (w - boxW) / 2;
    const boxY = 34;

    if (isStick) {
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 3;
      drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 14);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#111827';
    } else {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
      drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 14);
      ctx.fill();
      ctx.fillStyle = '#FACC15';
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(hookText, w / 2, boxY + boxH / 2 + 1);
    ctx.restore();
  }

  // Scene top label below hook (auto-wrapped inside crisp pill so long lines never clip horizontally)
  if (
    !isExport &&
    scene.captionTop &&
    shouldRenderSceneCaption(scene.captionTop, activeSubtitleText)
  ) {
    const targetIndex = scene.captionTargetCharacterId
      ? scene.characters.findIndex((character) => character.id === scene.captionTargetCharacterId)
      : -1;
    const targetPosition =
      targetIndex >= 0 ? resolvedCharacterPositions[targetIndex] : undefined;

    ctx.save();
    ctx.font = '700 20px "Hind Siliguri", "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const capWidthLimit = targetPosition ? Math.min(w - 64, 280) : w - 96;
    const capLines = wrapTextLines(ctx, scene.captionTop, capWidthLimit).slice(0, 2);
    const maxCapLineW = capLines.reduce((mx, ln) => Math.max(mx, ctx.measureText(ln).width), 0);
    const lineH = 26;
    const capH = capLines.length * lineH + 14;

    if (targetPosition) {
      const capW = Math.min(w - 32, Math.max(120, maxCapLineW + 32));
      const centerX = Math.max(
        capW / 2 + 16,
        Math.min(w - capW / 2 - 16, targetPosition.xNorm * w)
      );
      const boxX = centerX - capW / 2;
      const boxY = Math.max(132, targetPosition.yPx - h * 0.44 - capH - 18);
      const tailX = Math.max(
        boxX + 18,
        Math.min(boxX + capW - 18, targetPosition.xNorm * w)
      );
      ctx.beginPath();
      ctx.moveTo(tailX - 9, boxY + capH - 1);
      ctx.lineTo(tailX, boxY + capH + 13);
      ctx.lineTo(tailX + 9, boxY + capH - 1);
      ctx.closePath();
      ctx.fillStyle = isStick ? '#FFFFFF' : 'rgba(15, 23, 42, 0.9)';
      ctx.fill();
      ctx.strokeStyle = isStick ? '#111827' : 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = 2;
      ctx.stroke();
      drawRoundedRect(ctx, boxX, boxY, capW, capH, 14);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = isStick ? '#111827' : '#FFFFFF';
      capLines.forEach((line, index) => {
        ctx.fillText(line, centerX, boxY + 7 + lineH * (index + 0.5));
      });
    } else if (!isStick) {
      const capW = Math.min(w - 48, Math.max(220, maxCapLineW + 44));
      const topY = 106;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
      drawRoundedRect(ctx, (w - capW) / 2, topY, capW, capH, capLines.length > 1 ? 16 : 999);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      capLines.forEach((line, index) => {
        ctx.fillText(line, w / 2, topY + 7 + lineH * (index + 0.5));
      });
    } else {
      const topY = 106;
      ctx.fillStyle = 'rgba(17, 24, 39, 0.72)';
      capLines.forEach((line, index) => {
        ctx.fillText(line, w / 2, topY + 7 + lineH * (index + 0.5));
      });
    }
    ctx.restore();
  }

  // Watermark / Brand stamp (clean subtle right corner stamp away from characters' feet)
  const rawBrandText = (branding.logoText || 'RAFU FOLK').trim();
  const brandText = rawBrandText === '@@RAFU FOLK@@' ? 'RAFU FOLK' : rawBrandText;
  if (brandText) {
    ctx.save();
    ctx.globalAlpha = Math.max(0.18, Math.min(0.65, (branding.logoOpacity ?? 0.45) * 0.8));
    ctx.font = '700 17px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillStyle = isStick ? '#64748B' : '#FFFFFF';
    if (!isStick) {
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
      ctx.lineWidth = 3;
      ctx.strokeText(brandText, w - 26, groundY + 34);
    }
    ctx.fillText(brandText, w - 26, groundY + 34);
    ctx.restore();
  }

  // Bottom Subtitles with Kinetic Active-Word Highlighting
  if (activeSpeaker && activeSpeaker.speech) {
    ctx.save();
    const subStyle = script.subtitleStyle || (isStick ? 'meme_clean' : 'reels_bold');
    const lineText = activeSubtitleText;

    ctx.font =
      subStyle === 'meme_clean'
        ? '600 25px "Hind Siliguri", "Plus Jakarta Sans", sans-serif'
        : '700 27px "Hind Siliguri", "Plus Jakarta Sans", sans-serif';

    // Estimate active word index synced to voice clip timeline
    const activeClip = Array.isArray(script.voiceClips)
      ? findActiveVoiceClip(script.voiceClips, sceneIndex, localT)
      : null;
    const matchingClip =
      activeClip?.charIndex === activeSpeaker.charIndex ? activeClip : null;
    const activeCharacter = scene.characters[activeSpeaker.charIndex];
    const customAudioSrc =
      activeCharacter?.customAudioDataUrl ||
      resolveAssetUrlWithBackup(
        activeCharacter?.customAudioUrl,
        activeCharacter?.customAudioAssetId
      );
    const clipStart = matchingClip
      ? getVoiceClipStartSec(matchingClip)
      : getCustomAudioOffsetSec(scene.durationSec, activeSpeaker.charIndex);
    const clipDur = matchingClip
      ? getVoiceClipDurationSec(matchingClip)
      : customAudioSrc
        ? getAnalyzedLipSyncDuration(
            customAudioSrc,
            sceneIndex,
            activeSpeaker.charIndex,
            activeCharacter?.speech || ''
          ) ?? Math.max(0.01, scene.durationSec - clipStart)
        : Math.max(0.01, scene.durationSec - clipStart);
    const speechProgress = Math.max(0, Math.min(0.999, (localT - clipStart) / clipDur));
    const speakerPrefix = activeSpeakerCharacter ? `${activeSpeakerCharacter.name}:` : '';
    const speechWords = activeSpeaker.speech.trim().split(/\s+/).filter(Boolean);
    const activeWordIdx =
      speechWords.length > 0 && localT >= clipStart
        ? Math.min(speechWords.length - 1, Math.floor(speechProgress * speechWords.length))
        : -1;

    const lines = wrapTextLines(ctx, lineText, w - 84).slice(0, 3);
    const lineHeight = 36;
    const totalTextH = lines.length * lineHeight;
    const startY = h - 96 - totalTextH / 2;

    if (subStyle === 'reels_bold') {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 1.5;
      drawRoundedRect(ctx, 32, startY - 22, w - 64, totalTextH + 34, 16);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.strokeStyle = isStick ? '#FFFFFF' : '#0F172A';
      ctx.lineWidth = 5;
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const spaceW = ctx.measureText(' ').width;
    let runningSpeechWord = 0;

    lines.forEach((ln, idx) => {
      const ly = startY + idx * lineHeight;
      const lineWords = ln.split(/\s+/).filter(Boolean);
      const totalLineW = ctx.measureText(ln).width;
      let cursorX = w / 2 - totalLineW / 2;

      lineWords.forEach((word, wIdx) => {
        const isPrefixToken = idx === 0 && wIdx === 0 && speakerPrefix && word === speakerPrefix;
        let isCurrentWord = false;
        if (!isPrefixToken) {
          isCurrentWord = runningSpeechWord === activeWordIdx;
          runningSpeechWord++;
        }

        if (subStyle === 'reels_bold') {
          ctx.fillStyle = isPrefixToken
            ? '#38BDF8'
            : isCurrentWord
              ? '#FACC15'
              : '#F8FAFC';
        } else {
          ctx.fillStyle = isStick
            ? isCurrentWord
              ? '#B91C1C'
              : '#111827'
            : isCurrentWord
              ? '#FACC15'
              : '#FFFFFF';
          if (!isStick) {
            ctx.strokeText(word, cursorX, ly);
          }
        }
        ctx.fillText(word, cursorX, ly);
        cursorX += ctx.measureText(word).width + spaceW;
      });
    });
    ctx.restore();
  }

  const outroFadeAlpha = getOutroFadeAlpha(
    localT,
    scene.durationSec,
    sceneIndex,
    script.scenes.length
  );
  if (outroFadeAlpha > 0) {
    ctx.save();
    ctx.globalAlpha = outroFadeAlpha;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }
}

/* ============================================================================
 * 4. HIGH-QUALITY VIDEO RECORDER + SERVER MP4 TRANSCODER
 * ========================================================================== */

export async function recordVideoFromScript(
  script: VideoScript,
  branding: BrandingConfig,
  onProgress?: (pct: number, stageLabel?: string) => void
): Promise<RenderedVideoResult> {
  const { width, height } = getVideoDimensions(script.aspectRatio);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable.');
  }

  await Promise.all([
    prepareLipSyncForScript(script),
    preloadScriptAssets(script),
  ]);

  const totalSec = script.scenes.reduce(
    (sum, s) => sum + Math.max(1.5, s.durationSec),
    0
  );

  let canvasStream: MediaStream;
  let videoTrack: (MediaStreamTrack & { requestFrame?: () => void }) | undefined;
  try {
    const manualStream = canvas.captureStream(0);
    const manualTrack = manualStream.getVideoTracks()[0] as
      | (MediaStreamTrack & { requestFrame?: () => void })
      | undefined;
    if (manualTrack?.requestFrame) {
      canvasStream = manualStream;
      videoTrack = manualTrack;
    } else {
      manualStream.getTracks().forEach((track) => track.stop());
      canvasStream = canvas.captureStream(30);
      videoTrack = canvasStream.getVideoTracks()[0] as
        | (MediaStreamTrack & { requestFrame?: () => void })
        | undefined;
    }
  } catch {
    canvasStream = canvas.captureStream(30);
    videoTrack = canvasStream.getVideoTracks()[0] as
      | (MediaStreamTrack & { requestFrame?: () => void })
      | undefined;
  }
  const exportFps = 30;
  const frameDurationMs = 1000 / exportFps;
  const frameCount = Math.max(1, Math.ceil(totalSec * exportFps));

  // Render initial frame before starting capture so frame 0 is never blank
  renderVideoFrame(ctx, script, branding, 0, true);
  videoTrack?.requestFrame?.();

  let audioSession: Awaited<ReturnType<typeof startVideoAudioSession>>;
  try {
    audioSession = await startVideoAudioSession(script, 0, true);
  } catch (error) {
    canvasStream.getTracks().forEach((track) => track.stop());
    throw error;
  }

  let combinedStream: MediaStream;
  try {
    combinedStream = new MediaStream([
      ...canvasStream.getVideoTracks(),
      ...audioSession.stream.getAudioTracks(),
    ]);
  } catch (error) {
    audioSession.stop();
    canvasStream.getTracks().forEach((track) => track.stop());
    throw error;
  }

  const preferredMimes = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4',
  ];
  const supportedMime =
    typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
      ? preferredMimes.find((m) => MediaRecorder.isTypeSupported(m))
      : undefined;

  const recorderOpts: MediaRecorderOptions = {
    videoBitsPerSecond: 3_200_000,
    audioBitsPerSecond: 128_000,
    ...(supportedMime ? { mimeType: supportedMime } : {}),
  };
  let recorder: MediaRecorder;
  try {
    try {
      recorder = new MediaRecorder(combinedStream, recorderOpts);
    } catch {
      recorder = new MediaRecorder(combinedStream);
    }
  } catch (error) {
    audioSession.stop();
    canvasStream.getTracks().forEach((track) => track.stop());
    throw error;
  }
  const actualMime = recorder.mimeType || supportedMime || 'video/webm';

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      chunks.push(ev.data);
    }
  };

  const stoppedPromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: actualMime }));
    };
    recorder.onerror = () => {
      reject(new Error('ভিডিও রেকর্ডিং সম্পন্ন করা যায়নি।'));
    };
  });

  recorder.start(250);
  let finished = false;
  let timeoutId = 0;
  let lastDrawMs = -Infinity;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      if (timeoutId) window.clearTimeout(timeoutId);
    };
    const pumpFrame = () => {
      if (finished) return;
      try {
        const now = performance.now();
        const elapsedSec = audioSession.getCurrentTime();
        if (elapsedSec >= totalSec) {
          finished = true;
          cleanup();
          renderVideoFrame(ctx, script, branding, totalSec - 0.01, true, true);
          videoTrack?.requestFrame?.();
          onProgress?.(82, 'MP4 ফরম্যাটে প্রসেস হচ্ছে...');
          resolve();
          return;
        }
        if (now - lastDrawMs < frameDurationMs) {
          timeoutId = window.setTimeout(pumpFrame, frameDurationMs);
          return;
        }
        lastDrawMs = now;
        renderVideoFrame(ctx, script, branding, elapsedSec, true, true);
        videoTrack?.requestFrame?.();
        const pct = Math.min(80, Math.round((elapsedSec / totalSec) * 80));
        onProgress?.(pct, 'ভিডিও ফ্রেম রেকর্ড হচ্ছে...');
        timeoutId = window.setTimeout(pumpFrame, frameDurationMs);
      } catch (error) {
        cleanup();
        reject(error);
      }
    };
    timeoutId = window.setTimeout(pumpFrame, frameDurationMs);
  });

  if (recorder.state !== 'inactive') recorder.stop();
  const rawBlob = await stoppedPromise;
  audioSession.stop();
  canvasStream.getTracks().forEach((track) => track.stop());

  if (!rawBlob || rawBlob.size < 256) {
    throw new Error('রেকর্ড করা ভিডিও খালি এসেছে। অনুগ্রহ করে আবার চেষ্টা করুন।');
  }

  const isAlreadyMp4 = actualMime.toLowerCase().includes('mp4');
  if (isAlreadyMp4) {
    onProgress?.(100, 'MP4 তৈরি ও সেইভ সম্পন্ন!');
    return {
      blob: rawBlob,
      mimeType: 'video/mp4',
      extension: 'mp4',
      durationSec: totalSec,
    };
  }

  // Transcode to universal H.264 + AAC MP4 via FFmpeg on server
  try {
    const form = new FormData();
    form.append('video', rawBlob, 'recording.webm');
    const res = await fetch('/api/video/transcode-mp4', {
      method: 'POST',
      body: form,
    });
    if (res.ok) {
      const mp4Blob = await res.blob();
      if (mp4Blob && mp4Blob.size > 256) {
        onProgress?.(100, 'MP4 তৈরি ও সেইভ সম্পন্ন!');
        return {
          blob: mp4Blob,
          mimeType: 'video/mp4',
          extension: 'mp4',
          durationSec: totalSec,
        };
      }
    }
  } catch (err) {
    console.warn('Server MP4 transcode skipped, returning WebM:', err);
  }

  onProgress?.(100, 'ভিডিও তৈরি সম্পন্ন!');
  return {
    blob: rawBlob,
    mimeType: actualMime,
    extension: 'webm',
    durationSec: totalSec,
  };
}
