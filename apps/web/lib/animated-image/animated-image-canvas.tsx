"use client";

/**
 * Draws the frame of an animated GIF at a media time (ticket 30). The canvas is
 * the GIF's own pixel size and CSS scales it into the caller's box. Until the
 * first frame is painted, and after a failure, the validation thumbnail fills
 * the box. `prefers-reduced-motion` does not apply: the frame follows the
 * playhead, which the person controls.
 */
import { type CSSProperties, createContext, useContext, useEffect, useRef, useState } from "react";
import { type AnimatedImageHost, type AnimatedImagePlayer, pageAnimatedImageHost } from "./animated-image-player";

export const ANIMATED_IMAGE_FAILED_NOTE = "Couldn't load this animation. It will still export.";

/** Overrides the page's worker host; tests and fixtures provide their own. */
export const AnimatedImageHostContext = createContext<AnimatedImageHost | null>(null);

export interface AnimatedImageCanvasProps {
	/** `<assetId>:<fingerprint>`, the cache key for the bytes. */
	assetKey: string;
	/** Access URL of the GIF; null while it is being resolved. */
	url: string | null;
	/** Media time to show, in integer microseconds. */
	mediaUs: number;
	/** The validation thumbnail. */
	fallbackUrl: string | null;
	/** How the picture (and the thumbnail) fills the box, as CSS `object-fit`; stretched when absent. */
	objectFit?: "contain" | "cover";
	/**
	 * Where the picture (and the thumbnail) sits in the box, e.g. a cropped overlay's full source,
	 * larger than the box and offset; fills the box when absent. The failure note stays in the box.
	 */
	pictureStyle?: CSSProperties;
	style?: CSSProperties;
	className?: string;
}

export function AnimatedImageCanvas(props: AnimatedImageCanvasProps) {
	// A different asset starts from nothing: fresh player, fresh retry budget.
	return <AnimatedImageCanvasForAsset key={props.assetKey} {...props} />;
}

type Phase = "loading" | "painted" | "failed";

const FILL_BOX: CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%" };

function AnimatedImageCanvasForAsset({ assetKey, url, mediaUs, fallbackUrl, objectFit, pictureStyle, style, className }: AnimatedImageCanvasProps) {
	const host = useContext(AnimatedImageHostContext) ?? pageAnimatedImageHost();
	const [attemptUrl, setAttemptUrl] = useState(url);
	const [phase, setPhase] = useState<Phase>("loading");
	// The first URL starts the load. A failed load retries once with each new URL
	// (a refreshed access URL); a new URL while healthy changes nothing.
	if (url !== null && url !== attemptUrl && (attemptUrl === null || phase === "failed")) {
		setAttemptUrl(url);
		setPhase("loading");
	}

	const canvasRef = useRef<HTMLCanvasElement>(null);
	const playerRef = useRef<AnimatedImagePlayer | null>(null);
	const mediaUsRef = useRef(mediaUs);

	// Declared before the player effect so a new player starts at the current time.
	useEffect(() => {
		mediaUsRef.current = mediaUs;
		playerRef.current?.setMediaUs(mediaUs);
	}, [mediaUs]);

	useEffect(() => {
		if (attemptUrl === null) return;
		let context: CanvasRenderingContext2D | null = null;
		let painted = false;
		const player = host.createPlayer({
			assetKey,
			url: attemptUrl,
			onOpened(info) {
				const canvas = canvasRef.current;
				if (!canvas) return;
				canvas.width = info.width;
				canvas.height = info.height;
				context = canvas.getContext("2d");
			},
			onPaint(pixels, _index, info) {
				if (!context) return;
				context.putImageData(new ImageData(pixels, info.width, info.height), 0, 0);
				if (!painted) {
					painted = true;
					setPhase("painted");
				}
			},
			onFailed() {
				setPhase("failed");
			},
		});
		playerRef.current = player;
		player.setMediaUs(mediaUsRef.current);
		return () => {
			playerRef.current = null;
			player.close();
		};
	}, [host, assetKey, attemptUrl]);

	const picture: CSSProperties = { ...(pictureStyle ?? FILL_BOX), display: "block", objectFit };
	return (
		<div className={className} style={{ position: "relative", overflow: "hidden", ...style }}>
			<canvas
				ref={canvasRef}
				role="img"
				style={{ ...picture, visibility: phase === "painted" ? "inherit" : "hidden" }}
			/>
			{phase !== "painted" && fallbackUrl ? (
				<img
					src={fallbackUrl}
					alt=""
					draggable={false}
					style={picture}
				/>
			) : null}
			{phase === "failed" ? (
				<p
					style={{
						position: "absolute",
						insetInline: 8,
						bottom: 8,
						margin: 0,
						padding: "4px 8px",
						borderRadius: 6,
						background: "rgba(17, 17, 19, 0.72)",
						color: "#fff",
						fontSize: 12,
						lineHeight: 1.35,
						textAlign: "center",
					}}
				>
					{ANIMATED_IMAGE_FAILED_NOTE}
				</p>
			) : null}
		</div>
	);
}
