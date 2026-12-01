import type { GraphicProgram } from "./contract";
import { chatPairProgram } from "./families/chat-pair";
import { commentCardProgram } from "./families/comment-card";
import { duoColumnsProgram } from "./families/duo-columns";
import { followCardProgram } from "./families/follow-card";
import { horizontalBarsProgram } from "./families/horizontal-bars";
import { identityLabelProgram } from "./families/identity-label";
import { imagePostProgram } from "./families/image-post";
import { imageSequenceProgram } from "./families/image-sequence";
import { metricCardProgram } from "./families/metric-card";
import { quoteTypeProgram } from "./families/quote-type";
import { reviewCardProgram } from "./families/review-card";
import { scoreGaugeProgram } from "./families/score-gauge";
import { singleProgressProgram } from "./families/single-progress";
import { subscribeCtaProgram } from "./families/subscribe-cta";
import { textPostProgram } from "./families/text-post";
import { trendLineProgram } from "./families/trend-line";
import { rankResultProgram } from "./families/rank-result";
import { factTipProgram } from "./families/fact-tip";
import { actionButtonProgram } from "./families/action-button";
import { areaTrendProgram } from "./families/area-trend";
import { compareChoiceProgram } from "./families/compare-choice";
import { checklistProgram } from "./families/checklist";
import { quizPollProgram } from "./families/quiz-poll";
import { handleTagProgram } from "./families/handle-tag";
import { socialActionsProgram } from "./families/social-actions";
import { messageSequenceProgram } from "./families/message-sequence";
import { chapterTitleProgram } from "./families/chapter-title";
import { deviceFrameProgram } from "./families/device-frame";
import { quoteFrameProgram } from "./families/quote-frame";
import { offerTagProgram } from "./families/offer-tag";
import { arrowNoteProgram } from "./families/arrow-note";
import { awardBadgeProgram } from "./families/award-badge";
import { countdownProgram } from "./families/countdown";
import { reactionStickerProgram } from "./families/reaction-sticker";
import { keywordPopProgram } from "./families/keyword-pop";
import { calloutLeaderProgram } from "./families/callout-leader";
import { cursorActionProgram } from "./families/cursor-action";
import { columnChartProgram } from "./families/column-chart";
import { shareChartProgram } from "./families/share-chart";
import { placeDateProgram } from "./families/place-date";
import { notificationStackProgram } from "./families/notification-stack";
import { comparisonMarkProgram } from "./families/comparison-mark";
import { statCounterProgram } from "./families/stat-counter";
import { radialScoreProgram } from "./families/radial-score";
import { progressTrackProgram } from "./families/progress-track";
import { milestonePathProgram } from "./families/milestone-path";
import { ratingSummaryProgram } from "./families/rating-summary";
import { doodleLineProgram } from "./families/doodle-line";
import { doodleChalkProgram } from "./families/doodle-chalk";
import { doodleCutoutProgram } from "./families/doodle-cutout";
import { doodlePixelProgram } from "./families/doodle-pixel";
import { doodleCozyProgram } from "./families/doodle-cozy";
import { doodleWordProgram } from "./families/doodle-word";
import { questionOpenerProgram } from "./families/question-opener";
import { setupPayoffProgram } from "./families/setup-payoff";
import { contextRibbonProgram } from "./families/context-ribbon";
import { sourceCitationProgram } from "./families/source-citation";
import { documentExcerptProgram } from "./families/document-excerpt";
import { sourceInsetProgram } from "./families/source-inset";
import { beforeAfterExhibitProgram } from "./families/before-after-exhibit";
import { studyFindingProgram } from "./families/study-finding";
import { overlapVennProgram } from "./families/overlap-venn";
import { decisionForkProgram } from "./families/decision-fork";
import { feedbackLoopProgram } from "./families/feedback-loop";
import { hierarchyTreeProgram } from "./families/hierarchy-tree";
import { quadrantMatrixProgram } from "./families/quadrant-matrix";
import { causeChainProgram } from "./families/cause-chain";
import { funnelStagesProgram } from "./families/funnel-stages";
import { keyComboProgram } from "./families/key-combo";
import { menuPathProgram } from "./families/menu-path";
import { ingredientMeasureProgram } from "./families/ingredient-measure";
import { exerciseSetProgram } from "./families/exercise-set";
import { matchScoreProgram } from "./families/match-score";

/** Every family program, by family id. A new family is one file in `families/` and one line here. */
export const MOTION_GRAPHIC_PROGRAMS: ReadonlyMap<string, GraphicProgram> = new Map(
  [
    metricCardProgram,
    scoreGaugeProgram,
    horizontalBarsProgram,
    duoColumnsProgram,
    trendLineProgram,
    singleProgressProgram,
    followCardProgram,
    commentCardProgram,
    subscribeCtaProgram,
    textPostProgram,
    imagePostProgram,
    reviewCardProgram,
    chatPairProgram,
    imageSequenceProgram,
    rankResultProgram,
    factTipProgram,
    quoteTypeProgram,
    actionButtonProgram,
    identityLabelProgram,
    statCounterProgram,
    radialScoreProgram,
    progressTrackProgram,
    milestonePathProgram,
    ratingSummaryProgram,
    areaTrendProgram,
    compareChoiceProgram,
    checklistProgram,
    quizPollProgram,
    handleTagProgram,
    socialActionsProgram,
    messageSequenceProgram,
    chapterTitleProgram,
    deviceFrameProgram,
    quoteFrameProgram,
    offerTagProgram,
    arrowNoteProgram,
    awardBadgeProgram,
    countdownProgram,
    reactionStickerProgram,
    keywordPopProgram,
    calloutLeaderProgram,
    cursorActionProgram,
    columnChartProgram,
    shareChartProgram,
    placeDateProgram,
    notificationStackProgram,
    comparisonMarkProgram,
    doodleLineProgram,
    doodleChalkProgram,
    doodleCutoutProgram,
    doodlePixelProgram,
    doodleCozyProgram,
    doodleWordProgram,
    questionOpenerProgram,
    setupPayoffProgram,
    contextRibbonProgram,
    sourceCitationProgram,
    documentExcerptProgram,
    sourceInsetProgram,
    beforeAfterExhibitProgram,
    studyFindingProgram,
    overlapVennProgram,
    decisionForkProgram,
    feedbackLoopProgram,
    hierarchyTreeProgram,
    quadrantMatrixProgram,
    causeChainProgram,
    funnelStagesProgram,
    keyComboProgram,
    menuPathProgram,
    ingredientMeasureProgram,
    exerciseSetProgram,
    matchScoreProgram,
  ].map((program) => [program.family, program]),
);

export function motionGraphicProgram(family: string): GraphicProgram | undefined {
  return MOTION_GRAPHIC_PROGRAMS.get(family);
}
