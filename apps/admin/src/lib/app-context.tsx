import type { ApiRuntime } from "@narriflow/api-client";
import { createContext, type ReactNode, useContext } from "react";
import type { AdminEnv } from "./env";

export interface AppContextValue {
  env: AdminEnv;
  runtime: ApiRuntime;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppContextProvider({
  value,
  children,
}: {
  value: AppContextValue;
  children: ReactNode;
}) {
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("useApp needs AppContextProvider");
  return value;
}
