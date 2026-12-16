import type { PlainInputField, ZObject } from 'zapier-platform-core';
import { PLATFORM_LABELS } from '../types';

/** Generation and finishing settings shared by Submit Video Link and Generate Clips. */

/** Shortest first: the order the API stores, so one choice always makes one request key. */
const CLIP_LENGTH_LABELS: Record<string, string> = {
  auto: 'Auto',
  under_30s: 'Under 30 seconds',
  '30_to_59s': '30 to 59 seconds',
  '60_to_89s': '60 to 89 seconds',
  '90s_to_3m': '90 seconds to 3 minutes',
  '3_to_5m': '3 to 5 minutes',
  '5_to_10m': '5 to 10 minutes',
  '10_to_15m': '10 to 15 minutes',
};
const CLIP_LENGTH_ORDER = Object.keys(CLIP_LENGTH_LABELS);

export const GENERATION_FIELDS: PlainInputField[] = [
  {
    key: 'maxClips',
    label: 'Number of Clips',
    type: 'integer',
    helpText: 'The most clips to deliver, from 1 to 100. Leave empty for Auto: every good clip we find.',
  },
  {
    key: 'clipLengthRanges',
    label: 'Clip Length',
    list: true,
    choices: CLIP_LENGTH_LABELS,
    helpText: 'Choose one or more lengths, or leave empty for Auto. Auto can\'t be combined with other lengths. Applies before silence removal and edits. Clips of 3 to 5 minutes need a video of at least 6 minutes, 5 to 10 at least 10, and 10 to 15 at least 20.',
  },
  {
    key: 'specificMoments',
    label: 'Specific Moments',
    helpText: 'Describe moments to find, in up to 500 characters. For example: "every time the guest mentions pricing".',
  },
];

export const FINISHING_FIELDS: PlainInputField[] = [
  {
    key: 'finishingTopClips',
    label: 'Finish Automatically: Top Clips',
    type: 'integer',
    helpText:
      'When clips are ready, Narriflow exports this many of the best ones (1 to 10) and then fires the Finishing Ready trigger. Leave empty to skip. Needs a plan with campaign operations.',
  },
  {
    key: 'finishingMinScore',
    label: 'Finish Automatically: Minimum Virality Score',
    type: 'integer',
    helpText: 'Skip clips scoring below this, from 0 to 100. Only used with Top Clips.',
  },
  {
    key: 'finishingCopyPlatforms',
    label: 'Finish Automatically: Write Copy For',
    list: true,
    choices: PLATFORM_LABELS,
    helpText: 'Also write a caption for each exported clip on these platforms. Only used with Top Clips.',
  },
];

export interface SettingsInput {
  maxClips?: number | string;
  clipLengthRanges?: string[] | string;
  specificMoments?: string;
  finishingTopClips?: number | string;
  finishingMinScore?: number | string;
  finishingCopyPlatforms?: string[] | string;
}

function integer(z: ZObject, label: string, value: number | string | undefined): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) {
    throw new z.errors.Error(`${label} must be a whole number.`, 'invalid_input', 400);
  }
  return parsed;
}

function text(value: string | undefined): string | undefined {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed === '' ? undefined : trimmed;
}

/** A list field's values. Zapier sends an array, or one comma-separated string when a person maps it. */
function list(value: string[] | string | undefined): string[] {
  return (Array.isArray(value) ? value : String(value ?? '').split(',')).map((entry) => entry.trim()).filter(Boolean);
}

/** The request's `generation` object, or undefined to use the Workspace defaults. */
export function generationSettings(z: ZObject, input: SettingsInput) {
  const clipLengthRanges = list(input.clipLengthRanges).sort((a, b) => CLIP_LENGTH_ORDER.indexOf(a) - CLIP_LENGTH_ORDER.indexOf(b));
  const settings = {
    maxClips: integer(z, 'Number of Clips', input.maxClips),
    clipLengthRanges: clipLengthRanges.length > 0 ? clipLengthRanges : undefined,
    specificMoments: text(input.specificMoments),
  };
  const given = Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined));
  return Object.keys(given).length > 0 ? given : undefined;
}

/** The request's `finishing` object, or undefined when the Zap doesn't ask for finishing. */
export function finishingSettings(z: ZObject, input: SettingsInput) {
  const topClips = integer(z, 'Finish Automatically: Top Clips', input.finishingTopClips);
  const minScore = integer(z, 'Finish Automatically: Minimum Virality Score', input.finishingMinScore);
  const copyPlatforms = list(input.finishingCopyPlatforms);
  if (topClips === undefined) {
    if (minScore !== undefined || copyPlatforms.length > 0) {
      throw new z.errors.Error('Set Finish Automatically: Top Clips, or clear the other finishing fields.', 'invalid_input', 400);
    }
    return undefined;
  }
  return {
    topClips,
    ...(minScore === undefined ? {} : { minScore }),
    ...(copyPlatforms.length === 0 ? {} : { copyPlatforms }),
    delivery: 'ready_to_review',
  };
}
