import type { ComicItem } from '../types/comic';
import { computeUpcomingBdSlots, DEFAULT_BD_SLOTS } from './scheduleHelper';

const initialSlots = computeUpcomingBdSlots(DEFAULT_BD_SLOTS, 4, 0);

export const STARTER_COMICS: ComicItem[] = [
  {
    id: 'starter_farhan_cow_01',
    title: 'ফারহান ও দুষ্টু গরুর ঘাস-যুদ্ধ! 🐄🤣',
    category: 'গ্রামীণ কমেডি ও প্রাণী',
    layout: '2-panel',
    paperTheme: 'studio_white',
    seed: 104729,
    createdAt: new Date().toISOString(),
    scheduledFor: initialSlots[0]?.toISOString(),
    status: 'draft',
    fbCaption:
      'মাঠে গিয়ে গরুর সামনে গান গাইলে যা হয়! 🤣🐄 আপনাদের গ্রামেও কি এমন গরু আছে?\n\n#FarhanCowGoat #BanglaCartoon #VillageComedy',
    panels: [
      {
        panelIndex: 0,
        captionTop: 'সকালবেলা · সবুজ মাঠে',
        sceneProp: 'exclamation',
        moodFx: 'sparkles',
        characters: [
          {
            id: 'farhan',
            name: 'ফারহান',
            side: 'left',
            expression: 'happy',
            pose: 'hands_up',
            speech: 'বাহ! আজ তো দারুণ রোদ, এখানেই বসে একটু গান গাই!',
          },
          {
            id: 'cow',
            name: 'গরু',
            side: 'right',
            expression: 'deadpan',
            pose: 'standing',
            speech: 'হাম্বাআ! আমার ঘাসের ওপর বসলি কেন রে?!',
          },
        ],
      },
      {
        panelIndex: 1,
        captionTop: '১০ সেকেন্ড পর...',
        sceneProp: 'sweat',
        moodFx: 'exclamation',
        characters: [
          {
            id: 'farhan',
            name: 'ফারহান',
            side: 'left',
            expression: 'shocked',
            pose: 'running',
            speech: 'ওরে বাবা! গরু তেড়ে আসছে, পালাও ভাই!',
          },
          {
            id: 'cow',
            name: 'গরু',
            side: 'right',
            expression: 'angry',
            pose: 'pointing',
            speech: 'হাম্বাআআ! আজ তোকে গুঁতো দিয়ে ছাড়ব!',
          },
        ],
      },
    ],
  },
  {
    id: 'starter_farhan_goat_02',
    title: 'ছাগলের কূটনীতি ও ফারহানের চা-নাশতা! 🐐☕',
    category: 'গ্রামীণ কমেডি ও প্রাণী',
    layout: '2-panel',
    paperTheme: 'cream_sketch',
    seed: 229140,
    createdAt: new Date().toISOString(),
    scheduledFor: initialSlots[1]?.toISOString(),
    status: 'scheduled',
    fbCaption:
      'চা-বিস্কুট রেখে একটু অন্যদিকে তাকালেই ছাগলের কারসাজি! 🐐☕😂\n\n#FarhanGoat #BanglaMeme #VillageFun',
    panels: [
      {
        panelIndex: 0,
        captionTop: 'টং দোকানের সামনে',
        sceneProp: 'tea_cup',
        moodFx: 'sparkles',
        characters: [
          {
            id: 'farhan',
            name: 'ফারহান',
            side: 'left',
            expression: 'happy',
            pose: 'holding_tea',
            speech: 'গরম চা আর বিস্কুট রেখে একটু ফোনে দেখি!',
          },
          {
            id: 'goat',
            name: 'ছাগল',
            side: 'right',
            expression: 'smug',
            pose: 'standing',
            speech: 'মে-এ্যা! বিস্কুটের গন্ধটা তো বেশ দারুণ লাগছে!',
          },
        ],
      },
      {
        panelIndex: 1,
        captionTop: 'এক পলক পরেই...',
        sceneProp: 'question',
        moodFx: 'sweat',
        characters: [
          {
            id: 'farhan',
            name: 'ফারহান',
            side: 'left',
            expression: 'shocked',
            pose: 'facepalm',
            speech: 'অ্যাঁ?! আমার সব বিস্কুট ছাগলে খেয়ে ফেলল?!',
          },
          {
            id: 'goat',
            name: 'ছাগল',
            side: 'right',
            expression: 'laughing',
            pose: 'shrugging',
            speech: 'মে-এ্যা-এ্যা! ধন্যবাদ ফারহান ভাই, কাল আবার এনো!',
          },
        ],
      },
    ],
  },
];

export const STARTER_COMIC: ComicItem = STARTER_COMICS[0];
