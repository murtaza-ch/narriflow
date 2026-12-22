import { z } from "zod";
import { planChangeQuoteSchema, planChangeResultSchema } from "../billing-plan-change";
import { billingIntervalSchema, paidPricingTierSchema, pricingTierSchema } from "../pricing";
import { adminReasonSchema } from "./audit";
import {
  ADMIN_LIST_DEFAULT_LIMIT,
  ADMIN_LIST_MAX_LIMIT,
  adminBoolean,
  adminDateRange,
  adminListQuery,
  adminMultiSelect,
  adminPage,
} from "./list";
import { ADMIN_BILLING_HEALTH } from "./workspaces";

export const ADMIN_PROVIDER_STATUSES = [
  "active",
  "trialing",
  "past_due",
  "unpaid",
  "paused",
  "incomplete",
  "canceled",
] as const;

/** `q` takes a Workspace name or id, an owner email, or a Stripe customer or subscription id. */
export const adminSubscriptionsListQuery = adminListQuery({
  filters: {
    tier: adminMultiSelect(["creator", "pro", "business"]),
    providerStatus: adminMultiSelect(ADMIN_PROVIDER_STATUSES),
    health: adminMultiSelect(ADMIN_BILLING_HEALTH),
    interval: adminMultiSelect(["monthly", "annual"]),
    cancelAtPeriodEnd: adminBoolean(),
    /** The current period or free plan ends in the next 7 days. */
    endsSoon: adminBoolean(),
    /** Past due, unpaid, or health that needs a person. */
    needsAttention: adminBoolean(),
    /** The day the current period ends or renews (UTC). */
    renewing: adminDateRange(),
  },
  sorts: ["currentPeriodEndAt", "firstPastDueAt", "lastVerifiedAt", "createdAt"],
  defaultSort: "createdAt:desc",
});
export type AdminSubscriptionsListQuery = z.output<typeof adminSubscriptionsListQuery>;

const timestamp = z.string().nullable();

export const adminSubscriptionRowSchema = z.object({
  workspaceId: z.string(),
  workspaceName: z.string(),
  ownerEmail: z.string().nullable(),
  subscriptionId: z.string().nullable(),
  tier: pricingTierSchema,
  interval: billingIntervalSchema.nullable(),
  providerStatus: z.string().nullable(),
  health: z.string(),
  attentionReason: z.string().nullable(),
  /** Estimate: list price before coupons and tax. Zero unless the subscription is being billed. */
  estimatedMrrUsd: z.number(),
  complimentary: z.boolean(),
  desiredSeats: z.number().int(),
  synchronizedSeats: z.number().int().nullable(),
  currentPeriodEndAt: timestamp,
  trialEndAt: timestamp,
  cancelAtPeriodEnd: z.boolean(),
  lastVerifiedAt: timestamp,
  createdAt: z.string(),
});
export type AdminSubscriptionRow = z.infer<typeof adminSubscriptionRowSchema>;
export const adminSubscriptionsPageSchema = adminPage(adminSubscriptionRowSchema);

export const adminSubscriptionsSummarySchema = z.object({
  active: z.number().int(),
  trialing: z.number().int(),
  needsAttention: z.number().int(),
  cancelling: z.number().int(),
});
export type AdminSubscriptionsSummary = z.infer<typeof adminSubscriptionsSummarySchema>;

/** One Workspace's billing as PostgreSQL last recorded it. */
export const adminWorkspaceBillingSchema = z.object({
  workspaceId: z.string(),
  tier: pricingTierSchema,
  account: z
    .object({
      customerId: z.string().nullable(),
      subscriptionId: z.string().nullable(),
      interval: billingIntervalSchema.nullable(),
      providerStatus: z.string().nullable(),
      health: z.string(),
      attentionReason: z.string().nullable(),
      currentPeriodEndAt: timestamp,
      trialEndAt: timestamp,
      cancelAtPeriodEnd: z.boolean(),
      complimentary: z.boolean(),
      ownerDeleted: z.boolean(),
      graceDeadlineAt: timestamp,
      desiredSeats: z.number().int(),
      synchronizedSeats: z.number().int().nullable(),
      lastVerifiedAt: timestamp,
    })
    .nullable(),
});
export type AdminWorkspaceBilling = z.infer<typeof adminWorkspaceBillingSchema>;

/**
 * A Workspace's billing history, each list read a page at a time: newest first
 * unless turned.
 */
export const adminBillingTransitionsQuery = adminListQuery({ sorts: ["effectiveAt"], defaultSort: "effectiveAt:desc" });
export type AdminBillingTransitionsQuery = z.output<typeof adminBillingTransitionsQuery>;
export const adminBillingTransitionSchema = z.object({
  id: z.string(),
  effectiveAt: z.string(),
  previousTier: pricingTierSchema,
  nextTier: pricingTierSchema,
  previousStatus: z.string(),
  nextStatus: z.string(),
  providerStatus: z.string().nullable(),
  reason: z.string(),
  subscriptionId: z.string().nullable(),
});
export type AdminBillingTransition = z.infer<typeof adminBillingTransitionSchema>;
export const adminBillingTransitionsPageSchema = adminPage(adminBillingTransitionSchema);

export const ADMIN_BILLING_ATTEMPT_KINDS = ["checkout", "plan_change"] as const;
export const adminBillingAttemptsQuery = adminListQuery({
  filters: { kind: adminMultiSelect(ADMIN_BILLING_ATTEMPT_KINDS) },
  sorts: ["createdAt"],
  defaultSort: "createdAt:desc",
});
export type AdminBillingAttemptsQuery = z.output<typeof adminBillingAttemptsQuery>;
export const adminBillingAttemptSchema = z.object({
  id: z.string(),
  kind: z.enum(ADMIN_BILLING_ATTEMPT_KINDS),
  tier: pricingTierSchema,
  interval: z.string(),
  status: z.string().nullable(),
  paymentStatus: z.string().nullable(),
  createdAt: z.string(),
});
export type AdminBillingAttempt = z.infer<typeof adminBillingAttemptSchema>;
export const adminBillingAttemptsPageSchema = adminPage(adminBillingAttemptSchema);

/** What an event of a billing account can be. An `unmapped` one has no account, so it is never listed here. */
export const ADMIN_WEBHOOK_STATUSES = ["accepted", "reconciled", "ignored"] as const;
export const adminBillingWebhooksQuery = adminListQuery({
  filters: { status: adminMultiSelect(ADMIN_WEBHOOK_STATUSES) },
  sorts: ["createdAt"],
  defaultSort: "createdAt:desc",
});
export type AdminBillingWebhooksQuery = z.output<typeof adminBillingWebhooksQuery>;
export const adminBillingWebhookSchema = z.object({
  eventId: z.string(),
  eventType: z.string(),
  status: z.string(),
  /** When it arrived. */
  createdAt: z.string(),
  /** When its status last changed. */
  processedAt: z.string(),
});
export type AdminBillingWebhook = z.infer<typeof adminBillingWebhookSchema>;
export const adminBillingWebhooksPageSchema = adminPage(adminBillingWebhookSchema);

/** The subscription as Stripe has it now. */
export const adminLiveSubscriptionSchema = z.object({
  subscription: z
    .object({
      id: z.string(),
      status: z.string(),
      cancelAt: timestamp,
      cancelAtPeriodEnd: z.boolean(),
      trialEndAt: timestamp,
      complimentary: z.boolean(),
      scheduledChange: z.boolean(),
      discounts: z.array(
        z.object({
          couponId: z.string(),
          name: z.string().nullable(),
          percentOff: z.number().nullable(),
          amountOffCents: z.number().int().nullable(),
          duration: z.string(),
          endsAt: timestamp,
        }),
      ),
    })
    .nullable(),
});
export type AdminLiveSubscription = z.infer<typeof adminLiveSubscriptionSchema>;

export const adminPaymentSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  amountCents: z.number().int(),
  currency: z.string(),
  refundedCents: z.number().int(),
  /** What can still be refunded. Zero for a failed, uncaptured or disputed payment. */
  refundableCents: z.number().int(),
  status: z.string(),
  disputed: z.boolean(),
  refunds: z.array(
    z.object({
      id: z.string(),
      amountCents: z.number().int(),
      status: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
});
export type AdminPayment = z.infer<typeof adminPaymentSchema>;
export const adminPaymentsSchema = adminPage(adminPaymentSchema);
export type AdminPayments = z.infer<typeof adminPaymentsSchema>;

const chargeId = z.string().regex(/^(ch|py)_[A-Za-z0-9_]{1,128}$/);

/** Stripe pages: the cursor is the last payment's ID, and it only goes older. */
export const adminPaymentsQuery = z.strictObject({
  cursor: chargeId.optional(),
  limit: z.coerce.number().int().min(1).max(ADMIN_LIST_MAX_LIMIT).default(ADMIN_LIST_DEFAULT_LIMIT),
});
export type AdminPaymentsQuery = z.output<typeof adminPaymentsQuery>;

const subscriptionId = z.string().regex(/^sub_[A-Za-z0-9_]{1,128}$/);
/** The chosen day, ending at 23:59:59 UTC. */
const endsOn = z.iso.date();

export const adminBillingReasonInput = z.strictObject({ reason: adminReasonSchema });
export const adminSubscriptionInput = z.strictObject({ subscriptionId, reason: adminReasonSchema });
export const adminApplyCouponInput = z.strictObject({
  subscriptionId,
  couponId: z.string().trim().min(1).max(100),
  reason: adminReasonSchema,
});
export const adminPlanQuoteInput = z.strictObject({ tier: paidPricingTierSchema, interval: billingIntervalSchema });
export const adminPlanConfirmInput = z.strictObject({ quoteId: z.uuid(), reason: adminReasonSchema });
export const adminStartFreePlanInput = z.strictObject({ tier: paidPricingTierSchema, endsOn, reason: adminReasonSchema });
export const adminFreePlanEndDateInput = z.strictObject({ subscriptionId, endsOn, reason: adminReasonSchema });
export const adminRefundInput = z.strictObject({
  chargeId,
  amountCents: z.number().int().positive().max(100_000_000),
  /** What had been refunded on the screen that asked, so a second refund is never made blind. */
  refundedCents: z.number().int().min(0).max(100_000_000),
  reason: adminReasonSchema,
});

/** `synced` is false when Stripe changed but Narriflow has not read it back yet. */
export const adminSubscriptionChangeSchema = z.object({
  subscriptionId: z.string(),
  synced: z.boolean(),
});
export type AdminSubscriptionChange = z.infer<typeof adminSubscriptionChangeSchema>;
export const adminReconcileResultSchema = z.object({
  synced: z.boolean(),
  reason: z.string().nullable(),
  plan: pricingTierSchema,
  health: z.string(),
});
export type AdminReconcileResult = z.infer<typeof adminReconcileResultSchema>;
export const adminPlanQuoteSchema = planChangeQuoteSchema;
export type AdminPlanQuote = z.infer<typeof adminPlanQuoteSchema>;
/** The payment link is the owner's, so it is never returned to staff. */
export const adminPlanChangeResultSchema = planChangeResultSchema.omit({ paymentUrl: true }).extend({ synced: z.boolean() });
export type AdminPlanChangeResult = z.infer<typeof adminPlanChangeResultSchema>;
export const adminRefundResultSchema = z.object({
  refundId: z.string(),
  amountCents: z.number().int(),
  currency: z.string(),
  status: z.string().nullable(),
});
export type AdminRefundResult = z.infer<typeof adminRefundResultSchema>;

/** What a caller sends, before trimming and defaults. */
export type AdminApplyCouponInput = z.input<typeof adminApplyCouponInput>;
export type AdminBillingReasonInput = z.input<typeof adminBillingReasonInput>;
export type AdminFreePlanEndDateInput = z.input<typeof adminFreePlanEndDateInput>;
export type AdminPlanConfirmInput = z.input<typeof adminPlanConfirmInput>;
export type AdminPlanQuoteInput = z.input<typeof adminPlanQuoteInput>;
export type AdminRefundInput = z.input<typeof adminRefundInput>;
export type AdminStartFreePlanInput = z.input<typeof adminStartFreePlanInput>;
export type AdminSubscriptionInput = z.input<typeof adminSubscriptionInput>;
