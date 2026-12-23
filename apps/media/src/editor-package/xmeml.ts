import { type FrameRate, timelineFrameRate } from "@narriflow/validators";
import { DIALOGUE_PATH, type EditorPackageManifest, MUSIC_PATH, type OriginalShot, PICTURE_PATH, type PieceKind, SFX_PATH, SOURCE_PATH } from "./manifest";
import { escapeXml } from "./names";

/** Piece tracks over the picture, bottom to top: the order the video paints them in. */
const PIECE_ORDER: readonly PieceKind[] = ["text", "graphic", "caption", "logo", "fade"];

interface MediaFile {
  readonly path: string;
  readonly frames: number;
  readonly video?: { readonly width: number; readonly height: number };
  /** Bits in one sample. */
  readonly audio?: 16 | 32;
}

/** FCP7 XML names a rate by its rounded frames per second and says whether it is the 1000/1001 one. */
function rateXml(rate: FrameRate): string {
  const named = timelineFrameRate(rate);
  if (!named) throw new Error("editor_package_unsupported_frame_rate");
  return `<rate><timebase>${named.timebase}</timebase><ntsc>${named.ntsc ? "TRUE" : "FALSE"}</ntsc></rate>`;
}

const decimal = (value: number) => String(Number(value.toFixed(6)));

/**
 * The clip as an FCP7 XML (xmeml 5) sequence. The element forms are the ones Premiere Pro 27 imported correctly
 * (`.scratch/editor-exports/premiere-test`): relative paths, stereo files as two exploded tracks, straight alpha.
 */
export function editorPackageXml(manifest: EditorPackageManifest): string {
  const { canvas, frames, source } = manifest;
  const rate = rateXml(manifest.frameRate);
  const size = ({ width, height }: { width: number; height: number }) => `<width>${width}</width><height>${height}</height><pixelaspectratio>square</pixelaspectratio>`;

  // A file is described once; every later use names it by id.
  const fileIds = new Map<string, string>();
  const fileXml = (file: MediaFile): string => {
    const known = fileIds.get(file.path);
    if (known) return `<file id="${known}"/>`;
    const id = `file-${fileIds.size + 1}`;
    fileIds.set(file.path, id);
    const video = file.video ? `<video><samplecharacteristics>${rate}${size(file.video)}</samplecharacteristics></video>` : "";
    const audio = file.audio ? `<audio><samplecharacteristics><depth>${file.audio}</depth><samplerate>48000</samplerate></samplecharacteristics><channelcount>2</channelcount></audio>` : "";
    return `<file id="${id}"><name>${escapeXml(file.path.split("/").at(-1)!)}</name><pathurl>${escapeXml(file.path)}</pathurl>${rate}<duration>${file.frames}</duration><media>${video}${audio}</media></file>`;
  };

  interface Item { id: string; name: string; enabled: boolean; startFrame: number; frames: number; sourceFrame: number; file: MediaFile; alpha?: boolean; extra?: string }
  const itemXml = (item: Item, attributes = "") =>
    `<clipitem id="${item.id}"${attributes}><name>${escapeXml(item.name)}</name><enabled>${item.enabled ? "TRUE" : "FALSE"}</enabled><duration>${item.file.frames}</duration>${rate}` +
    `<start>${item.startFrame}</start><end>${item.startFrame + item.frames}</end><in>${item.sourceFrame}</in><out>${item.sourceFrame + item.frames}</out>${item.alpha ? "<alphatype>straight</alphatype>" : ""}${fileXml(item.file)}${item.extra ?? ""}</clipitem>`;
  const linkXml = (ref: string, type: "video" | "audio", track: number, clip: number) =>
    `<link><linkclipref>${ref}</linkclipref><mediatype>${type}</mediatype><trackindex>${track}</trackindex><clipindex>${clip}</clipindex></link>`;

  const sourceFile: MediaFile = { path: SOURCE_PATH, frames: source.frames, video: source, ...(manifest.audio.source ? { audio: 16 } : {}) };
  const motionXml = (shot: OriginalShot) => {
    // `media/source.mp4` may be smaller than the source the placements are measured in.
    const planWidth = manifest.sourceSize.width;
    const parameter = (id: string, name: string, limits: string, value: (placement: OriginalShot["placements"][number]) => string) => {
      const keys = shot.placements.length > 1
        ? shot.placements.map((placement) => `<keyframe><when>${shot.sourceFrame + placement.frame}</when><value>${value(placement)}</value></keyframe>`).join("")
        : "";
      return `<parameter><parameterid>${id}</parameterid><name>${name}</name>${limits}<value>${value(shot.placements[0]!)}</value>${keys}</parameter>`;
    };
    const effect = (name: string, id: string, category: string, parameters: string) =>
      `<filter><effect><name>${name}</name><effectid>${id}</effectid><effectcategory>${category}</effectcategory><effecttype>motion</effecttype><mediatype>video</mediatype>${parameters}</effect></filter>`;
    const percentLimits = "<valuemin>0</valuemin><valuemax>100</valuemax>";
    const motion = effect("Basic Motion", "basic", "motion",
      parameter("scale", "Scale", "<valuemin>0</valuemin><valuemax>1000</valuemax>", ({ scale }) => decimal((100 * scale * planWidth) / source.width)) +
      // The offset from the canvas centre, as a fraction of the media's own width and height.
      parameter("center", "Center", "", ({ x, y }) => `<horiz>${decimal((x - canvas.width / 2) / source.width)}</horiz><vert>${decimal((y - canvas.height / 2) / source.height)}</vert>`));
    if (!shot.placements[0]!.crop) return motion;
    const side = (name: "left" | "right" | "top" | "bottom") => parameter(name, name, percentLimits, ({ crop }) => decimal(crop![name]));
    return motion + effect("Crop", "crop", "motion", side("left") + side("right") + side("top") + side("bottom"));
  };

  // Sound: each stereo file is two tracks, left and right. The original's sound follows the bottom tile's shots.
  const stems = [
    { name: "Dialogue", path: DIALOGUE_PATH, present: manifest.audio.dialogue },
    { name: "Music", path: MUSIC_PATH, present: manifest.audio.music },
    { name: "Sound effects", path: SFX_PATH, present: manifest.audio.soundEffects },
  ].filter((stem) => stem.present);
  const firstTile = manifest.originals.filter((shot) => shot.tile === 0);
  const sourceAudioTrack = 2 * stems.length + 1;
  const originalLinks = (index: number) => manifest.audio.source
    ? linkXml(`original-0-${index + 1}`, "video", 1, index + 1) + [0, 1].map((side) => linkXml(`original-audio-${side + 1}-${index + 1}`, "audio", sourceAudioTrack + side, index + 1)).join("")
    : "";

  const videoTracks: string[] = [];
  const tiles = Math.max(0, ...manifest.originals.map((shot) => shot.tile + 1));
  for (let tile = 0; tile < tiles; tile++) {
    videoTracks.push(manifest.originals.filter((shot) => shot.tile === tile).map((shot, index) => itemXml({
      id: `original-${tile}-${index + 1}`, name: `Original ${index + 1}${tiles > 1 ? `, tile ${tile + 1}` : ""}`, enabled: false,
      startFrame: shot.startFrame, frames: shot.frames, sourceFrame: shot.sourceFrame, file: sourceFile, extra: motionXml(shot) + (tile === 0 ? originalLinks(index) : ""),
    })).join("\n"));
  }
  videoTracks.push(itemXml({ id: "picture", name: "Picture", enabled: true, startFrame: 0, frames, sourceFrame: 0, file: { path: PICTURE_PATH, frames, video: canvas } }));
  let pieceNumber = 0;
  for (const kind of PIECE_ORDER) {
    const pieces = manifest.pieces.filter((piece) => piece.kind === kind);
    const tracks = Math.max(0, ...pieces.map((piece) => piece.track + 1));
    for (let track = 0; track < tracks; track++) {
      // Items must be in time order; pieces are in paint order.
      const items = pieces.filter((piece) => piece.track === track).sort((a, b) => a.startFrame - b.startFrame);
      videoTracks.push(items.map((piece) => itemXml({
        id: `piece-${++pieceNumber}`, name: piece.name, enabled: true, startFrame: piece.startFrame, frames: piece.frames, sourceFrame: 0,
        file: { path: piece.path, frames: piece.frames, video: canvas }, alpha: true,
      })).join("\n"));
    }
  }

  const audioTrack = (side: number, items: string) =>
    `<track currentExplodedTrackIndex="${side}" totalExplodedTrackCount="2" premiereTrackType="Stereo">${items}<outputchannelindex>${side + 1}</outputchannelindex></track>`;
  const sourceTrack = (side: number) => `<sourcetrack><mediatype>audio</mediatype><trackindex>${side + 1}</trackindex></sourcetrack>`;
  const audioTracks = stems.flatMap((stem, stemIndex) => [0, 1].map((side) => {
    const id = (channel: number) => `stem-${stemIndex + 1}-${channel + 1}`;
    const links = [0, 1].map((channel) => linkXml(id(channel), "audio", 2 * stemIndex + channel + 1, 1)).join("");
    return audioTrack(side, itemXml({ id: id(side), name: stem.name, enabled: true, startFrame: 0, frames, sourceFrame: 0, file: { path: stem.path, frames, audio: 32 }, extra: sourceTrack(side) + links }, ' premiereChannelType="stereo"'));
  }));
  if (manifest.audio.source && firstTile.length > 0) {
    for (const side of [0, 1]) {
      audioTracks.push(audioTrack(side, firstTile.map((shot, index) => itemXml({
        id: `original-audio-${side + 1}-${index + 1}`, name: `Original ${index + 1}`, enabled: false, startFrame: shot.startFrame, frames: shot.frames, sourceFrame: shot.sourceFrame,
        file: sourceFile, extra: sourceTrack(side) + originalLinks(index),
      }, ' premiereChannelType="stereo"')).join("\n")));
    }
  }
  const outputs = [1, 2].map((index) => `<group><index>${index}</index><numchannels>1</numchannels><downmix>0</downmix><channel><index>${index}</index></channel></group>`).join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="5"><sequence id="sequence-1"><name>${escapeXml(manifest.title)}</name><duration>${frames}</duration>${rate}<media>
<video><format><samplecharacteristics>${rate}${size(canvas)}</samplecharacteristics></format>
${videoTracks.map((items) => `<track>${items}</track>`).join("\n")}
</video>
<audio><numOutputChannels>2</numOutputChannels><format><samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics></format><outputs>${outputs}</outputs>
${audioTracks.join("\n")}
</audio></media></sequence></xmeml>
`;
}
