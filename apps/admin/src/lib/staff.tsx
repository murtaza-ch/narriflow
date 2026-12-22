import {
  staffCan,
  type StaffPermission,
} from "@narriflow/validators/admin/permissions";
import type { AdminSession } from "@narriflow/validators/admin/session";
import { createContext, type ReactNode, useContext } from "react";

const StaffContext = createContext<AdminSession | null>(null);

export function StaffProvider({
  session,
  children,
}: {
  session: AdminSession;
  children: ReactNode;
}) {
  return <StaffContext.Provider value={session}>{children}</StaffContext.Provider>;
}

export function useStaffSession(): AdminSession {
  const session = useContext(StaffContext);
  if (!session) throw new Error("useStaffSession needs StaffProvider");
  return session;
}

/** Hides or disables controls. The API checks every route itself. */
export function useCan(permission: StaffPermission): boolean {
  return staffCan(useStaffSession().staff.role, permission);
}
