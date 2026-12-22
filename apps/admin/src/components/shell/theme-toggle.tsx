import { IconButton } from "@narriflow/ui/components/button";
import { useColorMode } from "@narriflow/ui/components/color-mode";
import { Moon, Sun } from "lucide-react";

export function ThemeToggle() {
  const { colorMode, toggleColorMode } = useColorMode();
  return (
    <IconButton
      size="sm"
      variant="ghost"
      aria-label={colorMode === "dark" ? "Switch to light theme" : "Switch to dark theme"}
      onClick={toggleColorMode}
    >
      {colorMode === "dark" ? <Sun size={16} /> : <Moon size={16} />}
    </IconButton>
  );
}
