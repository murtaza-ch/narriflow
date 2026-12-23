"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { Box, Flex, Image, Text } from "@chakra-ui/react";
import { isApiError } from "@narriflow/api-client/core";
import { Button } from "@narriflow/ui/components/button";
import { Progress } from "@narriflow/ui/components/progress";
import { Spinner } from "@narriflow/ui/components/spinner";
import { EDITOR_PACKAGE_MAX_CLIP_SEC, type ClipExportSnapshot, type EditorPackageView } from "@narriflow/validators";
import { Download, RefreshCw } from "lucide-react";
import { upgradePromptFromFailure } from "@/lib/authenticated-request-browser";
import { formatComingTime, formatFileSize } from "@/lib/format";
import { browserFailureFromApiError, isUncertainFailure } from "@/lib/publishing-client";
import { PlanLimitNotice } from "../../../../../../_components/plan-limit-notice";
import { LockedButton, useUpgrade, type UpgradePrompt } from "../../../../../../_components/upgrade";
import { ErrorLine, Section, TILE_PROPS, TileBody } from "./delivery-tiles";
import { type PercentMemory, useExportPercent } from "./use-export-percent";

type Format = Pick<ClipExportSnapshot["variants"][number], "id" | "hasAsset" | "durationSec">;
type RowState = "none" | "preparing" | "ready" | "failed";

/** The longest a ready row waits before it reads the clock again: a sleeping laptop holds timers back. */
const CLOCK_CHECK_MS = 30_000;

const PREPARE_LABEL = "Prepare for Premiere Pro";
const PREPARE_HINT = "Your clip as layers, in one ZIP";

/**
 * The clip as layers for Premiere Pro, made for the format picked on the page:
 * one row that prepares the ZIP, follows it, then downloads it. An expired
 * package reads as none, so the row offers to make it again.
 */
export function EditorPackageSection({
	variant,
	packages,
	...row
}: {
	variant: Format | undefined;
	packages: readonly EditorPackageView[];
	/** The source has no picture, so there is nothing to put on layers, on any plan. */
	audioOnly: boolean;
	/** Whether this member may make one. Every member can download one that exists. */
	canPrepare: boolean;
	/** Why the plan can't make one; `null` when it can. */
	requirement: string | null;
	upgrade: UpgradePrompt | null;
	onPrepare: (variantId: string) => Promise<void>;
	onDownload: (variantId: string) => Promise<void>;
	/** A refusal says the page is out of date: read the export again. */
	onStale: () => Promise<void>;
}) {
	// Outlives the row, which starts over with each format, so a percent resumes where it was.
	const [percents] = useState<PercentMemory>(() => new Map());
	return (
		<Section
			title="Edit in your own editor"
			info="Every caption, title and graphic is its own layer, with separate voice, music and effects, and your original shots. The ZIP is kept for 24 hours. You can make it again at any time."
		>
			{variant ? (
				<EditorPackageRow
					key={variant.id}
					variant={variant}
					item={packages.find((candidate) => candidate.variantId === variant.id) ?? null}
					percents={percents}
					{...row}
				/>
			) : null}
		</Section>
	);
}

function EditorPackageRow({
	variant,
	item,
	percents,
	audioOnly,
	canPrepare,
	requirement,
	upgrade,
	onPrepare,
	onDownload,
	onStale,
}: {
	variant: Format;
	item: EditorPackageView | null;
	percents: PercentMemory;
} & Omit<Parameters<typeof EditorPackageSection>[0], "variant" | "packages">) {
	const { openUpgrade } = useUpgrade();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<{ state: RowState; message: string } | null>(null);
	const now = useClockUntil(item?.expiresAt ?? null);
	const state: RowState = !item || (item.expiresAt && Date.parse(item.expiresAt) <= now) ? "none" : item.status;
	const announcement = useAnnouncement(state, item?.failure?.message);
	const percent = useExportPercent(
		// Never below what was reported before.
		Math.max(item?.progress ?? 0, percents.get(item?.id ?? "")?.percent ?? 0),
		state === "preparing",
		item?.id,
		percents,
	);

	async function run(action: (variantId: string) => Promise<void>, fallback: string) {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			await action(variant.id);
		} catch (failure) {
			if (isApiError(failure) && failure.status === 402) {
				const prompt = upgradePromptFromFailure(browserFailureFromApiError(failure));
				if (prompt) openUpgrade(prompt);
			}
			setError({ state, message: isApiError(failure) && failure.message ? failure.message : fallback });
			if (isUncertainFailure(failure) || (isApiError(failure) && failure.status === 404)) void onStale();
		} finally {
			setBusy(false);
		}
	}
	const prepare = () => run(onPrepare, "The ZIP could not be prepared. Try again.");
	const download = () => run(onDownload, "The ZIP could not be downloaded. Try again.");

	// A package made before a downgrade can still be downloaded, so only making one is locked.
	if (canPrepare && !audioOnly && requirement !== null && (state === "none" || state === "failed")) {
		const body = <TileBody icon={<PremiereMark />} label={PREPARE_LABEL} hint={PREPARE_HINT} />;
		return (
			<>
				{upgrade ? (
					<LockedButton {...TILE_PROPS} w="full" prompt={upgrade}>
						{body}
					</LockedButton>
				) : (
					<Button {...TILE_PROPS} w="full" disabled>
						{body}
					</Button>
				)}
				<PlanLimitNotice message={requirement} upgrade={upgrade} />
			</>
		);
	}

	const blocked =
		state === "preparing" || state === "ready"
			? null
			: !canPrepare
				? "Ask an owner, admin or editor to prepare it"
				: audioOnly
					? "Only for clips made from a video. This project only has audio"
					: !variant.hasAsset
						? "Available once the export is ready"
						: (variant.durationSec ?? 0) > EDITOR_PACKAGE_MAX_CLIP_SEC
							? `Only for clips of up to ${EDITOR_PACKAGE_MAX_CLIP_SEC / 60} minutes`
							: null;
	const row: { icon: ReactNode; label: string; hint: string; onClick?: () => void } =
		state === "preparing"
			? { icon: <QuietSpinner />, label: "Preparing your ZIP", hint: "You can leave this page" }
			: state === "ready"
				? {
						icon: (
							<Box as="span" color="accent.fg">
								<Download size={16} />
							</Box>
						),
						label: "Download ZIP",
						hint: readyHint(item, now),
						onClick: () => void download(),
					}
				: {
						icon: state === "failed" ? <RefreshCw size={16} /> : <PremiereMark />,
						label: state === "failed" ? "Try again" : PREPARE_LABEL,
						hint: blocked ?? PREPARE_HINT,
						onClick: () => void prepare(),
					};
	const preparing = state === "preparing";

	return (
		<>
			{/* One button through every state: replacing or disabling it would drop keyboard focus. */}
			<Box position="relative">
				<Button
					{...TILE_PROPS}
					w="full"
					pointerEvents={preparing ? "none" : undefined}
					pb={preparing ? "5" : TILE_PROPS.py}
					disabled={blocked !== null}
					aria-disabled={preparing || busy || undefined}
					_disabled={blocked ? undefined : { opacity: 1, cursor: "default" }}
					onClick={busy ? undefined : row.onClick}
				>
					<TileBody icon={<RowIcon>{busy ? <QuietSpinner /> : row.icon}</RowIcon>} label={row.label} hint={row.hint} />
					{preparing ? (
						<Text as="span" fontSize="13px" fontWeight="400" fontVariantNumeric="tabular-nums" color="fg.muted" aria-hidden>
							{percent}%
						</Text>
					) : null}
				</Button>
				{preparing ? (
					<Box
						position="absolute"
						insetX="3"
						bottom="2.5"
						pointerEvents="none"
						role="progressbar"
						aria-label="ZIP progress"
						aria-valuemin={0}
						aria-valuemax={100}
						aria-valuenow={percent}
					>
						<Progress value={percent} />
					</Box>
				) : null}
			</Box>
			<Text role="status" srOnly>
				{announcement}
			</Text>
			{/* A refusal goes with the state it was given in, or stays by the offer to make a new one. */}
			{error && (error.state === state || state === "none") ? (
				<ErrorLine>{error.message}</ErrorLine>
			) : state === "failed" && !busy && item?.failure ? (
				<ErrorLine quiet>{item.failure.message}</ErrorLine>
			) : null}
		</>
	);
}

function readyHint(item: EditorPackageView | null, now: number): string {
	const size = formatFileSize(item?.sizeBytes ?? null);
	const until = item?.expiresAt ? `until ${formatComingTime(item.expiresAt, now)}` : null;
	return [size, until].filter(Boolean).join(" · ");
}

/** The time, read again until `until` has passed: a row that expires on screen changes by itself. */
function useClockUntil(until: string | null): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!until) return;
		const end = Date.parse(until);
		let timer: ReturnType<typeof setTimeout>;
		const read = () => {
			const at = Date.now();
			setNow(at);
			if (at < end) timer = setTimeout(read, Math.min(end - at, CLOCK_CHECK_MS));
		};
		read();
		return () => clearTimeout(timer);
	}, [until]);
	return now;
}

/** What a screen reader hears when the row changes state. The state the page opened in is not news. */
function useAnnouncement(state: RowState, failure: string | undefined): string {
	const heard = useRef(state);
	const [text, setText] = useState("");
	useEffect(() => {
		if (heard.current === state) return;
		heard.current = state;
		setText(
			state === "preparing"
				? "Preparing your ZIP. You can leave this page."
				: state === "ready"
					? "Your ZIP is ready to download."
					: state === "failed"
						? (failure ?? "")
						: "Your ZIP is no longer available. You can prepare it again.",
		);
	}, [state, failure]);
	return text;
}

/** Every icon takes the mark's room, so the words stay in place when the row changes. */
function RowIcon({ children }: { children: ReactNode }) {
	return (
		<Flex boxSize="5" align="center" justify="center">
			{children}
		</Flex>
	);
}

/** The shared spinner is a live region of its own; this row announces its changes itself. */
function QuietSpinner() {
	return <Spinner size="xs" role="presentation" aria-label={undefined} aria-hidden />;
}

/** Premiere Pro's own icon (public/images/editors). */
function PremiereMark() {
	return (
		<Box boxSize="5" flexShrink={0} aria-hidden>
			<Image src="/images/editors/premiere.svg" alt="" boxSize="full" objectFit="contain" />
		</Box>
	);
}
