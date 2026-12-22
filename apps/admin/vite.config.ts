import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  // The router plugin has to run before React's.
  plugins: [tanstackRouter({ target: "react", autoCodeSplitting: true }), react()],
  resolve: {
    // Workspace packages must share these, or their React contexts split in two.
    dedupe: ["react", "react-dom", "@chakra-ui/react", "@emotion/react", "@tanstack/react-query"],
  },
  server: { port: 3001, strictPort: true },
  preview: { port: 3001, strictPort: true },
});
