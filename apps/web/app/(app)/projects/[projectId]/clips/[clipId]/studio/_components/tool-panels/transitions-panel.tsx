"use client";

import { Flex } from "@chakra-ui/react";
import { AnimationTab } from "./animation-tab";
import { PanelTabs } from "./panel-ui";
import { TransitionTab } from "./transition-tab";
import { showTransitionsPanelTab, type TransitionsPanelTab, useTransitionsPanelTab } from "../transitions-panel-tab";

const TABS: { id: TransitionsPanelTab; label: string }[] = [
  { id: "transition", label: "Transition" },
  { id: "animation", label: "Animation" },
];

/** The Transitions tool: Transition (a seam's effect, Auto transitions) and Animation (blocks on the timeline). */
export function TransitionsPanel() {
  const tab = useTransitionsPanelTab();
  return (
    <Flex direction="column" minH="100%">
      <PanelTabs<TransitionsPanelTab> ariaLabel="Transitions" items={TABS} value={tab} onChange={showTransitionsPanelTab} />
      {tab === "transition" ? <TransitionTab /> : <AnimationTab />}
    </Flex>
  );
}
