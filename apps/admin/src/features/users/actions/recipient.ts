import type { AdminUserDetail } from "@narriflow/validators/admin/users";

/** Who a change to an account is about. */
export const recipientOf = (user: AdminUserDetail) => ({
  name: user.name ?? user.email ?? user.id,
  detail: user.name ? user.email : undefined,
  imageUrl: user.imageUrl,
});
