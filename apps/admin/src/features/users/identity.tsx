import type { AdminUserDetail } from "@narriflow/validators/admin/users";
import { CopyableId } from "../../components/copyable-id";
import { Panel } from "../../components/panel";
import { Property, PropertyList } from "../../components/property-list";
import { ToneBadge } from "../../components/tone-badge";

const PROVIDERS: Record<AdminUserDetail["providers"][number], string> = {
  google: "Google",
  apple: "Apple",
  microsoft: "Microsoft",
  email_password: "Email and password",
};

export function IdentityPanel({ user }: { user: AdminUserDetail }) {
  return (
    <Panel title="Identity">
      <PropertyList>
        <Property label="Sign-in">
          {user.providers.length > 0 ? user.providers.map((provider) => PROVIDERS[provider]).join(", ") : null}
        </Property>
        <Property label="Email">
          {user.email ? (
            <ToneBadge tone={user.emailVerifiedAt ? "success" : "warning"}>
              {user.emailVerifiedAt ? "Verified" : "Not verified"}
            </ToneBadge>
          ) : null}
        </Property>
        <Property label="User ID">
          <CopyableId value={user.id} label="user ID" />
        </Property>
        <Property label="Clerk ID">
          <CopyableId value={user.clerkId} label="Clerk ID" />
        </Property>
      </PropertyList>
    </Panel>
  );
}
