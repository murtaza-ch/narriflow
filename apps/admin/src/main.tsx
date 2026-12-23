import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./fonts.css";
import { ClientProvider } from "@narriflow/ui/client-provider";
import { Toaster } from "@narriflow/ui/components/toaster";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { GateMessage } from "./components/gate-screen";
import { createAdminRuntime } from "./lib/api";
import { AppContextProvider } from "./lib/app-context";
import { parseEnv } from "./lib/env";
import { createAdminRouter } from "./router";

function application(): ReactNode {
  const result = parseEnv(import.meta.env);
  if (!result.ok) {
    return (
      <GateMessage title="The dashboard is not configured">
        <p>Fix these in apps/admin/.env.local, then restart. See .env.example.</p>
        {result.problems.map((problem) => (
          <p key={problem}>{problem}</p>
        ))}
      </GateMessage>
    );
  }
  const runtime = createAdminRuntime(result.env.apiUrl);
  const router = createAdminRouter({ runtime });
  return (
    <AppContextProvider value={{ env: result.env, runtime }}>
      <QueryClientProvider client={runtime.queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </AppContextProvider>
  );
}

const app = application();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ClientProvider>
      {app}
      <Toaster />
    </ClientProvider>
  </StrictMode>,
);
