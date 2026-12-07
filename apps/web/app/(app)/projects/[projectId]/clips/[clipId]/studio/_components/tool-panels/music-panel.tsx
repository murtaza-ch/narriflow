"use client";

import { useState } from "react";
import { Box, Flex, Slider, Text } from "@chakra-ui/react";
import { ArrowRight, Volume2, VolumeX } from "lucide-react";
import { useStudio } from "../studio-shell";
import { usePreviewPlayer } from "./audio-library";
import { MusicTab } from "./music-tab";
import { SfxTab } from "./sfx-tab";
import { PANEL_PX, PanelTabs, SectionLabel, studioSliderCss } from "./panel-ui";

type MusicPanelTab = "music" | "sfx";

const TABS: { id: MusicPanelTab; label: string }[] = [
  { id: "music", label: "Music" },
  { id: "sfx", label: "Sound effects" },
];

export function MusicPanel() {
  const { studioEdits, setStudioEdits, endCoalesce, openTool } = useStudio("studioEdits", "setStudioEdits", "endCoalesce", "openTool");
  const [activeTab, setActiveTab] = useState<MusicPanelTab>("music");
  // A person's own audio lives in My library; the upload buttons open it on Audio.
  const openLibraryAudio = () => openTool({ tool: "library", tab: "audio" });
  const player = usePreviewPlayer();
  const sourceAudio = studioEdits.sourceAudio;

  const updateSourceAudio = (patch: Partial<typeof sourceAudio>, coalesceKey?: string) =>
    setStudioEdits(
      (prev) => ({ ...prev, sourceAudio: { ...prev.sourceAudio, ...patch } }),
      coalesceKey,
    );

  return (
    <Flex direction="column" minH="100%">
      {/* biome-ignore lint/a11y/useMediaCaption: private library previews contain no dialogue. */}
      <audio ref={player.audioRef} preload="metadata" style={{ display: "none" }} />

      <PanelTabs<MusicPanelTab> ariaLabel="Music library" items={TABS} value={activeTab} onChange={setActiveTab} />

      <Flex mx={PANEL_PX} mt="4" px="3" h="40px" gap="3" align="center" justify="space-between" bg="studio.subtle" borderRadius="10px">
        <Text fontSize="12px" color="studio.fgMuted" truncate>
          Your own audio is in My library
        </Text>
        <Flex
          as="button"
          align="center"
          gap="1"
          h="28px"
          px="2.5"
          flexShrink={0}
          borderRadius="8px"
          bg="studio.raised"
          color="studio.fg"
          fontSize="12px"
          fontWeight="500"
          cursor="pointer"
          _hover={{ bg: "studio.borderStrong" }}
          _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
          onClick={openLibraryAudio}
        >
          Open My library <ArrowRight size={12} />
        </Flex>
      </Flex>

      {activeTab === "music" ? (
        <MusicTab player={player} onOpenUploads={openLibraryAudio} />
      ) : (
        <SfxTab player={player} onOpenUploads={openLibraryAudio} />
      )}

      <Box px={PANEL_PX} pb="5" pt="2">
        <SectionLabel
          action={
            <Flex
              as="button"
              aria-pressed={sourceAudio.muted}
              aria-label={sourceAudio.muted ? "Unmute source audio" : "Mute source audio"}
              h="28px"
              minW="24px"
              px="2.5"
              align="center"
              gap="1.5"
              borderRadius="8px"
              bg="studio.subtle"
              color={sourceAudio.muted ? "studio.danger" : "studio.fgMuted"}
              fontSize="12px"
              fontWeight="500"
              cursor="pointer"
              transition="background 120ms ease, color 120ms ease"
              _hover={{ bg: "studio.surface", color: sourceAudio.muted ? "studio.danger" : "studio.fg" }}
              onClick={() => updateSourceAudio({ muted: !sourceAudio.muted })}
            >
              {sourceAudio.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
              {sourceAudio.muted ? "Muted" : "Original"}
            </Flex>
          }
        >
          Source audio
        </SectionLabel>
        <Flex
          align="center"
          gap="3"
          px="4"
          h="44px"
          bg="studio.subtle"
          borderRadius="12px"
          opacity={sourceAudio.muted ? 0.6 : 1}
        >
          <Slider.Root
            aria-label={["Source audio volume"]}
            value={[sourceAudio.volume]}
            min={0}
            max={100}
            disabled={sourceAudio.muted}
            onValueChange={(event) =>
              updateSourceAudio(
                { volume: event.value[0] ?? sourceAudio.volume },
                "source-audio-volume",
              )
            }
            onValueChangeEnd={endCoalesce}
            size="sm"
            css={studioSliderCss}
            flex="1"
          >
            <Slider.Control>
              <Slider.Track>
                <Slider.Range />
              </Slider.Track>
              <Slider.Thumbs />
            </Slider.Control>
          </Slider.Root>
          <Text textStyle="data" fontSize="12px" color="studio.fgMuted" w="44px" textAlign="right">
            {sourceAudio.volume}%
          </Text>
        </Flex>
      </Box>
    </Flex>
  );
}
