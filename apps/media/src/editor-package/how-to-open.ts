import type { EditorPackageManifest } from "./manifest";

export const TIMELINE_FILE_NAME = "Open in Premiere.xml";
export const HOW_TO_FILE_NAME = "How to open.txt";

/** The note beside the timeline. Windows Notepad needs the line endings and the byte order mark. */
export function howToOpenText(manifest: EditorPackageManifest, options: { readonly subtitles: boolean; readonly madeAt: Date }): string {
  const captions = manifest.pieces.some((piece) => piece.kind === "caption");
  const lines = [
    manifest.title,
    `This is the edit as it was exported on ${options.madeAt.toISOString().slice(0, 16).replace("T", " ")} UTC.`,
    "",
    "1. Unzip the whole folder first. Do not open files from inside the ZIP.",
    `2. In Premiere Pro, choose File > Import and pick "${TIMELINE_FILE_NAME}".`,
    "3. Open the new sequence. Keep the media folder beside the XML file, or Premiere Pro will ask for the files.",
    // Premiere turns it on for every imported sequence and an XML cannot turn it off. On, half-transparent pixels come out lighter.
    '4. For shadows and fades exactly as in your video, open Sequence > Sequence Settings and turn off "Composite in Linear Color".',
    "",
    "What is on the tracks, from the bottom:",
    "- Original: your uncut footage with the same crops, turned off. Turn a clip on, and Picture off, to change a crop or a cut.",
    "- Picture: the finished picture with its zooms and transitions, without the layers above it.",
    "- Text, graphics, captions, logo and fades: one transparent video each. Move, trim or delete them.",
    "- Dialogue, music and sound effects: one sound file each, already at their final levels.",
    "",
    ...(captions ? [`Captions are videos, so their words cannot be typed over.${options.subtitles ? " The text is in captions.srt." : ""}`] : []),
    ...(!captions && options.subtitles ? ["The spoken words are in captions.srt."] : []),
    "The exported video limits very loud peaks. The separate sound files do not, so check the level after you change them.",
  ];
  return `\ufeff${lines.join("\r\n")}\r\n`;
}
