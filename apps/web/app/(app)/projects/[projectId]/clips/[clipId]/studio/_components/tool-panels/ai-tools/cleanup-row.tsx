"use client";

import { AudioLines } from "lucide-react";
import { useStudio } from "../../studio-shell";
import { SPEECH_CLEANUP_ROW_DESCRIPTION, type AiToolRowState } from "./ai-tools-model";

/** Speech cleanup: opens its panel, where pauses, filler words and bad takes are reviewed before one Apply. */
export function useCleanupToolRow(): AiToolRowState {
  const { openTool } = useStudio("openTool");
  return {
    id: "cleanup",
    icon: <AudioLines size={18} strokeWidth={1.75} />,
    title: "Speech cleanup",
    description: SPEECH_CLEANUP_ROW_DESCRIPTION,
    control: { kind: "open", onOpen: () => openTool("cleanup") },
  };
}
