import {
  buildClipCutPlan,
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
 * Layout evidence for tests and fixtures: by default one camera scene with no
 * subjects over the document's edited duration, which plans as a centred Fill.
 */
export function layoutEvidenceFixture(input: {
  readonly sourceIdentity: string;
  readonly document: Pick<EditorDocument, "clipStartSec" | "clipEndSec" | "deletedRanges">;
  readonly source?: { readonly width: number; readonly height: number };
  readonly scenes?: readonly SceneInput[];
  readonly facecam?: ClipLayoutEvidence["facecam"];
  readonly contentMotion?: ClipLayoutEvidence["contentMotion"];
}): ClipLayoutEvidence {
  const { document } = input;
  const editedDurationSec = buildClipCutPlan(document.deletedRanges, {
    startSec: document.clipStartSec,
    endSec: document.clipEndSec,
  }).map.editedDurationSec;
  const scenes = input.scenes ?? [{ startSec: 0, endSec: editedDurationSec }];
  return {
    version: 1,
    engine: "scene-evidence-v1",
    sourceIdentity: input.sourceIdentity,
    analyzedAtISO: "2026-12-04T00:00:00.000Z",
    clipStartSec: document.clipStartSec,
    clipEndSec: document.clipEndSec,
    deletedRanges: [...document.deletedRanges],
    editedDurationSec,
    sourceWidth: input.source?.width ?? 1920,
    sourceHeight: input.source?.height ?? 1080,
    facecam: input.facecam ?? null,
    contentMotion: input.contentMotion ?? null,
    scenes: scenes.map((scene, sceneIndex) => ({
      startSec: scene.startSec,
      endSec: scene.endSec,
      content: scene.content ?? "camera",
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
    })),
  };
}
