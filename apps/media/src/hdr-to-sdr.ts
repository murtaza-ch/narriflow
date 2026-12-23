import { WorkflowFailure } from "@narriflow/services/workflow-attempt-contract";
import type { MediaFacts } from "@narriflow/validators";

/* The one HDR to SDR conversion: exports, the Studio preview proxy and upload
 * thumbnails. Apart from the composition adapter because thumbnails are made on
 * the lean image, which has no fonts and so cannot load the adapter. */

type MediaVideoFacts = MediaFacts["videos"][number];

/** How one HDR video is read: the zscale names of its signal and the peak the
 *  tone map is scaled to. */
export interface HdrColor {
	transfer: "smpte2084" | "arib-std-b67";
	primaries: "2020" | "709" | "smpte432" | "smpte431";
	matrix: "2020_ncl" | "2020_cl" | "709" | "170m" | "470bg";
	range: "limited" | "full";
	/** Signal peak in units of 100 cd/m2, the linear scale the tone map runs at. */
	peak: number;
}

/** Peak assumed for PQ without usable mastering or content-light metadata, and
 *  the nominal peak of HLG (1000 cd/m2, 10 on the 100-nit linear scale). */
const HDR_DEFAULT_PEAK = 10;
const HDR_PRIMARIES: Readonly<Record<string, HdrColor["primaries"]>> = {
	bt2020: "2020",
	bt709: "709",
	smpte432: "smpte432",
	smpte431: "smpte431",
};
const HDR_MATRICES: Readonly<Record<string, HdrColor["matrix"]>> = {
	bt2020nc: "2020_ncl",
	bt2020c: "2020_cl",
	bt709: "709",
	smpte170m: "170m",
	bt470bg: "470bg",
};

function usableNits(nits: number | null | undefined): number | null {
	return typeof nits === "number" && Number.isFinite(nits) && nits >= 100 && nits <= 10_000
		? nits
		: null;
}

/** Dolby Vision streams decode through their base layer. Profile 5 and any
 *  stream without a signal-compatible base layer cannot be converted correctly
 *  with FFmpeg's CPU filters, so they fail instead of being relabeled. */
function assertDolbyVisionBaseLayer(video: MediaVideoFacts): void {
	const dolby = video.dolbyVision;
	if (!dolby) return;
	if (!dolby.baseLayerPresent || dolby.profile === 5 || dolby.baseLayerSignalCompatibilityId === 0) {
		throw new WorkflowFailure(
			"hdr_dolby_vision_unsupported",
			"permanent",
			`Dolby Vision profile ${dolby.profile ?? "unknown"} has no HDR10, HLG or SDR compatible base layer to convert`,
		);
	}
}

/** The HDR reading of a source video, or null when it is SDR (and so keeps its
 *  existing filter path). A PQ or HLG transfer decides it; any missing or odd
 *  companion fact takes a documented assumption so the video is still converted
 *  correctly instead of failing: BT.2020 primaries and matrix, limited range,
 *  and the default peak. PQ scales to MaxCLL, else the mastering display peak,
 *  when either is a plausible 100..10000 cd/m2. */
export function hdrColorOf(probe: { hasVideo: boolean; facts?: Pick<MediaFacts, "videos"> }): HdrColor | null {
	const video = probe.hasVideo ? probe.facts?.videos[0] : undefined;
	if (!video) return null;
	const transfer = video.colorTransfer;
	if (transfer !== "smpte2084" && transfer !== "arib-std-b67") return null;
	assertDolbyVisionBaseLayer(video);
	const primaries = HDR_PRIMARIES[video.colorPrimaries ?? ""] ?? "2020";
	const peak =
		transfer === "arib-std-b67"
			? HDR_DEFAULT_PEAK
			: (usableNits(video.contentLight?.maxContent) ??
					usableNits(video.masteringDisplay?.maxLuminance) ??
					HDR_DEFAULT_PEAK * 100) / 100;
	return {
		transfer,
		primaries,
		matrix: HDR_MATRICES[video.colorSpace ?? ""] ?? (primaries === "709" ? "709" : "2020_ncl"),
		range: video.colorRange === "pc" ? "full" : "limited",
		peak: Math.round(peak * 1000) / 1000,
	};
}

/** Linearize in the source's own signal, convert primaries in linear light,
 *  tone-map with Hable, and encode limited-range BT.709 yuv420p. Declares the
 *  frames BT.709 SDR, which drops the PQ/HLG tags with them, and deletes the HDR
 *  mastering metadata, which x264 would write into the SDR file. The first zscale
 *  states the input explicitly so untagged or half-tagged files still convert. */
export function hdrToSdrChain(hdr: HdrColor): string {
	return (
		`zscale=tin=${hdr.transfer}:pin=${hdr.primaries}:min=${hdr.matrix}:rin=${hdr.range}:t=linear:npl=100,` +
		"format=gbrpf32le,zscale=p=bt709," +
		`tonemap=tonemap=hable:desat=0:peak=${hdr.peak},` +
		"zscale=t=bt709:m=bt709:p=bt709:r=limited:dither=ordered,format=yuv420p,sidedata=mode=delete"
	);
}
