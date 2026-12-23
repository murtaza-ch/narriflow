"use client"

import { useEffect } from "react"
import { ChakraProvider } from "@chakra-ui/react"
import { ColorModeProvider } from "./components/color-mode"
import { system } from "./theme"

/**
 * Records the last input type on <html data-input-modality>. Closing a menu,
 * popover or dialog with an outside click hands focus back to its trigger,
 * and browsers mark that programmatic focus :focus-visible — so pointer users
 * got a focus ring they never asked for. The theme hides rings while the
 * modality is "pointer"; any key press switches back to "keyboard".
 */
function useInputModality() {
  useEffect(() => {
    const root = document.documentElement
    // Start as "pointer": focus moved by script at load (e.g. a drawer opened
    // from the URL) shouldn't ring until the user actually presses a key.
    root.dataset.inputModality ??= "pointer"
    const onPointerDown = () => {
      root.dataset.inputModality = "pointer"
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Meta" || event.key === "Control" || event.key === "Alt" || event.key === "Shift") return
      root.dataset.inputModality = "keyboard"
    }
    window.addEventListener("pointerdown", onPointerDown, true)
    window.addEventListener("keydown", onKeyDown, true)
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true)
      window.removeEventListener("keydown", onKeyDown, true)
    }
  }, [])
}

/**
 * Color mode, the Chakra system and input modality, with no framework in it.
 * Next apps use `Provider`, which adds the Emotion SSR registry around this.
 */
export function ClientProvider({ children }: { children: React.ReactNode }) {
  useInputModality()
  return (
    <ColorModeProvider>
      <ChakraProvider value={system}>{children}</ChakraProvider>
    </ColorModeProvider>
  )
}
