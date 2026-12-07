"use client";

import { Box } from "@chakra-ui/react";
import { Clapperboard } from "lucide-react";
import { PANEL_PX, PanelEmpty } from "./panel-ui";

/** Placeholder: the Animation tab (Auto zoom and the animation blocks) replaces this body. */
export function AnimationTab() {
  return (
    <Box px={PANEL_PX} pt="4" pb="5">
      <PanelEmpty icon={<Clapperboard size={18} />} title="Animations are coming" />
    </Box>
  );
}
