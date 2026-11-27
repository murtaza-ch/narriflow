import { Box, type BoxProps } from "@chakra-ui/react"

export interface PhoneFrameProps extends BoxProps {
  /** Outer frame width. Default 220px. */
  width?: BoxProps["width"]
}

/**
 * PhoneFrame — a 9:16 phone-shaped well for caption/brand previews.
 * The device is drawn with fill contrast only, never a stroke: a graphite
 * bezel (studio.raised) around a darker screen (studio.subtle), the same in
 * both modes like MediaWell, 18px outer radius and a subtle notch bar.
 * Children fill the 9:16 screen. Server-component friendly.
 */
export function PhoneFrame({ width = "220px", children, ...rest }: PhoneFrameProps) {
  return (
    <Box
      w={width}
      p="1"
      borderRadius="18px"
      bg="studio.raised"
      position="relative"
      flexShrink={0}
      {...rest}
    >
      <Box position="relative" aspectRatio={9 / 16} w="full" borderRadius="14px" overflow="hidden" bg="studio.subtle">
        {children}
        {/* Notch bar */}
        <Box
          position="absolute"
          top="2"
          left="50%"
          transform="translateX(-50%)"
          w="35%"
          h="2.5"
          borderRadius="full"
          bg="studio.raised"
          zIndex="1"
          pointerEvents="none"
        />
      </Box>
    </Box>
  )
}
