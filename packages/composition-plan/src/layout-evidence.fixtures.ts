import {
  type ClipLayoutEvidence,
  type EditorDocument,
  type LayoutEvidenceScene,
  type LayoutEvidenceSubject,
} from "@narriflow/validators";

type SceneInput = Partial<Omit<LayoutEvidenceScene, "subjects">> & {
  readonly startSec: number;
  readonly endSec: number;
  readonly subjects?: readonly (Partial<LayoutEvidenceSubject> & { readonly cx: number })[];
};

/**
 * Layout evidence for tests and fixtures, in source seconds: by default one
 * camera scene with no subjects over the analysed range (the clip's window
 * unless `range` says otherwise), which plans as a centred Fill.
 */
export function layoutEvidenceFixture(input: {
  readonly sourceIdentity: string;
  readonly document: Pick<EditorDocument, "clipStartSec" | "clipEndSec">;
  /** The analysed source range; defaults to the clip's window. */
  readonly range?: { readonly startSec: number; readonly endSec: number };
  readonly source?: { readonly width: number; readonly height: number };
  readonly scenes?: readonly SceneInput[];
  readonly facecam?: ClipLayoutEvidence["facecam"];
  readonly contentMotion?: ClipLayoutEvidence["contentMotion"];
}): ClipLayoutEvidence {
  const { document } = input;
  const range = input.range ?? { startSec: document.clipStartSec, endSec: document.clipEndSec };
  const scenes: readonly SceneInput[] = input.scenes ?? [range];
  return {
    version: 2,
    engine: "scene-evidence-v3",
    sourceIdentity: input.sourceIdentity,
    analyzedAtISO: "2026-12-04T00:00:00.000Z",
    rangeStartSec: range.startSec,
    rangeEndSec: range.endSec,
    sourceWidth: input.source?.width ?? 1920,
    sourceHeight: input.source?.height ?? 1080,
    facecam: input.facecam ?? null,
    contentMotion: input.contentMotion ?? null,
    scenes: scenes.map((scene, sceneIndex) => ({
      startSec: scene.startSec,
      endSec: scene.endSec,
      group: scene.group ?? false,
      facecam: scene.facecam ?? false,
      subjects: (scene.subjects ?? []).map((subject, index) => ({
        id: subject.id ?? `scene:${sceneIndex}:subject:${index}`,
        cx: subject.cx,
        cy: subject.cy ?? 0.4,
        h: subject.h ?? 0.2,
        presence: subject.presence ?? 1,
        speechShare: subject.speechShare ?? null,
        track: [...(subject.track ?? [])],
      })),
      dividers: [...(scene.dividers ?? [])],
    })),
  };
}
