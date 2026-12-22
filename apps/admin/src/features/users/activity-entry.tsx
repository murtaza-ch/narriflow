import { Flex, Link as ChakraLink, Text } from "@chakra-ui/react";
import type { AdminUserActivityEntry } from "@narriflow/validators/admin/users";
import { Link } from "@tanstack/react-router";
import { AuditLink } from "../../components/audit-link";
import type { TimelineEntry } from "../../components/timeline";
import { auditTimeline } from "../../lib/audit-outcome";
import { formatNumber, formatUtc } from "../../lib/format";

/** How an audit action key reads. The route hands it in: the audit feature owns the words. */
export type ActionWords = (action: string) => string;

type Usage = Extract<AdminUserActivityEntry, { kind: "usage" }>;

const INTAKE: Record<Usage["intakeKind"], string> = { upload: "Upload", link: "Link", rss: "RSS feed" };

function usageTitle({ state, credits }: Usage): string {
  if (state === "released") return "Held credits released";
  const amount = `${formatNumber(credits)} ${credits === 1 ? "credit" : "credits"}`;
  return { reserved: `Holding ${amount}`, settled: `Used ${amount}`, refunded: `Refunded ${amount}` }[state];
}

/** `clip.exported` as "Clip exported". */
function eventTitle(type: string): string {
  const words = type.replaceAll(/[._]/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function userActivityEntry(entry: AdminUserActivityEntry, actionWords: ActionWords): TimelineEntry {
  const base = { id: entry.id, at: entry.at };
  if (entry.kind === "audit") {
    return {
      ...base,
      title: <AuditLink id={entry.id}>{actionWords(entry.action)}</AuditLink>,
      ...auditTimeline({ ...entry, startedAt: entry.at }),
    };
  }
  const workspace = (
    <ChakraLink asChild color="fg.muted" textDecoration="underline" textDecorationColor="border.emphasized">
      <Link to="/workspaces/$id" params={{ id: entry.workspaceId }}>
        {entry.workspaceName ?? "Workspace"}
      </Link>
    </ChakraLink>
  );
  if (entry.kind === "support_session") {
    const end = entry.endedAt ?? entry.expiresAt;
    return {
      ...base,
      title: "Support session",
      tone: "info",
      children: (
        <>
          <Text>{[entry.staffEmail, entry.reason].filter(Boolean).join(" · ")}</Text>
          <Flex columnGap="3" wrap="wrap">
            {workspace}
            <Text>
              {entry.endedAt ? "Ended" : new Date(end) > new Date() ? "Live until" : "Expired"} {formatUtc(new Date(end))}
            </Text>
          </Flex>
        </>
      ),
    };
  }
  if (entry.kind === "usage") {
    return {
      ...base,
      title: usageTitle(entry),
      children: (
        <Flex columnGap="3" wrap="wrap">
          {workspace}
          <Text>{INTAKE[entry.intakeKind]}</Text>
          <Text title={entry.projectId}>Project {entry.projectId.slice(0, 8)}</Text>
        </Flex>
      ),
    };
  }
  return { ...base, title: eventTitle(entry.type), children: workspace };
}
