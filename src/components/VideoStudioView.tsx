import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Film,
  Mic,
  Music,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  SlidersHorizontal,
  Square,
  Trash2,
  Upload,
  Volume2,
  Wand2,
} from 'lucide-react';
import type {
  AutomationSettings,
  CharacterKeyframe,
  CharacterKind,
  HybridAssetItem,
  OutfitStyle,
  SavedRenderedVideo,
  VideoCharacterState,
  VideoAspectRatio,
  VideoCamera,
  VideoItem,
  VideoMusicStyle,
  VideoRenderStyle,
  VideoScene,
  VideoSfx,
  VideoSubtitleStyle,
  VideoTheme,
  VideoVoiceEngine,
  VoiceEffectPreset,
} from '../types/comic';
import { STARTER_VIDEOS } from '../lib/defaultVideos';
import {
  getSceneAtTime,
  getVideoDimensions,
  preloadThemeBackgrounds,
  recordVideoFromScript,
  renderVideoFrame,
  type RenderedVideoResult,
} from '../lib/videoRenderer';
import {
  findAssetByIdOrTheme,
  getCachedAssetCatalog,
  getClientCustomAssetSummaries,
  isAudioAssetCategory,
  isVideoAssetFormat,
  preloadScriptAssets,
  refreshAssetCatalog,
  resolveSpriteAssetForCharacter,
  saveUploadedAssetLocally,
  subscribeAssetImageLoads,
} from '../lib/hybridSpriteCatalog';
import { startVideoAudioSession, type AudioSession } from '../lib/videoAudioEngine';
import { prepareLipSyncForScript, subscribeLipSyncUpdates } from '../lib/lipSyncAnalyzer';
import { getRenderedVideoBlobFromVault } from '../lib/videoStorage';
import { BILINGUAL_DICTIONARY_PAIRS } from '../lib/characterDictionary';
import { createCompanionWalkKeyframes } from '../lib/storyboardMotion';

type StoryboardActorId = 'farhan' | 'cow' | 'goat';
type StoryboardMotion =
  | 'stand'
  | 'walk'
  | 'walk_together'
  | 'laugh'
  | 'enter_left'
  | 'enter_right'
  | 'cross_left_to_right'
  | 'cross_right_to_left';
type StoryboardPosition = 'auto' | 'left' | 'center' | 'right';

const STORYBOARD_ACTORS: Array<{ id: StoryboardActorId; en: string; bn: string }> = [
  { id: 'farhan', en: 'farhan', bn: 'ফারহান' },
  { id: 'cow', en: 'cow', bn: 'গরু' },
  { id: 'goat', en: 'goat', bn: 'ছাগল' },
];

interface StoryboardCharacterDraft {
  enabled: boolean;
  speech: string;
  motion: StoryboardMotion;
  startPosition: StoryboardPosition;
  endPosition: StoryboardPosition;
}

interface StoryboardSceneDraft {
  id: number;
  durationSec: number;
  backgroundAssetId: string;
  backgroundDescription: string;
  caption: string;
  captionTargetCharacterId?: StoryboardActorId;
  crossingCount: 1 | 2;
  characters: Record<StoryboardActorId, StoryboardCharacterDraft>;
}

function createStoryboardCharacterDraft(
  enabled = false
): StoryboardCharacterDraft {
  return {
    enabled,
    speech: '',
    motion: 'stand',
    startPosition: 'auto',
    endPosition: 'auto',
  };
}

function createStoryboardSceneDraft(
  id: number,
  backgroundAssetId = 'village'
): StoryboardSceneDraft {
  return {
    id,
    durationSec: 4,
    backgroundAssetId,
    backgroundDescription: '',
    caption: '',
    captionTargetCharacterId: undefined,
    crossingCount: 1,
    characters: {
      farhan: createStoryboardCharacterDraft(true),
      cow: createStoryboardCharacterDraft(true),
      goat: createStoryboardCharacterDraft(),
    },
  };
}

function createConversationStoryTemplate(): StoryboardSceneDraft[] {
  const scene = (
    id: number,
    durationSec: number,
    characters: Partial<Record<StoryboardActorId, StoryboardCharacterDraft>>
  ): StoryboardSceneDraft => {
    const draft = createStoryboardSceneDraft(id, 'village_road');
    draft.durationSec = durationSec;
    draft.characters = {
      farhan: createStoryboardCharacterDraft(),
      cow: createStoryboardCharacterDraft(),
      goat: createStoryboardCharacterDraft(),
      ...characters,
    };
    return draft;
  };

  return [
    scene(1, 3, {
      farhan: {
        ...createStoryboardCharacterDraft(true),
        motion: 'walk',
        startPosition: 'left',
        endPosition: 'center',
      },
      cow: {
        ...createStoryboardCharacterDraft(true),
        endPosition: 'right',
      },
    }),
    scene(2, 3, {
      farhan: {
        ...createStoryboardCharacterDraft(true),
        speech: 'গরু ভাইয়া, চল একসাথে একটু হেঁটে আসি?',
        endPosition: 'left',
      },
      cow: {
        ...createStoryboardCharacterDraft(true),
        endPosition: 'right',
      },
    }),
    scene(3, 2.5, {
      farhan: {
        ...createStoryboardCharacterDraft(true),
        endPosition: 'left',
      },
      cow: {
        ...createStoryboardCharacterDraft(true),
        speech: 'হাম্বা!',
        endPosition: 'right',
      },
    }),
    scene(4, 5, {
      farhan: {
        ...createStoryboardCharacterDraft(true),
        motion: 'walk_together',
      },
      cow: {
        ...createStoryboardCharacterDraft(true),
        motion: 'walk_together',
      },
      goat: {
        ...createStoryboardCharacterDraft(true),
        speech: 'হ্যা হ্যা!',
        motion: 'laugh',
      },
    }),
  ];
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('File read error'));
    reader.readAsDataURL(file);
  });
}

function unlockBrowserAudioOnGesture() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const tmp = new AudioCtx();
    void tmp.resume().finally(() => {
      void tmp.close().catch(() => {});
    });
  } catch {
    // ignore
  }
}

interface VideoStudioViewProps {
  video: VideoItem;
  videos: VideoItem[];
  savedRenderedVideos: SavedRenderedVideo[];
  settings: AutomationSettings;
  onSelectVideo: (video: VideoItem) => void;
  onUpdateVideo: (updated: VideoItem) => void;
  onCreateVideo: (newVideo: VideoItem) => void;
  onSaveRenderedVideo: (video: VideoItem, rendered: RenderedVideoResult) => Promise<SavedRenderedVideo>;
  onDeleteSavedRenderedVideo: (id: string) => Promise<void>;
  onPublishVideo: (
    video: VideoItem,
    rendered: RenderedVideoResult,
    scheduledDate?: Date
  ) => Promise<void>;
}

const PROCEDURAL_THEME_OPTIONS: Array<{ value: VideoTheme; label: string }> = [
  { value: 'tea_stall', label: 'চা-দোকান (রঙিন)' },
  { value: 'rain_storm', label: 'বৃষ্টি ও বজ্রপাত' },
  { value: 'desert_sun', label: 'রোদ ও মরুভূমি' },
  { value: 'office_drama', label: 'অফিস' },
  { value: 'street_night', label: 'রাতের রাস্তা' },
  { value: 'room_door', label: 'ঘরের ভেতর' },
];

const OUTFIT_OPTIONS: Array<{ value: OutfitStyle; label: string }> = [
  { value: 'casual', label: 'সাধারণ টি-শার্ট' },
  { value: 'lungi_panjabi', label: 'লুঙ্গি ও পাঞ্জাবি' },
  { value: 'farmer', label: 'চাষী / গামছা' },
  { value: 'office_suit', label: 'অফিস স্যুট ও টাই' },
  { value: 'student', label: 'ছাত্র পোশাক' },
  { value: 'shopkeeper', label: 'দোকানদার' },
  { value: 'police', label: 'পুলিশ ইউনিফর্ম' },
];

const CAMERA_OPTIONS: Array<{ value: VideoCamera; label: string }> = [
  { value: 'wide', label: 'ওয়াইড শট' },
  { value: 'zoom_left', label: 'বামে জুম' },
  { value: 'zoom_right', label: 'ডানে জুম' },
  { value: 'zoom_center', label: 'মাঝে জুম' },
  { value: 'shake', label: 'কমিক শেক' },
];

const SFX_OPTIONS: Array<{ value: VideoSfx; label: string }> = [
  { value: 'pop', label: 'বাবল পপ' },
  { value: 'dramatic_boom', label: 'ড্রামাটিক বুম' },
  { value: 'punchline', label: 'পাঞ্চলাইন হিট' },
  { value: 'laugh', label: 'হাসি' },
  { value: 'gasp', label: 'চমকানো গ্যাস্প' },
  { value: 'scream_sting', label: 'চিৎকার স্টিং' },
  { value: 'splat_funny', label: 'ফানি স্প্ল্যাট' },
  { value: 'thunder', label: 'বজ্রপাত' },
  { value: 'pour', label: 'পানি ঢালা' },
  { value: 'knock_door', label: 'কড়া নাড়া' },
  { value: 'door_creak', label: 'দরজা খোলা' },
  { value: 'sad_trombone', label: 'স্যাড ট্রম্বোন' },
  { value: 'none', label: 'সাউন্ড ছাড়া' },
];

const VOICE_EFFECT_OPTIONS: Array<{ value: VoiceEffectPreset; label: string }> = [
  { value: 'normal', label: 'স্বাভাবিক ভয়েস' },
  { value: 'panicked', label: 'আতঙ্কিত / চেঁচামেচি' },
  { value: 'dramatic_boss', label: 'ভারী নাটকীয় ভয়েস' },
  { value: 'cartoon_high', label: 'কার্টুন চিকন ভয়েস' },
];

export function VideoStudioView({
  video,
  videos,
  savedRenderedVideos,
  settings,
  onSelectVideo,
  onUpdateVideo,
  onCreateVideo,
  onSaveRenderedVideo,
  onDeleteSavedRenderedVideo,
  onPublishVideo,
}: VideoStudioViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioSessionRef = useRef<AudioSession | null>(null);
  const rafRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [showLipSyncGuide, setShowLipSyncGuide] = useState(false);
  const showLipSyncGuideRef = useRef(showLipSyncGuide);
  showLipSyncGuideRef.current = showLipSyncGuide;

  // Only essential user choices
  const [creationMode, setCreationMode] = useState<
    'storyboard' | 'local_script' | 'custom_script' | 'auto'
  >('storyboard');
  const [styleChoice, setStyleChoice] = useState<'auto' | VideoRenderStyle>('auto');
  const [aspectRatio, setAspectRatio] = useState<VideoAspectRatio>(video.aspectRatio || '9:16');
  const [customScript, setCustomScript] = useState('');
  const [customHint, setCustomHint] = useState('');
  const [storyboardTitle, setStoryboardTitle] = useState('');
  const [storyboardScenes, setStoryboardScenes] = useState<StoryboardSceneDraft[]>([
    createStoryboardSceneDraft(1),
  ]);
  const [generatingBackgroundSceneId, setGeneratingBackgroundSceneId] = useState<number | null>(
    null
  );
  const [selectedSongAssetId, setSelectedSongAssetId] = useState<string>('auto');
  const [selectedBgmAssetId, setSelectedBgmAssetId] = useState<string>('auto');
  const [songPlayMode, setSongPlayMode] = useState<'singing_scenes' | 'whole_video'>(
    'singing_scenes'
  );
  const [isUploadingSong, setIsUploadingSong] = useState(false);

  // Optional hidden advanced controls (for users who want manual fine-tuning)
  const [showAdvancedEditor, setShowAdvancedEditor] = useState(false);
  const modeTouchedRef = useRef(false);

  const [isGenerating, setIsGenerating] = useState(false);
  const [generationFailed, setGenerationFailed] = useState(false);
  const [canFallbackLocal, setCanFallbackLocal] = useState(false);
  const [spriteFilterText, setSpriteFilterText] = useState('');
  const [showAllSprites, setShowAllSprites] = useState(false);
  const [isSynthesizingVoices, setIsSynthesizingVoices] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [renderPct, setRenderPct] = useState(0);
  const [renderStage, setRenderStage] = useState('');
  const [isPublishing, setIsPublishing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [lastRendered, setLastRendered] = useState<
    | (RenderedVideoResult & {
        savedId?: string;
        serverUrl?: string;
        objectUrl?: string;
        filename: string;
      })
    | null
  >(null);
  const [copiedCaption, setCopiedCaption] = useState(false);
  const [recordingKey, setRecordingKey] = useState<string | null>(null);
  const [playingSavedUrl, setPlayingSavedUrl] = useState<{
    id: string;
    url: string;
    title: string;
  } | null>(null);

  const [hybridAssets, setHybridAssets] = useState<HybridAssetItem[]>(() =>
    getCachedAssetCatalog()
  );
  const [assetLoadTick, setAssetLoadTick] = useState(0);

  const totalDuration = video.scenes.reduce((acc, s) => acc + Math.max(1.5, s.durationSec), 0);

  useEffect(() => {
    const unsubscribeAssets = subscribeAssetImageLoads(() => {
      setAssetLoadTick((t) => t + 1);
    });
    const unsubscribeLipSync = subscribeLipSyncUpdates(() => {
      setAssetLoadTick((t) => t + 1);
    });
    preloadThemeBackgrounds().catch(() => {});
    refreshAssetCatalog()
      .then((list) => {
        setHybridAssets(list);
        setAssetLoadTick((t) => t + 1);
      })
      .catch(() => {});
    return () => {
      unsubscribeAssets();
      unsubscribeLipSync();
    };
  }, []);

  useEffect(() => {
    const url = lastRendered?.objectUrl;
    return () => {
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [lastRendered?.objectUrl]);

  useEffect(() => {
    let active = true;
    preloadScriptAssets(video)
      .then(() => {
        if (active) setAssetLoadTick((t) => t + 1);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [video]);

  useEffect(() => {
    setAspectRatio(video.aspectRatio || '9:16');
    setLastRendered(null);
    setElapsedSec(0);
    setIsPlaying(false);
    setGenerationFailed(false);
  }, [video.id]);

  const stopPlayback = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioSessionRef.current) {
      audioSessionRef.current.stop();
      audioSessionRef.current = null;
    }
    setIsPlaying(false);
  }, []);

  useEffect(() => {
    return () => {
      stopPlayback();
    };
  }, [stopPlayback]);

  // Paint frame whenever elapsedSec, video, or loaded hybrid assets change while paused
  useEffect(() => {
    if (isPlaying) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dims = getVideoDimensions(video.aspectRatio);
    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      renderVideoFrame(ctx, video, settings, elapsedSec, false, showLipSyncGuide);
    }
  }, [video, settings, elapsedSec, isPlaying, assetLoadTick, showLipSyncGuide]);

  useEffect(() => {
    const hasCustomAudio = video.scenes.some((sc) =>
      sc.characters.some((ch) =>
        Boolean(ch.customAudioDataUrl || ch.customAudioUrl || ch.customAudioAssetId)
      )
    );
    if ((video.voiceClips && video.voiceClips.length > 0) || hasCustomAudio) {
      prepareLipSyncForScript(video).catch(() => {});
    }
  }, [video.id, video.voiceClips, video.scenes]);

  const needsVoiceSynthesis = (target: VideoItem): boolean => {
    if (target.voiceEngine === 'none') return false;
    const existing = Array.isArray(target.voiceClips) ? target.voiceClips : [];
    for (let sIdx = 0; sIdx < target.scenes.length; sIdx++) {
      const sc = target.scenes[sIdx];
      for (let cIdx = 0; cIdx < sc.characters.length; cIdx++) {
        const ch = sc.characters[cIdx];
        if (ch.customAudioDataUrl || ch.customAudioUrl || ch.customAudioAssetId) continue;
        const speech = (ch.speech || '').trim();
        if (!speech) continue;
        const matched = existing.find(
          (c) => c.sceneIndex === sIdx && c.charIndex === cIdx && c.text.trim() === speech
        );
        if (!matched) return true;
      }
    }
    return false;
  };

  const handleSynthesizeVoicesForScript = async (
    targetScript: VideoItem,
    engineOverride?: VideoVoiceEngine
  ): Promise<VideoItem> => {
    const engine = engineOverride || targetScript.voiceEngine || 'auto';
    setIsSynthesizingVoices(true);
    try {
      const res = await fetch('/api/video/synthesize-voices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scenes: targetScript.scenes,
          voiceEngine: engine,
          timelineEvents: targetScript.timelineEvents || [],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'ভয়েস তৈরি করা যায়নি।');

      const nextScenes = Array.isArray(data.scenes) ? data.scenes : targetScript.scenes;
      const nextDuration = Number(
        nextScenes
          .reduce((acc: number, s: VideoScene) => acc + Math.max(1.5, s.durationSec), 0)
          .toFixed(1)
      );
      const updated: VideoItem = {
        ...targetScript,
        voiceEngine: engine,
        scenes: nextScenes,
        totalDurationSec: nextDuration,
        voiceClips: Array.isArray(data.voiceClips) ? data.voiceClips : [],
        timelineEvents: Array.isArray(data.timelineEvents)
          ? data.timelineEvents
          : targetScript.timelineEvents || [],
      };
      onUpdateVideo(updated);
      return updated;
    } finally {
      setIsSynthesizingVoices(false);
    }
  };

  const updateStoryboardScene = (
    sceneId: number,
    updater: (scene: StoryboardSceneDraft) => StoryboardSceneDraft
  ) => {
    setStoryboardScenes((current) =>
      current.map((scene) => (scene.id === sceneId ? updater(scene) : scene))
    );
  };

  const updateStoryboardActor = (
    sceneId: number,
    actorId: StoryboardActorId,
    patch: Partial<StoryboardCharacterDraft>
  ) => {
    updateStoryboardScene(sceneId, (scene) => {
      const characters = {
        ...scene.characters,
        [actorId]: { ...scene.characters[actorId], ...patch },
      };
      return {
        ...scene,
        characters,
        captionTargetCharacterId:
          patch.enabled === false && scene.captionTargetCharacterId === actorId
            ? undefined
            : scene.captionTargetCharacterId,
      };
    });
  };

  const addStoryboardScene = () => {
    setStoryboardScenes((current) => {
      const previous = current[current.length - 1];
      const next = createStoryboardSceneDraft(
        (previous?.id || 0) + 1,
        previous?.backgroundAssetId || 'village'
      );
      if (previous) {
        STORYBOARD_ACTORS.forEach(({ id }) => {
          next.characters[id] = {
            ...previous.characters[id],
            speech: '',
            motion: 'stand',
          };
        });
      }
      return [...current, next];
    });
  };

  const loadConversationStoryTemplate = () => {
    if (
      !window.confirm(
        'বর্তমান দৃশ্যগুলো বদলে ফারহান, গরু ও ছাগলের নমুনা গল্প বসাবেন?'
      )
    ) {
      return;
    }

    setStoryboardTitle('ফারহান, গরু ও ছাগলের হাঁটাহাঁটি');
    setStoryboardScenes(createConversationStoryTemplate());
    setStatusMsg({
      type: 'ok',
      text: 'গল্পটি ৪টি ধারাবাহিক দৃশ্যে সাজানো হয়েছে। প্রিভিউ তৈরির আগে সংলাপ ও দৃশ্য সম্পাদনা করতে পারেন।',
    });
  };

  const removeStoryboardScene = (sceneId: number) => {
    setStoryboardScenes((current) =>
      current.length > 1 ? current.filter((scene) => scene.id !== sceneId) : current
    );
  };

  const handleGenerateStoryboardBackground = async (scene: StoryboardSceneDraft) => {
    const prompt = scene.backgroundDescription.trim();
    if (!prompt) {
      setStatusMsg({ type: 'err', text: 'আগে পটভূমির বর্ণনা লিখুন।' });
      return;
    }

    setGeneratingBackgroundSceneId(scene.id);
    setStatusMsg(null);
    try {
      const response = await fetch('/api/assets/generate-svg', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          category: 'background',
          name: prompt.slice(0, 40),
          saveToLibrary: true,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(
          typeof data.error === 'string' ? data.error : 'পটভূমি তৈরি করা যায়নি।'
        );
      }
      const generatedAsset = data.asset;
      if (
        !generatedAsset ||
        typeof generatedAsset.id !== 'string' ||
        typeof generatedAsset.name !== 'string' ||
        !Array.isArray(generatedAsset.keywords) ||
        !generatedAsset.keywords.every((keyword: unknown) => typeof keyword === 'string') ||
        generatedAsset.category !== 'background' ||
        generatedAsset.format !== 'svg' ||
        generatedAsset.source !== 'ai_generated' ||
        typeof generatedAsset.url !== 'string' ||
        typeof data.svg !== 'string' ||
        !data.svg
      ) {
        throw new Error('পটভূমি তৈরি হয়েছে, কিন্তু ব্যবহারযোগ্য asset পাওয়া যায়নি।');
      }

      const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.svg)}`;
      await saveUploadedAssetLocally(generatedAsset, svgDataUrl);
      const refreshedAssets = await refreshAssetCatalog();
      setHybridAssets(refreshedAssets);
      updateStoryboardScene(scene.id, (current) => ({
        ...current,
        backgroundAssetId: generatedAsset.id,
      }));
      setStatusMsg({
        type: 'ok',
        text: `“${generatedAsset.name || 'নতুন পটভূমি'}” তৈরি করে লাইব্রেরিতে যোগ করা হয়েছে।`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'পটভূমি তৈরি করা যায়নি।',
      });
    } finally {
      setGeneratingBackgroundSceneId(null);
    }
  };

  const handleCreateStoryboardVideo = async () => {
    const emptyScene = storyboardScenes.find(
      (scene) => !Object.values(scene.characters).some((actor) => actor.enabled)
    );
    if (emptyScene) {
      setStatusMsg({
        type: 'err',
        text: `দৃশ্য ${emptyScene.id}-এ অন্তত একটি চরিত্র বেছে নিন।`,
      });
      return;
    }

    setIsGenerating(true);
    setStatusMsg(null);
    stopPlayback();

    const positionX = (position: StoryboardPosition, fallback: number) => {
      if (position === 'left') return 0.28;
      if (position === 'center') return 0.5;
      if (position === 'right') return 0.72;
      return fallback;
    };

    const scenes: VideoScene[] = storyboardScenes.map((draft, sceneIndex) => {
      const actorIds = STORYBOARD_ACTORS.map(({ id }) => id).filter(
        (id) => draft.characters[id].enabled
      );
      const defaultSlots =
        actorIds.length === 1
          ? [0.5]
          : actorIds.length === 2
            ? [0.28, 0.72]
            : [0.17, 0.5, 0.83];
      const walkingTogetherIds = actorIds.filter(
        (actorId) => draft.characters[actorId].motion === 'walk_together'
      );
      const characters: VideoCharacterState[] = actorIds.map((actorId, actorIndex) => {
        const actorDraft = draft.characters[actorId];
        const baseX = defaultSlots[actorIndex] ?? 0.5;
        const targetX = positionX(actorDraft.endPosition, baseX);
        const startX = positionX(
          actorDraft.startPosition,
          actorDraft.motion === 'walk'
            ? Math.max(0.08, Math.min(0.92, targetX + (targetX <= 0.5 ? -0.18 : 0.18)))
            : baseX
        );
        const scale = actorIds.length === 3 ? 0.86 : 1;
        let action = actorDraft.speech.trim() ? 'talk' : 'idle';
        let expression: VideoCharacterState['expression'] = 'happy';
        let keyframes: CharacterKeyframe[];

        if (actorDraft.motion === 'laugh') {
          action = 'laugh';
          expression = 'laughing';
          const x = actorDraft.endPosition === 'auto' ? baseX : targetX;
          const facing: 1 | -1 = x <= 0.5 ? 1 : -1;
          keyframes = [
            { t: 0, x, y: 0, facing, scale },
            { t: 1, x, y: 0, facing, scale },
          ];
        } else if (actorDraft.motion === 'walk_together') {
          action = 'walk';
          keyframes = createCompanionWalkKeyframes(
            walkingTogetherIds.indexOf(actorId),
            walkingTogetherIds.length
          );
        } else if (actorDraft.motion === 'walk') {
          action = 'walk';
          const direction: 1 | -1 = targetX >= startX ? 1 : -1;
          keyframes = [
            { t: 0, x: startX, y: 0, facing: direction, scale },
            { t: 1, x: targetX, y: 0, facing: direction, scale },
          ];
        } else if (actorDraft.motion === 'enter_left' || actorDraft.motion === 'enter_right') {
          action = 'walk_in';
          const enteringFromLeft = actorDraft.motion === 'enter_left';
          keyframes = [
            {
              t: 0,
              x: enteringFromLeft ? -0.08 : 1.08,
              y: 0,
              facing: enteringFromLeft ? 1 : -1,
              scale,
            },
            {
              t: 1,
              x: targetX,
              y: 0,
              facing: enteringFromLeft ? 1 : -1,
              scale,
            },
          ];
        } else if (
          actorDraft.motion === 'cross_left_to_right' ||
          actorDraft.motion === 'cross_right_to_left'
        ) {
          action = 'walk';
          const leftToRight = actorDraft.motion === 'cross_left_to_right';
          const laneOffset = (actorIndex - (actorIds.length - 1) / 2) * 0.16;
          const pathStart = leftToRight ? -0.12 : 1.12;
          const pathEnd = leftToRight ? 1.12 : -0.12;
          keyframes = Array.from({ length: draft.crossingCount + 1 }, (_, step) => {
            const atEnd = step % 2 === 1;
            const previousX =
              step > 0
                ? (step - 1) % 2 === 1
                  ? pathEnd + laneOffset
                  : pathStart + laneOffset
                : pathStart + laneOffset;
            const x = (atEnd ? pathEnd : pathStart) + laneOffset;
            return {
              t: step / draft.crossingCount,
              x,
              y: 0,
              facing: (x >= previousX ? 1 : -1) as 1 | -1,
              scale,
            };
          });
        } else {
          const x = actorDraft.endPosition === 'auto' ? baseX : targetX;
          const facing: 1 | -1 = x <= 0.5 ? 1 : -1;
          keyframes = [
            { t: 0, x, y: 0, facing, scale },
            { t: 1, x, y: 0, facing, scale },
          ];
        }

        return {
          id: actorId,
          name: BILINGUAL_DICTIONARY_PAIRS.find((actor) => actor.id === actorId)?.bn || actorId,
          side: targetX < 0.36 ? 'left' : targetX > 0.64 ? 'right' : 'center',
          expression,
          action,
          prop: 'none',
          speech: actorDraft.speech.trim(),
          kind: 'sprite_actor',
          keyframes,
        };
      });

      const background = findAssetByIdOrTheme(draft.backgroundAssetId);
      return {
        sceneIndex,
        durationSec: Math.max(2, Math.min(12, draft.durationSec)),
        theme: (background?.id || draft.backgroundAssetId || 'village') as VideoTheme,
        backgroundAssetId: background?.id || draft.backgroundAssetId || 'village',
        backgroundDescription: draft.backgroundDescription.trim() || undefined,
        camera: 'wide',
        sfx: 'none',
        captionTop: draft.caption.trim() || undefined,
        captionTargetCharacterId:
          draft.caption.trim() && draft.captionTargetCharacterId
            ? draft.captionTargetCharacterId
            : undefined,
        parallax: characters.some((character) => character.action === 'walk') ? 0.08 : 0,
        effects: actorIds.flatMap((actorId, actorIndex) =>
          draft.characters[actorId].motion === 'laugh'
            ? [
                {
                  t: 0.14,
                  duration: 0.8,
                  type: 'laugh_burst' as const,
                  x: 0.5,
                  y: 0.4,
                  text: 'হা হা!',
                  targetCharIndex: actorIndex,
                },
              ]
            : []
        ),
        characters,
      };
    });

    const title = storyboardTitle.trim() || 'নতুন বাংলা কার্টুন';
    const createdVideo: VideoItem = {
      id: `vid_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      title,
      hookBanner: title,
      category: 'নিজে সাজানো গল্প',
      renderStyle: styleChoice === 'auto' ? 'cartoon_2d' : styleChoice,
      aspectRatio,
      musicStyle: 'none',
      totalDurationSec: Number(
        scenes.reduce((total, scene) => total + scene.durationSec, 0).toFixed(1)
      ),
      scenes,
      fbCaption: `${title} #BanglaCartoon`,
      createdAt: new Date().toISOString(),
      seed: Math.floor(Math.random() * 900000) + 100000,
      voiceEngine: 'auto',
      engineUsed: 'local_script',
      storyArc: scenes.length <= 3 ? 'quick_short' : 'viral_story',
      subtitleStyle: 'reels_bold',
      status: 'draft',
    };

    try {
      await preloadScriptAssets(createdVideo);
      await prepareLipSyncForScript(createdVideo);
      onCreateVideo(createdVideo);
      setStatusMsg({
        type: 'ok',
        text: `${scenes.length}টি দৃশ্য তৈরি হয়েছে। ডান পাশের প্রিভিউ দেখে ভিডিও চালান বা রেন্ডার করুন।`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'দৃশ্যগুলো প্রস্তুত করা যায়নি।',
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const startPlayback = async (fromSec = elapsedSec) => {
    unlockBrowserAudioOnGesture();
    stopPlayback();

    let workingVideo = video;
    if (needsVoiceSynthesis(video)) {
      setStatusMsg({
        type: 'ok',
        text: 'স্ক্রিপ্ট অনুযায়ী লাউড বাংলা ভয়েস ও লিপ-সিংক তৈরি হচ্ছে...',
      });
      try {
        workingVideo = await handleSynthesizeVoicesForScript(video, video.voiceEngine || 'auto');
        setStatusMsg(null);
      } catch (err) {
        setStatusMsg({
          type: 'err',
          text: err instanceof Error ? err.message : 'ভয়েস তৈরি করা যায়নি, সাউন্ড ইফেক্টসহ চলছে।',
        });
      }
    }

    await Promise.all([
      prepareLipSyncForScript(workingVideo).catch(() => {}),
      preloadScriptAssets(workingVideo).catch(() => {}),
    ]);

    const workingTotalDuration = workingVideo.scenes.reduce(
      (acc, s) => acc + Math.max(1.5, s.durationSec),
      0
    );
    const startAt = fromSec >= workingTotalDuration - 0.1 ? 0 : fromSec;
    setElapsedSec(startAt);
    setIsPlaying(true);

    try {
      const session = await startVideoAudioSession(workingVideo, startAt, false);
      audioSessionRef.current = session;
      if ((session.failedCustomAudioCount || 0) > 0 && (session.activeCustomAudioCount || 0) === 0) {
        setStatusMsg({
          type: 'err',
          text: 'যুক্ত করা অডিও/গান ফাইলটি পাওয়া যায়নি বা ডিকোড হয়নি — অনুগ্রহ করে MP3 গানটি আবার আপলোড করুন।',
        });
      }
    } catch {
      // Ignore audio block if autoplay prevented
    }

    const startWall = performance.now();
    const tick = () => {
      const nowElapsed = audioSessionRef.current
        ? audioSessionRef.current.getCurrentTime()
        : Math.max(0, startAt + (performance.now() - startWall) / 1000);
      const canvas = canvasRef.current;
      if (canvas) {
        const dims = getVideoDimensions(workingVideo.aspectRatio);
        if (canvas.width !== dims.width || canvas.height !== dims.height) {
          canvas.width = dims.width;
          canvas.height = dims.height;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          renderVideoFrame(
            ctx,
            workingVideo,
            settings,
            Math.min(nowElapsed, workingTotalDuration - 0.01),
            true,
            showLipSyncGuideRef.current
          );
        }
      }

      if (nowElapsed >= workingTotalDuration) {
        setElapsedSec(0);
        stopPlayback();
        return;
      }
      setElapsedSec(nowElapsed);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const handleGenerateVideo = async (
    modeOverride?: 'local_script' | 'custom_script' | 'auto'
  ) => {
    const activeMode =
      modeOverride === 'local_script' || modeOverride === 'custom_script' || modeOverride === 'auto'
        ? modeOverride
        : creationMode;

    if (modeOverride && activeMode !== creationMode) {
      modeTouchedRef.current = true;
      setCreationMode(activeMode);
    }

    if (
      (activeMode === 'local_script' || activeMode === 'custom_script') &&
      !customScript.trim()
    ) {
      setStatusMsg({
        type: 'err',
        text: 'অনুগ্রহ করে আপনার গল্প বা সংলাপটি নিচের বক্সে লিখুন, অথবা "অটো গল্প" বেছে নিন।',
      });
      return;
    }

    stopPlayback();
    setIsGenerating(true);
    setGenerationFailed(false);
    setCanFallbackLocal(false);
    setStatusMsg(null);
    setLastRendered(null);

    try {
      await refreshAssetCatalog().catch(() => {});
      const clientCustomAssets = getClientCustomAssetSummaries();
      const res = await fetch('/api/generate-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: activeMode,
          customScript:
            activeMode === 'local_script' || activeMode === 'custom_script'
              ? customScript
              : '',
          customHint: activeMode === 'auto' ? customHint : '',
          renderStyle: styleChoice,
          aspectRatio,
          dialogueMode: 'bangla',
          recentTitles: videos.slice(0, 8).map((v) => v.title),
          clientCustomAssets,
          selectedSongAssetId,
          selectedBgmAssetId,
          songPlayMode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setCanFallbackLocal(Boolean(data?.canUseLocalScript) || activeMode !== 'local_script');
        throw new Error(data.error || 'ভিডিও তৈরি করা যায়নি।');
      }

      const newVideo: VideoItem = {
        ...data,
        status: 'draft',
        voiceEngine: 'auto',
      };
      const freshAssets = await refreshAssetCatalog().catch(() => hybridAssets);
      setHybridAssets(freshAssets);
      await preloadScriptAssets(newVideo).catch(() => {});
      await prepareLipSyncForScript(newVideo).catch(() => {});
      setAssetLoadTick((t) => t + 1);
      onCreateVideo(newVideo);

      const engineTag =
        newVideo.engineUsed === 'ai' ? 'AI ডিরেক্টর' : 'লোকাল স্ক্রিপ্ট ডিরেক্টর';
      setStatusMsg({
        type: 'ok',
        text: `${engineTag} স্ক্রিপ্ট অনুযায়ী দৃশ্য সাজিয়েছে! এখন লাউড বাংলা ভয়েস ও লিপ-সিংক তৈরি হচ্ছে...`,
      });
      await handleSynthesizeVoicesForScript(newVideo, 'auto');

      const songNote = data.attachedSongName
        ? ` · গান যুক্ত হয়েছে: "${data.attachedSongName}"`
        : data.customBgmName
          ? ` · BGM যুক্ত হয়েছে: "${data.customBgmName}"`
          : '';
      setStatusMsg({
        type: 'ok',
        text: `সবকিছু প্রস্তুত (${engineTag})! এখন Play চাপুন অথবা MP4 হিসেবে সেইভ করুন${songNote}।`,
      });
    } catch (err) {
      setGenerationFailed(true);
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'ভিডিও তৈরি ব্যর্থ হয়েছে।',
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const handleRenderAndSave = async () => {
    unlockBrowserAudioOnGesture();
    stopPlayback();
    setIsRecording(true);
    setRenderPct(0);
    setRenderStage('প্রস্তুত হচ্ছে...');
    setStatusMsg(null);

    try {
      let workingVideo = video;
      if (needsVoiceSynthesis(video)) {
        setRenderStage('বাংলা AI ডাবিং তৈরি হচ্ছে...');
        workingVideo = await handleSynthesizeVoicesForScript(video, video.voiceEngine || 'auto');
      }

      const rendered = await recordVideoFromScript(workingVideo, settings, (pct, label) => {
        setRenderPct(pct);
        if (label) setRenderStage(label);
      });

      const savedMeta = await onSaveRenderedVideo(workingVideo, rendered);
      const ext = savedMeta.mimeType?.includes('mp4') ? 'mp4' : rendered.extension;
      const filename = `${savedMeta.id || `rafu-folk-${Date.now()}`}.${ext}`;
      const objectUrl = URL.createObjectURL(rendered.blob);

      setLastRendered({
        ...rendered,
        savedId: savedMeta.id,
        serverUrl: savedMeta.serverUrl,
        objectUrl,
        filename,
      });

      setStatusMsg({
        type: 'ok',
        text: `ভিডিও রেন্ডার হয়ে স্থায়ীভাবে সেইভ হয়েছে (${(rendered.blob.size / (1024 * 1024)).toFixed(2)} MB · ${ext.toUpperCase()})! নিচের "MP4 ডাউনলোড" বাটনে চাপুন।`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'ভিডিও রেন্ডার করা যায়নি।',
      });
    } finally {
      setIsRecording(false);
    }
  };

  const handleDownloadBlob = (blob: Blob, filename: string) => {
    if (!blob || blob.size === 0) {
      setStatusMsg({ type: 'err', text: 'ভিডিও ফাইলটি খালি হওয়ায় ডাউনলোড করা যায়নি।' });
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  const persistAudioAsset = async (
    file: File,
    category: 'audio_song' | 'audio_bgm' = 'audio_song'
  ): Promise<{ asset: HybridAssetItem; dataUrl: string }> => {
    const cleanName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || file.name;
    const dataUrl = await readFileAsDataUrl(file);
    let savedAsset: HybridAssetItem | null = null;

    try {
      const form = new FormData();
      form.append('file', file);
      form.append('name', cleanName);
      form.append('category', category);
      form.append('keywords', cleanName);
      const res = await fetch('/api/assets/upload', { method: 'POST', body: form });
      if (res.ok) {
        const data = await res.json();
        if (data?.asset) savedAsset = data.asset as HybridAssetItem;
      }
    } catch {
      // Fallback to local vault below
    }

    if (!savedAsset) {
      const extLow = (file.name.split('.').pop() || 'mp3').toLowerCase();
      const fmt: HybridAssetItem['format'] =
        extLow === 'wav' || extLow === 'ogg' || extLow === 'm4a' ? extLow : 'mp3';
      savedAsset = {
        id: `song_${Date.now().toString(36)}`,
        name: cleanName,
        keywords: cleanName.toLowerCase().split(/[\s,_\-।()]+/).filter((w) => w.length >= 2),
        category,
        format: fmt,
        source: 'uploaded',
        url: dataUrl,
        createdAt: new Date().toISOString(),
      };
    }

    await saveUploadedAssetLocally(savedAsset, dataUrl);
    const fresh = await refreshAssetCatalog().catch(() => getCachedAssetCatalog());
    setHybridAssets(fresh);
    return { asset: savedAsset, dataUrl };
  };

  const handleQuickUploadStudioSong = async (
    file: File | undefined,
    category: 'audio_song' | 'audio_bgm' = 'audio_song'
  ) => {
    if (!file) return;
    stopPlayback();
    setIsUploadingSong(true);
    setStatusMsg(null);
    try {
      const { asset, dataUrl } = await persistAudioAsset(file, category);
      if (category === 'audio_song') {
        setSelectedSongAssetId(asset.id);
      } else {
        setSelectedBgmAssetId(asset.id);
      }
      // Also attach right away to current preview project's BGM if in whole_video or Scene 0 lead if singing
      if (category === 'audio_bgm' || songPlayMode === 'whole_video') {
        onUpdateVideo({
          ...video,
          customBgmAssetId: asset.id,
          customBgmUrl: asset.url || dataUrl,
          customBgmName: asset.name,
        });
      }
      setStatusMsg({
        type: 'ok',
        text: `গান ("${asset.name}") লাইব্রেরিতে সেইভ ও নির্বাচিত হয়েছে! এখন নতুন ভিডিও তৈরি করুন বা প্লে করুন।`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'অডিও ফাইল আপলোড করা যায়নি।',
      });
    } finally {
      setIsUploadingSong(false);
    }
  };

  const handleUploadCustomAudio = async (
    sceneIdx: number,
    charIdx: number,
    file: File | undefined
  ) => {
    if (!file) return;
    stopPlayback();
    try {
      const { asset, dataUrl } = await persistAudioAsset(file, 'audio_song');
      setSelectedSongAssetId(asset.id);
      const nextScenes = video.scenes.map((sc, sI) =>
        sI === sceneIdx
          ? {
              ...sc,
              characters: sc.characters.map((ch, cI) =>
                cI === charIdx
                  ? {
                      ...ch,
                      customAudioDataUrl: dataUrl,
                      customAudioAssetId: asset.id,
                      customAudioUrl: asset.url,
                    }
                  : ch
              ),
            }
          : sc
      );
      const updated: VideoItem = { ...video, scenes: nextScenes };
      onUpdateVideo(updated);
      await prepareLipSyncForScript(updated).catch(() => {});
      setStatusMsg({
        type: 'ok',
        text: `অডিও ("${asset.name}") দৃশ্য ${sceneIdx + 1}-এ যুক্ত ও স্টুডিওতে সংরক্ষিত হয়েছে! নতুন কার্টুনেও এটি ব্যবহার করতে পারবেন।`,
      });
    } catch {
      setStatusMsg({
        type: 'err',
        text: 'অডিও ফাইল পড়া যায়নি। অনুগ্রহ করে .mp3 বা .wav ফাইল দিন।',
      });
    }
  };

  const toggleMicRecording = async (sceneIdx: number, charIdx: number) => {
    const key = `${sceneIdx}-${charIdx}`;
    if (recordingKey === key && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setRecordingKey(null);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks: BlobPart[] = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: 'audio/webm' });
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || '');
          const nextScenes = video.scenes.map((sc, sI) =>
            sI === sceneIdx
              ? {
                  ...sc,
                  characters: sc.characters.map((ch, cI) =>
                    cI === charIdx ? { ...ch, customAudioDataUrl: dataUrl } : ch
                  ),
                }
              : sc
          );
          onUpdateVideo({ ...video, scenes: nextScenes });
          setStatusMsg({ type: 'ok', text: 'আপনার ভয়েস রেকর্ড সফলভাবে যুক্ত হয়েছে!' });
        };
        reader.readAsDataURL(blob);
      };
      mediaRecorderRef.current = rec;
      rec.start();
      setRecordingKey(key);
    } catch {
      setStatusMsg({
        type: 'err',
        text: 'মাইক্রোফোন অনুমতি পাওয়া যায়নি। ব্রাউজার সেটিংস চেক করুন।',
      });
    }
  };

  const handlePlaySavedItem = async (item: SavedRenderedVideo) => {
    if (playingSavedUrl?.id === item.id) {
      setPlayingSavedUrl(null);
      return;
    }
    const localBlob = await getRenderedVideoBlobFromVault(item.id);
    if (localBlob) {
      const url = URL.createObjectURL(localBlob);
      setPlayingSavedUrl({ id: item.id, url, title: item.title });
      return;
    }
    if (item.serverUrl) {
      setPlayingSavedUrl({ id: item.id, url: item.serverUrl, title: item.title });
    }
  };

  const handleDownloadSavedItem = async (item: SavedRenderedVideo) => {
    const ext = item.mimeType?.includes('mp4') ? 'mp4' : 'webm';
    const localBlob = await getRenderedVideoBlobFromVault(item.id);
    if (localBlob && localBlob.size > 0) {
      handleDownloadBlob(localBlob, `${item.id}.${ext}`);
      return;
    }
    if (item.serverUrl) {
      const a = document.createElement('a');
      a.href = `${item.serverUrl}?download=1`;
      a.download = `${item.id}.${ext}`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } else {
      setStatusMsg({ type: 'err', text: 'সংরক্ষিত ভিডিও ফাইলটি পাওয়া যায়নি।' });
    }
  };

  const currentSceneInfo = getSceneAtTime(video, elapsedSec);

  return (
    <div className="space-y-6">
      {/* Clean Top Studio Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            স্বাধীন কার্টুন ভিডিও স্টুডিও
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            দৃশ্য, চরিত্র, সংলাপ ও পটভূমি সাজিয়ে নিজের কার্টুন তৈরি করুন
          </p>
        </div>

        {/* Essential Option 1: Aspect Ratio */}
        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => {
              setAspectRatio('9:16');
              onUpdateVideo({ ...video, aspectRatio: '9:16' });
            }}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              aspectRatio === '9:16'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            ৯:১৬ Reels / Shorts
          </button>
          <button
            type="button"
            onClick={() => {
              setAspectRatio('1:1');
              onUpdateVideo({ ...video, aspectRatio: '1:1' });
            }}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              aspectRatio === '1:1'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            ১:১ বর্গাকার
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

      {/* Main 2-Column Studio Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* LEFT: Minimal Freeform Creator + Simple Dialogue Review */}
        <div className="space-y-6 lg:col-span-7">
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            {/* Creation Mode Tabs + Essential Style Switch */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => {
                    modeTouchedRef.current = true;
                    setCreationMode('storyboard');
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    creationMode === 'storyboard'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  দৃশ্য ধরে সাজান
                </button>
                <button
                  type="button"
                  onClick={() => {
                    modeTouchedRef.current = true;
                    setCreationMode('local_script');
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    creationMode === 'local_script'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  ডিরেক্ট স্ক্রিপ্ট (AI ছাড়া)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    modeTouchedRef.current = true;
                    setCreationMode('custom_script');
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    creationMode === 'custom_script'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  AI স্ক্রিপ্ট (ঐচ্ছিক)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    modeTouchedRef.current = true;
                    setCreationMode('auto');
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    creationMode === 'auto'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  অটো গল্প (AI/লোকাল)
                </button>
              </div>

              {/* Essential Option 2: Visual Style (Auto / B&W / Color) */}
              <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setStyleChoice('auto')}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    styleChoice === 'auto'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  অটো স্টাইল
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStyleChoice('stick_meme');
                    onUpdateVideo({
                      ...video,
                      renderStyle: 'stick_meme',
                      subtitleStyle: 'meme_clean',
                    });
                  }}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    styleChoice === 'stick_meme'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  সাদাকালো
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStyleChoice('cartoon_2d');
                    onUpdateVideo({
                      ...video,
                      renderStyle: 'cartoon_2d',
                      subtitleStyle: 'reels_bold',
                    });
                  }}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    styleChoice === 'cartoon_2d'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  রঙিন
                </button>
              </div>
            </div>

            {creationMode !== 'storyboard' && (
              /* Bilingual 3-Character Actor Dictionary Bar */
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-700">
                  মাত্র ৩ চরিত্র · বাংলা/English ডিকশনারি (ক্লিক করলে স্ক্রিপ্টে যোগ হবে):
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {BILINGUAL_DICTIONARY_PAIRS.map((pair) => (
                    <button
                      key={pair.id}
                      type="button"
                      onClick={() => {
                        const insertToken = `${pair.bn}: `;
                        if (creationMode !== 'auto') {
                          setCustomScript((prev) =>
                            prev.trim()
                              ? `${prev.trimEnd()}\n${insertToken}`
                              : insertToken
                          );
                        } else {
                          setCustomHint((prev) =>
                            prev.trim() ? `${prev.trimEnd()} ${pair.bn}` : pair.bn
                          );
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:border-slate-500 hover:bg-slate-100 whitespace-nowrap"
                    >
                      <span className="font-mono-tabular text-slate-500">{pair.en}</span>
                      <span className="text-slate-400">=</span>
                      <span>{pair.bn}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {creationMode === 'storyboard' ? (
              <div className="space-y-4">
                <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3">
                  <label className="mb-1 block text-xs font-bold text-indigo-950">
                    ভিডিওর নাম
                  </label>
                  <input
                    type="text"
                    value={storyboardTitle}
                    onChange={(event) => setStoryboardTitle(event.target.value)}
                    placeholder="যেমন: ফারহান ও গরুর হাঁটা"
                    className="w-full rounded-md border border-indigo-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400"
                  />
                  <p className="mt-1.5 text-[11px] text-indigo-800">
                    প্রতিটি দৃশ্য আলাদাভাবে সাজান। তৈরি হলে ডান পাশের প্রিভিউতে দেখে ভিডিও রেন্ডার করুন।
                  </p>
                  <button
                    type="button"
                    onClick={loadConversationStoryTemplate}
                    className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-indigo-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-indigo-900 hover:bg-indigo-100"
                  >
                    <Film className="h-3.5 w-3.5" />
                    ফারহান–গরু–ছাগলের নমুনা গল্প বসান
                  </button>
                  <p className="mt-1 text-[10px] text-indigo-700">
                    বর্তমান দৃশ্যগুলো বদলাবে; নমুনায় ফারহানের কাছে যাওয়া, সংলাপ, হাম্বা, একসাথে হাঁটা ও ছাগলের হাসি আছে।
                  </p>
                </div>

                {storyboardScenes.map((scene, sceneIndex) => {
                  const backgrounds = hybridAssets.filter((asset) => asset.category === 'background');
                  const hasCrossingMotion = Object.values(scene.characters).some((actor) =>
                    actor.motion.startsWith('cross_')
                  );
                  return (
                    <section
                      key={scene.id}
                      className="space-y-3 rounded-xl border border-slate-200 bg-white p-4"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-bold text-slate-900">
                          দৃশ্য {sceneIndex + 1}
                        </h3>
                        <div className="flex items-center gap-2">
                          <label className="flex items-center gap-1 text-[11px] font-semibold text-slate-600">
                            সময়
                            <input
                              type="number"
                              min={2}
                              max={12}
                              step={1}
                              value={scene.durationSec}
                              onChange={(event) =>
                                updateStoryboardScene(scene.id, (current) => ({
                                  ...current,
                                  durationSec: Math.max(
                                    2,
                                    Math.min(12, Number(event.target.value) || 2)
                                  ),
                                }))
                              }
                              className="w-16 rounded border border-slate-300 px-2 py-1 text-sm text-slate-900"
                            />
                            সে.
                          </label>
                          {storyboardScenes.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeStoryboardScene(scene.id)}
                              aria-label={`দৃশ্য ${sceneIndex + 1} মুছুন`}
                              className="rounded p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-700"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-xs font-semibold text-slate-700">
                            পটভূমি
                          </label>
                          <select
                            value={scene.backgroundAssetId}
                            onChange={(event) =>
                              updateStoryboardScene(scene.id, (current) => ({
                                ...current,
                                backgroundAssetId: event.target.value,
                              }))
                            }
                            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                          >
                            {backgrounds.length === 0 && (
                              <option value="village">বাংলাদেশের গ্রাম ও কুঁড়েঘর</option>
                            )}
                            {backgrounds.map((asset) => (
                              <option key={asset.id} value={asset.id}>
                                {asset.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block text-xs font-semibold text-slate-700">
                            দৃশ্যের ক্যাপশন (পর্দার উপরে)
                          </label>
                          <input
                            type="text"
                            value={scene.caption}
                            onChange={(event) =>
                              updateStoryboardScene(scene.id, (current) => ({
                                ...current,
                                caption: event.target.value,
                              }))
                            }
                            placeholder="ঐচ্ছিক: যেমন, গ্রামের পথে"
                            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400"
                          />
                          {scene.caption.trim() && (
                            <select
                              value={scene.captionTargetCharacterId || 'top'}
                              onChange={(event) =>
                                updateStoryboardScene(scene.id, (current) => ({
                                  ...current,
                                  captionTargetCharacterId:
                                    event.target.value === 'top'
                                      ? undefined
                                      : (event.target.value as StoryboardActorId),
                                }))
                              }
                              className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                              aria-label="ক্যাপশনের অবস্থান"
                            >
                              <option value="top">পর্দার উপরে দেখান</option>
                              {STORYBOARD_ACTORS.filter(
                                (actor) => scene.characters[actor.id].enabled
                              ).map((actor) => (
                                <option key={actor.id} value={actor.id}>
                                  {actor.bn}-এর কাছে দেখান
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      </div>

                      <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                        <label className="block text-xs font-semibold text-slate-700">
                          নিজের পটভূমির বর্ণনা লিখুন
                        </label>
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <input
                            type="text"
                            value={scene.backgroundDescription}
                            onChange={(event) =>
                              updateStoryboardScene(scene.id, (current) => ({
                                ...current,
                                backgroundDescription: event.target.value,
                              }))
                            }
                            placeholder="যেমন: সকালের আলোয় বাংলাদেশের গ্রামের মেঠো রাস্তা"
                            className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400"
                          />
                          <button
                            type="button"
                            onClick={() => void handleGenerateStoryboardBackground(scene)}
                            disabled={generatingBackgroundSceneId !== null}
                            className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md bg-indigo-700 px-3 py-2 text-xs font-bold text-white hover:bg-indigo-800 disabled:opacity-60"
                          >
                            <Wand2 className="h-3.5 w-3.5" />
                            {generatingBackgroundSceneId === scene.id
                              ? 'তৈরি হচ্ছে...'
                              : 'বর্ণনা থেকে ব্যাকগ্রাউন্ড'}
                          </button>
                        </div>
                        <p className="text-[11px] text-slate-500">
                          তৈরি হওয়া SVG ব্যাকগ্রাউন্ড লাইব্রেরিতে যোগ হবে এবং এই দৃশ্যে বসবে।
                        </p>
                      </div>

                      <div>
                        <p className="mb-2 text-xs font-bold text-slate-800">
                          চরিত্র বেছে নিন, সংলাপ ও চলাচল সাজান
                        </p>
                        <div className="space-y-2">
                          {STORYBOARD_ACTORS.map((actor) => {
                            const actorDraft = scene.characters[actor.id];
                            return (
                              <div
                                key={actor.id}
                                className={`rounded-lg border p-3 ${
                                  actorDraft.enabled
                                    ? 'border-indigo-200 bg-indigo-50/50'
                                    : 'border-slate-200 bg-white'
                                }`}
                              >
                                <label className="flex cursor-pointer items-center gap-2 text-sm font-bold text-slate-900">
                                  <input
                                    type="checkbox"
                                    checked={actorDraft.enabled}
                                    onChange={(event) =>
                                      updateStoryboardActor(scene.id, actor.id, {
                                        enabled: event.target.checked,
                                      })
                                    }
                                    className="h-4 w-4 rounded border-slate-300 text-indigo-700 focus:ring-indigo-600"
                                  />
                                  {actor.bn}
                                  <span className="font-normal text-slate-500">({actor.en})</span>
                                </label>
                                {actorDraft.enabled && (
                                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                                    <label className="sm:col-span-2">
                                      <span className="mb-1 block text-[11px] font-semibold text-slate-600">
                                        {actor.bn}-এর সংলাপ
                                      </span>
                                      <input
                                        type="text"
                                        value={actorDraft.speech}
                                        onChange={(event) =>
                                          updateStoryboardActor(scene.id, actor.id, {
                                            speech: event.target.value,
                                          })
                                        }
                                        placeholder={
                                          actor.id === 'cow'
                                            ? 'যেমন: হাম্বা!'
                                            : actor.id === 'goat'
                                              ? 'যেমন: হ্যা হ্যা!'
                                              : 'এই চরিত্রের সংলাপ লিখুন'
                                        }
                                        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400"
                                      />
                                    </label>
                                    <label>
                                      <span className="mb-1 block text-[11px] font-semibold text-slate-600">
                                        চলাচল
                                      </span>
                                      <select
                                        value={actorDraft.motion}
                                        onChange={(event) =>
                                          updateStoryboardActor(scene.id, actor.id, {
                                            motion: event.target.value as StoryboardMotion,
                                          })
                                        }
                                        className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900"
                                      >
                                        <option value="stand">এক জায়গায় দাঁড়াবে</option>
                                        <option value="walk">হাঁটবে</option>
                                        <option value="walk_together">অন্য নির্বাচিত চরিত্রের সাথে পাশাপাশি হাঁটবে</option>
                                        <option value="laugh">হাসবে</option>
                                        <option value="enter_left">বাম দিক থেকে ঢুকবে</option>
                                        <option value="enter_right">ডান দিক থেকে ঢুকবে</option>
                                        <option value="cross_left_to_right">বাম থেকে ডানে পার হবে</option>
                                        <option value="cross_right_to_left">ডান থেকে বামে পার হবে</option>
                                      </select>
                                    </label>
                                    {actorDraft.motion === 'walk' && (
                                      <div className="grid grid-cols-2 gap-2">
                                        {(['startPosition', 'endPosition'] as const).map((field) => (
                                          <label key={field}>
                                            <span className="mb-1 block text-[11px] font-semibold text-slate-600">
                                              {field === 'startPosition' ? 'শুরু' : 'শেষ'}
                                            </span>
                                            <select
                                              value={actorDraft[field]}
                                              onChange={(event) =>
                                                updateStoryboardActor(scene.id, actor.id, {
                                                  [field]: event.target.value as StoryboardPosition,
                                                })
                                              }
                                              className="w-full rounded-md border border-slate-300 bg-white px-2 py-2 text-xs text-slate-900"
                                            >
                                              <option value="auto">স্বয়ংক্রিয়</option>
                                              <option value="left">বামে</option>
                                              <option value="center">মাঝে</option>
                                              <option value="right">ডানে</option>
                                            </select>
                                          </label>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {hasCrossingMotion && (
                        <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                          পর্দা এপার-ওপার করবে
                          <select
                            value={scene.crossingCount}
                            onChange={(event) =>
                              updateStoryboardScene(scene.id, (current) => ({
                                ...current,
                                crossingCount: event.target.value === '2' ? 2 : 1,
                              }))
                            }
                            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900"
                          >
                            <option value="1">১ বার</option>
                            <option value="2">২ বার</option>
                          </select>
                        </label>
                      )}
                    </section>
                  );
                })}

                <div className="flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    onClick={addStoryboardScene}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 hover:bg-slate-50"
                  >
                    <Plus className="h-4 w-4" />
                    আরেকটি দৃশ্য যোগ করুন
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCreateStoryboardVideo()}
                    disabled={isGenerating || isSynthesizingVoices}
                    className="inline-flex flex-[1.5] items-center justify-center gap-2 rounded-lg bg-indigo-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-indigo-800 disabled:opacity-60"
                  >
                    <Film className="h-4 w-4" />
                    {isGenerating ? 'প্রিভিউ তৈরি হচ্ছে...' : 'প্রিভিউ তৈরি করুন'}
                  </button>
                </div>
              </div>
            ) : creationMode !== 'auto' ? (
              <div className="space-y-3">
                <textarea
                  rows={6}
                  value={customScript}
                  onChange={(e) => setCustomScript(e.target.value)}
                  placeholder={`শুধু আপনার গল্প বা সংলাপ লিখুন (৩ চরিত্র: ফারহান / farhan, গরু / cow, ছাগল / goat)...\n\nউদাহরণ:\nfarhan: আজ মাঠে খুব সুন্দর বাতাস, আমি একটু গান গাই!\ncow: হাম্বাআআ! আমার ঘাসের ওপর গান গাস কেন?\ngoat: মে-এ্যা-এ্যা! ফারহান ভাই পালাও, গরু তেড়ে আসছে!`}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-3 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span>
                    {creationMode === 'local_script'
                      ? 'ডিরেক্ট স্ক্রিপ্ট: কোনো AI ছাড়াই আপনার প্রতিটি লাইন ধরে অ্যাসেট লাইব্রেরির ভিডিও/স্প্রাইট দিয়ে তাৎক্ষণিক দৃশ্য বানাবে'
                      : 'AI স্ক্রিপ্ট (ঐচ্ছিক): Gemini চালু থাকলে AI দিয়ে সাজাবে, না থাকলে স্বয়ংক্রিয়ভাবে লোকাল ডিরেক্টরে ভিডিও বানাবে'}
                  </span>
                  {!customScript.trim() && (
                    <button
                      type="button"
                      onClick={() =>
                        setCustomScript(
                          'ফারহান বটগাছের নিচে বসে বাঁশি বাজাচ্ছে।\nগরু গান শুনে খুশি হয়ে নাচছে: বাহ দারুণ সুর তো!\nছাগলও লাফিয়ে এসে বলল: মে-এ্যা! আমিও নাচব!'
                        )
                      }
                      className="font-semibold text-slate-700 underline underline-offset-2 hover:text-slate-900 whitespace-nowrap"
                    >
                      নমুনা স্ক্রিপ্ট বসান
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <input
                  type="text"
                  value={customHint}
                  onChange={(e) => setCustomHint(e.target.value)}
                  placeholder="চাইলে ১ লাইনে আইডিয়া দিন (যেমন: farhan, cow আর goat মিলে বাজারে গেল) — খালি রাখলেও নতুন গল্প হবে"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
                <p className="text-xs text-slate-500">
                  ফারহান, গরু ও ছাগল চরিত্র নিয়ে দৃশ্য, সংলাপ, ব্যাকগ্রাউন্ড ও ডাবিং স্বয়ংক্রিয়ভাবে সাজাবে
                </p>
              </div>
            )}

            {/* Available Sprite Sheets, Backgrounds & Audio Helper */}
            {creationMode !== 'storyboard' && hybridAssets.length > 0 && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-800">
                    স্টুডিওতে যুক্ত স্প্রাইট, ব্যাকগ্রাউন্ড ও অডিও
                  </span>
                  <span className="text-[11px] text-slate-500">
                    নামে ক্লিক করলে স্ক্রিপ্টে যুক্ত হবে
                  </span>
                </div>

                {(() => {
                  const spriteList = hybridAssets.filter((a) => a.category === 'sprite_actor');
                  if (spriteList.length === 0) return null;
                  const q = spriteFilterText.trim().toLowerCase();
                  const filtered = q
                    ? spriteList.filter(
                        (a) =>
                          a.name.toLowerCase().includes(q) ||
                          a.id.toLowerCase().includes(q) ||
                          a.keywords.some((k) => k.toLowerCase().includes(q))
                      )
                    : spriteList;
                  const visibleSprites =
                    showAllSprites || q ? filtered : filtered.slice(0, 18);
                  return (
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-500">
                          স্প্রাইট চরিত্র ({spriteList.length}টি):
                        </span>
                        {spriteList.length > 18 && (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={spriteFilterText}
                              onChange={(e) => setSpriteFilterText(e.target.value)}
                              placeholder="স্প্রাইট খুঁজুন..."
                              className="w-32 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] text-slate-800"
                            />
                            <button
                              type="button"
                              onClick={() => setShowAllSprites((p) => !p)}
                              className="text-[11px] font-semibold text-slate-700 underline whitespace-nowrap"
                            >
                              {showAllSprites
                                ? 'কম দেখুন'
                                : `সব দেখুন (${filtered.length})`}
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="flex max-h-32 flex-wrap items-center gap-1.5 overflow-y-auto">
                        {visibleSprites.map((a) => {
                          const shortLabel = a.name.replace(/\s*\(.*?\)\s*/g, '').trim() || a.id;
                          return (
                            <button
                              key={a.id}
                              type="button"
                              onClick={() => {
                                if (creationMode !== 'auto') {
                                  setCustomScript((prev) =>
                                    prev.trim() ? `${prev.trimEnd()} ${shortLabel}` : shortLabel
                                  );
                                } else {
                                  setCustomHint((prev) =>
                                    prev.trim() ? `${prev.trimEnd()} ${shortLabel}` : shortLabel
                                  );
                                }
                              }}
                              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-slate-400 hover:text-slate-900 whitespace-nowrap"
                            >
                              {shortLabel}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}

                {hybridAssets.some((a) => a.category === 'background') && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-semibold text-slate-500 mr-1">
                      ব্যাকগ্রাউন্ড:
                    </span>
                    {hybridAssets
                      .filter((a) => a.category === 'background')
                      .map((a) => {
                        const shortLabel = a.name.replace(/\s*\(.*?\)\s*/g, '').trim() || a.id;
                        return (
                          <button
                            key={a.id}
                            type="button"
                            onClick={() => {
                              if (creationMode !== 'auto') {
                                setCustomScript((prev) =>
                                  prev.trim() ? `${prev.trimEnd()} (${shortLabel})` : shortLabel
                                );
                              } else {
                                setCustomHint((prev) =>
                                  prev.trim() ? `${prev.trimEnd()} (${shortLabel})` : shortLabel
                                );
                              }
                            }}
                            className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-slate-400 hover:text-slate-900 whitespace-nowrap"
                          >
                            {shortLabel}
                          </button>
                        );
                      })}
                  </div>
                )}

                <div className="space-y-2.5 border-t border-slate-200 pt-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-800">
                      <Music className="h-3.5 w-3.5 text-slate-600" />
                      <span>গান / মিউজিক (MP3, WAV, OGG)</span>
                    </span>
                    <label
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-800 hover:bg-slate-100 whitespace-nowrap ${
                        isUploadingSong ? 'opacity-60 pointer-events-none' : ''
                      }`}
                    >
                      <Upload className="h-3 w-3" />
                      <span>{isUploadingSong ? 'আপলোড হচ্ছে...' : 'MP3 গান আপলোড করুন'}</span>
                      <input
                        type="file"
                        accept="audio/*,.mp3,.wav,.ogg,.m4a"
                        className="hidden"
                        onChange={(e) => {
                          const picked = e.target.files?.[0];
                          e.currentTarget.value = '';
                          void handleQuickUploadStudioSong(picked, 'audio_song');
                        }}
                      />
                    </label>
                  </div>

                  {hybridAssets.some((a) => isAudioAssetCategory(a.category)) ? (
                    <>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {hybridAssets
                          .filter((a) => isAudioAssetCategory(a.category))
                          .map((a) => {
                            const shortLabel = a.name.replace(/\s*\(.*?\)\s*/g, '').trim() || a.id;
                            const isPicked =
                              (a.category === 'audio_song' && selectedSongAssetId === a.id) ||
                              (a.category === 'audio_bgm' && selectedBgmAssetId === a.id);
                            return (
                              <button
                                key={a.id}
                                type="button"
                                onClick={() => {
                                  if (a.category === 'audio_song') {
                                    setSelectedSongAssetId((prev) =>
                                      prev === a.id ? 'auto' : a.id
                                    );
                                  } else if (a.category === 'audio_bgm') {
                                    setSelectedBgmAssetId((prev) =>
                                      prev === a.id ? 'auto' : a.id
                                    );
                                  }
                                }}
                                className={`rounded-md border px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                                  isPicked
                                    ? 'border-slate-900 bg-slate-900 text-white'
                                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-400 hover:text-slate-900'
                                }`}
                              >
                                {shortLabel}
                              </button>
                            );
                          })}
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                            এই ভিডিওর গান
                          </label>
                          <select
                            value={selectedSongAssetId}
                            onChange={(e) => setSelectedSongAssetId(e.target.value)}
                            className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs font-medium text-slate-900"
                          >
                            <option value="auto">অটো ম্যাচ (স্ক্রিপ্ট/গান)</option>
                            {hybridAssets
                              .filter((a) => a.category === 'audio_song')
                              .map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.name}
                                </option>
                              ))}
                            <option value="none">গান ছাড়া</option>
                          </select>
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                            গানের ব্যাপ্তি
                          </label>
                          <select
                            value={songPlayMode}
                            onChange={(e) =>
                              setSongPlayMode(
                                e.target.value === 'whole_video'
                                  ? 'whole_video'
                                  : 'singing_scenes'
                              )
                            }
                            className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs font-medium text-slate-900"
                          >
                            <option value="singing_scenes">হাঁটা ও গানের দৃশ্যে</option>
                            <option value="whole_video">পুরো কার্টুনে বাজবে</option>
                          </select>
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                            ব্যাকগ্রাউন্ড মিউজিক
                          </label>
                          <select
                            value={selectedBgmAssetId}
                            onChange={(e) => setSelectedBgmAssetId(e.target.value)}
                            className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs font-medium text-slate-900"
                          >
                            <option value="auto">অটো / ফোক সুর</option>
                            {hybridAssets
                              .filter(
                                (a) => a.category === 'audio_bgm' || a.category === 'audio_song'
                              )
                              .map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.name} ({a.category === 'audio_bgm' ? 'BGM' : 'লুপ'})
                                </option>
                              ))}
                            <option value="none">মিউজিক ছাড়া</option>
                          </select>
                        </div>
                      </div>
                    </>
                  ) : (
                    <p className="text-[11px] text-slate-500">
                      এখনো কোনো MP3 গান যুক্ত নেই — ডানের <strong>“MP3 গান আপলোড করুন”</strong> বাটনে ক্লিক করে সরাসরি আপনার গান কার্টুনে যোগ করুন।
                    </p>
                  )}
                </div>
              </div>
            )}

            {creationMode !== 'storyboard' && (
              <button
                type="button"
                onClick={() => void handleGenerateVideo()}
                disabled={isGenerating || isSynthesizingVoices}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-3 text-sm font-bold text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
              >
                <Wand2 className="h-4 w-4" />
                <span>
                  {isGenerating
                    ? 'স্ক্রিপ্ট ও দৃশ্য সাজাচ্ছে...'
                    : isSynthesizingVoices
                      ? 'লাউড বাংলা ডাবিং ও লিপ-সিংক তৈরি হচ্ছে...'
                      : creationMode === 'local_script'
                        ? 'স্ক্রিপ্ট থেকে সরাসরি ভিডিও বানান (AI ছাড়া)'
                        : creationMode === 'custom_script'
                          ? 'AI / লোকাল স্ক্রিপ্ট থেকে ভিডিও বানান'
                          : 'অটো গল্প থেকে ভিডিও বানান'}
                </span>
              </button>
            )}

            {statusMsg && (
              <div
                className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs font-semibold ${
                  statusMsg.type === 'ok'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-red-200 bg-red-50 text-red-800'
                }`}
              >
                <span>{statusMsg.text}</span>
                {creationMode !== 'storyboard' && statusMsg.type === 'err' && !isGenerating && (
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {canFallbackLocal && customScript.trim() && (
                      <button
                        type="button"
                        onClick={() => void handleGenerateVideo('local_script')}
                        className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-slate-800 whitespace-nowrap"
                      >
                        <Wand2 className="h-3 w-3" />
                        <span>লোকাল স্ক্রিপ্ট দিয়ে চালান</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleGenerateVideo()}
                      className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-white px-2.5 py-1 text-[11px] font-bold text-red-700 hover:bg-red-100 whitespace-nowrap"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>আবার চেষ্টা করুন</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Recent Projects Strip */}
          <section className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900">
                তৈরি করা প্রজেক্ট ({videos.length})
              </h2>
              <span className="text-xs text-slate-500">স্বয়ংক্রিয়ভাবে সেইভ থাকে</span>
            </div>
            <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
              {videos.map((item) => {
                const active = item.id === video.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectVideo(item)}
                    className={`shrink-0 rounded-lg border px-3 py-2 text-left transition-colors ${
                      active
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100'
                    }`}
                  >
                    <div className="max-w-[190px] truncate text-xs font-bold">{item.title}</div>
                    <div
                      className={`mt-0.5 font-mono-tabular text-[11px] ${
                        active ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      {item.renderStyle === 'cartoon_2d' ? 'রঙিন' : 'সাদাকালো'} ·{' '}
                      {item.scenes.length} দৃশ্য · {item.totalDurationSec}s
                    </div>
                  </button>
                );
              })}
              {STARTER_VIDEOS.filter((sv) => !videos.some((v) => v.id === sv.id)).map((sv) => (
                <button
                  key={sv.id}
                  type="button"
                  onClick={() => onSelectVideo(sv)}
                  className="shrink-0 rounded-lg border border-dashed border-slate-300 bg-white px-3 py-2 text-left text-slate-700 hover:bg-slate-50"
                >
                  <div className="max-w-[190px] truncate text-xs font-bold">{sv.title}</div>
                  <div className="mt-0.5 text-[11px] text-slate-500">টেমপ্লেট খুলুন</div>
                </button>
              ))}
            </div>
          </section>

          {/* Clean Dialogue & Voice Line Editor (No cluttered technical dropdowns by default) */}
          <section className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">সংলাপ ও ভয়েস এডিটর</h2>
                <p className="text-xs text-slate-500">
                  দরকার হলে সংলাপ বদলান বা নিজের মাইক্রোফোন ভয়েস দিন · Play দিলেই আপডেট হবে
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const lastScene = video.scenes[video.scenes.length - 1];
                    const nextIndex = video.scenes.length;
                    const newScene: VideoScene = {
                      sceneIndex: nextIndex,
                      durationSec: 4,
                      theme: lastScene?.theme || 'feild',
                      backgroundAssetId: lastScene?.backgroundAssetId || lastScene?.theme || 'feild',
                      camera: 'wide',
                      sfx: 'pop',
                      captionTop: `নতুন দৃশ্য ${nextIndex + 1}`,
                      parallax: 0,
                      characters: (lastScene?.characters || []).slice(0, 3).map((ch, idx) => ({
                        ...ch,
                        speech: '',
                        keyframes: [
                          { t: 0, x: idx === 0 ? 0.28 : idx === 1 ? 0.72 : 0.5, y: 0, facing: idx === 1 ? -1 : 1, scale: 1 },
                          { t: 1, x: idx === 0 ? 0.28 : idx === 1 ? 0.72 : 0.5, y: 0, facing: idx === 1 ? -1 : 1, scale: 1 },
                        ],
                      })),
                    };
                    const nextScenes = [...video.scenes, newScene];
                    onUpdateVideo({
                      ...video,
                      scenes: nextScenes,
                      totalDurationSec: Number(nextScenes.reduce((a, b) => a + b.durationSec, 0).toFixed(1)),
                    });
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>নতুন দৃশ্য</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSynthesizeVoicesForScript(video)}
                  disabled={isSynthesizingVoices}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                >
                  <Mic className="h-3.5 w-3.5" />
                  <span>{isSynthesizingVoices ? 'ডাবিং হচ্ছে...' : 'ভয়েস আপডেট'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowAdvancedEditor((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>{showAdvancedEditor ? 'সাধারণ ভিউ' : 'দৃশ্য টিউনিং'}</span>
                  {showAdvancedEditor ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>

            {/* Viral Hook Banner */}
            <div className="mt-4">
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                ভিডিওর ওপরের শিরোনাম (Hook Text)
              </label>
              <input
                type="text"
                value={video.hookBanner ?? video.title}
                onChange={(e) =>
                  onUpdateVideo({
                    ...video,
                    hookBanner: e.target.value,
                    title: e.target.value || video.title,
                  })
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-900"
              />
            </div>

            {showAdvancedEditor && (
              <div className="mt-3 grid grid-cols-1 gap-3 border-t border-slate-100 pt-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    ব্যাকগ্রাউন্ড মিউজিক
                  </label>
                  <select
                    value={video.musicStyle || 'cinematic_parody'}
                    onChange={(e) =>
                      onUpdateVideo({
                        ...video,
                        musicStyle: e.target.value as VideoMusicStyle,
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                  >
                    <option value="folk">বাংলার ফোক / দোতারা সুর</option>
                    <option value="cinematic_parody">ড্রামাটিক প্যারোডি</option>
                    <option value="comedy">কমেডি পপ</option>
                    <option value="quirky">মজার কুইর্কি</option>
                    <option value="dramatic">টেনশন</option>
                    <option value="none">মিউজিক ছাড়া</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    সাবটাইটেল ধরন
                  </label>
                  <select
                    value={video.subtitleStyle || 'meme_clean'}
                    onChange={(e) =>
                      onUpdateVideo({
                        ...video,
                        subtitleStyle: e.target.value as VideoSubtitleStyle,
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                  >
                    <option value="meme_clean">ক্লিন মিম সাবটাইটেল</option>
                    <option value="reels_bold">বোল্ড কালো বক্স Reels</option>
                  </select>
                </div>

                {hybridAssets.some((a) => a.category === 'audio_bgm') && (
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      লাইব্রেরি থেকে নিজস্ব BGM (MP3/WAV)
                    </label>
                    <select
                      value={video.customBgmAssetId || ''}
                      onChange={(e) => {
                        const selected = hybridAssets.find((a) => a.id === e.target.value);
                        onUpdateVideo({
                          ...video,
                          customBgmAssetId: selected ? selected.id : undefined,
                          customBgmUrl: selected ? selected.url : undefined,
                          customBgmName: selected ? selected.name : undefined,
                        });
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                    >
                      <option value="">ডিফল্ট সিন্থেসাইজড মিউজিক ব্যবহার করুন</option>
                      {hybridAssets
                        .filter((a) => a.category === 'audio_bgm')
                        .map((bgm) => (
                          <option key={bgm.id} value={bgm.id}>
                            {bgm.name}
                          </option>
                        ))}
                    </select>
                  </div>
                )}
              </div>
            )}

            {/* Simple Dialogue Rows per Scene */}
            <div className="mt-4 divide-y divide-slate-100 rounded-lg border border-slate-200">
              {video.scenes.map((sc, sIdx) => {
                const isActivePlaying = isPlaying && currentSceneInfo.sceneIndex === sIdx;
                const bgAsset = findAssetByIdOrTheme(sc.backgroundAssetId || sc.theme);
                const bgLabel =
                  bgAsset?.name ||
                  PROCEDURAL_THEME_OPTIONS.find((t) => t.value === sc.theme)?.label ||
                  sc.backgroundAssetId ||
                  sc.theme;
                const actorSummary = sc.characters
                  .map((ch) => {
                    const sprite =
                      ch.kind === 'human_rig'
                        ? undefined
                        : resolveSpriteAssetForCharacter(ch, sc.captionTop);
                    return sprite
                      ? `${ch.name} (${isVideoAssetFormat(sprite.format) ? 'ভিডিও' : 'স্প্রাইট'}: ${sprite.name})`
                      : `${ch.name} (${video.renderStyle === 'cartoon_2d' ? 'কার্টুন মানুষ' : 'স্টিক মানুষ'})`;
                  })
                  .join(' · ');

                return (
                  <div
                    key={sIdx}
                    className={`p-4 space-y-3 ${isActivePlaying ? 'bg-slate-50' : 'bg-white'}`}
                  >
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-slate-900">
                          দৃশ্য {sIdx + 1}
                          {sc.captionTop ? ` — ${sc.captionTop}` : ''}
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="font-mono-tabular text-slate-500">{sc.durationSec}s</span>
                          {video.scenes.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                const nextScenes = video.scenes
                                  .filter((_, i) => i !== sIdx)
                                  .map((item, idx) => ({ ...item, sceneIndex: idx }));
                                onUpdateVideo({
                                  ...video,
                                  scenes: nextScenes,
                                  totalDurationSec: Number(
                                    nextScenes.reduce((a, b) => a + b.durationSec, 0).toFixed(1)
                                  ),
                                });
                              }}
                              className="text-[11px] font-semibold text-red-600 hover:underline"
                            >
                              মুছুন
                            </button>
                          )}
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        ব্যাকগ্রাউন্ড: {bgLabel}
                        {actorSummary ? ` · চরিত্র: ${actorSummary}` : ''}
                      </p>
                    </div>

                    {showAdvancedEditor && (
                      <div className="space-y-2 rounded-lg border border-slate-100 bg-slate-50/60 p-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={sc.captionTop || ''}
                            onChange={(e) => {
                              const next = video.scenes.map((item, i) =>
                                i === sIdx ? { ...item, captionTop: e.target.value } : item
                              );
                              onUpdateVideo({ ...video, scenes: next });
                            }}
                            placeholder="দৃশ্যের বর্ণনা / ক্যাপশন..."
                            className="min-w-[180px] flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
                          />
                          <div className="flex items-center gap-1">
                            {(
                              [
                                { id: 'farhan', label: 'ফারহান', match: /farhan|ফারহান/i },
                                { id: 'cow', label: 'গরু', match: /cow|গরু/i },
                                { id: 'goat', label: 'ছাগল', match: /goat|ছাগল/i },
                              ] as const
                            ).map((actor) => (
                              <button
                                key={actor.id}
                                type="button"
                                onClick={() => {
                                  const nextX =
                                    sc.characters.length === 0
                                      ? 0.25
                                      : sc.characters.length === 1
                                        ? 0.72
                                        : 0.5;
                                  const actorPool = hybridAssets.filter(
                                    (a) =>
                                      a.category === 'sprite_actor' &&
                                      actor.match.test(`${a.id} ${a.name} ${a.keywords.join(' ')}`)
                                  );
                                  const pickedAsset =
                                    actorPool.find((a) => /(walk|eat|talk|idle)/i.test(a.id)) ||
                                    actorPool[0];
                                  const addedChar = {
                                    id: actor.id,
                                    name: actor.label,
                                    side:
                                      nextX < 0.4
                                        ? ('left' as const)
                                        : nextX > 0.6
                                          ? ('right' as const)
                                          : ('center' as const),
                                    expression: 'happy' as const,
                                    action: 'idle' as const,
                                    prop: 'none' as const,
                                    speech: '',
                                    kind: pickedAsset ? ('sprite_actor' as const) : ('human_rig' as const),
                                    ...(pickedAsset ? { spriteAssetId: pickedAsset.id } : {}),
                                    keyframes: [
                                      { t: 0, x: nextX, y: 0, facing: nextX > 0.5 ? (-1 as const) : (1 as const), scale: 1 },
                                      { t: 1, x: nextX, y: 0, facing: nextX > 0.5 ? (-1 as const) : (1 as const), scale: 1 },
                                    ],
                                  };
                                  const next = video.scenes.map((item, i) =>
                                    i === sIdx
                                      ? { ...item, characters: [...item.characters, addedChar] }
                                      : item
                                  );
                                  onUpdateVideo({ ...video, scenes: next });
                                }}
                                className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                              >
                                + {actor.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                          <select
                            value={sc.backgroundAssetId || sc.theme}
                            onChange={(e) => {
                              const val = e.target.value as VideoTheme;
                              const next = video.scenes.map((item, i) =>
                                i === sIdx
                                  ? { ...item, theme: val, backgroundAssetId: val }
                                  : item
                              );
                              onUpdateVideo({ ...video, scenes: next });
                            }}
                            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
                          >
                            {hybridAssets
                              .filter((a) => a.category === 'background')
                              .map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.name}
                                </option>
                              ))}
                            {PROCEDURAL_THEME_OPTIONS.filter(
                              (o) => !hybridAssets.some((a) => a.id === o.value)
                            ).map((o) => (
                              <option key={o.value} value={o.value}>
                                {o.label}
                              </option>
                            ))}
                          </select>

                          <select
                            value={sc.camera}
                            onChange={(e) => {
                              const next = video.scenes.map((item, i) =>
                                i === sIdx ? { ...item, camera: e.target.value as VideoCamera } : item
                              );
                              onUpdateVideo({ ...video, scenes: next });
                            }}
                            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
                          >
                            {CAMERA_OPTIONS.map((o) => (
                              <option key={o.value} value={o.value}>
                                {o.label}
                              </option>
                            ))}
                          </select>

                          <select
                            value={sc.sfx}
                            onChange={(e) => {
                              const next = video.scenes.map((item, i) =>
                                i === sIdx ? { ...item, sfx: e.target.value as VideoSfx } : item
                              );
                              onUpdateVideo({ ...video, scenes: next });
                            }}
                            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
                          >
                            {SFX_OPTIONS.map((o) => (
                              <option key={o.value} value={o.value}>
                                {o.label}
                              </option>
                            ))}
                          </select>

                          <input
                            type="number"
                            min={2}
                            max={12}
                            step={0.5}
                            value={sc.durationSec}
                            onChange={(e) => {
                              const val = Math.max(2, Math.min(12, Number(e.target.value) || 4));
                              const next = video.scenes.map((item, i) =>
                                i === sIdx ? { ...item, durationSec: val } : item
                              );
                              const nextTotal = Number(
                                next.reduce((a, b) => a + b.durationSec, 0).toFixed(1)
                              );
                              onUpdateVideo({
                                ...video,
                                scenes: next,
                                totalDurationSec: nextTotal,
                              });
                            }}
                            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 font-mono-tabular text-xs"
                          />
                        </div>
                      </div>
                    )}

                    <div className="space-y-2.5">
                      {sc.characters.map((ch, cIdx) => {
                        const recKey = `${sIdx}-${cIdx}`;
                        const isMicOn = recordingKey === recKey;
                        const updateCharacter = (patch: Partial<VideoCharacterState>) => {
                          const next = video.scenes.map((item, i) =>
                            i === sIdx
                              ? {
                                  ...item,
                                  characters: item.characters.map((cc, j) =>
                                    j === cIdx ? { ...cc, ...patch } : cc
                                  ),
                                }
                              : item
                          );
                          onUpdateVideo({ ...video, scenes: next });
                        };
                        return (
                          <div key={cIdx} className="space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-slate-700">
                                {ch.name}
                              </span>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => toggleMicRecording(sIdx, cIdx)}
                                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold ${
                                    isMicOn
                                      ? 'bg-red-600 text-white'
                                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                                  }`}
                                >
                                  {isMicOn ? (
                                    <>
                                      <Square className="h-3 w-3" />
                                      <span>থামান</span>
                                    </>
                                  ) : (
                                    <>
                                      <Mic className="h-3 w-3" />
                                      <span>নিজের ভয়েস</span>
                                    </>
                                  )}
                                </button>
                                <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100">
                                  <Upload className="h-3 w-3" />
                                  <span>MP3</span>
                                  <input
                                    type="file"
                                    accept="audio/*"
                                    className="hidden"
                                    onChange={(e) => {
                                      const picked = e.target.files?.[0];
                                      e.currentTarget.value = '';
                                      void handleUploadCustomAudio(sIdx, cIdx, picked);
                                    }}
                                  />
                                </label>
                                {hybridAssets.some(
                                  (a) => a.category === 'audio_song' || a.category === 'audio_sfx'
                                ) && (
                                  <select
                                    value={ch.customAudioAssetId || ''}
                                    onChange={(e) => {
                                      const picked = hybridAssets.find(
                                        (a) => a.id === e.target.value
                                      );
                                      const next = video.scenes.map((item, i) =>
                                        i === sIdx
                                          ? {
                                              ...item,
                                              characters: item.characters.map((cc, j) =>
                                                j === cIdx
                                                  ? {
                                                      ...cc,
                                                      customAudioAssetId: picked
                                                        ? picked.id
                                                        : undefined,
                                                      customAudioUrl: picked
                                                        ? picked.url
                                                        : undefined,
                                                    }
                                                  : cc
                                              ),
                                            }
                                          : item
                                      );
                                      onUpdateVideo({ ...video, scenes: next });
                                    }}
                                    className="max-w-[140px] rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700"
                                  >
                                    <option value="">লাইব্রেরি গান/SFX</option>
                                    {hybridAssets
                                      .filter(
                                        (a) =>
                                          a.category === 'audio_song' || a.category === 'audio_sfx'
                                      )
                                      .map((a) => (
                                        <option key={a.id} value={a.id}>
                                          {a.name}
                                        </option>
                                      ))}
                                  </select>
                                )}
                                {(ch.customAudioDataUrl ||
                                  ch.customAudioUrl ||
                                  ch.customAudioAssetId) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const next = video.scenes.map((item, i) =>
                                        i === sIdx
                                          ? {
                                              ...item,
                                              characters: item.characters.map((cc, j) =>
                                                j === cIdx
                                                  ? {
                                                      ...cc,
                                                      customAudioDataUrl: undefined,
                                                      customAudioUrl: undefined,
                                                      customAudioAssetId: undefined,
                                                    }
                                                  : cc
                                              ),
                                            }
                                          : item
                                      );
                                      onUpdateVideo({ ...video, scenes: next });
                                    }}
                                    className="text-[11px] font-semibold text-red-600 hover:underline"
                                  >
                                    সরান
                                  </button>
                                )}
                              </div>
                            </div>

                            {showAdvancedEditor && (
                              <div className="space-y-2 rounded-md border border-slate-100 bg-slate-50/50 p-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-[11px] font-semibold text-slate-500">
                                    স্প্রাইট ও অবস্থান নিয়ন্ত্রণ
                                  </span>
                                  {sc.characters.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const next = video.scenes.map((item, i) =>
                                          i === sIdx
                                            ? {
                                                ...item,
                                                characters: item.characters.filter((_, j) => j !== cIdx),
                                              }
                                            : item
                                        );
                                        onUpdateVideo({ ...video, scenes: next });
                                      }}
                                      className="text-[11px] font-semibold text-red-600 hover:underline"
                                    >
                                      চরিত্র সরান
                                    </button>
                                  )}
                                </div>

                                <div className="grid grid-cols-2 gap-2">
                                  <select
                                    value={ch.kind || 'human_rig'}
                                    onChange={(e) => {
                                      const nextKind = e.target.value as CharacterKind;
                                      const defaultSprite = hybridAssets.find(
                                        (a) => a.category === 'sprite_actor'
                                      )?.id;
                                      const next = video.scenes.map((item, i) =>
                                        i === sIdx
                                          ? {
                                              ...item,
                                              characters: item.characters.map((cc, j) =>
                                                j === cIdx
                                                  ? {
                                                      ...cc,
                                                      kind: nextKind,
                                                      spriteAssetId:
                                                        nextKind === 'sprite_actor'
                                                          ? cc.spriteAssetId || defaultSprite
                                                          : undefined,
                                                    }
                                                  : cc
                                              ),
                                            }
                                          : item
                                      );
                                      onUpdateVideo({ ...video, scenes: next });
                                    }}
                                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
                                  >
                                    <option value="human_rig">মানুষ (আর্টিকুলেটেড রিগ)</option>
                                    <option value="sprite_actor">অ্যাক্টর স্প্রাইট / ভিডিও ক্লিপ</option>
                                  </select>

                                  {ch.kind === 'sprite_actor' ? (
                                    <select
                                      value={ch.spriteAssetId || ''}
                                      onChange={(e) => {
                                        const spId = e.target.value;
                                        const next = video.scenes.map((item, i) =>
                                          i === sIdx
                                            ? {
                                                ...item,
                                                characters: item.characters.map((cc, j) =>
                                                  j === cIdx
                                                    ? { ...cc, spriteAssetId: spId }
                                                    : cc
                                                ),
                                              }
                                            : item
                                        );
                                        onUpdateVideo({ ...video, scenes: next });
                                      }}
                                      className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
                                    >
                                      {hybridAssets
                                        .filter((a) => a.category === 'sprite_actor')
                                        .map((a) => (
                                          <option key={a.id} value={a.id}>
                                            {isVideoAssetFormat(a.format)
                                              ? '[ভিডিও] '
                                              : a.source !== 'builtin'
                                                ? '[কাস্টম] '
                                                : ''}
                                            {a.name}
                                          </option>
                                        ))}
                                    </select>
                                  ) : (
                                    <select
                                      value={ch.outfitStyle || 'casual'}
                                      onChange={(e) => {
                                        const outfit = e.target.value as OutfitStyle;
                                        const next = video.scenes.map((item, i) =>
                                          i === sIdx
                                            ? {
                                                ...item,
                                                characters: item.characters.map((cc, j) =>
                                                  j === cIdx
                                                    ? { ...cc, outfitStyle: outfit }
                                                    : cc
                                                ),
                                              }
                                            : item
                                        );
                                        onUpdateVideo({ ...video, scenes: next });
                                      }}
                                      className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
                                    >
                                      {OUTFIT_OPTIONS.map((o) => (
                                        <option key={o.value} value={o.value}>
                                          {o.label}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                </div>

                                <div className="space-y-2 rounded-md border border-slate-200 bg-white p-2">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11px] font-semibold text-slate-600">
                                      লিপ-সিঙ্ক মুখ সমন্বয়
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateCharacter({
                                          lipSyncMouthOffsetX: 0,
                                          lipSyncMouthOffsetY: 0,
                                          lipSyncMouthScale: 1,
                                        })
                                      }
                                      className="text-[10px] font-semibold text-blue-700 hover:underline"
                                    >
                                      রিসেট
                                    </button>
                                  </div>
                                  <p className="text-[10px] leading-4 text-slate-500">
                                    প্রিভিউতে সায়ান গাইডটি মুখের জায়গা দেখায়। Y বাড়ালে মুখ নিচে সরে;
                                    X বদলালে পাশে সরে।
                                  </p>
                                  <div className="grid grid-cols-3 gap-2">
                                    <label className="space-y-1 text-[10px] text-slate-500">
                                      <span>
                                        X {(ch.lipSyncMouthOffsetX ?? 0).toFixed(2)}
                                      </span>
                                      <input
                                        aria-label={`${ch.name} লিপ-সিঙ্ক X অবস্থান`}
                                        type="range"
                                        min={-0.12}
                                        max={0.12}
                                        step={0.005}
                                        value={ch.lipSyncMouthOffsetX ?? 0}
                                        onChange={(e) =>
                                          updateCharacter({
                                            lipSyncMouthOffsetX: Number(e.target.value),
                                          })
                                        }
                                        className="w-full accent-blue-600"
                                      />
                                    </label>
                                    <label className="space-y-1 text-[10px] text-slate-500">
                                      <span>
                                        Y {(ch.lipSyncMouthOffsetY ?? 0).toFixed(2)}
                                      </span>
                                      <input
                                        aria-label={`${ch.name} লিপ-সিঙ্ক Y অবস্থান`}
                                        type="range"
                                        min={-0.12}
                                        max={0.12}
                                        step={0.005}
                                        value={ch.lipSyncMouthOffsetY ?? 0}
                                        onChange={(e) =>
                                          updateCharacter({
                                            lipSyncMouthOffsetY: Number(e.target.value),
                                          })
                                        }
                                        className="w-full accent-blue-600"
                                      />
                                    </label>
                                    <label className="space-y-1 text-[10px] text-slate-500">
                                      <span>
                                        আকার {(ch.lipSyncMouthScale ?? 1).toFixed(2)}x
                                      </span>
                                      <input
                                        aria-label={`${ch.name} লিপ-সিঙ্ক মুখের আকার`}
                                        type="range"
                                        min={0.5}
                                        max={1.8}
                                        step={0.05}
                                        value={ch.lipSyncMouthScale ?? 1}
                                        onChange={(e) =>
                                          updateCharacter({
                                            lipSyncMouthScale: Number(e.target.value),
                                          })
                                        }
                                        className="w-full accent-blue-600"
                                      />
                                    </label>
                                  </div>
                                </div>

                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                  <input
                                    type="text"
                                    value={ch.action || ''}
                                    onChange={(e) => {
                                      const next = video.scenes.map((item, i) =>
                                        i === sIdx
                                          ? {
                                              ...item,
                                              characters: item.characters.map((cc, j) =>
                                                j === cIdx
                                                  ? { ...cc, action: e.target.value }
                                                  : cc
                                              ),
                                            }
                                          : item
                                      );
                                      onUpdateVideo({ ...video, scenes: next });
                                    }}
                                    placeholder="অ্যাকশন (যেমন: walk_in, run, charge_butt)"
                                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
                                  />

                                  <select
                                    value={ch.voiceEffect || 'normal'}
                                    onChange={(e) => {
                                      const next = video.scenes.map((item, i) =>
                                        i === sIdx
                                          ? {
                                              ...item,
                                              characters: item.characters.map((cc, j) =>
                                                j === cIdx
                                                  ? {
                                                      ...cc,
                                                      voiceEffect: e.target
                                                        .value as VoiceEffectPreset,
                                                    }
                                                  : cc
                                              ),
                                            }
                                          : item
                                      );
                                      onUpdateVideo({ ...video, scenes: next });
                                    }}
                                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
                                  >
                                    {VOICE_EFFECT_OPTIONS.map((o) => (
                                      <option key={o.value} value={o.value}>
                                        {o.label}
                                      </option>
                                    ))}
                                  </select>
                                </div>

                                {(() => {
                                  const kfs = ch.keyframes && ch.keyframes.length > 0
                                    ? ch.keyframes
                                    : [
                                        { t: 0, x: ch.side === 'left' ? 0.25 : ch.side === 'right' ? 0.75 : 0.5, y: 0, facing: ch.side === 'right' ? (-1 as const) : (1 as const), scale: 1 },
                                        { t: 1, x: ch.side === 'left' ? 0.25 : ch.side === 'right' ? 0.75 : 0.5, y: 0, facing: ch.side === 'right' ? (-1 as const) : (1 as const), scale: 1 },
                                      ];
                                  const firstKf = kfs[0];
                                  const lastKf = kfs[kfs.length - 1];
                                  const updateKfEndpoints = (patch: {
                                    startX?: number;
                                    endX?: number;
                                    y?: number;
                                    facing?: 1 | -1;
                                  }) => {
                                    const sx = patch.startX ?? firstKf.x;
                                    const ex = patch.endX ?? lastKf.x;
                                    const ny = patch.y ?? firstKf.y;
                                    const nf = patch.facing ?? firstKf.facing ?? 1;
                                    const nextKfs =
                                      kfs.length >= 2
                                        ? kfs.map((kf, idx) =>
                                            idx === 0
                                              ? { ...kf, x: sx, y: ny, facing: nf }
                                              : idx === kfs.length - 1
                                                ? { ...kf, x: ex, y: ny, facing: nf }
                                                : { ...kf, y: ny, facing: nf }
                                          )
                                        : [
                                            { ...firstKf, t: 0, x: sx, y: ny, facing: nf },
                                            { ...firstKf, t: 1, x: ex, y: ny, facing: nf },
                                          ];
                                    const next = video.scenes.map((item, i) =>
                                      i === sIdx
                                        ? {
                                            ...item,
                                            characters: item.characters.map((cc, j) =>
                                              j === cIdx ? { ...cc, keyframes: nextKfs } : cc
                                            ),
                                          }
                                        : item
                                    );
                                    onUpdateVideo({ ...video, scenes: next });
                                  };
                                  return (
                                    <div className="grid grid-cols-4 gap-1.5">
                                      <label className="text-[10px] font-semibold text-slate-600">
                                        শুরু X
                                        <input
                                          type="number"
                                          min={-0.2}
                                          max={1.2}
                                          step={0.05}
                                          value={Number(firstKf.x.toFixed(2))}
                                          onChange={(e) =>
                                            updateKfEndpoints({ startX: Number(e.target.value) || 0 })
                                          }
                                          className="mt-0.5 w-full rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono-tabular text-[11px]"
                                        />
                                      </label>
                                      <label className="text-[10px] font-semibold text-slate-600">
                                        শেষ X
                                        <input
                                          type="number"
                                          min={-0.2}
                                          max={1.2}
                                          step={0.05}
                                          value={Number(lastKf.x.toFixed(2))}
                                          onChange={(e) =>
                                            updateKfEndpoints({ endX: Number(e.target.value) || 0 })
                                          }
                                          className="mt-0.5 w-full rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono-tabular text-[11px]"
                                        />
                                      </label>
                                      <label className="text-[10px] font-semibold text-slate-600">
                                        উচ্চতা Y
                                        <input
                                          type="number"
                                          min={-0.35}
                                          max={0.85}
                                          step={0.05}
                                          value={Number(firstKf.y.toFixed(2))}
                                          onChange={(e) =>
                                            updateKfEndpoints({ y: Number(e.target.value) || 0 })
                                          }
                                          className="mt-0.5 w-full rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono-tabular text-[11px]"
                                        />
                                      </label>
                                      <label className="text-[10px] font-semibold text-slate-600">
                                        মুখ
                                        <select
                                          value={firstKf.facing === -1 ? '-1' : '1'}
                                          onChange={(e) =>
                                            updateKfEndpoints({
                                              facing: e.target.value === '-1' ? -1 : 1,
                                            })
                                          }
                                          className="mt-0.5 w-full rounded border border-slate-300 bg-white px-1 py-0.5 text-[11px]"
                                        >
                                          <option value="1">ডানে</option>
                                          <option value="-1">বামে</option>
                                        </select>
                                      </label>
                                    </div>
                                  );
                                })()}
                              </div>
                            )}

                            <input
                              type="text"
                              value={ch.speech || ''}
                              onChange={(e) => {
                                const next = video.scenes.map((item, i) =>
                                  i === sIdx
                                    ? {
                                        ...item,
                                        characters: item.characters.map((cc, j) =>
                                          j === cIdx ? { ...cc, speech: e.target.value } : cc
                                        ),
                                      }
                                    : item
                                );
                                onUpdateVideo({ ...video, scenes: next });
                              }}
                              placeholder="বাংলা সংলাপ লিখুন..."
                              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        {/* RIGHT: Live 9:16 Video Preview + Render & Save */}
        <div className="space-y-5 lg:col-span-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            {generationFailed && (
              <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                সতর্কতা: নতুন স্ক্রিপ্ট এখনো তৈরি হয়নি — নিচের প্লেয়ারটি আগের প্রজেক্টের। রেন্ডার করার আগে “লোকাল স্ক্রিপ্ট” দিয়ে বানান অথবা AI আবার চেষ্টা করুন।
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-900">লাইভ প্রিভিউ ও MP4 রেন্ডার</h2>
                <p className="truncate text-[11px] text-slate-500">চলমান প্রজেক্ট: {video.title}</p>
                {(() => {
                  const songLabels = Array.from(
                    new Set(
                      video.scenes.flatMap((sc) =>
                        sc.characters
                          .filter(
                            (ch) =>
                              ch.customAudioDataUrl || ch.customAudioUrl || ch.customAudioAssetId
                          )
                          .map((ch) => {
                            const found = ch.customAudioAssetId
                              ? hybridAssets.find((a) => a.id === ch.customAudioAssetId)
                              : undefined;
                            return found?.name || (ch.customAudioDataUrl ? 'নিজস্ব MP3' : 'কাস্টম অডিও');
                          })
                      )
                    )
                  );
                  const bgmLabel = video.customBgmName
                    ? video.customBgmName
                    : video.customBgmAssetId
                      ? hybridAssets.find((a) => a.id === video.customBgmAssetId)?.name || 'নিজস্ব BGM'
                      : '';
                  if (songLabels.length === 0 && !bgmLabel) return null;
                  return (
                    <p className="mt-0.5 truncate text-[11px] font-semibold text-emerald-700">
                      যুক্ত অডিও:{' '}
                      {[
                        songLabels.length > 0 ? `গান (${songLabels.join(', ')})` : '',
                        bgmLabel ? `BGM (${bgmLabel})` : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  );
                })()}
              </div>
              <span className="font-mono-tabular text-xs text-slate-500 shrink-0">
                {elapsedSec.toFixed(1)}s / {totalDuration.toFixed(1)}s
              </span>
            </div>

            <div className="mt-3 flex justify-center rounded-xl border border-slate-200 bg-slate-100 p-3">
              <canvas
                ref={canvasRef}
                className={`rounded-lg border border-slate-300 bg-white shadow-sm ${
                  video.aspectRatio === '1:1'
                    ? 'aspect-square w-full max-w-[340px]'
                    : 'aspect-[9/16] max-h-[500px] w-auto'
                }`}
              />
            </div>
            <label className="mt-2 inline-flex items-center gap-2 text-xs font-medium text-slate-600">
              <input
                type="checkbox"
                checked={showLipSyncGuide}
                onChange={(e) => setShowLipSyncGuide(e.target.checked)}
                className="accent-cyan-600"
              />
              প্রিভিউতে লিপ-সিঙ্ক মুখের গাইড দেখান
            </label>

            {/* Scrubber */}
            <input
              type="range"
              min={0}
              max={Math.max(1, totalDuration)}
              step={0.1}
              value={elapsedSec}
              onChange={(e) => {
                stopPlayback();
                setElapsedSec(Number(e.target.value));
              }}
              className="mt-3 w-full accent-slate-900"
            />

            {/* Player Controls */}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => (isPlaying ? stopPlayback() : startPlayback(elapsedSec))}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
              >
                {isPlaying ? (
                  <>
                    <Pause className="h-3.5 w-3.5" />
                    <span>বিরতি</span>
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5" />
                    <span>প্লে করুন</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => startPlayback(0)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>শুরু</span>
              </button>
            </div>

            {/* Render & Permanent Save CTA */}
            <div className="mt-4 border-t border-slate-100 pt-4 space-y-2.5">
              <button
                type="button"
                onClick={handleRenderAndSave}
                disabled={isRecording || isGenerating}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                <Save className="h-4 w-4" />
                <span>
                  {isRecording
                    ? `${renderStage} (${renderPct}%)`
                    : 'ভিডিও রেন্ডার ও স্থায়ীভাবে সেইভ করুন (MP4)'}
                </span>
              </button>

              {isRecording && (
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full bg-emerald-600 transition-all"
                    style={{ width: `${renderPct}%` }}
                  />
                </div>
              )}

              {lastRendered && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap gap-2">
                    <a
                      href={
                        lastRendered.serverUrl
                          ? `${lastRendered.serverUrl}?download=1`
                          : lastRendered.objectUrl || '#'
                      }
                      download={lastRendered.filename}
                      onClick={(e) => {
                        if (!lastRendered.serverUrl && lastRendered.blob) {
                          e.preventDefault();
                          handleDownloadBlob(lastRendered.blob, lastRendered.filename);
                        }
                      }}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-emerald-600 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>MP4 ডাউনলোড করুন</span>
                    </a>

                    <button
                      type="button"
                      disabled={isPublishing || (!settings.pageAccessToken && !settings.webhookUrl)}
                      onClick={async () => {
                        setIsPublishing(true);
                        try {
                          await onPublishVideo(video, lastRendered);
                          setStatusMsg({
                            type: 'ok',
                            text: 'ভিডিও Facebook Page-এ সফলভাবে পোস্ট হয়েছে!',
                          });
                        } catch (err) {
                          setStatusMsg({
                            type: 'err',
                            text:
                              err instanceof Error ? err.message : 'Facebook পোস্ট ব্যর্থ হয়েছে।',
                          });
                        } finally {
                          setIsPublishing(false);
                        }
                      }}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>{isPublishing ? 'পোস্ট হচ্ছে...' : 'Facebook-এ পোস্ট'}</span>
                    </button>
                  </div>

                  {(lastRendered.objectUrl || lastRendered.serverUrl) && (
                    <div className="rounded-lg border border-slate-200 bg-slate-900 p-2">
                      <video
                        src={lastRendered.objectUrl || lastRendered.serverUrl}
                        controls
                        playsInline
                        className="mx-auto max-h-[240px] w-full rounded bg-black"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Facebook Caption Copy Box */}
            <div className="mt-4 border-t border-slate-100 pt-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">Facebook / Reels ক্যাপশন</span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(video.fbCaption || '');
                    setCopiedCaption(true);
                    setTimeout(() => setCopiedCaption(false), 1800);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-slate-900"
                >
                  {copiedCaption ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedCaption ? 'কপি হয়েছে' : 'কপি'}</span>
                </button>
              </div>
              <textarea
                rows={2}
                value={video.fbCaption}
                onChange={(e) => onUpdateVideo({ ...video, fbCaption: e.target.value })}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800"
              />
            </div>
          </div>

          {/* Saved Rendered Videos Vault Panel */}
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Film className="h-4 w-4 text-slate-700" />
                <span>সংরক্ষিত ভিডিও গ্যালারি ({savedRenderedVideos.length})</span>
              </h2>
              <span className="text-xs text-slate-500">রিলোড করলেও থাকবে</span>
            </div>

            {playingSavedUrl && (
              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-900 p-2.5">
                <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-white">
                  <span className="truncate">{playingSavedUrl.title}</span>
                  <button
                    type="button"
                    onClick={() => setPlayingSavedUrl(null)}
                    className="text-slate-300 hover:text-white"
                  >
                    বন্ধ করুন
                  </button>
                </div>
                <video
                  src={playingSavedUrl.url}
                  controls
                  autoPlay
                  className="max-h-[340px] w-full rounded bg-black"
                />
              </div>
            )}

            {savedRenderedVideos.length === 0 ? (
              <div className="mt-3 rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
                এখনো কোনো রেন্ডার করা ভিডিও সেইভ করা হয়নি। ওপরের{' '}
                <strong>"ভিডিও রেন্ডার ও স্থায়ীভাবে সেইভ করুন"</strong> বাটনে চাপ দিলে এখানে স্থায়ীভাবে
                জমা হবে।
              </div>
            ) : (
              <div className="mt-3 max-h-[280px] space-y-2 overflow-y-auto pr-1">
                {savedRenderedVideos.map((sv) => (
                  <div
                    key={sv.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-bold text-slate-900">{sv.title}</div>
                      <div className="font-mono-tabular text-[11px] text-slate-500">
                        {sv.durationSec.toFixed(1)}s · {(sv.sizeBytes / (1024 * 1024)).toFixed(2)} MB
                        · {sv.aspectRatio}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handlePlaySavedItem(sv)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                      >
                        <Volume2 className="h-3.5 w-3.5" />
                        <span>দেখুন</span>
                      </button>
                      {sv.serverUrl ? (
                        <a
                          href={`${sv.serverUrl}?download=1`}
                          download={`${sv.id}.${sv.mimeType?.includes('mp4') ? 'mp4' : 'webm'}`}
                          title="MP4 ডাউনলোড"
                          className="rounded-md border border-slate-300 bg-white p-1.5 text-slate-700 hover:bg-slate-100"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </a>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleDownloadSavedItem(sv)}
                          title="MP4 ডাউনলোড"
                          className="rounded-md border border-slate-300 bg-white p-1.5 text-slate-700 hover:bg-slate-100"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDeleteSavedRenderedVideo(sv.id)}
                        title="মুছে ফেলুন"
                        className="rounded-md border border-slate-300 bg-white p-1.5 text-slate-500 hover:border-red-200 hover:text-red-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
