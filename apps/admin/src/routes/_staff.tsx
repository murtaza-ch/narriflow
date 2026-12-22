import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AdminShell } from "../components/shell/admin-shell";
import { StaffGate } from "../components/staff-gate";

/** Every real page sits under this: sign-in, the staff check and the shell. */
export const Route = createFileRoute("/_staff")({
  component: StaffLayout,
});

function StaffLayout() {
  return (
    <StaffGate>
      {({ signOut, manageAccount }) => (
        <AdminShell onSignOut={signOut} onManageAccount={manageAccount}>
          <Outlet />
        </AdminShell>
      )}
    </StaffGate>
  );
}
