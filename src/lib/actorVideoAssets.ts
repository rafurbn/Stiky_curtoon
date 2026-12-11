import type { HybridAssetItem } from '../types/comic';

export type DirectorAction =
  | 'idle'
  | 'walk'
  | 'run'
  | 'scared_reaction'
  | 'eating'
  | 'angry'
  | 'talking'
  | 'attack'
  | 'sit_lie_down'
  | 'step_back'
  | 'stand_up'
  | 'happy_laugh'
  | 'pointing'
  | 'sit_fall'
  | 'happy';

const ACTOR_VIDEO_FILES: Record<string, Record<DirectorAction, string>> = {
  farhan: {
    idle: 'farhan_idle',
    walk: 'farhan_walk',
    run: 'farhan_run',
    scared_reaction: 'farhan_scared_reaction',
    eating: 'farhan_idle',
    angry: 'farhan_angry',
    talking: 'farhan_talking',
    attack: 'farhan_run',
    sit_lie_down: 'farhan_idle',
    step_back: 'farhan_step_back',
    stand_up: 'farhan_idle',
    happy_laugh: 'farhan_happy_laugh',
    pointing: 'farhan_pointing',
    sit_fall: 'farhan_sit_fall',
    happy: 'farhan_happy_laugh',
  },
  cow: {
    idle: 'cow_idle',
    walk: 'cow_walk',
    run: 'cow_run',
    scared_reaction: 'cow_idle',
    eating: 'cow_eating',
    angry: 'cow_attack',
    talking: 'cow_talking',
    attack: 'cow_attack',
    sit_lie_down: 'cow_sit_lie_down',
    step_back: 'cow_step_back',
    stand_up: 'cow_idle',
    happy_laugh: 'cow_happy',
    pointing: 'cow_walk',
    sit_fall: 'cow_sit_lie_down',
    happy: 'cow_happy',
  },
  goat: {
    idle: 'goat_idle',
    walk: 'goat_walk',
    run: 'goat_run',
    scared_reaction: 'goat_scared',
    eating: 'goat_eating',
    angry: 'goat_angry',
    talking: 'goat_talking',
    attack: 'goat_run',
    sit_lie_down: 'goat_sit_lie_down',
    step_back: 'goat_walk',
    stand_up: 'goat_stand_up',
    happy_laugh: 'goat_talking',
    pointing: 'goat_walk',
    sit_fall: 'goat_sit_lie_down',
    happy: 'goat_walk',
  },
};

const DEFAULT_ACTION: DirectorAction = 'idle';

const ACTOR_SPRITE_FALLBACKS: Partial<
  Record<string, Partial<Record<DirectorAction, string>>>
> = {
  farhan: {
    idle: 'farhan_walk_cycle',
    walk: 'farhan_walk_cycle',
    run: 'farhan_run_cycle',
    scared_reaction: 'farhan_scared_reaction',
    eating: 'farhan_walk_cycle',
    angry: 'farhan_walk_cycle',
    talking: 'farhan_walk_cycle',
    attack: 'farhan_run_cycle',
    sit_lie_down: 'farhan_walk_cycle',
    step_back: 'farhan_walk_cycle',
    stand_up: 'farhan_walk_cycle',
    happy_laugh: 'farhan_walk_cycle',
    pointing: 'farhan_walk_cycle',
    sit_fall: 'farhan_scared_reaction',
    happy: 'farhan_walk_cycle',
  },
};

export function normalizeDirectorAction(action: string | undefined): DirectorAction {
  const normalized = String(action || '').trim().toLowerCase();
  if (/^(happy[_\s-]?laugh|laugh|laughing)$/.test(normalized) || /হাস/.test(normalized)) {
    return 'happy_laugh';
  }
  if (/^(pointing|point|gesture)$/.test(normalized) || /ইশারা|আঙুল/.test(normalized)) {
    return 'pointing';
  }
  if (/^(sit_fall|fall_sit|sit_and_fall|fall|trip)$/.test(normalized) || /আছাড়|ধপাস|পড়ে/.test(normalized)) {
    return 'sit_fall';
  }
  if (/^(happy|cheerful|joyful)$/.test(normalized) || /খুশি|আনন্দিত/.test(normalized)) {
    return 'happy';
  }
  if (/^(walk|walk_in|walking)$/.test(normalized) || /হাঁট|হাট/.test(normalized)) return 'walk';
  if (/^(run|running|flee|fleeing|chase|chasing)$/.test(normalized) || /দৌড়|পালা|ভাগ/.test(normalized)) {
    return 'run';
  }
  if (/^(scared_reaction|scared|shocked)$/.test(normalized) || /ভয়|চমক|অবাক/.test(normalized)) {
    return 'scared_reaction';
  }
  if (/^(eating|eat|graze)$/.test(normalized) || /খা|চর/.test(normalized)) return 'eating';
  if (/^(angry|mad)$/.test(normalized) || /রাগ/.test(normalized)) return 'angry';
  if (/^(talking|talk|speak|moo|bleat)$/.test(normalized) || /কথা|হাম্বা|ডাক/.test(normalized)) {
    return 'talking';
  }
  if (/^(attack|charge|charge_butt)$/.test(normalized) || /আক্রমণ|গুঁতো|গুতো/.test(normalized)) {
    return 'attack';
  }
  if (/^(sit_lie_down|sit|lie_down)$/.test(normalized)) return 'sit_lie_down';
  if (
    /^(step[\s_-]?back(?:wards)?|backstep|retreat)$/.test(normalized) ||
    /পিছনে|পেছনে|পিছিয়ে|পিছিয়ে/.test(normalized)
  ) {
    return 'step_back';
  }
  if (
    /^(stand[\s_-]?up|stand|rise)$/.test(normalized) ||
    /দাঁড়াও|দাঁড়াও|উঠে দাঁড়|উঠে দাঁড়/.test(normalized)
  ) {
    return 'stand_up';
  }
  return DEFAULT_ACTION;
}

export function getActorSpriteFallbackId(
  characterId: string,
  action: string | undefined
): string | undefined {
  return ACTOR_SPRITE_FALLBACKS[characterId.toLowerCase()]?.[normalizeDirectorAction(action)];
}

export function getActorVideoAsset(
  characterId: string,
  action: string | undefined
): HybridAssetItem | undefined {
  const actor = ACTOR_VIDEO_FILES[characterId.toLowerCase()];
  if (!actor) return undefined;

  const animation = actor[normalizeDirectorAction(action)];
  const isCow = characterId.toLowerCase() === 'cow';
  const isGoat = characterId.toLowerCase() === 'goat';
  return {
    id: `actor-video-${animation}`,
    name: `${characterId} ${animation} transparent WebM`,
    keywords: [characterId, animation, 'webm', 'transparent'],
    category: 'sprite_actor',
    format: 'webm',
    source: 'builtin',
    url: `/assets/videos/${animation}.webm`,
    defaultFacing: 1,
    chromaKey: 'none',
    mouthAnchor: isCow
      ? {
          x: animation === 'cow_attack' || animation === 'cow_talking' ? 0.242 : 0.2,
          y: animation === 'cow_attack' || animation === 'cow_talking' ? 0.456 : 0.4,
          widthScale: 0.84,
          heightScale: 0.84,
          skin: '#dc9d97',
        }
      : isGoat
        ? { x: 0.9, y: 0.31, widthScale: 0.84, heightScale: 0.84, skin: '#c99b71' }
        : { x: 0.514, y: 0.222, widthScale: 0.72, heightScale: 0.78, skin: '#aa7152' },
  };
}
