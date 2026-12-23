"use client";

import Link from "next/link";
import { type ReactNode, type RefObject, useRef } from "react";
import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import { AlertTriangle, Info } from "lucide-react";
import { lowestTierWithFeature, hasFeature } from "@narriflow/validators";
import { Button } from "@narriflow/ui/components/button";
import { MediaWell } from "@narriflow/ui/components/media-well";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import { UpgradeBanner } from "../../_components/upgrade";
import { featureUpgradePrompt } from "@/lib/feature-upgrade-prompt";
import { formatDuration } from "@/lib/format";
import { AdvancedClipSettings } from "./advanced-clip-settings";
import type { deriveCampaignActionPlan } from "./campaign-command-state";
import { ClipsPanel } from "./clips-panel";
import { MoreMoments, SelectionNotice } from "./more-moments";
import { ProcessingPanel } from "./processing-panel";
import { useProjectProgressFinishing } from "./project-events-provider";
import type { ProjectDetailData, ProjectRecord, ProjectView } from "./project-view-model";
import { RenderStatusNotice } from "./render-status-notice";
import { SourceHoverPreview } from "./source-hover-preview";
import { SourceThumb } from "./source-thumb";
import { useProjectGeneration } from "./use-project-generation";
import { recipeLine } from "../../upload/_components/recipe-picker";
import type { GenerationContentStart } from "@narriflow/validators";

type CampaignPlan = ReturnType<typeof deriveCampaignActionPlan>;

/**
 * The Clips tab: a draft pack points back to setup, the processing panel shows
 * while a run or ingest is in flight, and otherwise the setup cards (transcribe,
 * then detect) give way to the ranked clips once any exist.
 */
export function ProjectClipsTab(props: ProjectClipsTabProps) {
	// Outlives every layout inside it, so it can hold the keyboard focus when a layout takes the focused control away.
	const area = useRef<HTMLDivElement>(null);
	return (
		<Box
			ref={area}
			role="region"
			aria-label="Clips"
			tabIndex={-1}
			borderRadius="l2"
			_focusVisible={{ outline: "2px solid", outlineColor: "accent.focusRing", outlineOffset: "4px" }}
		>
			<ClipsTabLayout {...props} area={area} />
		</Box>
	);
}

interface ProjectClipsTabProps {
	projectId: string;
	detail: ProjectDetailData;
	project: ProjectRecord;
	view: ProjectView;
	campaign: CampaignPlan;
	sourceVideoUrl: string | null;
	canManageBilling: boolean;
}

function ClipsTabLayout({
	projectId,
	detail,
	project,
	view,
	campaign,
	sourceVideoUrl,
	canManageBilling,
	area,
}: ProjectClipsTabProps & { area: RefObject<HTMLDivElement | null> }) {
	const { clips } = detail;
	// The bar finishes to 100 before the results take the panel's place.
	const finishing = useProjectProgressFinishing();
	const moreMoments = <MoreMoments projectId={projectId} canAdd={view.canEdit} area={area} />;
	const selectionNotice = view.generationMode === "clip" ? <SelectionNotice projectId={projectId} /> : null;
	const durationSec = project.sourceDurationSeconds;
	const timecode = typeof durationSec === "number" && durationSec > 0 ? formatDuration(durationSec) : undefined;

	if (view.isDraftPack && !view.failedDraftImport) {
		return (
			<Flex
				align="center"
				justify="space-between"
				gap="3"
				wrap="wrap"
				p="4"
				bg="bg.panel"
				borderWidth="1px"
				borderColor="border.card"
				borderRadius="l3"
			>
				<Flex align="center" gap="2">
					<Info size={14} aria-hidden />
					<Text fontSize="sm" color="fg.muted">
						This project's setup isn't finished yet.
					</Text>
				</Flex>
				<Button size="sm" variant="subtle" asChild>
					<Link href={`/upload?project=${projectId}`}>Finish setup</Link>
				</Button>
			</Flex>
		);
	}

	// A failed draft shows its failure in the panel without counting as work in progress.
	if (view.showProcessingPanel || view.failedDraftImport || finishing) {
		const panel = (
			<ProcessingPanel
				projectId={projectId}
				mediaWell={
					<MediaWell ratio={16 / 9} timecode={timecode}>
						<SourceHoverPreview src={sourceVideoUrl}>
							<SourceThumb
								projectId={projectId}
								title={project.title}
								sourceType={project.sourceType}
								sourceInput={project.sourceInput}
								sourceMediaUrl={project.sourceMediaUrl}
                thumbnail={project.thumbnail}
							/>
						</SourceHoverPreview>
					</MediaWell>
				}
				projectTitle={project.title}
				notifyOnComplete={project.notifyOnComplete}
				ingestAttemptsExhausted={view.ingestAttemptsExhausted}
				ingestFromDrivePicker={view.ingestFromDrivePicker}
				ingestRetryLimitMessage={view.ingestRetryLimitMessage}
				quotaBlockedMessage={view.quotaBlockedMessage}
				quotaUpgrade={view.quotaUpgrade}
				advancedSettingsProps={view.advancedSettings}
				defaultSourceLanguageCode={project.languageCode}
				canEdit={view.canEdit}
			/>
		);
		// Once clips render, their run's answer is in, and it outlives the clips. An earlier stage belongs to a run with none yet.
		if (view.activeRun?.stage !== "clip_rendering" || view.generationMode !== "clip") return panel;
		return (
			<Stack gap="5">
				{selectionNotice}
				{panel}
				{/* With every clip deleted, a failed render must not hide the moments that can still be added. */}
				{clips.length === 0 ? moreMoments : null}
			</Stack>
		);
	}

	if (!view.transcriptReady) {
		const committed = view.committedStart;
		return (
			<SetupCard
				projectId={projectId}
				kind="transcription"
				committed={committed}
				title="AI Transcription"
				description={committed ? "This project starts with the settings it was submitted with." : "Queue transcription with the current clip preferences."}
				actionLabel={view.transcriptInFlight ? "Transcribing…" : committed ? "Start with these settings" : "Start transcription"}
				disabled={!view.isIngestReady || view.transcriptInFlight || view.planLimitMessage !== null}
				canEdit={view.canEdit}
				notice={
					<>
						{!view.isIngestReady && (
							<Flex align="center" gap="1.5" mt="1.5" color="warning.fg">
								<AlertTriangle size={13} aria-hidden />
								<Text fontSize="xs">Transcription is disabled until ingest is ready.</Text>
							</Flex>
						)}
						<PlanLimitNotice message={view.planLimitMessage} upgrade={view.lengthUpgrade} />
					</>
				}
				settings={
					committed ? (
						<Text fontSize="sm" color="fg.muted" px="3" py="2.5" borderRadius="l2" bg="bg.soft">
							{recipeLine({ languageCode: committed.languageCode, contentPack: committed.contentPack, finishing: committed.finishing })}
						</Text>
					) : (
						<AdvancedClipSettings
							{...view.advancedSettings}
							sourceLanguageEditable={true}
							defaultSourceLanguageCode={project.languageCode}
						/>
					)
				}
			/>
		);
	}

	if (clips.length === 0) {
		return (
			<Stack gap="8">
				{/* What the run found still holds after its clips are deleted. */}
				{selectionNotice}
				<SetupCard
					projectId={projectId}
					kind="detection"
					title="AI Clip Detection"
					description="Detect clip-worthy moments and score them for virality."
					actionLabel={view.detectionInFlight ? "Detecting…" : "Detect clips"}
					disabled={view.detectionInFlight}
					canEdit={view.canEdit}
					settings={
						<AdvancedClipSettings
							{...view.advancedSettings}
							sourceLanguageEditable={false}
							defaultSourceLanguageCode={project.languageCode}
						/>
					}
				/>
				{/* A run's clips can all be deleted while its other moments are still here. */}
				{view.generationMode === "clip" ? moreMoments : null}
			</Stack>
		);
	}

	const isFreeTier = !hasFeature(view.pricingTier, "export.noWatermark");
	return (
		<Stack gap="5">
			{/* No "Regenerate clips" affordance once a clip set exists — market-aligned
			    with Vizard's one-shot clipping model. Failed and zero-clip runs still
			    expose Retry/Re-run detection in the processing panel, and the first
			    detection is Step 02. */}
			{isFreeTier && (
				<UpgradeBanner
					message="Export in 1080p without the watermark."
					tier={lowestTierWithFeature("export.noWatermark")}
					canManageBilling={canManageBilling}
				/>
			)}
			<RenderStatusNotice projectId={projectId} status={view.renderStatus} canEdit={view.canEdit} />
			{selectionNotice}
			{/* Ranked-row results. The view's single solid button — "Render selected" —
			    lives in this panel's toolbar. */}
			<ClipsPanel
				clips={clips}
				projectId={projectId}
				mode={view.generationMode}
				isFreeTier={isFreeTier}
				can1080pExport={hasFeature(view.pricingTier, "export.1080p")}
				defaultAspectRatio={view.defaultAspectRatio}
				sourceVideoUrl={sourceVideoUrl}
				actionAvailability={campaign.availability}
				upgradePrompts={campaign.upgradePrompts}
				canEdit={view.canEdit}
				export4k={project.sourceSupports4k ? { upgrade: featureUpgradePrompt(view.pricingTier, "export.4k", "Upgrade to export in 4K") } : null}
				moreMoments={moreMoments}
			/>
		</Stack>
	);
}

/** One setup step: a title, its action and the processing settings the action submits. */
function SetupCard({
	projectId,
	kind,
	committed = null,
	title,
	description,
	actionLabel,
	disabled,
	canEdit,
	notice,
	settings,
}: {
	projectId: string;
	kind: "transcription" | "detection";
	/** A committed pack's settings: the start sends these, and the card shows them instead of a form. */
	committed?: GenerationContentStart | null;
	title: string;
	description: string;
	actionLabel: string;
	disabled: boolean;
	canEdit: boolean;
	notice?: ReactNode;
	settings: ReactNode;
}) {
	const { pending, error, onSubmit } = useProjectGeneration(projectId, kind, committed);
	return (
		<form onSubmit={onSubmit}>
			<Stack gap="4">
				<Flex align="flex-start" justify="space-between" gap="4" wrap="wrap">
					<Box>
						<Text fontSize="16px" fontWeight="500" color="fg">
							{title}
						</Text>
						<Text fontSize="sm" color="fg.muted" mt="0.5">
							{description}
						</Text>
						{notice}
					</Box>
					{canEdit ? (
						<Button
							type="submit"
							size="sm"
							flexShrink={0}
							disabled={disabled}
							loading={pending}
							loadingText="Starting…"
						>
							{actionLabel}
						</Button>
					) : null}
				</Flex>
				{error ? (
					<Flex align="center" gap="1.5" color="danger.fg">
						<AlertTriangle size={12} aria-hidden />
						<Text fontSize="xs">{error}</Text>
					</Flex>
				) : null}
				{canEdit ? settings : null}
			</Stack>
		</form>
	);
}
