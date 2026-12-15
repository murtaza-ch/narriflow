"use client";

import { type RefObject, useLayoutEffect, useRef } from "react";
import { Box, Collapsible, Flex, Spinner, Stack, Text } from "@chakra-ui/react";
import { isApiError } from "@narriflow/api-client";
import {
	clipCommands,
	clipMutationOptions,
	clipQueries,
	invalidateAfterClipChange,
	invalidateProjectClips,
	type SpareMomentsData,
} from "@narriflow/api-client/clips";
import { Button } from "@narriflow/ui/components/button";
import { toaster } from "@narriflow/ui/components/toaster";
import { skipToken, useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, Info, Plus } from "lucide-react";
import { type ClipApi, requireClipApi, useClipApi } from "@/lib/clip-media";
import { formatDuration } from "@/lib/format";
import { clipActionErrorCopy, failureNeedsStateRefetch } from "./clip-action-error-copy";

type SpareMoment = SpareMomentsData["spareMoments"][number];

/** What a run found, in the order a person needs it: a count short of the limit, then why it may look thin. */
export function selectionNotes(selection: SpareMomentsData["selection"]): string[] {
	if (!selection) return [];
	const { maxClips, clipsDelivered, belowFloor, uncheckedWindows } = selection;
	return [
		maxClips === null || clipsDelivered >= maxClips ? null : `Found ${clipsDelivered} clip${clipsDelivered === 1 ? "" : "s"} (you asked for up to ${maxClips}).`,
		belowFloor ? "This is the best moment we found, but it is below our usual quality bar." : null,
		uncheckedWindows > 0 ? "Part of the video could not be checked." : null,
	].filter((note) => note !== null);
}

/** The spare moments and the run's result facts; both parts of the page read this one query. */
function useSpareMoments(api: ClipApi | null, projectId: string) {
	const options = api ? clipQueries.spareMoments(api.clips, api.scope, projectId) : null;
	return useQuery({
		queryKey: options?.queryKey ?? ["spare-moments-unavailable"],
		queryFn: options?.queryFn ?? skipToken,
		staleTime: options?.staleTime,
	}).data;
}

/** What the run that made these clips delivered, against what was asked. Absent when there is nothing to say. */
export function SelectionNotice({ projectId }: { projectId: string }) {
	const notes = selectionNotes(useSpareMoments(useClipApi(), projectId)?.selection ?? null);
	if (notes.length === 0) return null;
	return (
		<Flex role="status" align="flex-start" gap="2.5" px="3.5" py="2.5" borderRadius="l2" bg="bg.soft">
			<Box mt="3px" color="fg.subtle" flexShrink={0}>
				<Info size={14} aria-hidden />
			</Box>
			<Stack gap="0.5" minW="0">
				{notes.map((note) => (
					<Text key={note} fontSize="13px" color="fg.muted">
						{note}
					</Text>
				))}
			</Stack>
		</Flex>
	);
}

/** Hands the keyboard focus to `next` when the element in `from` is removed with the focus inside it, whatever removed it.
 * React runs the cleanup before it takes the element out, outer components first. */
function useFocusHandoff(from: RefObject<HTMLElement | null>, next: RefObject<HTMLElement | null>) {
	useLayoutEffect(() => {
		const leaving = from.current;
		return () => {
			if (leaving?.contains(document.activeElement)) next.current?.focus({ preventScroll: true });
		};
	}, [from, next]);
}

interface MoreMomentsProps {
	projectId: string;
	/** Otherwise the list is only for reading; the page already says why nothing can change. */
	canAdd: boolean;
	/** The clips area around this section, which outlives it. */
	area: RefObject<HTMLElement | null>;
}

/** The good moments past the clip limit, closed until asked for. Each becomes a clip with one press. */
export function MoreMoments(props: MoreMomentsProps) {
	const api = useClipApi();
	const moments = useSpareMoments(api, props.projectId)?.spareMoments ?? [];
	return moments.length > 0 ? <MomentsSection {...props} api={api} moments={moments} /> : null;
}

function MomentsSection({ projectId, canAdd, area, api, moments }: MoreMomentsProps & { api: ClipApi | null; moments: SpareMoment[] }) {
	const section = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	useFocusHandoff(section, area);

	return (
		// Rows stay mounted once opened, so closing the list never loses an add in progress or its error.
		<Collapsible.Root ref={section} lazyMount>
			<Collapsible.Trigger
				ref={trigger}
				w="full"
				display="flex"
				alignItems="center"
				justifyContent="space-between"
				gap="3"
				px="4"
				py="3"
				borderRadius="l2"
				bg="bg.soft"
				fontSize="14px"
				fontWeight="500"
				color="fg"
				textAlign="left"
				cursor="pointer"
				transition="background-color 120ms ease"
				_hover={{ bg: "bg.softHover" }}
				_focusVisible={{ outline: "2px solid", outlineColor: "accent.focusRing", outlineOffset: "2px" }}
			>
				More moments found ({moments.length})
				<Collapsible.Indicator color="fg.subtle" transition="transform 150ms ease" _open={{ transform: "rotate(180deg)" }}>
					<ChevronDown size={16} aria-hidden />
				</Collapsible.Indicator>
			</Collapsible.Trigger>
			<Collapsible.Content>
				{/* `retireSourceMediaPage` deletes both together. */}
				<Text fontSize="13px" color="fg.muted" px="4" pt="3" pb="1">
					Add the ones you want to keep. We may remove the original video 90 days after import, and unused moments go with it.
				</Text>
				<Stack as="ul" listStyleType="none" gap="2" pt="2">
					{moments.map((moment) => (
						<MomentRow
							key={moment.id}
							api={api}
							projectId={projectId}
							moment={moment}
							canAdd={canAdd}
							trigger={trigger}
						/>
					))}
				</Stack>
			</Collapsible.Content>
		</Collapsible.Root>
	);
}

function MomentRow({
	api,
	projectId,
	moment,
	canAdd,
	trigger,
}: {
	api: ClipApi | null;
	projectId: string;
	moment: SpareMoment;
	canAdd: boolean;
	/** Stays when this row goes. */
	trigger: RefObject<HTMLElement | null>;
}) {
	const row = useRef<HTMLLIElement>(null);
	// Set at once, where `isPending` waits for a render: two presses in between must not ask twice.
	const asking = useRef(false);
	const title = moment.title || moment.firstLine;
	useFocusHandoff(row, trigger);

	/** The moment became a clip, or is no longer there to add. */
	function takeOffList({ queryClient, clips, scope }: ClipApi) {
		queryClient.setQueryData(clipQueries.spareMoments(clips, scope, projectId).queryKey, (current) =>
			current ? { ...current, spareMoments: current.spareMoments.filter(({ id }) => id !== moment.id) } : current,
		);
	}

	const add = useMutation({
		...clipMutationOptions,
		mutationFn: async () => {
			const bound = requireClipApi(api);
			return { bound, added: await clipCommands.addSpareMoment(bound.clips, projectId, moment.id) };
		},
		onSuccess: ({ bound, added }) => {
			takeOffList(bound);
			toaster.create({
				type: "success",
				title: "Clip added",
				// No run of this request's own: another member had added it first.
				description: added.workflowRunId === null ? "It was already in this project." : "It is rendering now.",
			});
			void invalidateAfterClipChange(bound.queryClient, bound.scope, projectId);
		},
		onError: (failure) => {
			asking.current = false;
			if (!api) return;
			if (isApiError(failure) && failure.code === "spare_moment_unavailable") {
				takeOffList(api);
				// The catalog's copy asks for a page refresh, which this does.
				toaster.create({ type: "info", title: "That moment is no longer available", description: "We refreshed this project's clips." });
				void invalidateProjectClips(api.queryClient, api.scope, projectId);
			} else if (failureNeedsStateRefetch(failure)) {
				void invalidateProjectClips(api.queryClient, api.scope, projectId);
			}
		},
	});

	return (
		<Box as="li" ref={row} px="4" py="3" borderRadius="l2" bg="bg.soft">
			<Flex direction={{ base: "column", sm: "row" }} align={{ base: "stretch", sm: "center" }} gap={{ base: "3", sm: "4" }}>
				<Stack gap="1" flex="1" minW="0">
					<Text fontSize="14px" fontWeight="500" color="fg" lineClamp={2}>
						{title}
					</Text>
					{moment.firstLine && moment.firstLine !== title ? (
						<Text fontSize="13px" color="fg.muted" lineClamp={2}>
							“{moment.firstLine}”
						</Text>
					) : null}
					<Text fontSize="12px" color="fg.subtle" fontVariantNumeric="tabular-nums">
						{formatDuration(moment.durationSec)} · Virality {moment.score}
					</Text>
				</Stack>
				{canAdd ? (
					<Button
						type="button"
						size="sm"
						variant="subtle"
						flexShrink={0}
						aria-label={`${add.isError ? "Try again" : "Add clip"}: ${title}`}
						// Not `loading`, which disables the button and so drops the keyboard focus.
						aria-disabled={add.isPending || undefined}
						onClick={() => {
							if (asking.current) return;
							asking.current = true;
							add.mutate();
						}}
					>
						{add.isPending ? <Spinner size="xs" aria-hidden /> : add.isError ? null : <Plus size={14} aria-hidden />}
						{add.isPending ? "Adding…" : add.isError ? "Try again" : "Add clip"}
					</Button>
				) : null}
			</Flex>
			{add.isError ? (
				<Flex role="alert" align="center" gap="1.5" mt="2" color="danger.fg">
					<Box flexShrink={0}>
						<AlertTriangle size={12} aria-hidden />
					</Box>
					<Text fontSize="12px">{clipActionErrorCopy(add.error, "Could not add this clip. Please try again.")}</Text>
				</Flex>
			) : null}
		</Box>
	);
}
