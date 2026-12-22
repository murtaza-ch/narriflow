import type { ReactNode } from "react";
import { CopyableId } from "../../components/copyable-id";
import { DetailLayout } from "../../components/detail-layout";
import { SuspensionActions } from "./actions/suspension";

const TABS = [
  ["Overview", "/users/$id"],
  ["Notes", "/users/$id/notes"],
  ["Activity", "/users/$id/activity"],
] as const;

/** Header, side column and tabs of one user. `children` is the tab. */
export function UserDetail({ id, children }: { id: string; children: ReactNode }) {
  return (
    <DetailLayout
      title="User"
      meta={<CopyableId value={id} label="user ID" />}
      tabs={TABS.map(([label, to]) => ({ label, link: { to, params: { id } } }))}
      aside={<SuspensionActions userId={id} />}
    >
      {children}
    </DetailLayout>
  );
}
