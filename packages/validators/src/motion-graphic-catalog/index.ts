import type { MotionGraphicFamilyEntry } from "../motion-graphic";
import { chatPair } from "./chat-pair";
import { commentCard } from "./comment-card";
import { duoColumns } from "./duo-columns";
import { followCard } from "./follow-card";
import { horizontalBars } from "./horizontal-bars";
import { identityLabel } from "./identity-label";
import { imagePost } from "./image-post";
import { imageSequence } from "./image-sequence";
import { metricCard } from "./metric-card";
import { reviewCard } from "./review-card";
import { scoreGauge } from "./score-gauge";
import { singleProgress } from "./single-progress";
import { subscribeCta } from "./subscribe-cta";
import { quoteType } from "./quote-type";
import { textPost } from "./text-post";
import { trendLine } from "./trend-line";
import { rankResult } from "./rank-result";
import { factTip } from "./fact-tip";
import { actionButton } from "./action-button";
import { areaTrend } from "./area-trend";
import { compareChoice } from "./compare-choice";
import { checklist } from "./checklist";
import { quizPoll } from "./quiz-poll";
import { handleTag } from "./handle-tag";
import { socialActions } from "./social-actions";
import { messageSequence } from "./message-sequence";
import { chapterTitle } from "./chapter-title";
import { deviceFrame } from "./device-frame";
import { quoteFrame } from "./quote-frame";
import { offerTag } from "./offer-tag";
import { arrowNote } from "./arrow-note";
import { awardBadge } from "./award-badge";
import { countdown } from "./countdown";
import { reactionSticker } from "./reaction-sticker";
import { keywordPop } from "./keyword-pop";
import { calloutLeader } from "./callout-leader";
import { cursorAction } from "./cursor-action";
import { columnChart } from "./column-chart";
import { shareChart } from "./share-chart";
import { placeDate } from "./place-date";
import { notificationStack } from "./notification-stack";
import { comparisonMark } from "./comparison-mark";
import { statCounter } from "./stat-counter";
import { radialScore } from "./radial-score";
import { progressTrack } from "./progress-track";
import { milestonePath } from "./milestone-path";
import { ratingSummary } from "./rating-summary";
import { doodleLine } from "./doodle-line";
import { doodleChalk } from "./doodle-chalk";
import { doodleCutout } from "./doodle-cutout";
import { doodlePixel } from "./doodle-pixel";
import { doodleCozy } from "./doodle-cozy";
import { doodleWord } from "./doodle-word";
import { questionOpener } from "./question-opener";
import { setupPayoff } from "./setup-payoff";
import { contextRibbon } from "./context-ribbon";
import { sourceCitation } from "./source-citation";
import { documentExcerpt } from "./document-excerpt";
import { sourceInset } from "./source-inset";
import { beforeAfterExhibit } from "./before-after-exhibit";
import { studyFinding } from "./study-finding";
import { overlapVenn } from "./overlap-venn";
import { decisionFork } from "./decision-fork";
import { feedbackLoop } from "./feedback-loop";
import { hierarchyTree } from "./hierarchy-tree";
import { quadrantMatrix } from "./quadrant-matrix";
import { causeChain } from "./cause-chain";
import { funnelStages } from "./funnel-stages";
import { keyCombo } from "./key-combo";
import { menuPath } from "./menu-path";
import { ingredientMeasure } from "./ingredient-measure";
import { exerciseSet } from "./exercise-set";
import { matchScore } from "./match-score";

/**
 * Every Motion Graphic family with its templates, in library display order. A new family is one
 * file in this folder and one line here; a new template id is also appended to `ids.snapshot.json`, and a
 * removed template's id leaves it.
 */
export const MOTION_GRAPHIC_CATALOG: readonly MotionGraphicFamilyEntry[] = [
  metricCard,
  scoreGauge,
  horizontalBars,
  duoColumns,
  trendLine,
  singleProgress,
  followCard,
  commentCard,
  subscribeCta,
  textPost,
  imagePost,
  reviewCard,
  chatPair,
  imageSequence,
  rankResult,
  factTip,
  quoteType,
  actionButton,
  identityLabel,
  statCounter,
  radialScore,
  progressTrack,
  milestonePath,
  ratingSummary,
  areaTrend,
  compareChoice,
  checklist,
  quizPoll,
  handleTag,
  socialActions,
  messageSequence,
  chapterTitle,
  deviceFrame,
  quoteFrame,
  offerTag,
  arrowNote,
  awardBadge,
  countdown,
  reactionSticker,
  keywordPop,
  calloutLeader,
  cursorAction,
  columnChart,
  shareChart,
  placeDate,
  notificationStack,
  comparisonMark,
  doodleLine,
  doodleChalk,
  doodleCutout,
  doodlePixel,
  doodleCozy,
  doodleWord,
  questionOpener,
  setupPayoff,
  contextRibbon,
  sourceCitation,
  documentExcerpt,
  sourceInset,
  beforeAfterExhibit,
  studyFinding,
  overlapVenn,
  decisionFork,
  feedbackLoop,
  hierarchyTree,
  quadrantMatrix,
  causeChain,
  funnelStages,
  keyCombo,
  menuPath,
  ingredientMeasure,
  exerciseSet,
  matchScore,
];
