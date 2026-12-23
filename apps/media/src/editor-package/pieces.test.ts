import { expect, test } from "bun:test";
import { compileCompositionPlanMotionGraphics } from "../motion-graphic-ass";
import { motionGraphicStageFilters, type MotionGraphicStage } from "../composition-ffmpeg-adapter";
import { cutClip, everyLayer, TARGET } from "./editor-package.fixtures";
import { type PieceKind, planWithLayers } from "./manifest";
import { pieceColor, pieceCommand, type PieceStage } from "./pieces";

const { plan, manifest, frameRate } = everyLayer();
const BT709 = { matrix: "bt709", fullRange: false };
const pieceOf = (kind: PieceKind, index = 0) => manifest.pieces.filter((piece) => piece.kind === kind)[index]!;
const command = (kind: PieceKind, stage: PieceStage, index = 0) => pieceCommand({ plan, targetId: TARGET, piece: pieceOf(kind, index), stage, canvas: manifest.canvas, frameRate, color: BT709, outputPath: "/w/piece.mov" });

/** The two canvases, the alpha between them and the encoder: all a piece's command holds besides what it draws. */
function expected(input: { firstDrawn: number; frames: number; inputs?: string[]; still?: boolean; draw: (output: string, index: number) => string }): string[] {
  const canvas = (luma: number) => `color=c=black:s=1080x1920:r=30/1,format=yuv420p,lutyuv=y=${luma}:u=128:v=128,setparams=colorspace=bt709:range=tv,setpts=PTS+${input.firstDrawn}[canvas];`;
  return [
    "-y", "-filter_threads", "1", "-filter_complex_threads", "1", ...(input.inputs ?? []),
    "-filter_complex", canvas(16) + input.draw("[on_black]", 0),
    "-filter_complex", canvas(235) + input.draw("[on_white]", 1),
    "-filter_complex",
    "[on_black]split[b1][b2];[on_white][b2]blend=all_mode=difference,extractplanes=y,lut=y='clip(255-val*255/219,0,255)',format=gray[alpha];" +
      `[b1]scale=in_color_matrix=bt709:in_range=tv:out_range=pc:flags=accurate_rnd+full_chroma_int,format=gbrp[color];[color][alpha]alphamerge,unpremultiply=inplace=1,${input.still ? "trim=end_frame=1,loop=loop=-1:size=1,setpts=N/(30/1)/TB" : "setpts=PTS-STARTPTS"}[piece]`,
    "-map", "[piece]", "-an", "-c:v", "qtrle", "-pix_fmt", "argb", "-r", "30/1", "-frames:v", String(input.frames), "/w/piece.mov",
  ];
}

test("a text piece burns its own script on both canvases, and holds its middle frame", () => {
  expect(command("text", { textAssPath: "/w/text.ass", textFontsDirectory: "/w/fonts" }, 1))
    .toEqual(expected({ firstDrawn: 195, frames: 90, still: true, draw: (output) => `[canvas]ass='/w/text.ass':fontsdir='/w/fonts'${output}` }));
});

test("a graphic piece draws its scripts and images through the video's own stage", () => {
  const piece = pieceOf("graphic");
  const run = compileCompositionPlanMotionGraphics(planWithLayers(plan, TARGET, [piece.layer]), TARGET, undefined, frameRate).runs[0]!;
  const motionStage: MotionGraphicStage = { runs: [{ assPath: "/w/graphic.ass", images: run.images.map((overlay) => ({ overlay, imagePath: "/w/photo.png", orientation: 1 })) }] };
  expect(run.images.length).toBeGreaterThan(0);
  const args = command("graphic", { motionStage });
  expect(args).toEqual(expected({ firstDrawn: 15, frames: 90, draw: (output) => motionGraphicStageFilters(motionStage, "[canvas]", output, "composition_mg_0").join(";") }));
  expect(args.join(" ")).toContain("movie=filename=/w/photo.png");
});

test("a caption piece is a window of the whole clip's script", () => {
  expect(command("caption", { subtitlePath: "/w/captions.ass", captionFontsDirectory: "/w/fonts" }, 1))
    .toEqual(expected({ firstDrawn: 63, frames: 57, draw: (output) => `[canvas]ass='/w/captions.ass':fontsdir='/w/fonts'${output}` }));
});

test("the logo piece reads the logo for each canvas, and holds one frame", () => {
  expect(command("logo", { logoPath: "/w/logo.png" })).toEqual(expected({
    firstDrawn: 180, frames: 360, still: true, inputs: ["-loop", "1", "-i", "/w/logo.png", "-loop", "1", "-i", "/w/logo.png"],
    draw: (output, index) => `[${index}:v]scale=194:-1,format=rgba,colorchannelmixer=aa=0.800[composition_logo_0];[canvas][composition_logo_0]overlay=W-w-112:64${output}`,
  }));
});

test("a fade piece draws only its own window of the cover", () => {
  const args = command("fade", {});
  const [black, white] = args.flatMap((arg, index) => (args[index - 1] === "-filter_complex" ? [arg] : []));
  expect(args).toEqual(expected({ firstDrawn: 345, frames: 15, draw: (output, index) => [black, white][index]!.split("[canvas];")[1]!.replace(/\[on_(?:black|white)\]$/, output) }));
  expect(black).toContain("color=c=0x000000:s=2x2:r=30:d=0.483333,setpts=PTS+345");
  expect(black).toContain("enable='gte(t,11.483333)*lt(t,11.983333)'[on_black]");
});

test("a piece is drawn in the picture's own colour, at the clip's own rate", () => {
  expect(pieceColor({ colorSpace: "smpte170m", colorRange: "tv" })).toEqual({ matrix: "smpte170m", fullRange: false });
  expect(pieceColor({ colorSpace: "unknown", colorRange: "pc" })).toEqual({ matrix: null, fullRange: true });
  expect(pieceColor(undefined)).toEqual({ matrix: null, fullRange: false });
  const clip = cutClip();
  const args = pieceCommand({ plan: clip.plan, targetId: TARGET, piece: clip.manifest.pieces[0]!, stage: { textAssPath: "/w/text.ass" }, canvas: clip.manifest.canvas, frameRate: clip.frameRate, color: { matrix: null, fullRange: true }, outputPath: "/w/piece.mov" }).join(" ");
  expect(args).toContain("r=30000/1001,format=yuv420p,lutyuv=y=0:u=128:v=128,setparams=range=pc,");
  expect(args).toContain("lutyuv=y=255:");
  expect(args).toContain("clip(255-val*255/255,0,255)");
  expect(args).toContain("scale=in_color_matrix=bt709:in_range=pc:");
  expect(args).toContain("-r 30000/1001 -frames:v 90");
});
