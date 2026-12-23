import type { ClipCompositionPlan } from "@narriflow/composition-plan";
import type { FrameRate, MediaFacts } from "@narriflow/validators";
import { compileCompositionPlanVisualLayers, type MotionGraphicStage } from "../composition-ffmpeg-adapter";
import { type EditorPackagePiece, planWithLayers } from "./manifest";

/** How `media/picture.mp4` stores colour. A piece draws on the same kind of frame, so libass picks the same numbers. */
export interface PieceColor {
  /** The picture's own tag; null when it has none. */
  readonly matrix: string | null;
  readonly fullRange: boolean;
}

export function pieceColor(tags: Partial<Pick<MediaFacts["videos"][number], "colorSpace" | "colorRange">> | undefined): PieceColor {
  const matrix = tags?.colorSpace;
  return { matrix: matrix && matrix in SCALE_MATRICES ? matrix : null, fullRange: tags?.colorRange === "pc" };
}

/** FFmpeg's `scale` names for the matrices a render can carry. */
const SCALE_MATRICES: Readonly<Record<string, string>> = {
  bt709: "bt709", bt470bg: "bt470", smpte170m: "smpte170m", smpte240m: "smpte240m", fcc: "fcc", bt2020nc: "bt2020", bt2020c: "bt2020",
};

/** What the piece's one stage reads. */
export interface PieceStage {
  readonly textAssPath?: string;
  readonly textFontsDirectory?: string;
  readonly motionStage?: MotionGraphicStage;
  readonly subtitlePath?: string;
  readonly captionFontsDirectory?: string;
  readonly logoPath?: string;
}

/**
 * One transparent file. The production stage paints the layer on a black canvas and on a white one: where they differ
 * the picture shows through, so the difference is the alpha, and the black one divided by it is the colour. This is
 * exact for everything that paints over a picture (`a·colour + (1-a)·picture`), with no second drawing path.
 *
 * The canvas clock starts at the piece's place in the clip, in whole frames, so a script or fade for the whole clip
 * draws the right moment. A title or a logo does not move, so its middle frame is drawn once and held.
 */
export function pieceCommand(input: {
  readonly plan: ClipCompositionPlan;
  readonly targetId: string;
  readonly piece: EditorPackagePiece;
  readonly stage: PieceStage;
  readonly canvas: { readonly width: number; readonly height: number };
  readonly frameRate: FrameRate;
  readonly color: PieceColor;
  readonly outputPath: string;
}): string[] {
  const { piece, stage, canvas, color } = input;
  const rate = `${input.frameRate.numerator}/${input.frameRate.denominator}`;
  const plan = planWithLayers(input.plan, input.targetId, [piece.layer]);
  const still = piece.kind === "text" || piece.kind === "logo";
  const firstDrawn = piece.startFrame + (still ? Math.floor(piece.frames / 2) : 0);
  const [black, white] = color.fullRange ? [0, 255] : [16, 235];
  const tags = `${color.matrix ? `colorspace=${color.matrix}:` : ""}range=${color.fullRange ? "pc" : "tv"}`;
  const drawnOn = (luma: number, output: string, logoInputIndex: number) => [
    `color=c=black:s=${canvas.width}x${canvas.height}:r=${rate},format=yuv420p,lutyuv=y=${luma}:u=128:v=128,setparams=${tags},setpts=PTS+${firstDrawn}[canvas]`,
    ...compileCompositionPlanVisualLayers({
      plan, targetId: input.targetId, inputLabel: "[canvas]", outputLabel: output, fps: input.frameRate,
      ...stage, logoInputIndex: stage.logoPath ? logoInputIndex : null,
    }).filterParts,
  ].join(";");
  return [
    // Four pieces run at once, so each keeps its filters on one thread.
    "-y", "-filter_threads", "1", "-filter_complex_threads", "1",
    ...(stage.logoPath ? ["-loop", "1", "-i", stage.logoPath, "-loop", "1", "-i", stage.logoPath] : []),
    "-filter_complex", drawnOn(black, "[on_black]", 0),
    "-filter_complex", drawnOn(white, "[on_white]", 1),
    "-filter_complex", [
      "[on_black]split[b1][b2]",
      `[on_white][b2]blend=all_mode=difference,extractplanes=y,lut=y='clip(255-val*255/${white - black},0,255)',format=gray[alpha]`,
      `[b1]scale=in_color_matrix=${color.matrix ? SCALE_MATRICES[color.matrix] : "bt709"}:in_range=${color.fullRange ? "pc" : "tv"}:out_range=pc:flags=accurate_rnd+full_chroma_int,format=gbrp[color]`,
      `[color][alpha]alphamerge,unpremultiply=inplace=1,${still ? `trim=end_frame=1,loop=loop=-1:size=1,setpts=N/(${rate})/TB` : "setpts=PTS-STARTPTS"}[piece]`,
    ].join(";"),
    "-map", "[piece]", "-an", "-c:v", "qtrle", "-pix_fmt", "argb", "-r", rate, "-frames:v", String(piece.frames),
    input.outputPath,
  ];
}
