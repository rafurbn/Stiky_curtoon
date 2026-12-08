export type CanonicalActorId = 'farhan' | 'cow' | 'goat';

export interface ActorDictionaryEntry {
  id: CanonicalActorId;
  en: string;
  bn: string;
  label: string;
  shortLabel: string;
  defaultAction: string;
  speechFallback: string;
  aliases: string[];
}

export const ACTOR_DICTIONARY: ActorDictionaryEntry[] = [
  {
    id: 'cow',
    en: 'cow',
    bn: 'গরু',
    label: 'গরু (Cow)',
    shortLabel: 'গরু',
    defaultAction: 'eat',
    speechFallback: 'হাম্বাআআ!',
    aliases: ['cow', 'cows', 'গরু', 'গুরু', 'গাভী', 'ষাঁড়', 'বলদ', 'বাছুর', 'bull', 'cattle', 'হাম্বা', 'hamba'],
  },
  {
    id: 'goat',
    en: 'goat',
    bn: 'ছাগল',
    label: 'ছাগল (Goat)',
    shortLabel: 'ছাগল',
    defaultAction: 'idle',
    speechFallback: 'মে-এ্যা-এ্যা!',
    aliases: ['goat', 'goats', 'ছাগল', 'খাসি', 'বকরি', 'পাঁঠা', 'মে-এ্যা', 'ম্যা', 'meeh'],
  },
  {
    id: 'farhan',
    en: 'farhan',
    bn: 'ফারহান',
    label: 'ফারহান (Farhan)',
    shortLabel: 'ফারহান',
    defaultAction: 'talk',
    speechFallback: 'আরে দেখো দেখো!',
    aliases: [
      'farhan',
      'ফারহান',
      'ফারহান ভাই',
      'farhan bhai',
      'ছেলে',
      'বালক',
      'boy',
      // Legacy silent compatibility aliases
      'rafu',
      'রাফু',
      'রফু',
    ],
  },
];

export const BILINGUAL_DICTIONARY_PAIRS: Array<{
  id: CanonicalActorId;
  en: string;
  bn: string;
  defaultVoiceLabel: string;
}> = [
  { id: 'cow', en: 'cow', bn: 'গরু', defaultVoiceLabel: 'মজার গম্ভীর কণ্ঠ' },
  { id: 'goat', en: 'goat', bn: 'ছাগল', defaultVoiceLabel: 'চিকন কার্টুন কণ্ঠ' },
  { id: 'farhan', en: 'farhan', bn: 'ফারহান', defaultVoiceLabel: 'স্বাভাবিক কার্টুন কণ্ঠ' },
];

export const CANONICAL_ACTOR_IDS: CanonicalActorId[] = ['farhan', 'cow', 'goat'];

export function getActorEntry(id: CanonicalActorId): ActorDictionaryEntry {
  return ACTOR_DICTIONARY.find((entry) => entry.id === id) || ACTOR_DICTIONARY[2];
}

export function getCharacterDisplayName(idOrName?: string | null): string {
  const resolved = resolveCanonicalCharacterId(idOrName);
  if (resolved === 'cow') return 'গরু';
  if (resolved === 'goat') return 'ছাগল';
  return 'ফারহান';
}

export function resolveCanonicalCharacterId(
  idOrName?: string | null,
  fallback: CanonicalActorId = 'farhan'
): CanonicalActorId {
  const raw = String(idOrName || '')
    .trim()
    .toLowerCase();
  if (!raw) return fallback;

  if (
    raw === 'cow' ||
    raw.startsWith('cow_') ||
    /\b(cow|cows|bull|cattle|hamba)\b/i.test(raw) ||
    /(গরু|গুরু|গাভী|ষাঁড়|বলদ|বাছুর|হাম্বা)/.test(raw)
  ) {
    return 'cow';
  }

  if (
    raw === 'goat' ||
    raw.startsWith('goat_') ||
    /\b(goat|goats|meeh)\b/i.test(raw) ||
    /(ছাগল|খাসি|বকরি|পাঁঠা|মে-এ্যা|ম্যা)/.test(raw)
  ) {
    return 'goat';
  }

  if (
    raw === 'farhan' ||
    raw.startsWith('farhan_') ||
    raw.startsWith('rafu') ||
    raw === 'folk' ||
    raw === 'boss' ||
    raw === 'chacha' ||
    raw === 'friend' ||
    /\b(farhan|rafu|folk|boy)\b/i.test(raw) ||
    /(ফারহান|রাফু|রফু|ফোক|ছেলে|বালক)/.test(raw)
  ) {
    return 'farhan';
  }

  return fallback;
}

export function tryResolveActorId(idOrName?: string | null): CanonicalActorId | null {
  const raw = String(idOrName || '')
    .trim()
    .toLowerCase();
  if (!raw) return null;

  if (
    raw === 'cow' ||
    raw.startsWith('cow_') ||
    /\b(cow|cows|bull|cattle|hamba)\b/i.test(raw) ||
    /(গরু|গুরু|গাভী|ষাঁড়|বলদ|বাছুর|হাম্বা)/.test(raw)
  ) {
    return 'cow';
  }

  if (
    raw === 'goat' ||
    raw.startsWith('goat_') ||
    /\b(goat|goats|meeh)\b/i.test(raw) ||
    /(ছাগল|খাসি|বকরি|পাঁঠা|মে-এ্যা)/.test(raw)
  ) {
    return 'goat';
  }

  if (
    raw === 'farhan' ||
    raw.startsWith('farhan_') ||
    raw.startsWith('rafu') ||
    /\b(farhan|rafu|boy)\b/i.test(raw) ||
    /(ফারহান|রাফু|রফু|ছেলে|বালক)/.test(raw)
  ) {
    return 'farhan';
  }

  return null;
}

/**
 * Translates English / Banglish actor keywords (cow -> গরু, goat -> ছাগল, farhan -> ফারহান)
 * cleanly inside scripts so captions, subtitles, and Bengali TTS read smoothly.
 */
export function normalizeScriptActors(input: string): string {
  if (!input) return '';
  let text = String(input);

  // Replace English actor tokens (case-insensitive, word boundary)
  text = text
    .replace(/\b(farhan|rafu)(?:'s|’s)?\b/gi, 'ফারহান')
    .replace(/\b(cows?|cattle|bull)(?:'s|’s)?\b/gi, 'গরু')
    .replace(/\b(goats?)(?:'s|’s)?\b/gi, 'ছাগল');

  // Normalize legacy Bengali alias রাফু / রফু -> ফারহান
  text = text.replace(/(^|[\s,.;:!?'"“”‘’(\[])(রাফু|রফু)(?=$|[\s,.;:!?'"“”‘’)\]-])/g, '$1ফারহান');

  return text;
}

/**
 * Detects which of the 3 actors appear in a snippet of text, ordered by first appearance.
 */
export function detectMentionedActors(text: string): CanonicalActorId[] {
  const src = String(text || '');
  if (!src.trim()) return [];

  const matches: Array<{ id: CanonicalActorId; index: number }> = [];

  const patterns: Array<{ id: CanonicalActorId; regex: RegExp }> = [
    {
      id: 'farhan',
      regex: /(\bfarhan\b|\brafu\b|\bboy\b|ফারহান|রাফু|রফু|ছেলেটি|ছেলে|বালক)/i,
    },
    {
      id: 'cow',
      regex: /(\bcows?\b|\bbull\b|\bcattle\b|\bhamba\b|গরু|গুরু|গাভী|ষাঁড়|বলদ|বাছুর|হাম্বা)/i,
    },
    {
      id: 'goat',
      regex: /(\bgoats?\b|\bmeeh\b|ছাগল|খাসি|বকরি|পাঁঠা|মে-এ্যা)/i,
    },
  ];

  for (const p of patterns) {
    const m = p.regex.exec(src);
    if (m && typeof m.index === 'number') {
      matches.push({ id: p.id, index: m.index });
    }
  }

  matches.sort((a, b) => a.index - b.index);
  return matches.map((m) => m.id);
}

/**
 * Parses speaker prefixes like:
 *   "cow: আমি ঘাস খাচ্ছি"
 *   "গরু: হাম্বা!"
 *   "farhan - চলো পালাই!"
 *   "ছাগল: মে-এ্যা!"
 */
export function parseDialogueSpeaker(line: string): {
  speakerId: CanonicalActorId | null;
  speakerLabel: string | null;
  spokenText: string;
  stageDirections: string;
  hasSpeakerPrefix: boolean;
} {
  const trimmed = String(line || '').trim();
  if (!trimmed) {
    return {
      speakerId: null,
      speakerLabel: null,
      spokenText: '',
      stageDirections: '',
      hasSpeakerPrefix: false,
    };
  }

  const extractInlineStageNotes = (raw: string): { speechClean: string; notes: string } => {
    const captured: string[] = [];
    const cleaned = raw
      .replace(/\(([^()\n]{1,120})\)|\[([^\[\]\n]{1,120})\]/g, (_m, p1, p2) => {
        const note = String(p1 || p2 || '').trim();
        if (note) captured.push(note);
        return ' ';
      })
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^["'“”‘’,;:\-]+|["'“”‘’]+$/g, '')
      .trim();
    return {
      speechClean: normalizeScriptActors(cleaned),
      notes: normalizeScriptActors(captured.join(' ')),
    };
  };

  // Match "Speaker: dialogue" or "Speaker - dialogue" or "Speaker — dialogue"
  const prefixMatch = trimmed.match(
    /^([a-zA-Z\u0980-\u09FF\s]{2,28}?)\s*(?::|：|—|–|\s-\s)\s*(.+)$/
  );
  if (prefixMatch) {
    const rawSpeaker = prefixMatch[1].trim();
    const rest = prefixMatch[2].trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');
    const resolved = tryResolveActorId(rawSpeaker);
    if (resolved) {
      const { speechClean, notes } = extractInlineStageNotes(rest);
      return {
        speakerId: resolved,
        speakerLabel: getCharacterDisplayName(resolved),
        spokenText: speechClean,
        stageDirections: notes,
        hasSpeakerPrefix: true,
      };
    }
  }

  const outerWrapped = trimmed.match(/^\(([^()\n]+)\)$|^\[([^\[\]\n]+)\]$/);
  const { speechClean, notes } = extractInlineStageNotes(trimmed);
  return {
    speakerId: null,
    speakerLabel: null,
    spokenText: outerWrapped ? normalizeScriptActors(String(outerWrapped[1] || outerWrapped[2] || '').trim()) : speechClean,
    stageDirections: outerWrapped
      ? normalizeScriptActors(String(outerWrapped[1] || outerWrapped[2] || '').trim())
      : notes,
    hasSpeakerPrefix: false,
  };
}
