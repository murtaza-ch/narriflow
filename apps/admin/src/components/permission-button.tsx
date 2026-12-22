import { Button, type ButtonProps } from "@narriflow/ui/components/button";
import type { StaffPermission } from "@narriflow/validators/admin/permissions";
import { permissionRequirement } from "../lib/permission-copy";
import { useCan } from "../lib/staff";
import { BlockedButton } from "./blocked-button";

/** A button that opens a `useMenuDialogs` dialog. Without the permission it says which role it needs. */
export function PermissionButton({ permission, ...button }: ButtonProps & { permission: StaffPermission }) {
  const element = <Button {...button} />;
  return useCan(permission) ? element : <BlockedButton reason={permissionRequirement(permission)}>{element}</BlockedButton>;
}
