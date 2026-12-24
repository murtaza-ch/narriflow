import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { scopedKey, type WorkspaceScope } from "@narriflow/api-client";
import { type ProjectsClient, projectQueries } from "@narriflow/api-client/projects";
import type { ClipDubQuote, ClipSnapshot, ContentAsset, WrittenContent } from "@narriflow/validators";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));
// No signed-in session in a static render: the panels get no Workspace and stay inert.
const runtime = {
	transport: { scoped: () => ({ baseUrl: "http://api.test", fetch: () => Promise.reject(new Error("offline")) }) },
	createIntent: () => ({ keyFor: () => "intent-key", complete() {} }),
};
let scope: WorkspaceScope | null = null;
mock.module("@/app/_components/api-provider", () => ({
	useApiRuntime: () => runtime,
	useWorkspaceScope: () => scope,
}));
const { DubbingPanel } = await import("./dubbing-panel");
const { ContentSuitePanel, withWritten } = await import("./content-suite-panel");
const { ContentAssetView } = await import("./content-asset-view");
const { ReviewPanel } = await import("./review-panel");
const { RenderStatusNotice } = await import("./render-status-notice");
const { UpgradeProvider } = await import("../../_components/upgrade");

const queryClient = new QueryClient();
const Providers = ({ children }: { children: React.ReactNode }) => (
	<QueryClientProvider client={queryClient}>
		<ChakraProvider value={system}>{children}</ChakraProvider>
	</QueryClientProvider>
);

const projectId = "22222222-2222-4222-8222-222222222222";
const rendered = {
	id: "11111111-1111-4111-8111-111111111111",
	index: 0,
	durationSec: 40,
	renderVariants: [{ aspectRatio: "9:16", hasAsset: true }],
} as unknown as ClipSnapshot;
const proPrompt = { tier: "pro" as const, headline: "Upgrade to dub your clips" };

function dubbing(props: Partial<Parameters<typeof DubbingPanel>[0]>) {
	return renderToStaticMarkup(
		<Providers>
			<DubbingPanel
				projectId={projectId}
				clips={[rendered]}
				dubs={[]}
				planRequirement={null}
				upgrade={null}
				canEdit
				{...props}
			/>
		</Providers>,
	);
}

function contentSuite(props: Partial<Parameters<typeof ContentSuitePanel>[0]>) {
	return renderToStaticMarkup(
		<Providers>
			<ContentSuitePanel projectId={projectId} transcriptReady planRequirement={null} upgrade={null} canEdit {...props} />
		</Providers>,
	);
}

describe("Dubbing panel", () => {
	test("a plan without dubbing keeps Generate dub clickable and names the plan", () => {
		const html = dubbing({ planRequirement: "Voice-over dubbing needs the Pro plan.", upgrade: proPrompt });
		expect(html).toContain("Generate dub");
		expect(html).toContain("(needs Pro)");
		expect(html).toContain("Voice-over dubbing needs the Pro plan.");
	});

	test("with no clips it points to generating clips", () => {
		const html = dubbing({ clips: [] });
		expect(html).toContain("Generate clips first");
		expect(html).toContain(`href="/projects/${projectId}"`);
		expect(html).not.toContain("Render a clip");
	});

	test("a clip without a render is still selectable", () => {
		const unrendered = { ...rendered, renderVariants: [] } as unknown as ClipSnapshot;
		const html = dubbing({ clips: [unrendered] });
		expect(html).toContain("Clip 01");
		expect(html).not.toContain("Generate clips first");
		expect(html).not.toContain("No clips yet");
	});

	test("the summary names the clip by its title", () => {
		const titled = { ...rendered, index: 4, title: "Big screen, big drain" } as unknown as ClipSnapshot;
		expect(dubbing({ clips: [titled] })).toContain("05 · Big screen, big drain");
	});

	/** The panel with this clip's quote already read. */
	const quoted = (quote: ClipDubQuote | null, props: Partial<Parameters<typeof DubbingPanel>[0]> = {}) => {
		scope = { userId: "user", workspaceId: "workspace" };
		const key = projectQueries.dubQuote({} as ProjectsClient, scope, projectId, rendered.id).queryKey;
		if (quote) queryClient.setQueryData(key, quote);
		try {
			return dubbing(props);
		} finally {
			scope = null;
			queryClient.removeQueries({ queryKey: key });
		}
	};
	const generate = (html: string) => html.match(/<button(?:(?!<button).)*Generate dub.*?<\/button>/)?.[0] ?? "";

	test("the button shows the price before the click", () => {
		const html = quoted({ kind: "priced", credits: 10, freeVoices: [] });
		expect(generate(html)).toContain("Generate dub · 10 credits");
		expect(generate(html)).not.toContain("disabled");
		expect(html).toContain("5 credits for each started minute of the clip. You only pay when the dub is ready.");
	});

	test("a voice the clip already has is free; another voice is not", () => {
		expect(generate(quoted({ kind: "priced", credits: 5, freeVoices: [{ targetLanguageCode: "es", voice: "marin" }] }))).toContain("Generate dub · free");
		expect(generate(quoted({ kind: "priced", credits: 5, freeVoices: [{ targetLanguageCode: "es", voice: "cedar" }] }))).toContain("5 credits");
	});

	test("no price, no start: while it loads, and with the reason when the clip can't be dubbed", () => {
		expect(generate(quoted(null))).toContain("disabled");
		const refused = quoted({ kind: "refused", message: "Dubbing takes clips of up to 3 minutes. Trim this clip and try again." });
		expect(generate(refused)).toContain("disabled");
		expect(refused).toContain("clips of up to 3 minutes");
	});

	const dubBase = {
		id: "33333333-3333-4333-8333-333333333333",
		clipId: rendered.id,
		aspectRatio: "9:16",
		targetLanguageCode: "es",
		voice: "marin",
		status: "completed",
		durationSec: 42,
		errorCode: null,
		video: { status: "ready", errorCode: null },
	};
	const dubWith = (overrides: Record<string, unknown>) =>
		({ ...dubBase, ...overrides }) as unknown as Parameters<typeof DubbingPanel>[0]["dubs"][number];

	test("a dub with a ready video offers the audio and video downloads", () => {
		const html = dubbing({ dubs: [dubWith({})] });
		expect(html).toContain("Spanish");
		expect(html).toContain("Marin");
		expect(html).toContain("0:42");
		expect(html).toContain(">Video<");
		expect(html).toContain(">Audio<");
		expect(html).not.toContain("Render again");
		expect(html).not.toContain("No dubs yet");
	});

	test("audio is available while the video is still rendering", () => {
		const html = dubbing({ dubs: [dubWith({ video: { status: "rendering", errorCode: null } })] });
		expect(html).toContain(">Audio<");
		expect(html).not.toContain(">Video<");
		expect(html).toContain("Rendering video");
		expect(html).not.toContain("Render again");
	});

	test("a failed video explains why and offers Render again beside the audio", () => {
		const html = dubbing({ dubs: [dubWith({ video: { status: "failed", errorCode: "ffmpeg_render_failed" } })] });
		expect(html).toContain(">Audio<");
		expect(html).not.toContain(">Video<");
		expect(html).toContain("The video didn&#x27;t render.");
		expect(html).toContain("A clip failed to render");
		expect(html).toContain("Render again");
	});

	test("a video that never started with an error code reads like a failed one", () => {
		const html = dubbing({ dubs: [dubWith({ video: { status: "none", errorCode: "dub_video_not_started" } })] });
		expect(html).toContain("Render again");
		expect(html).toContain("couldn&#x27;t start");
	});

	test("a video not started and not refused offers Render video", () => {
		const html = dubbing({ dubs: [dubWith({ video: { status: "none", errorCode: null } })] });
		expect(html).toContain("Render video");
		expect(html).not.toContain("Render again");
	});

	test("a member who can't edit gets no render action on a failed video", () => {
		const html = dubbing({ canEdit: false, dubs: [dubWith({ video: { status: "failed", errorCode: "ffmpeg_render_failed" } })] });
		expect(html).toContain(">Audio<");
		expect(html).not.toContain("Render again");
	});

	test("a finished or failed dub can be deleted by people who can edit, one being made can't", () => {
		const offers = (dub: Record<string, unknown>, canEdit = true) => dubbing({ canEdit, dubs: [dubWith(dub)] }).includes('aria-label="Delete Spanish (Latin America) dub"');
		expect(offers({})).toBe(true);
		expect(offers({ status: "failed", video: { status: "none", errorCode: null } })).toBe(true);
		expect(offers({ video: { status: "failed", errorCode: "ffmpeg_render_failed" } })).toBe(true);
		expect(offers({}, false)).toBe(false);
		expect(offers({ status: "queued", video: { status: "none", errorCode: null } })).toBe(false);
		expect(offers({ status: "processing", video: { status: "none", errorCode: null } })).toBe(false);
		expect(offers({ video: { status: "rendering", errorCode: null } })).toBe(false);
	});

	test("a failed dub shows the specific reason and offers Dub again", () => {
		const html = dubbing({
			dubs: [dubWith({ status: "failed", errorCode: "dub_narration_unfit", durationSec: null, video: { status: "none", errorCode: null } })],
		});
		expect(html).toContain("too long to fit this clip");
		expect(html).toContain("Dub again");
		expect(html).not.toContain(">Audio<");
	});

	test("Dub again shows its own price, or why the clip can't be dubbed now", () => {
		const dubs = [dubWith({ status: "failed", errorCode: "dub_provider_outcome_unknown", durationSec: null, video: { status: "none", errorCode: null } })];
		const html = quoted({ kind: "priced", credits: 5, freeVoices: [] }, { dubs });
		expect(html).toContain("Dub again · 5 credits");
		expect(html).toContain("You weren&#x27;t charged");
		const refused = quoted({ kind: "refused", message: "The clip has no transcript text to dub." }, { dubs });
		expect(refused).not.toContain("Dub again");
		expect(refused).toContain("It can&#x27;t be dubbed again now. The clip has no transcript text to dub.");
	});

	test("with no dubs it says what a dub comes with", () => {
		const html = dubbing({});
		expect(html).toContain("No dubs yet");
		expect(html).toContain("narration-only audio file");
	});

	test("a member who can't edit sees finished dubs only, with no upgrade offer", () => {
		const html = dubbing({ canEdit: false, planRequirement: "Voice-over dubbing needs the Pro plan.", upgrade: proPrompt });
		expect(html).not.toContain("Generate dub");
		expect(html).not.toContain("needs Pro");
		expect(html).toContain("Voiceover dubs made from this project");
	});
});

describe("Repurpose panel", () => {
	test("a plan without repurposing shows a locked Generate all six", () => {
		const html = contentSuite({
			planRequirement: "Content repurposing needs the Creator plan.",
			upgrade: { tier: "creator", headline: "Upgrade to repurpose your videos" },
		});
		expect(html).toContain("Generate all six");
		expect(html).toContain("(needs Creator)");
	});

	test("a member who can't edit gets no generate action or upgrade offer", () => {
		const html = contentSuite({
			canEdit: false,
			planRequirement: "Content repurposing needs the Creator plan.",
			upgrade: { tier: "creator", headline: "Upgrade to repurpose your videos" },
		});
		expect(html).not.toContain("Generate all six");
		expect(html).not.toContain("needs the Creator plan");
	});
});

describe("Repurposed pieces", () => {
	const piece = (written: WrittenContent): ContentAsset => ({ id: rendered.id, projectId, createdAt: "2026-12-24T10:00:00.000Z", updatedAt: "2026-12-24T10:00:00.000Z", ...written });
	const blog = piece({ type: "blog_post", content: { title: "Opening night", body: "He came early.\n\n## The oven\n\nIt **died**." } });
	const thread = piece({ type: "x_thread", content: { posts: ["He came early.", "x".repeat(281)] } });
	const view = (asset: ContentAsset) => renderToStaticMarkup(<Providers><ContentAssetView asset={asset} /></Providers>);

	/** The panel as a signed-in member sees it once these pieces have loaded. */
	function loaded(assets: ContentAsset[], props: Partial<Parameters<typeof ContentSuitePanel>[0]> = {}) {
		scope = { userId: "user_1", workspaceId: "33333333-3333-4333-8333-333333333333" } as WorkspaceScope;
		try {
			queryClient.setQueryData(scopedKey(scope, "projects", "content-suite", projectId), assets);
			return contentSuite(props);
		} finally {
			scope = null;
			queryClient.clear();
		}
	}

	test("an article shows headings and bold, not Markdown marks", () => {
		const html = view(blog);
		expect(html).toMatch(/<h4[^>]*>The oven<\/h4>/);
		expect(html).toMatch(/<strong[^>]*>died<\/strong>/);
		expect(html).not.toContain("##");
	});

	test("each X post has its own length and copy button", () => {
		const html = view(thread);
		expect(html).toContain("14 / 280 characters");
		expect(html).toContain("281 / 280 characters");
		expect(html.match(/Copy/g)).toHaveLength(2);
	});

	test("show notes leave out the parts that are empty, and an unsigned quote shows only its time", () => {
		const notes = view(piece({ type: "show_notes", content: { title: "Ep 1", summary: "A night.", chapters: [{ startSec: 75, title: "The fire" }], takeaways: [], mentioned: [] } }));
		expect(notes).toContain("1:15");
		expect(notes).toContain("Copy chapters");
		expect(notes).not.toContain("Takeaways");
		expect(view(piece({ type: "quote_cards", content: { quotes: [{ text: "Cook first.", speaker: null, startSec: 75 }] } }))).toMatch(/>1:15</);
	});

	test("a written set has a tab per format, and a format that is missing can be written", () => {
		const html = loaded([thread]);
		expect(html.match(/role="tab"/g)).toHaveLength(6);
		expect(html).toContain("Regenerate");
		expect(html).toContain("Rewrite");
		expect(html).toContain("Write it");
	});

	test("without the plan or the role the pieces stay readable and nothing can be written", () => {
		for (const props of [{ canEdit: false }, { planRequirement: "Content repurposing needs the Creator plan." }]) {
			const html = loaded([thread], props);
			expect(html).toContain("He came early.");
			expect(html).not.toContain("Rewrite");
			expect(html).not.toContain("Write it");
		}
	});

	test("a piece written again replaces only its own format, in the shown order", () => {
		const newBlog = { ...blog, content: { title: "New", body: "New." } } as ContentAsset;
		expect(withWritten([thread, blog], [newBlog])).toEqual([newBlog, thread]);
		expect(withWritten([], [thread])).toEqual([thread]);
	});
});

describe("Review panel", () => {
	const room = { project: { title: "Show", workspace: { name: "Team" }, approvalRequiredByDefault: false }, candidates: [], rounds: [] };

	test("a plan without review rooms locks the first step, before any form", () => {
		const html = renderToStaticMarkup(
			<Providers>
				<UpgradeProvider currentTier="pro" billingMode="change_plan" canManageBilling>
					<ReviewPanel projectId={projectId} initialData={room} canManage />
				</UpgradeProvider>
			</Providers>,
		);
		expect(html).toContain("Start a review round");
		expect(html).toContain("(needs Business)");
		expect(html).not.toContain("Export a clip first");
	});

	test("on Business the start step names the missing export", () => {
		const html = renderToStaticMarkup(
			<Providers>
				<UpgradeProvider currentTier="business" billingMode="change_plan" canManageBilling>
					<ReviewPanel projectId={projectId} initialData={room} canManage />
				</UpgradeProvider>
			</Providers>,
		);
		expect(html).not.toContain("needs Business");
		expect(html).toContain("Export a clip first");
	});
});

describe("Render status notice", () => {
	const failed = {
		failedCount: 2,
		errorCode: "ffmpeg_render_failed",
		groups: [{ aspectRatio: "9:16" as const, resolution: "1080p" as const, clipIds: ["a", "b"] }],
		inFlightCount: 0,
	};
	const notice = (status: typeof failed, canEdit = true) =>
		renderToStaticMarkup(
			<Providers>
				<RenderStatusNotice projectId={projectId} status={status} canEdit={canEdit} />
			</Providers>,
		);

	test("names the failed renders in product words and offers Retry to an editor", () => {
		const html = notice(failed);
		expect(html).toContain("2 renders failed");
		expect(html).toContain("A clip failed to render. Try rendering it again.");
		expect(html).toContain("Retry renders");
	});

	test("a Dolby Vision source asks for a new file instead of offering a Retry that cannot work", () => {
		const html = notice({ ...failed, errorCode: "hdr_dolby_vision_unsupported" });
		expect(html).toContain("This video uses a Dolby Vision format we can&#x27;t convert yet.");
		expect(html).toContain("standard HDR or SDR and upload again");
		expect(html).toContain("Upload again");
		expect(html).toContain('href="/upload"');
		expect(html).not.toContain("Retry renders");
	});

	test("a viewer sees the failure without a Retry, and nothing shows when nothing failed or runs", () => {
		expect(notice(failed, false)).not.toContain("Retry");
		expect(notice({ ...failed, failedCount: 0, groups: [] })).not.toContain("role=\"status\"");
		expect(notice({ ...failed, failedCount: 0, groups: [], inFlightCount: 1 })).toContain("Rendering 1 video");
	});
});
