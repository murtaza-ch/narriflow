"use client";

import { type ReactNode, useState } from "react";
import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import { ArrowRight, FileVideo } from "lucide-react";
import { Button } from "@narriflow/ui/components/button";
import type { GenerationMode } from "@narriflow/validators";
import { SourceCard, SourceCardFooter } from "./source-card";

/**
 * A file's setup, in the same card a link opens: what to make, the video, its name and length, the Recipe and
 * brand. Continue opens the clip or caption settings; the upload starts from there, so nothing leaves the browser
 * until the settings are confirmed.
 */
export function SourceSetupFlow({
  title,
  onTitleChange,
  sourceLabel,
  sourceDetail = null,
  media,
  length,
  mode,
  onModeChange,
  modeLocked = false,
  settings,
  notices,
  creditLine,
  canContinue,
  blockedReason = null,
  locked,
  sourceLocked,
  onChangeSource,
  configuration,
  actions,
}: {
  title: string;
  onTitleChange: (value: string) => void;
  sourceLabel: string;
  /** One line under the file's name, such as its kind and size. */
  sourceDetail?: string | null;
  /** The video, as a player in a MediaWell. */
  media: ReactNode;
  length: ReactNode;
  mode: GenerationMode;
  onModeChange: (mode: GenerationMode) => void;
  /** An upload already open keeps the mode it started with. */
  modeLocked?: boolean;
  settings: ReactNode;
  notices?: ReactNode;
  creditLine: string;
  canContinue: boolean;
  /** What Continue is waiting for, shown under it while it can't be pressed. */
  blockedReason?: string | null;
  locked: boolean;
  /** The source stays, even where its details and settings can change. */
  sourceLocked: boolean;
  onChangeSource: () => void;
  configuration: ReactNode;
  actions: ReactNode;
}) {
  const [step, setStep] = useState<"source" | "settings">("source");
  function changeStep(next: "source" | "settings") {
    setStep(next);
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  if (step === "source") {
    return (
      <SourceCard
        source={{ name: sourceLabel, detail: sourceDetail, Icon: FileVideo }}
        onChangeSource={onChangeSource}
        changeDisabled={sourceLocked}
        mode={mode}
        onModeChange={onModeChange}
        modeDisabled={locked || modeLocked}
        media={media}
        previewable
        title={title}
        onTitleChange={onTitleChange}
        titleDisabled={locked}
        length={length}
        footer={
          <SourceCardFooter
            notices={notices}
            button={
              <Button h="46px" disabled={!canContinue || locked} onClick={() => changeStep("settings")}>
                Continue to {mode === "clip" ? "clip settings" : "caption settings"}
                <ArrowRight size={16} />
              </Button>
            }
            line={!canContinue && !locked && blockedReason ? blockedReason : creditLine}
          />
        }
      >
        {settings}
      </SourceCard>
    );
  }

  return (
    <Stack gap="5" w="full" maxW="860px" mx="auto">
      <Flex align="center" gap="3" p="3" bg="bg.panel" borderRadius="l3" borderWidth="1px" borderColor="border.card">
        <Box w="88px" flexShrink={0} inert pointerEvents="none" css={{ "& video::-webkit-media-controls": { display: "none" } }}>
          {media}
        </Box>
        <Stack gap="0.5" minW="0" flex="1">
          <Text fontSize="13px" fontWeight="500" truncate>
            {title}
          </Text>
          <Text fontSize="12px" color="fg.muted">
            {mode === "clip" ? "AI clips" : "Captions only"} · {sourceLabel}
          </Text>
        </Stack>
        <Button size="sm" variant="ghost" disabled={locked} onClick={() => changeStep("source")}>
          Edit details
        </Button>
      </Flex>
      <fieldset disabled={locked} inert={locked || undefined} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
        {configuration}
      </fieldset>
      <Stack gap="3" position="sticky" bottom="0" zIndex="10" bg="bg" py="4">
        {actions}
      </Stack>
    </Stack>
  );
}
