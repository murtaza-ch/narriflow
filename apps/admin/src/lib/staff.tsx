import {
  staffCan,
  type StaffPermission,
} from "@narriflow/validators/admin/permissions";
import { createContext, type ReactNode, useContext } from "react";
import type { StaffSession } from "./staff-session";

const StaffContext = createContext<StaffSession | null>(null);

export function StaffProvider({
  session,
  children,
}: {
  session: StaffSession;
  children: ReactNode;
}) {
  return <StaffContext.Provider value={session}>{children}</StaffContext.Provider>;
}

export function useStaffSession(): StaffSession {
  const session = useContext(StaffContext);
  if (!session) throw new Error("useStaffSession needs StaffProvider");
  return session;
}

/** Hides or disables controls. The API checks every route itself. */
export function useCan(permission: StaffPermission): boolean {
  return staffCan(useStaffSession().staff.role, permission);
}
