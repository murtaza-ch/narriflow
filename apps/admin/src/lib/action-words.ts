/** Every audit action in words, for the audit log and for record timelines. */
import type { AdminActionStatus } from "@narriflow/validators/admin/audit";
import type { Tone } from "../components/tone-badge";
import { OUTCOMES, type Outcome, outcomeOf } from "./audit-outcome";

interface Words {
  /** The row's headline: "Suspended workspace". */
  title: string;
  /** The same as something still to do: "suspend workspace". */
  name: string;
  /** What leads up to the record in a sentence, as done and as tried. */
  did: string;
  tried: string;
  /** Whether the sentence ends on the target or on its workspace. */
  about: "target" | "workspace";
}

const on = (title: string, name: string, did: string, tried: string): Words => ({ title, name, did, tried, about: "target" });
const inWorkspace = (title: string, name: string, did: string, tried: string): Words => ({ title, name, did, tried, about: "workspace" });

const WORDS: Record<string, Words> = {
  "announcement.create": on("Created announcement", "create announcement", "created", "create"),
  "announcement.end": on("Ended announcement", "end announcement", "ended", "end"),
  "announcement.publish": on("Published announcement", "publish announcement", "published", "publish"),
  "announcement.update": on("Edited announcement", "edit announcement", "edited", "edit"),
  "coupon.create": on("Created coupon", "create coupon", "created", "create"),
  "coupon.create_code": on("Created promotion code", "create promotion code", "created a promotion code for", "create a promotion code for"),
  "coupon.deactivate_code": on("Deactivated promotion code", "deactivate promotion code", "deactivated a promotion code of", "deactivate a promotion code of"),
  "coupon.delete": on("Deleted coupon", "delete coupon", "deleted", "delete"),
  "credits.grant": inWorkspace("Granted credits", "grant credits", "granted credits to", "grant credits to"),
  "credits.revoke": inWorkspace("Revoked credit grant", "revoke credit grant", "revoked a credit grant from", "revoke a credit grant from"),
  "flag.reset": on("Reset flag to default", "reset flag to default", "reset", "reset"),
  "flag.update": on("Changed flag", "change flag", "changed", "change"),
  "job.export.retry": inWorkspace("Retried export", "retry export", "retried an export in", "retry an export in"),
  "job.import.retry": inWorkspace("Retried import", "retry import", "retried an import in", "retry an import in"),
  "job.post.publish_again": inWorkspace("Published post again", "publish post again", "published a post again in", "publish a post again in"),
  "job.post.recheck": inWorkspace("Rechecked post", "recheck post", "rechecked a post in", "recheck a post in"),
  "job.post.retry": inWorkspace("Retried post", "retry post", "retried a post in", "retry a post in"),
  "limits.remove": inWorkspace("Removed limit override", "remove limit override", "removed a limit override from", "remove a limit override from"),
  "limits.set": inWorkspace("Set limit override", "set limit override", "set a limit override on", "set a limit override on"),
  "note.create": on("Added note", "add note", "added a note on", "add a note on"),
  "note.delete": on("Deleted note", "delete note", "deleted a note on", "delete a note on"),
  "note.update": on("Edited note", "edit note", "edited a note on", "edit a note on"),
  "payment.refund": inWorkspace("Refunded payment", "refund payment", "refunded a payment of", "refund a payment of"),
  "staff.add": on("Added staff member", "add staff member", "gave dashboard access to", "give dashboard access to"),
  "staff.update": on("Changed staff access", "change staff access", "changed the dashboard access of", "change the dashboard access of"),
  "subscription.apply_coupon": inWorkspace("Applied coupon", "apply coupon", "applied a coupon to", "apply a coupon to"),
  "subscription.cancel_at_period_end": inWorkspace(
    "Set to cancel at period end",
    "set to cancel at period end",
    "scheduled the cancellation of the plan of",
    "schedule the cancellation of the plan of",
  ),
  "subscription.cancel_now": inWorkspace("Canceled subscription now", "cancel subscription now", "canceled the subscription of", "cancel the subscription of"),
  "subscription.change_free_plan_end": inWorkspace(
    "Changed free plan end date",
    "change free plan end date",
    "changed the free plan end date of",
    "change the free plan end date of",
  ),
  "subscription.change_plan": inWorkspace("Changed plan", "change plan", "changed the plan of", "change the plan of"),
  "subscription.end_free_plan": inWorkspace("Ended free plan", "end free plan", "ended the free plan of", "end the free plan of"),
  "subscription.quote_plan_change": inWorkspace("Quoted plan change", "quote plan change", "quoted a plan change for", "quote a plan change for"),
  "subscription.reconcile": inWorkspace("Synced subscription with Stripe", "sync subscription with Stripe", "synced the subscription of", "sync the subscription of"),
  "subscription.resume": inWorkspace("Resumed subscription", "resume subscription", "resumed the subscription of", "resume the subscription of"),
  "subscription.start_free_plan": inWorkspace("Started free plan", "start free plan", "started a free plan for", "start a free plan for"),
  "support_session.end": inWorkspace("Ended support session", "end support session", "ended a support session in", "end a support session in"),
  "support_session.start": inWorkspace("Started support session", "start support session", "started a support session in", "start a support session in"),
  "tag.add": on("Added tag", "add tag", "added a tag to", "add a tag to"),
  "tag.remove": on("Removed tag", "remove tag", "removed a tag from", "remove a tag from"),
  "usage.refund": inWorkspace("Refunded project credits", "refund project credits", "refunded project credits to", "refund project credits to"),
  "user.sessions_revoke": on("Signed user out everywhere", "sign user out everywhere", "signed out every session of", "sign out every session of"),
  "user.suspend": on("Suspended user", "suspend user", "suspended", "suspend"),
  "user.unsuspend": on("Lifted user suspension", "lift user suspension", "lifted the suspension of", "lift the suspension of"),
  "workspace.suspend": on("Suspended workspace", "suspend workspace", "suspended", "suspend"),
  "workspace.unsuspend": on("Lifted workspace suspension", "lift workspace suspension", "lifted the suspension of", "lift the suspension of"),
};

const wordsOf = (action: string) => (Object.hasOwn(WORDS, action) ? WORDS[action] : undefined);

/**
 * "workspace.suspend" reads as "Suspended workspace", and as "Tried to suspend
 * workspace" unless it was done. A key without words stays itself.
 */
export function auditActionWords(action: string, outcome: Outcome = "succeeded"): string {
  const words = wordsOf(action);
  if (!words) return action;
  if (outcome === "succeeded") return words.title;
  return `${outcome === "running" ? "Trying" : "Tried"} to ${words.name}`;
}

/** A sentence about an event, split around the record it names. */
export function auditSentence(action: string, outcome: Outcome): { lead: string; tail: string; about: "target" | "workspace" } {
  const words = wordsOf(action) ?? on(action, action, `ran ${action} on`, `run ${action} on`);
  const { about } = words;
  if (outcome === "succeeded") return { lead: words.did, tail: ".", about };
  if (outcome === "running") return { lead: `is trying to ${words.tried}`, tail: ".", about };
  if (outcome === "unknown") return { lead: `started to ${words.tried}`, tail: ". It never finished.", about };
  return { lead: `tried to ${words.tried}`, tail: outcome === "refused" ? ". It was refused." : ". It failed.", about };
}

/** An audit event in a timeline: success goes unsaid. */
export function auditTimeline(event: {
  action: string;
  status: AdminActionStatus;
  startedAt: string;
  staffEmail: string | null;
  reason: string | null;
}): { title: string; tone: Tone; children: string } {
  const outcome = outcomeOf(event, Date.now());
  const { label, tone } = OUTCOMES[outcome];
  return {
    title: auditActionWords(event.action, outcome),
    tone,
    children: [outcome === "succeeded" ? null : label, event.staffEmail, event.reason].filter(Boolean).join(" · "),
  };
}
