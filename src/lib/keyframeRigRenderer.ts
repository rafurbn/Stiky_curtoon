import type {
  CharacterId,
  CharacterKeyframe,
  ExpressionType,
  HeldPropType,
  HybridAssetItem,
  SceneVisualEffect,
  VideoCharacterState,
} from '../types/comic';
import type { LipSyncSample } from './lipSyncAnalyzer';
import {
  getProcessedVideoActorFrame,
  getSpriteSheetMetrics,
} from './hybridSpriteCatalog';
import { getLipSyncMouthSettings } from './videoComposition';

export interface InterpolatedPose {
  x: number;
  y: number;
  facing: 1 | -1;
  rotationDeg: number;
  curlBall: number;
  torsoLeanDeg: number;
  headTiltDeg: number;
  leftArm: { shoulder: number; elbow: number };
  rightArm: { shoulder: number; elbow: number };
  leftLeg: { hip: number; knee: number };
  rightLeg: { hip: number; knee: number };
  vibrate: number;
  scale: number;
  heldProp: HeldPropType;
  expression: ExpressionType | 'exhausted';
  spriteFrame?: number;
  isMoving: boolean;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothStep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = (hex || '#aa7152').replace('#', '');
  if (clean.length !== 6) return `rgba(170, 113, 82, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16) || 170;
  const g = parseInt(clean.slice(2, 4), 16) || 113;
  const b = parseInt(clean.slice(4, 6), 16) || 82;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function drawFeatheredSkinPatch(
  ctx: CanvasRenderingContext2D,
  mx: number,
  my: number,
  rx: number,
  ry: number,
  skinHex: string
) {
  const maxR = Math.max(4, rx, ry);
  ctx.save();
  ctx.translate(mx, my);
  ctx.scale(Math.max(1, rx) / maxR, Math.max(1, ry) / maxR);
  const grad = ctx.createRadialGradient(0, 0, maxR * 0.35, 0, 0, maxR);
  grad.addColorStop(0, hexToRgba(skinHex, 0.96));
  grad.addColorStop(0.62, hexToRgba(skinHex, 0.88));
  grad.addColorStop(1, hexToRgba(skinHex, 0));
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, maxR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function drawLipSyncMouthGuide(
  ctx: CanvasRenderingContext2D,
  mx: number,
  my: number,
  mouthW: number,
  mouthH: number
) {
  ctx.save();
  ctx.strokeStyle = '#22D3EE';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.ellipse(
    mx,
    my,
    Math.max(6, mouthW * 1.55),
    Math.max(6, mouthH * 1.25),
    0,
    0,
    Math.PI * 2
  );
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = '#FACC15';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(mx - 4, my);
  ctx.lineTo(mx + 4, my);
  ctx.moveTo(mx, my - 4);
  ctx.lineTo(mx, my + 4);
  ctx.stroke();
  ctx.restore();
}

export function drawAnimatedMouth(
  ctx: CanvasRenderingContext2D,
  mx: number,
  my: number,
  lip: LipSyncSample,
  expression: ExpressionType | 'exhausted',
  baseWidth = 15,
  maxOpen = 16
) {
  ctx.save();
  const strokeW = Math.max(1.5, Math.min(3.0, baseWidth * 0.21));
  ctx.lineWidth = strokeW;
  ctx.strokeStyle = '#1E1B2E';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const viseme = lip.viseme;
  const openAmt = Math.max(0, Math.min(1, lip.jawDrop ?? lip.openness));
  const isSpeakingShape =
    viseme !== 'closed' && (lip.speechActive || lip.openness > 0.04 || viseme === 'mbp');

  const fillMouthCavity = (rxC: number, ryC: number, offsetY: number) => {
    const grad = ctx.createLinearGradient(mx, my + offsetY - ryC, mx, my + offsetY + ryC);
    grad.addColorStop(0, '#2B0712');
    grad.addColorStop(0.55, '#4A0D1C');
    grad.addColorStop(1, '#681529');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(mx, my + offsetY, rxC, ryC, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  };

  if (isSpeakingShape) {
    const rx = Math.max(3.6, baseWidth * (lip.width || 1));
    const ry = Math.max(2.6, openAmt * maxOpen);

    if (viseme === 'mbp') {
      // Bilabial closure (P / B / M): crisp pressed lip contour
      ctx.strokeStyle = '#1E1B2E';
      ctx.lineWidth = Math.max(1.6, strokeW * 1.05);
      ctx.beginPath();
      ctx.moveTo(mx - rx * 0.88, my + 0.4);
      ctx.quadraticCurveTo(mx, my + 1.6, mx + rx * 0.88, my + 0.4);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(136, 19, 55, 0.55)';
      ctx.lineWidth = Math.max(1.0, strokeW * 0.55);
      ctx.beginPath();
      ctx.moveTo(mx - rx * 0.48, my + 2.2);
      ctx.quadraticCurveTo(mx, my + 3.0, mx + rx * 0.48, my + 2.2);
      ctx.stroke();
    } else if (viseme === 'fv') {
      // Labiodental (F / V / S): upper teeth tucked gently onto lower lip
      const h = Math.max(3.2, ry * 0.42);
      ctx.fillStyle = '#3F0A16';
      ctx.beginPath();
      ctx.roundRect(mx - rx * 0.72, my - h * 0.35, rx * 1.44, h, Math.min(3, h * 0.4));
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#FFFDF9';
      ctx.beginPath();
      ctx.roundRect(mx - rx * 0.5, my - h * 0.3, rx, Math.max(1.4, h * 0.34), 1.2);
      ctx.fill();
    } else if (viseme === 'wide_shout') {
      const h = Math.max(6.8, ry * 1.12);
      fillMouthCavity(rx * 1.08, h, ry * 0.16);

      // Upper teeth arc
      ctx.fillStyle = '#FFFDF9';
      ctx.beginPath();
      ctx.roundRect(mx - rx * 0.76, my - h * 0.78, rx * 1.52, Math.max(2.6, h * 0.28), 2);
      ctx.fill();

      // Pink cartoon tongue + highlight
      ctx.fillStyle = '#FB7185';
      ctx.beginPath();
      ctx.ellipse(mx, my + h * 0.44, rx * 0.62, Math.max(2.4, h * 0.34), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(253, 164, 175, 0.7)';
      ctx.beginPath();
      ctx.ellipse(mx, my + h * 0.36, rx * 0.34, Math.max(1.2, h * 0.14), 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (viseme === 'open_ah') {
      const h = Math.max(5.4, ry * 0.96);
      fillMouthCavity(rx * 0.96, h, ry * 0.12);

      if (h > 4.8) {
        ctx.fillStyle = '#FFFDF9';
        ctx.beginPath();
        ctx.roundRect(mx - rx * 0.68, my - h * 0.78, rx * 1.36, Math.max(2.2, h * 0.27), 1.5);
        ctx.fill();
      }
      ctx.fillStyle = '#F472B6';
      ctx.beginPath();
      ctx.ellipse(mx, my + h * 0.44, rx * 0.54, Math.max(2.0, h * 0.29), 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (viseme === 'round_o') {
      const roundScale = Math.max(0.56, 1 - (lip.lipRound ?? 0.8) * 0.34);
      const oRx = Math.max(3.6, rx * roundScale);
      const oRy = Math.max(4.6, ry * 0.94);
      fillMouthCavity(oRx, oRy, 1.0);

      ctx.fillStyle = '#FB7185';
      ctx.beginPath();
      ctx.ellipse(mx, my + 1.0 + oRy * 0.42, oRx * 0.5, Math.max(1.8, oRy * 0.25), 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (viseme === 'consonant') {
      const h = Math.max(3.2, ry * 0.48);
      ctx.fillStyle = '#3F0A16';
      ctx.beginPath();
      ctx.roundRect(mx - rx * 0.68, my - h * 0.38, rx * 1.36, h, Math.min(3, h * 0.4));
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#FFFDF9';
      ctx.beginPath();
      ctx.roundRect(mx - rx * 0.4, my - h * 0.32, rx * 0.8, Math.max(1.2, h * 0.24), 1);
      ctx.fill();
    } else {
      // mid_vowel (E / I / EE)
      const h = Math.max(4.2, ry * 0.78);
      fillMouthCavity(rx * 1.0, h, 1.0);
      if (h > 4.6) {
        ctx.fillStyle = '#FFFDF9';
        ctx.beginPath();
        ctx.roundRect(mx - rx * 0.66, my - h * 0.72, rx * 1.32, Math.max(2.0, h * 0.3), 1.5);
        ctx.fill();
      }
      ctx.fillStyle = '#F472B6';
      ctx.beginPath();
      ctx.ellipse(mx, my + 1.0 + h * 0.4, rx * 0.5, Math.max(1.8, h * 0.24), 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Subtle cartoon chin shadow crease when jaw opens clearly
    if (openAmt > 0.55 && ry > 4.5) {
      ctx.strokeStyle = 'rgba(30, 27, 46, 0.36)';
      ctx.lineWidth = Math.max(1.0, strokeW * 0.55);
      ctx.beginPath();
      ctx.arc(mx, my + ry * 1.15, rx * 0.34, Math.PI * 0.15, Math.PI * 0.85);
      ctx.stroke();
    }

    ctx.restore();
    return;
  }

  if (expression === 'laughing' || expression === 'shocked') {
    fillMouthCavity(baseWidth * 0.86, Math.max(4.5, maxOpen * 0.52), 1.8);
    if (expression === 'laughing') {
      ctx.fillStyle = '#FFFDF9';
      ctx.fillRect(mx - baseWidth * 0.52, my - maxOpen * 0.32, baseWidth * 1.04, Math.max(2.2, maxOpen * 0.2));
    }
  } else if (expression === 'crying' || expression === 'angry') {
    ctx.beginPath();
    ctx.arc(mx, my + baseWidth * 0.5, baseWidth * 0.76, Math.PI * 1.15, Math.PI * 1.85);
    ctx.stroke();
  } else if (expression === 'happy' || expression === 'smug') {
    ctx.beginPath();
    ctx.arc(mx, my - baseWidth * 0.22, baseWidth * 0.76, Math.PI * 0.15, Math.PI * 0.85);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(mx - baseWidth * 0.62, my + 1.2);
    ctx.lineTo(mx + baseWidth * 0.62, my + 1.2);
    ctx.stroke();
  }
  ctx.restore();
}

export function interpolateCharacterKeyframes(
  char: VideoCharacterState,
  tNorm: number,
  defaultX: number,
  defaultFacing: 1 | -1
): InterpolatedPose | null {
  const kfs = Array.isArray(char.keyframes) ? char.keyframes : [];
  if (kfs.length === 0) return null;

  const sorted = [...kfs].sort((a, b) => a.t - b.t);
  const tClamped = Math.max(0, Math.min(1, tNorm));

  let a: CharacterKeyframe = sorted[0];
  let b: CharacterKeyframe = sorted[sorted.length - 1];
  let alpha = 0;

  if (tClamped <= sorted[0].t) {
    a = sorted[0];
    b = sorted[0];
    alpha = 0;
  } else if (tClamped >= sorted[sorted.length - 1].t) {
    a = sorted[sorted.length - 1];
    b = sorted[sorted.length - 1];
    alpha = 0;
  } else {
    for (let i = 0; i < sorted.length - 1; i++) {
      if (tClamped >= sorted[i].t && tClamped <= sorted[i + 1].t) {
        a = sorted[i];
        b = sorted[i + 1];
        const span = Math.max(0.001, b.t - a.t);
        alpha = smoothStep((tClamped - a.t) / span);
        break;
      }
    }
  }

  const facingA = a.facing ?? defaultFacing;
  const facingB = b.facing ?? facingA;
  const activeFacing: 1 | -1 = alpha < 0.5 ? facingA : facingB;

  const expA = a.expression ?? char.expression;
  const expB = b.expression ?? expA;
  const activeExp = alpha < 0.5 ? expA : expB;

  const propA = a.heldProp ?? 'none';
  const propB = b.heldProp ?? propA;
  const activeProp = alpha < 0.5 ? propA : propB;

  // Physics guardrail: prevent characters from sinking beneath the floor line
  const rawY = lerp(a.y ?? 0, b.y ?? 0, alpha);
  const clampedY = Math.max(-0.02, Math.min(0.65, rawY));
  const rawScale = lerp(a.scale ?? 1, b.scale ?? 1, alpha);
  const clampedScale = Math.max(0.65, Math.min(1.45, rawScale));
  const activeSpriteFrame =
    alpha < 0.5 ? a.spriteFrame : (b.spriteFrame ?? a.spriteFrame);

  const rawDx = Math.abs((b.x ?? defaultX) - (a.x ?? defaultX));
  const rawDy = Math.abs((b.y ?? 0) - (a.y ?? 0));
  const isMoving = rawDx > 0.02 || rawDy > 0.025;

  return {
    x: lerp(
      a.x ?? defaultX,
      b.x ?? defaultX,
      b === a ? 0 : Math.max(0, Math.min(1, (tClamped - a.t) / Math.max(0.001, b.t - a.t)))
    ),
    y: clampedY,
    facing: activeFacing,
    rotationDeg: lerp(a.rotationDeg ?? 0, b.rotationDeg ?? a.rotationDeg ?? 0, alpha),
    curlBall: lerp(a.curlBall ?? 0, b.curlBall ?? a.curlBall ?? 0, alpha),
    torsoLeanDeg: Math.max(-48, Math.min(48, lerp(a.torsoLeanDeg ?? 0, b.torsoLeanDeg ?? a.torsoLeanDeg ?? 0, alpha))),
    headTiltDeg: Math.max(-35, Math.min(35, lerp(a.headTiltDeg ?? 0, b.headTiltDeg ?? a.headTiltDeg ?? 0, alpha))),
    leftArm: {
      shoulder: lerp(a.leftArmDeg?.shoulder ?? -16, b.leftArmDeg?.shoulder ?? -16, alpha),
      elbow: lerp(a.leftArmDeg?.elbow ?? 12, b.leftArmDeg?.elbow ?? 12, alpha),
    },
    rightArm: {
      shoulder: lerp(a.rightArmDeg?.shoulder ?? 20, b.rightArmDeg?.shoulder ?? 20, alpha),
      elbow: lerp(a.rightArmDeg?.elbow ?? 16, b.rightArmDeg?.elbow ?? 16, alpha),
    },
    leftLeg: {
      hip: lerp(a.leftLegDeg?.hip ?? -8, b.leftLegDeg?.hip ?? -8, alpha),
      knee: lerp(a.leftLegDeg?.knee ?? 0, b.leftLegDeg?.knee ?? 0, alpha),
    },
    rightLeg: {
      hip: lerp(a.rightLegDeg?.hip ?? 10, b.rightLegDeg?.hip ?? 10, alpha),
      knee: lerp(a.rightLegDeg?.knee ?? 0, b.rightLegDeg?.knee ?? 0, alpha),
    },
    vibrate: Math.max(0, Math.min(1, lerp(a.vibrate ?? 0, b.vibrate ?? a.vibrate ?? 0, alpha))),
    scale: clampedScale,
    heldProp: activeProp,
    expression: activeExp,
    spriteFrame: activeSpriteFrame,
    isMoving,
  };
}

function getColoredLook(id: CharacterId) {
  const key = String(id || '').toLowerCase();
  if (key === 'cow' || key.startsWith('cow_')) {
    return { skin: '#FEF3C7', shirt: '#78350F', pants: '#451A03', hair: '#451A03' };
  }
  if (key === 'goat' || key.startsWith('goat_')) {
    return { skin: '#F1F5F9', shirt: '#475569', pants: '#334155', hair: '#334155' };
  }
  // Farhan (plus silent legacy compatibility)
  return { skin: '#FDBA74', shirt: '#2563EB', pants: '#1E293B', hair: '#0F172A' };
}

function drawHeldPropAtHand(
  ctx: CanvasRenderingContext2D,
  prop: HeldPropType,
  hx: number,
  hy: number,
  dir: 1 | -1,
  globalT: number,
  isStick: boolean
) {
  if (prop === 'none') return;
  ctx.save();
  ctx.translate(hx, hy);

  if (prop === 'smartphone') {
    ctx.rotate(dir * -0.22);
    ctx.fillStyle = '#0F172A';
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(-10, -24, 20, 34, 4);
    ctx.fill();
    ctx.stroke();

    const glow = 0.75 + Math.sin(globalT * 10) * 0.2;
    ctx.fillStyle = `rgba(56, 189, 248, ${glow})`;
    ctx.fillRect(-7, -20, 14, 24);
    if (isStick) {
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-10, -14);
      ctx.lineTo(-22 * dir, -22);
      ctx.moveTo(-10, -4);
      ctx.lineTo(-24 * dir, -4);
      ctx.stroke();
    }
  } else if (prop === 'tea_cup') {
    ctx.fillStyle = isStick ? '#FFFFFF' : '#F8FAFC';
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(-10, -12, 20, 18, 4);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(10 * dir, -3, 5, -Math.PI / 2, Math.PI / 2, dir < 0);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(100,116,139,0.7)';
    ctx.lineWidth = 2;
    const sOff = Math.sin(globalT * 6) * 3;
    ctx.beginPath();
    ctx.moveTo(-3, -16);
    ctx.quadraticCurveTo(-3 + sOff, -25, -2, -33);
    ctx.moveTo(4, -16);
    ctx.quadraticCurveTo(4 - sOff, -24, 5, -31);
    ctx.stroke();
  } else if (prop === 'money') {
    ctx.fillStyle = isStick ? '#FFFFFF' : '#22C55E';
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 2.5;
    ctx.fillRect(-14, -10, 28, 16);
    ctx.strokeRect(-14, -10, 28, 16);
    ctx.fillStyle = '#111827';
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('৳', 0, -2);
  } else if (prop === 'stick') {
    ctx.strokeStyle = isStick ? '#111827' : '#78350F';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(0, 8);
    ctx.lineTo(dir * 38, -42);
    ctx.stroke();
  } else if (prop === 'football') {
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.arc(0, 0, 17, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.arc(0, 0, 6, 0, Math.PI * 2);
    ctx.fill();
  } else if (prop === 'book') {
    ctx.fillStyle = isStick ? '#FFFFFF' : '#3B82F6';
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 2.5;
    ctx.fillRect(-14, -14, 28, 22);
    ctx.strokeRect(-14, -14, 28, 22);
  } else if (prop === 'bucket') {
    ctx.fillStyle = isStick ? '#FFFFFF' : '#38BDF8';
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(-14, -10);
    ctx.lineTo(14, -10);
    ctx.lineTo(10, 16);
    ctx.lineTo(-10, 16);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (prop === 'umbrella') {
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, 6);
    ctx.lineTo(0, -48);
    ctx.stroke();
    ctx.fillStyle = isStick ? '#FFFFFF' : '#EF4444';
    ctx.beginPath();
    ctx.arc(0, -48, 34, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  ctx.restore();
}

export function drawSpriteSheetActor(
  ctx: CanvasRenderingContext2D,
  char: VideoCharacterState,
  asset: HybridAssetItem | undefined,
  img: HTMLImageElement | null,
  pose: InterpolatedPose,
  w: number,
  groundY: number,
  h: number,
  globalT: number,
  tNorm: number,
  baseScale = 1,
  lip?: LipSyncSample,
  isSpeakerActive = false,
  showLipSyncGuide = false
) {
  const dir = pose.facing;
  const vibAmp = pose.vibrate * 5.5;
  const vibX = vibAmp > 0.1 ? Math.sin(globalT * 52) * vibAmp : 0;
  const vibY = vibAmp > 0.1 ? Math.cos(globalT * 46) * (vibAmp * 0.7) : 0;

  const worldX = pose.x * w + vibX;
  const worldY = groundY - Math.max(-0.35, Math.min(0.85, pose.y)) * (h * 0.42) + vibY;
  const totalScale = baseScale * pose.scale;

  const cols = Math.max(1, asset?.cols || 1);
  const rows = Math.max(1, asset?.rows || 1);
  const frameCount = Math.max(1, asset?.frameCount || cols * rows);
  const fps = Math.max(2, asset?.fps || 8);
  const isFullPngLoopSheet = asset?.format === 'png_spritesheet' && frameCount >= 4;
  const isMultiFrameSheet = frameCount > 4 || rows > 1 || isFullPngLoopSheet;

  const spriteIdLow = (asset?.id || char.spriteAssetId || '').toLowerCase();
  const actionStr = String(char.action || '').toLowerCase();
  const isWalkSheet =
    ['farhan_walk', 'farhan_walk_cycle', 'cow_walk', 'cow_walk_cycle', 'goat_walk'].includes(
      spriteIdLow
    ) ||
    (spriteIdLow.includes('walk') && !spriteIdLow.includes('run'));
  const isEatingAction = actionStr.includes('eat') || actionStr.includes('graz');
  const isEatingSheet =
    spriteIdLow.includes('eating') || (!isWalkSheet && isEatingAction);
  const isTalkingSheet = spriteIdLow.includes('talking') || spriteIdLow.includes('mooing');
  const isAngrySheet = spriteIdLow.includes('angry') || spriteIdLow.includes('attack');
  const isScaredSheet = spriteIdLow.includes('scared');
  const isSitSheet = spriteIdLow.includes('sit_lie_down');

  const isChargeOrAttack =
    actionStr.includes('charge') ||
    actionStr.includes('attack') ||
    actionStr.includes('pounce') ||
    actionStr.includes('shocked_jump') ||
    pose.torsoLeanDeg > 16;
  const isRunOrFlee =
    actionStr.includes('run') ||
    actionStr.includes('flee') ||
    actionStr.includes('escape') ||
    actionStr.includes('chase');
  const actionIndicatesMotion =
    isChargeOrAttack ||
    isRunOrFlee ||
    ['walk', 'gallop', 'fly', 'drive', 'ride', 'move', 'trot', 'follow'].some((k) =>
      actionStr.includes(k)
    ) ||
    Math.abs(pose.leftLeg.hip) > 12;
  const actuallyMoving = pose.isMoving || actionIndicatesMotion;

  const activeLip: LipSyncSample = lip ?? { openness: 0, width: 1, viseme: 'closed' };
  const isSpeaking =
    lip !== undefined
      ? isSpeakerActive
      : (char.speech || '').trim().length > 0 ||
        actionStr.includes('talk') ||
        actionStr.includes('bleat') ||
        actionStr.includes('moo') ||
        actionStr.includes('কথা') ||
        actionStr.includes('ডাক');
  const lipOpen = isSpeaking ? activeLip.openness : 0;
  const hasVisibleMouthShape =
    isSpeaking &&
    (Boolean(activeLip.speechActive) ||
      lipOpen > 0.04 ||
      activeLip.viseme === 'mbp' ||
      activeLip.viseme === 'fv');

  // Pick expressive, grounded frames tailored to each 8-frame (4x2) & 12-frame (4x3) sheet
  let frameIdx = 0;
  if (isMultiFrameSheet) {
    if (isEatingSheet) {
      if (spriteIdLow === 'goat_eating' && frameCount >= 6) {
        // Spend grazing time dipping head to pull grass & chewing (frames 1..5), avoiding upright walk frames 6..7
        const goatGrazePool = [1, 2, 2, 3, 2, 4, 5, 3];
        frameIdx = goatGrazePool[Math.floor(globalT * 3.6) % goatGrazePool.length];
      } else {
        const grazeFps = Math.min(4.2, Math.max(3.4, fps));
        frameIdx = Math.floor(globalT * grazeFps) % frameCount;
      }
    } else if (isSitSheet) {
      frameIdx = Math.floor(globalT * 3.5) % frameCount;
    } else if (isAngrySheet) {
      if (actuallyMoving && frameCount >= 8) {
        const lungeCycle = [3, 4, 5, 6, 7];
        frameIdx = lungeCycle[Math.floor(globalT * 9) % lungeCycle.length];
      } else if ((spriteIdLow.startsWith('cow_attack') || spriteIdLow.startsWith('cow_angry')) && frameCount >= 8) {
        const cowAngryCycle = [0, 1, 2, 4, 2, 3];
        frameIdx = cowAngryCycle[Math.floor(globalT * 6.5) % cowAngryCycle.length];
      } else {
        frameIdx = Math.floor(globalT * 6.5) % Math.min(6, frameCount);
      }
    } else if (isScaredSheet && frameCount >= 8 && !actuallyMoving) {
      if (frameCount >= 12) {
        // 12-frame farhan_scared_reaction: hold expressive trembling reaction cycle
        const scaredPool = lipOpen > 0.45 ? [2, 3, 5, 6, 7] : [0, 1, 5, 6, 8, 9];
        frameIdx = scaredPool[Math.floor(globalT * 6.5) % scaredPool.length];
      } else if (lipOpen > 0.07) {
        if (activeLip.viseme === 'wide_shout' || activeLip.viseme === 'open_ah' || lipOpen >= 0.62) {
          frameIdx = 6;
        } else if (lipOpen >= 0.34) {
          const midScared = [1, 2, 3];
          frameIdx = midScared[Math.floor(globalT * 7) % midScared.length];
        } else {
          const lightScared = [0, 4, 5];
          frameIdx = lightScared[Math.floor(globalT * 7) % lightScared.length];
        }
      } else {
        frameIdx = Math.floor(globalT * 2.4) % 2 === 0 ? 7 : 0;
      }
    } else if (isWalkSheet && !actuallyMoving) {
      // Stationary conversation / idle: stand calmly planted on upright passing frame instead of treadmill walk
      frameIdx =
        (spriteIdLow.startsWith('farhan_walk') || spriteIdLow.startsWith('farhan_run')) &&
        frameCount >= 3
          ? 2
          : 0;
    } else if (isTalkingSheet && !actuallyMoving) {
      // Keep goat_talking on Frame 0 (closed calm muzzle & open eyes) so 8-viseme mouth overlay sits seamlessly without double open-jaw bleed
      frameIdx = 0;
    } else {
      const activeFps =
        isRunOrFlee || isChargeOrAttack
          ? Math.max(10, fps + 1.5)
          : actuallyMoving
            ? Math.max(8, fps)
            : Math.max(5, Math.min(6.5, fps));
      frameIdx = Math.floor(globalT * activeFps) % frameCount;
    }
  } else if (isChargeOrAttack && frameCount >= 4) {
    const chargeCycle = [2, 3];
    frameIdx =
      tNorm > 0.25 && tNorm < 0.82
        ? chargeCycle[Math.floor(globalT * (fps + 2)) % chargeCycle.length]
        : frameCount - 1;
  } else if (actuallyMoving && frameCount > 1) {
    const moveFps = isRunOrFlee || isChargeOrAttack ? Math.max(8, fps + 2) : fps;
    if (frameCount >= 4) {
      const walkCycle = [1, 2, 1, 0];
      frameIdx = walkCycle[Math.floor(globalT * moveFps) % walkCycle.length];
    } else if (frameCount >= 3) {
      frameIdx = 1 + (Math.floor(globalT * moveFps) % 2);
    } else {
      frameIdx = Math.floor(globalT * moveFps) % frameCount;
    }
  } else if (typeof pose.spriteFrame === 'number' && Number.isFinite(pose.spriteFrame)) {
    frameIdx = Math.abs(Math.floor(pose.spriteFrame)) % frameCount;
  } else if (lipOpen > 0.07 && frameCount >= 2) {
    frameIdx = Math.floor(globalT * 6) % Math.min(2, frameCount);
  } else {
    frameIdx = Math.floor(globalT * Math.min(2.8, fps)) % Math.min(2, frameCount);
  }

  const metrics = getSpriteSheetMetrics(img);
  const frameRect =
    metrics?.frameRects && metrics.frameRects.length > 0
      ? metrics.frameRects[frameIdx % metrics.frameRects.length]
      : null;

  let drawW = 240 * totalScale;
  let drawH = 208 * totalScale;
  const charKey = `${char.id || ''} ${char.name || ''} ${asset?.id || ''}`.toLowerCase();
  const isGoatActor = charKey.includes('goat') || charKey.includes('ছাগল');
  const isCowActor = charKey.includes('cow') || charKey.includes('গরু');
  const isFarhanActor = charKey.includes('farhan') || charKey.includes('ফারহান');

  if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
    const cellW = frameRect ? frameRect.sw : img.naturalWidth / cols;
    const cellH = frameRect ? frameRect.sh : img.naturalHeight / rows;
    if (cellW > 0 && cellH > 0) {
      const aspect = cellW / cellH;
      // Normalize by actual character height inside each cell so Farhan, Cow, and Goat match natural cartoon proportions
      const contentRatio =
        metrics?.avgContentHeightRatio && metrics.avgContentHeightRatio >= 0.3
          ? metrics.avgContentHeightRatio
          : 0.78;
      const visualTargetH = isGoatActor
        ? 166
        : isCowActor
          ? 202
          : isFarhanActor
            ? 218
            : aspect < 0.7
              ? 215
              : 196;
      const targetRawCellH = (visualTargetH / contentRatio) * totalScale;
      const minW = aspect < 0.7 ? 78 * totalScale : 140 * totalScale;
      drawW = Math.min(390 * totalScale, Math.max(minW, targetRawCellH * aspect));
      drawH = drawW / aspect;
    }
  }

  const isFlyingBird = actionStr.includes('fly');
  const isJumpOrScaredSheet =
    spriteIdLow.includes('jump') || spriteIdLow.includes('scared');
  let footBottomRatio = rows >= 2 ? 0.92 : 0.94;
  if (isFlyingBird) {
    footBottomRatio = 0.85;
  } else if (metrics && metrics.cellBottomRatios.length > 0) {
    const mCols = Math.max(1, metrics.cols || cols);
    const mRows = Math.max(1, metrics.rows || rows);
    const clampedIdx = frameIdx % metrics.cellBottomRatios.length;
    const rowIdx = Math.min(mRows - 1, Math.floor(clampedIdx / mCols));
    const rowSpan =
      metrics.rowSpans && metrics.rowSpans[rowIdx] !== undefined
        ? metrics.rowSpans[rowIdx]
        : metrics.maxBottomRatio - metrics.minBottomRatio;
    const rowMaxBottom =
      metrics.rowMaxBottomRatios && metrics.rowMaxBottomRatios[rowIdx] !== undefined
        ? metrics.rowMaxBottomRatios[rowIdx]
        : metrics.maxBottomRatio;
    footBottomRatio =
      rowSpan <= 0.045 && !isRunOrFlee && !isJumpOrScaredSheet
        ? metrics.cellBottomRatios[clampedIdx]
        : rowMaxBottom;
  }

  const defaultFacing: 1 | -1 =
    asset?.defaultFacing ?? metrics?.defaultFacing ?? (isCowActor ? -1 : 1);
  const footSeatPx = isFlyingBird ? 0 : 7 * totalScale;

  ctx.save();
  // Ground contact shadow aligned directly under hooves/shoes
  ctx.fillStyle = 'rgba(15, 23, 42, 0.18)';
  ctx.beginPath();
  ctx.ellipse(
    worldX,
    groundY + footSeatPx,
    Math.min(125 * totalScale, drawW * 0.34),
    12 * totalScale,
    0,
    0,
    Math.PI * 2
  );
  ctx.fill();

  const walkBounce =
    actuallyMoving && !isMultiFrameSheet && !isEatingSheet
      ? Math.abs(Math.sin(globalT * 10)) * 5
      : 0;
  const voiceEnergy = activeLip.energy ?? lipOpen;
  const isStationaryWalkGrazing =
    isWalkSheet && !actuallyMoving && isEatingAction && !isCowActor;
  const suppressAnimalIdleMotion =
    (isCowActor || isGoatActor) && !actuallyMoving && !isStationaryWalkGrazing && !isEatingSheet;
  const grazingDipWave = isStationaryWalkGrazing
    ? 0.5 - 0.5 * Math.cos(globalT * 2.1 + pose.x * 4)
    : 0;
  const idleBreathWave =
    !suppressAnimalIdleMotion && !actuallyMoving && !isEatingSheet && !isStationaryWalkGrazing
      ? Math.sin(globalT * 2.7 + pose.x * 5)
      : 0;
  const breathY = idleBreathWave * 1.25 * totalScale;
  const grazingSinkY = grazingDipWave * 6.0 * totalScale;
  const talkBounce =
    !suppressAnimalIdleMotion && !actuallyMoving && isSpeaking && voiceEnergy > 0.08
      ? voiceEnergy * 2.5 * totalScale
      : 0;
  const talkSquashY =
    !suppressAnimalIdleMotion && !actuallyMoving && isSpeaking && voiceEnergy > 0.12
      ? 1 + voiceEnergy * 0.02
      : 1 + idleBreathWave * 0.008;
  const talkSquashX =
    !suppressAnimalIdleMotion && !actuallyMoving && isSpeaking && voiceEnergy > 0.12
      ? 1 - voiceEnergy * 0.012
      : 1 - idleBreathWave * 0.005;

  const moveLeanRad =
    actuallyMoving && isRunOrFlee ? 0.045 : actuallyMoving && isChargeOrAttack ? 0.065 : 0;
  const speechLeanRad =
    !suppressAnimalIdleMotion && !actuallyMoving && isSpeaking && voiceEnergy > 0.25
      ? Math.sin(globalT * 8) * 0.018
      : 0;
  const grazingLeanRad = grazingDipWave * 0.14;

  ctx.translate(
    worldX,
    worldY + footSeatPx - drawH * (footBottomRatio - 0.5) - walkBounce - talkBounce - breathY + grazingSinkY
  );
  ctx.rotate(
    (pose.rotationDeg * Math.PI) / 180 +
      dir * defaultFacing * (moveLeanRad + speechLeanRad) +
      dir * grazingLeanRad
  );
  // Respect sprite's authored orientation so left-facing cow sheets face right when directed
  ctx.scale(dir * defaultFacing * talkSquashX, talkSquashY);

  if (img && img.complete && img.naturalWidth > 0) {
    const sx = frameRect ? frameRect.sx : (frameIdx % cols) * (img.naturalWidth / cols);
    const sy = frameRect ? frameRect.sy : (Math.floor(frameIdx / cols) % rows) * (img.naturalHeight / rows);
    const sw = frameRect ? frameRect.sw : img.naturalWidth / cols;
    const sh = frameRect ? frameRect.sh : img.naturalHeight / rows;
    ctx.drawImage(
      img,
      sx,
      sy,
      sw,
      sh,
      -drawW / 2,
      -drawH / 2,
      drawW,
      drawH
    );

    // Advanced pixel-tracked 8-viseme lip-sync overlay for speaking sprites (and cleanly close mouth during silent pauses on talking sheets!)
    if ((hasVisibleMouthShape || isTalkingSheet || showLipSyncGuide) && !isEatingSheet && !isSitSheet) {
      const cellCount = Math.max(1, metrics?.cellHeadOffsets?.length || frameCount);
      const cellIdx = frameIdx % cellCount;
      const detectedAnchor =
        asset?.source === 'builtin' ? null : metrics?.cellMouthAnchors?.[cellIdx] ?? null;
      const headOffset =
        metrics?.cellHeadOffsets && metrics.cellHeadOffsets.length > 0
          ? metrics.cellHeadOffsets[cellIdx]
          : { dxNorm: 0, dyNorm: 0 };
      const mouthSettings = getLipSyncMouthSettings(char);

      const anchorX =
        detectedAnchor?.xNorm ??
        ((asset?.mouthAnchor?.x ?? (isGoatActor ? 0.9 : isCowActor ? 0.2 : 0.514)) +
          headOffset.dxNorm);
      const anchorY =
        detectedAnchor?.yNorm ??
        ((asset?.mouthAnchor?.y ??
          (isGoatActor ? 0.31 : isCowActor ? 0.4 : isScaredSheet ? 0.346 : 0.222)) +
          headOffset.dyNorm);

      const mx = (anchorX + mouthSettings.offsetX - 0.5) * drawW;
      const my = (anchorY + mouthSettings.offsetY - 0.5) * drawH;
      const wScale = asset?.mouthAnchor?.widthScale ?? (isFarhanActor ? 0.72 : 0.92);
      const hScale = asset?.mouthAnchor?.heightScale ?? (isFarhanActor ? 0.72 : 0.92);
      const mouthW =
        (isGoatActor
          ? Math.max(4.4, Math.min(7.8 * totalScale, drawW * 0.025))
          : isCowActor
            ? Math.max(5.2, Math.min(8.8 * totalScale, drawW * 0.03))
            : Math.max(4.2, Math.min(6.8 * totalScale, drawW * 0.024))) *
        wScale *
        mouthSettings.scale;
      const mouthMaxH =
        (isGoatActor
          ? Math.max(4.6, Math.min(8.2 * totalScale, drawH * 0.03))
          : isCowActor
            ? Math.max(5.4, Math.min(9.0 * totalScale, drawH * 0.032))
            : Math.max(4.4, Math.min(7.2 * totalScale, drawH * 0.025))) *
        hScale *
        mouthSettings.scale;

      const skinTone =
        detectedAnchor?.skinHex ||
        asset?.mouthAnchor?.skin ||
        (isGoatActor ? '#c99b71' : isCowActor ? '#dc9d97' : '#aa7152');

      if (hasVisibleMouthShape || isTalkingSheet) {
        drawFeatheredSkinPatch(
          ctx,
          mx,
          my + 0.4,
          mouthW * 1.38,
          Math.max(mouthW * 0.85, mouthMaxH * 0.88),
          skinTone
        );

        const lipToDraw: LipSyncSample = hasVisibleMouthShape
          ? activeLip
          : { openness: 0, width: 1, viseme: 'closed', speechActive: false };
        drawAnimatedMouth(ctx, mx, my, lipToDraw, pose.expression, mouthW, mouthMaxH);
      }
      if (showLipSyncGuide) {
        drawLipSyncMouthGuide(ctx, mx, my, mouthW, mouthMaxH);
      }
    }
  } else {
    // Clean labeled fallback badge while image finishes loading
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(-80, -70, 160, 110, 22);
    ctx.fill();
    ctx.stroke();
    ctx.scale(dir * defaultFacing, 1);
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 22px "Hind Siliguri", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(char.name || 'চরিত্র', 0, -14);
  }

  ctx.restore();
}

export function drawVideoActor(
  ctx: CanvasRenderingContext2D,
  char: VideoCharacterState,
  asset: HybridAssetItem,
  pose: InterpolatedPose,
  w: number,
  groundY: number,
  h: number,
  globalT: number,
  isAnimating: boolean,
  baseScale = 1,
  lip?: LipSyncSample,
  isSpeakerActive = false,
  showLipSyncGuide = false,
  clipTime?: number
) {
  const dir = pose.facing;
  const vibAmp = pose.vibrate * 5.5;
  const vibX = vibAmp > 0.1 ? Math.sin(globalT * 52) * vibAmp : 0;
  const vibY = vibAmp > 0.1 ? Math.cos(globalT * 46) * (vibAmp * 0.7) : 0;

  const worldX = pose.x * w + vibX;
  const worldY = groundY - Math.max(-0.35, Math.min(0.85, pose.y)) * (h * 0.42) + vibY;
  const totalScale = baseScale * pose.scale;

  const actionStr = String(char.action || '').toLowerCase();
  const idLow = `${asset.id} ${asset.name}`.toLowerCase();
  const isWalkOrRunClip = /(walk|run|flee|chase|charge|হাঁট|দৌড়|তাড়া|গুঁতো)/.test(idLow);
  const actionIndicatesMotion =
    /(walk|run|flee|chase|charge|attack|butt|jump|dance|হাঁট|দৌড়|নাচ|তাড়া|পালা|গুঁতো|তেড়ে)/.test(actionStr) ||
    Math.abs(pose.leftLeg.hip) > 12;
  const actuallyMoving = pose.isMoving || actionIndicatesMotion;
  const isDirectorActorVideo = asset.id.startsWith('actor-video-');
  const shouldPlayLoop = isWalkOrRunClip
    ? isDirectorActorVideo
      ? pose.isMoving
      : actuallyMoving
    : true;

  const frame = getProcessedVideoActorFrame(
    asset,
    clipTime ?? globalT,
    shouldPlayLoop,
    isAnimating
  );

  const charKey = `${char.id || ''} ${char.name || ''} ${asset.id || ''}`.toLowerCase();
  const isGoatActor = charKey.includes('goat') || charKey.includes('ছাগল');
  const isCowActor = charKey.includes('cow') || charKey.includes('গরু');
  const isFarhanActor = charKey.includes('farhan') || charKey.includes('ফারহান');

  let drawW = 220 * totalScale;
  let drawH = 228 * totalScale;
  let bottomRatio = 0.94;
  let flipFactor = 1;
  if (frame && frame.sw > 0 && frame.sh > 0) {
    const aspect = frame.sw / frame.sh;
    const baseTargetH = isGoatActor ? 195 : isCowActor ? 235 : isFarhanActor ? 228 : 235;
    const targetH = baseTargetH * totalScale;
    const minW = aspect < 0.7 ? 78 * totalScale : 140 * totalScale;
    drawW = Math.min(380 * totalScale, Math.max(minW, targetH * aspect));
    drawH = drawW / aspect;
    bottomRatio = frame.bottomRatio;
    flipFactor = frame.defaultFacing;
  }

  const activeLip: LipSyncSample = lip ?? { openness: 0, width: 1, viseme: 'closed' };
  const speakingNow = isSpeakerActive && activeLip.openness > 0.065;
  const suppressAnimalIdleMotion = !actuallyMoving && (isGoatActor || isCowActor);
  const talkBounce =
    speakingNow && !suppressAnimalIdleMotion ? activeLip.openness * 2.6 * totalScale : 0;

  const footSeatPx = 7 * totalScale;

  ctx.save();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.18)';
  ctx.beginPath();
  ctx.ellipse(
    worldX,
    groundY + footSeatPx,
    Math.min(115 * totalScale, drawW * 0.34),
    12 * totalScale,
    0,
    0,
    Math.PI * 2
  );
  ctx.fill();

  ctx.translate(
    worldX,
    worldY + footSeatPx - drawH * (bottomRatio - 0.5) - talkBounce
  );
  ctx.rotate((pose.rotationDeg * Math.PI) / 180);
  ctx.scale(dir * flipFactor, 1);

  if (frame) {
    ctx.drawImage(
      frame.source,
      frame.sx,
      frame.sy,
      frame.sw,
      frame.sh,
      -drawW / 2,
      -drawH / 2,
      drawW,
      drawH
    );

    if (speakingNow || showLipSyncGuide) {
      const mouthSettings = getLipSyncMouthSettings(char);
      const mxNorm =
        frame.mouthXNorm ??
        asset?.mouthAnchor?.x ??
        (isCowActor ? 0.224 : isGoatActor ? 0.848 : 0.514);
      const myNorm =
        frame.mouthYNorm ??
        asset?.mouthAnchor?.y ??
        (isCowActor ? 0.382 : isGoatActor ? 0.336 : 0.208);
      const mx = (mxNorm + mouthSettings.offsetX - 0.5) * drawW;
      const my = (myNorm + mouthSettings.offsetY - 0.5) * drawH;
      const mouthW = (isCowActor
        ? Math.max(7, drawW * 0.048)
        : isGoatActor
          ? Math.max(6, drawW * 0.042)
          : Math.max(6, drawW * 0.072)) * (asset?.mouthAnchor?.widthScale ?? 1);
      const mouthMaxOpen = (isCowActor
        ? Math.max(7, drawH * 0.052)
        : isGoatActor
          ? Math.max(6, drawH * 0.044)
          : Math.max(6, drawH * 0.036)) * (asset?.mouthAnchor?.heightScale ?? 1);

      if (speakingNow) {
        // Feathered skin/muzzle base beneath opening mouth so static smile does not bleed through
        if (activeLip.openness > 0.08 || activeLip.viseme === 'mbp') {
          drawFeatheredSkinPatch(
            ctx,
            mx,
            my + 0.8,
            mouthW * mouthSettings.scale * 1.4,
            Math.max(
              mouthW * mouthSettings.scale * 0.85,
              mouthMaxOpen * mouthSettings.scale * 0.9
            ),
            frame.mouthBgColor ||
              (isCowActor ? '#dc9d97' : isGoatActor ? '#c99b71' : '#aa7152')
          );
        }

        drawAnimatedMouth(
          ctx,
          mx,
          my,
          activeLip,
          pose.expression,
          mouthW * mouthSettings.scale,
          mouthMaxOpen * mouthSettings.scale
        );
      }

      if (showLipSyncGuide) {
        drawLipSyncMouthGuide(
          ctx,
          mx,
          my,
          mouthW * mouthSettings.scale,
          mouthMaxOpen * mouthSettings.scale
        );
      }
    }
  } else {
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(-80, -70, 160, 110, 22);
    ctx.fill();
    ctx.stroke();
    ctx.scale(dir, 1);
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 20px "Hind Siliguri", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(char.name || 'ভিডিও চরিত্র', 0, -14);
  }

  ctx.restore();
}

export function drawArticulatedRigCharacter(
  ctx: CanvasRenderingContext2D,
  char: VideoCharacterState,
  pose: InterpolatedPose,
  w: number,
  groundY: number,
  h: number,
  globalT: number,
  lip: LipSyncSample,
  isStick: boolean,
  baseScale = 1,
  showLipSyncGuide = false
) {
  const dir = pose.facing;
  const vibAmp = pose.vibrate * 6.5;
  const vibX = vibAmp > 0.1 ? Math.sin(globalT * 52) * vibAmp : 0;
  const vibY = vibAmp > 0.1 ? Math.cos(globalT * 46) * (vibAmp * 0.7) : 0;

  const worldX = pose.x * w + vibX;
  // Clamp vertical anchor so fallen/crouched poses sit ON groundY instead of slicing beneath the floor
  const safeGroundOffset = Math.max(0, pose.y) * (h * 0.42);
  const crouchDrop = pose.y < 0 ? Math.min(26, Math.abs(pose.y) * 180) : 0;
  const worldY = groundY - safeGroundOffset + vibY;
  const totalScale = baseScale * pose.scale;

  ctx.save();
  // Ground shadow
  ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
  ctx.beginPath();
  ctx.ellipse(worldX, groundY + 4, 42 * totalScale, 9 * totalScale, 0, 0, Math.PI * 2);
  ctx.fill();

  const pivotHeight = 108 * totalScale;
  ctx.translate(worldX, worldY - pivotHeight + crouchDrop * 0.35);
  ctx.rotate((pose.rotationDeg * Math.PI) / 180);
  ctx.scale(totalScale, totalScale);

  if (pose.curlBall > 0.55) {
    const tuck = pose.curlBall;
    const r = lerp(52, 42, (tuck - 0.55) / 0.45);
    const look = getColoredLook(char.id);

    ctx.strokeStyle = isStick ? 'rgba(17,24,39,0.45)' : 'rgba(255,255,255,0.65)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, 0, r + 14, 0.2, Math.PI * 1.4);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, r + 22, Math.PI, Math.PI * 1.85);
    ctx.stroke();

    ctx.fillStyle = isStick ? '#FFFFFF' : look.shirt;
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(-10, 12, r * 0.55, Math.PI * 0.7, Math.PI * 1.7);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(14, -8, r * 0.48, -Math.PI * 0.3, Math.PI * 0.8);
    ctx.stroke();

    ctx.fillStyle = isStick ? '#FFFFFF' : look.skin;
    ctx.beginPath();
    ctx.arc(0, -8, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(-8, -11, 5, 0, Math.PI * 1.5);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(8, -11, 5, 0, Math.PI * 1.5);
    ctx.stroke();

    const mouthSettings = getLipSyncMouthSettings(char);
    drawAnimatedMouth(
      ctx,
      mouthSettings.offsetX * 76,
      5 + mouthSettings.offsetY * 76,
      lip,
      'shocked',
      11 * mouthSettings.scale,
      13 * mouthSettings.scale
    );
    if (showLipSyncGuide) {
      drawLipSyncMouthGuide(
        ctx,
        mouthSettings.offsetX * 76,
        5 + mouthSettings.offsetY * 76,
        11 * mouthSettings.scale,
        13 * mouthSettings.scale
      );
    }

    ctx.restore();
    return;
  }

  ctx.translate(0, 108);

  const look = getColoredLook(char.id);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#111827';

  const hipX = 0;
  const hipY = -88;
  const torsoLen = 68;
  const leanRad = (pose.torsoLeanDeg * Math.PI) / 180;
  const shoulderX = hipX + dir * Math.sin(leanRad) * torsoLen;
  const shoulderY = hipY - Math.cos(leanRad) * torsoLen;

  const thighLen = 42;
  const shinLen = 40;
  const upperArmLen = 36;
  const forearmLen = 34;

  const drawLeg = (hipDeg: number, kneeDeg: number, isBackLimb: boolean) => {
    const hRad = (hipDeg * Math.PI) / 180;
    const kRad = ((hipDeg + kneeDeg) * Math.PI) / 180;
    const kx = hipX + (isBackLimb ? -6 * dir : 6 * dir) + dir * Math.sin(hRad) * thighLen;
    const ky = hipY + Math.cos(hRad) * thighLen;
    const fx = kx + dir * Math.sin(kRad) * shinLen;
    const fy = ky + Math.cos(kRad) * shinLen;

    ctx.lineWidth = isStick ? 5 : 13;
    ctx.strokeStyle = isStick ? '#111827' : look.pants;
    ctx.beginPath();
    ctx.moveTo(hipX + (isBackLimb ? -6 * dir : 6 * dir), hipY);
    ctx.lineTo(kx, ky);
    ctx.lineTo(fx, fy);
    ctx.stroke();

    if (!isStick) {
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#0F172A';
      ctx.stroke();
    }

    ctx.save();
    ctx.translate(fx, fy);
    ctx.rotate(-dir * ((hipDeg + kneeDeg) * 0.25 * Math.PI) / 180);
    ctx.fillStyle = isStick ? '#FFFFFF' : '#1E293B';
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.ellipse(dir * 6, 2, 16, 8, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  };

  const computeArmEnd = (shoulderDeg: number, elbowDeg: number, sideOffset: number) => {
    const sRad = (shoulderDeg * Math.PI) / 180;
    const fRad = ((shoulderDeg + elbowDeg) * Math.PI) / 180;
    const sx = shoulderX + sideOffset;
    const sy = shoulderY + 6;
    const ex = sx + dir * Math.sin(sRad) * upperArmLen;
    const ey = sy + Math.cos(sRad) * upperArmLen;
    const hx = ex + dir * Math.sin(fRad) * forearmLen;
    const hy = ey + Math.cos(fRad) * forearmLen;
    return { sx, sy, ex, ey, hx, hy, fRad };
  };

  const drawArm = (
    geom: ReturnType<typeof computeArmEnd>,
    vibHands: boolean,
    propToDraw: HeldPropType
  ) => {
    const jx = vibHands ? Math.sin(globalT * 60) * 5 : 0;
    const jy = vibHands ? Math.cos(globalT * 54) * 4 : 0;

    ctx.lineWidth = isStick ? 4.5 : 10;
    ctx.strokeStyle = isStick ? '#111827' : look.skin;
    ctx.beginPath();
    ctx.moveTo(geom.sx, geom.sy);
    ctx.lineTo(geom.ex, geom.ey);
    ctx.lineTo(geom.hx + jx, geom.hy + jy);
    ctx.stroke();

    if (!isStick) {
      ctx.lineWidth = 2.8;
      ctx.strokeStyle = '#0F172A';
      ctx.stroke();
    }

    ctx.fillStyle = isStick ? '#FFFFFF' : look.skin;
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(geom.hx + jx, geom.hy + jy, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (propToDraw !== 'none') {
      drawHeldPropAtHand(
        ctx,
        propToDraw,
        geom.hx + jx,
        geom.hy + jy,
        dir,
        globalT,
        isStick
      );
    }
  };

  const backArmGeom = computeArmEnd(pose.leftArm.shoulder, pose.leftArm.elbow, -10 * dir);
  const frontArmGeom = computeArmEnd(pose.rightArm.shoulder, pose.rightArm.elbow, 10 * dir);
  const vibHands = pose.vibrate > 0.35;

  const outfit = char.outfitStyle || 'casual';
  const shirtColor =
    outfit === 'lungi_panjabi'
      ? '#F8FAFC'
      : outfit === 'farmer'
        ? '#FEF3C7'
        : outfit === 'office_suit'
          ? '#1E293B'
          : outfit === 'police'
            ? '#0284C7'
            : outfit === 'shopkeeper'
              ? '#059669'
              : look.shirt;

  drawLeg(pose.leftLeg.hip, pose.leftLeg.knee, true);
  drawArm(backArmGeom, vibHands, 'none');

  ctx.save();
  ctx.translate((hipX + shoulderX) / 2, (hipY + shoulderY) / 2);
  ctx.rotate(dir * leanRad);
  ctx.fillStyle = isStick ? '#FFFFFF' : shirtColor;
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 4.2;
  ctx.beginPath();
  if (isStick) {
    ctx.ellipse(0, 0, 21, 42, 0, 0, Math.PI * 2);
  } else {
    ctx.roundRect(-25, -42, 50, 84, 14);
  }
  ctx.fill();
  ctx.stroke();

  if (!isStick) {
    if (outfit === 'lungi_panjabi') {
      // Checkered lungi skirt wrap at hip + panjabi collar
      ctx.fillStyle = '#0F766E';
      ctx.beginPath();
      ctx.roundRect(-26, 18, 52, 34, 6);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#5EEAD4';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-24, 34);
      ctx.lineTo(24, 34);
      ctx.stroke();
    } else if (outfit === 'farmer') {
      // Red/white Bangladeshi gamcha draped over shoulder
      ctx.fillStyle = '#DC2626';
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.roundRect(-14 * dir - 6, -42, 16, 62, 5);
      ctx.fill();
      ctx.stroke();
    } else if (outfit === 'office_suit') {
      // Tie & white collar
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(-10, -40);
      ctx.lineTo(10, -40);
      ctx.lineTo(0, -24);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#EF4444';
      ctx.beginPath();
      ctx.moveTo(-4, -36);
      ctx.lineTo(4, -36);
      ctx.lineTo(6, -6);
      ctx.lineTo(0, 4);
      ctx.lineTo(-6, -6);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();

  drawLeg(pose.rightLeg.hip, pose.rightLeg.knee, false);

  const neckLen = 46;
  const headTotalRad = ((pose.torsoLeanDeg + pose.headTiltDeg) * Math.PI) / 180;
  const headX = shoulderX + dir * Math.sin(headTotalRad) * neckLen;
  const headY = shoulderY - Math.cos(headTotalRad) * neckLen;

  ctx.save();
  ctx.translate(headX, headY);
  ctx.rotate(dir * ((pose.headTiltDeg * 0.7 * Math.PI) / 180));

  ctx.fillStyle = isStick ? '#FFFFFF' : look.skin;
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 4.2;
  ctx.beginPath();
  ctx.ellipse(0, 0, 38, 42, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  if (!isStick) {
    ctx.fillStyle = look.hair;
    ctx.beginPath();
    ctx.arc(0, -14, 37, Math.PI * 1.05, Math.PI * 1.95);
    ctx.fill();
    ctx.stroke();
    if (outfit === 'police') {
      ctx.fillStyle = '#1E3A8A';
      ctx.beginPath();
      ctx.roundRect(-34, -46, 68, 20, 6);
      ctx.fill();
      ctx.stroke();
    }
  }

  ctx.fillStyle = isStick ? '#FFFFFF' : look.skin;
  ctx.beginPath();
  ctx.arc(-38 * dir, 4, 8.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  const eyeOffsetX = dir * 7;
  const exp = pose.expression;
  const pop = exp === 'shocked' ? 1.32 : 1;

  if (exp === 'crying' || exp === 'exhausted') {
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(-20 + eyeOffsetX, -12);
    ctx.lineTo(-8 + eyeOffsetX, -6);
    ctx.lineTo(-20 + eyeOffsetX, 0);
    ctx.moveTo(20 + eyeOffsetX, -12);
    ctx.lineTo(8 + eyeOffsetX, -6);
    ctx.lineTo(20 + eyeOffsetX, 0);
    ctx.stroke();
  } else {
    ctx.lineWidth = 3.4;
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(-13 + eyeOffsetX, -8, 11.5 * pop, 0, Math.PI * 2);
    ctx.arc(13 + eyeOffsetX, -8, 11.5 * pop, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.arc(-11 + eyeOffsetX, -8, 3.8, 0, Math.PI * 2);
    ctx.arc(15 + eyeOffsetX, -8, 3.8, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    if (exp === 'angry') {
      ctx.moveTo(-25 + eyeOffsetX, -24);
      ctx.lineTo(-4 + eyeOffsetX, -15);
      ctx.moveTo(25 + eyeOffsetX, -24);
      ctx.lineTo(4 + eyeOffsetX, -15);
    } else if (exp === 'shocked' || exp === 'confused') {
      ctx.moveTo(-22 + eyeOffsetX, -26);
      ctx.lineTo(-4 + eyeOffsetX, -26);
      ctx.moveTo(4 + eyeOffsetX, -22);
      ctx.lineTo(22 + eyeOffsetX, -22);
    }
    ctx.stroke();
  }

  const talkLift = lip.openness > 0.15 ? -lip.openness * 3.2 : 0;
  const mouthSettings = getLipSyncMouthSettings(char);
  drawAnimatedMouth(
    ctx,
    eyeOffsetX + mouthSettings.offsetX * 76,
    19 + talkLift + mouthSettings.offsetY * 76,
    lip,
    exp,
    14 * mouthSettings.scale,
    18 * mouthSettings.scale
  );
  if (showLipSyncGuide) {
    drawLipSyncMouthGuide(
      ctx,
      eyeOffsetX + mouthSettings.offsetX * 76,
      19 + talkLift + mouthSettings.offsetY * 76,
      14 * mouthSettings.scale,
      18 * mouthSettings.scale
    );
  }

  ctx.restore();

  drawArm(frontArmGeom, vibHands, pose.heldProp);

  ctx.restore();
}

export function drawSceneVisualEffects(
  ctx: CanvasRenderingContext2D,
  effects: SceneVisualEffect[] | undefined,
  w: number,
  h: number,
  tNorm: number,
  isStick: boolean,
  resolvedCharacters: Array<{ xNorm: number; yPx: number }> = []
) {
  if (!Array.isArray(effects) || effects.length === 0) return;

  for (const fx of effects) {
    const start = Math.max(0, Math.min(1, Number(fx.t) || 0));
    const dur = Math.max(0.08, Math.min(0.8, Number(fx.duration) || 0.28));
    if (tNorm < start || tNorm > start + dur) continue;

    const p = (tNorm - start) / dur;
    const alpha = p < 0.2 ? p / 0.2 : Math.max(0, 1 - (p - 0.2) / 0.8);

    let cx = fx.x * w;
    let cy = fx.y * h;

    // Anchor FX directly onto target character (ground level for dust_puff, overhead for sparks/laugh)
    const yAnchorOffset =
      fx.type === 'dust_puff'
        ? -14
        : fx.type === 'laugh_burst' || fx.type === 'tickle_sparks'
          ? -185
          : -115;

    if (
      typeof fx.targetCharIndex === 'number' &&
      resolvedCharacters[fx.targetCharIndex]
    ) {
      const target = resolvedCharacters[fx.targetCharIndex];
      cx = target.xNorm * w;
      cy = target.yPx + yAnchorOffset;
    } else if (resolvedCharacters.length > 0 && (fx.y < 0.34 || (fx.type === 'dust_puff' && fx.y < 0.66))) {
      // Auto-snap stray sky-high impact stars/sparks or unanchored dust_puff onto nearest character
      let best = resolvedCharacters[0];
      let bestDist = Math.abs(best.xNorm - fx.x);
      for (const rc of resolvedCharacters) {
        const d = Math.abs(rc.xNorm - fx.x);
        if (d < bestDist) {
          bestDist = d;
          best = rc;
        }
      }
      cx = best.xNorm * w;
      cy = best.yPx + yAnchorOffset;
    } else if (fx.type === 'dust_puff') {
      cy = Math.max(h * 0.7, cy);
    }

    ctx.save();
    ctx.globalAlpha = alpha;

    if (fx.type === 'impact_star') {
      const radius = 42 + p * 56;
      const spikes = 10;
      ctx.fillStyle = isStick ? '#FEF08A' : '#FACC15';
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 4;
      ctx.beginPath();
      for (let i = 0; i < spikes * 2; i++) {
        const ang = (i * Math.PI) / spikes;
        const r = i % 2 === 0 ? radius : radius * 0.48;
        const px = cx + Math.cos(ang) * r;
        const py = cy + Math.sin(ang) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      if (fx.text) {
        ctx.fillStyle = '#DC2626';
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 4;
        ctx.font = '900 26px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.strokeText(fx.text, cx, cy);
        ctx.fillText(fx.text, cx, cy);
      }
    } else if (fx.type === 'speed_lines') {
      ctx.strokeStyle = isStick ? '#111827' : '#FFFFFF';
      ctx.lineWidth = 3.5;
      for (let i = -2; i <= 2; i++) {
        const ly = cy + i * 24;
        const len = 70 + Math.abs(i) * 20;
        ctx.beginPath();
        ctx.moveTo(cx - len - p * 40, ly);
        ctx.lineTo(cx + 10 - p * 40, ly);
        ctx.stroke();
      }
    } else if (fx.type === 'tickle_sparks') {
      const isMusicalNotes = Boolean(fx.text && /[♪♫🎵🎶]/.test(fx.text));
      if (isMusicalNotes) {
        const floatY = -p * 42;
        const swayX = Math.sin(p * Math.PI * 2.5) * 14;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '800 30px "Plus Jakarta Sans", sans-serif';
        ctx.lineWidth = 5;
        ctx.strokeStyle = '#0F172A';
        ctx.fillStyle = isStick ? '#111827' : '#FACC15';
        ctx.strokeText('♪', cx - 26 + swayX, cy - 24 + floatY);
        ctx.fillText('♪', cx - 26 + swayX, cy - 24 + floatY);

        ctx.font = '800 26px "Plus Jakarta Sans", sans-serif';
        ctx.fillStyle = isStick ? '#111827' : '#38BDF8';
        ctx.strokeText('♫', cx + 32 - swayX * 0.8, cy - 48 + floatY * 1.25);
        ctx.fillText('♫', cx + 32 - swayX * 0.8, cy - 48 + floatY * 1.25);
      } else {
        ctx.strokeStyle = isStick ? '#111827' : '#F59E0B';
        ctx.lineWidth = 3;
        for (let i = 0; i < 6; i++) {
          const ang = (i / 6) * Math.PI * 2 + p * 4;
          const r1 = 22 + p * 18;
          const r2 = 38 + p * 26;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
          ctx.lineTo(cx + Math.cos(ang) * r2, cy + Math.sin(ang) * r2);
          ctx.stroke();
        }
        if (fx.text) {
          ctx.fillStyle = isStick ? '#111827' : '#FACC15';
          ctx.font = '700 20px "Hind Siliguri", sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(fx.text, cx, cy - 46 - p * 16);
        }
      }
    } else if (fx.type === 'dust_puff') {
      ctx.fillStyle = isStick ? '#E2E8F0' : 'rgba(255,255,255,0.85)';
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 2.5;
      const spread = p * 38;
      [-1, 0, 1].forEach((k) => {
        ctx.beginPath();
        ctx.arc(cx + k * (18 + spread * 0.5), cy - p * 14, 16 + (1 - p) * 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
    } else if (fx.type === 'sweat_burst') {
      ctx.fillStyle = '#38BDF8';
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 2.5;
      for (let i = -1; i <= 1; i += 2) {
        const sx = cx + i * (26 + p * 32);
        const sy = cy - 20 - p * 28 + p * p * 35;
        ctx.beginPath();
        ctx.arc(sx, sy, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    } else if (fx.type === 'laugh_burst') {
      ctx.fillStyle = isStick ? '#111827' : '#FACC15';
      ctx.font = '800 22px "Hind Siliguri", "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(fx.text || 'হা হা!', cx + Math.sin(p * 8) * 10, cy - 35 - p * 34);
    }

    ctx.restore();
  }
}
