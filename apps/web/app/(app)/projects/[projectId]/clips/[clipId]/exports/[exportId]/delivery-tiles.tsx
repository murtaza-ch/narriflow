"use client";

import type { ReactNode } from "react";
import { Box, Flex, Portal, Text, Tooltip } from "@chakra-ui/react";
import { AlertTriangle, Info } from "lucide-react";
import { Button } from "@narriflow/ui/components/button";

/** A labelled group of actions, with its longer explanation behind an ⓘ. */
export function Section({ title, info, children }: { title: string; info?: string; children: ReactNode }) {
	return (
		<Box>
			<Flex align="center" gap="1.5" mb="2.5">
				<Text textStyle="eyebrow" color="fg.muted">
					{title}
				</Text>
				{info ? (
					<InfoTip label={info}>
						<Flex
							as="button"
							aria-label={info}
							boxSize="5"
							align="center"
							justify="center"
							borderRadius="full"
							color="fg.subtle"
							cursor="help"
							_hover={{ color: "fg" }}
							_focusVisible={{ outline: "2px solid", outlineColor: "accent.solid" }}
						>
							<Info size={13} aria-hidden />
						</Flex>
					</InfoTip>
				) : null}
			</Flex>
			{children}
		</Box>
	);
}

export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
	return (
		<Tooltip.Root openDelay={150} closeDelay={0} positioning={{ placement: "top" }}>
			<Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
			<Portal>
				<Tooltip.Positioner>
					<Tooltip.Content bg="bg.muted" color="fg" borderRadius="l2" boxShadow="none" px="3" py="2" fontSize="12px" maxW="280px">
						{label}
					</Tooltip.Content>
				</Tooltip.Positioner>
			</Portal>
		</Tooltip.Root>
	);
}

/** Action tiles share one shape: a soft card with an icon, a label and a
 *  hint; a locked tile's upgrade gem lands at the end of the row. */
export const TILE_PROPS = {
	variant: "subtle",
	h: "auto",
	minH: "14",
	px: "3",
	py: "2.5",
	borderRadius: "l2",
	justifyContent: "flex-start",
	gap: "2.5",
	whiteSpace: "normal",
	textAlign: "start",
} as const;

export function TileBody({ icon, label, hint }: { icon: ReactNode; label: string; hint: string }) {
	return (
		<>
			<Flex color="fg.muted" flexShrink={0} align="center">
				{icon}
			</Flex>
			<Box flex="1" minW="0">
				<Text fontSize="13px" fontWeight="500" color="fg" lineHeight="1.3">
					{label}
				</Text>
				<Text fontSize="11px" color="fg.subtle" fontWeight="400" lineHeight="1.3">
					{hint}
				</Text>
			</Box>
		</>
	);
}

export function Tile({
	icon,
	label,
	hint,
	disabled,
	onClick,
}: {
	icon: ReactNode;
	label: string;
	hint: string;
	disabled?: boolean;
	onClick: () => void;
}) {
	return (
		<Button {...TILE_PROPS} disabled={disabled} onClick={onClick}>
			<TileBody icon={icon} label={label} hint={hint} />
		</Button>
	);
}

/** A problem under a group of tiles. `quiet` when something else announces it. */
export function ErrorLine({ quiet, children }: { quiet?: boolean; children: ReactNode }) {
	return (
		<Flex mt="2" gap="2" color="danger.fg" role={quiet ? undefined : "alert"}>
			<Box flexShrink={0} mt="0.5">
				<AlertTriangle size={14} />
			</Box>
			<Text fontSize="12px">{children}</Text>
		</Flex>
	);
}
