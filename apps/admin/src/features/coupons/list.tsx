import { Box, chakra, Flex, Text } from "@chakra-ui/react";
import { adminCouponListOptions, adminPromotionCodeListOptions } from "@narriflow/api-client/admin/coupons";
import { Button } from "@narriflow/ui/components/button";
import { toaster } from "@narriflow/ui/components/toaster";
import {
  type AdminCoupon,
  type AdminPromotionCode,
  adminCouponsListQuery,
  adminPromotionCodesListQuery,
} from "@narriflow/validators/admin/coupons";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { Ban, Copy, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { ActionsMenu } from "../../components/actions-menu";
import { discountAmount, discountDuration } from "../../components/billing/discount";
import type { FilterDefinition } from "../../components/filters/types";
import { useMenuDialogs } from "../../components/menu-dialogs";
import { Page } from "../../components/page";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { ResourceList } from "../../components/table/resource-list";
import { useOpenRecord } from "../../lib/open-record";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { DeactivateCode, DeleteCoupon, NewCoupon, NewPromotionCode } from "./actions";
import { CodeDrawer, CouponDrawer } from "./drawers";
import { CodeStatusBadge, CouponStatusBadge, Redeemed, restrictions } from "./labels";

async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    toaster.create({ type: "success", title: "Copied" });
  } catch {
    toaster.create({ type: "error", title: "The browser did not allow copying" });
  }
}

/** Opened after the menu has given focus back, or the dialog closes at once. */
const afterMenu = (run: () => void) => () => setTimeout(run, 0);

/** True once Stripe has answered that there is neither a coupon nor a code. */
function useNothingYet(): boolean {
  const { transport, scope } = useAdminApi();
  // The same keys as the two unfiltered lists, so only the hidden one costs a read.
  const coupons = useQuery(adminCouponListOptions(transport, scope, adminCouponsListQuery.parse({})));
  const codes = useQuery(adminPromotionCodeListOptions(transport, scope, adminPromotionCodesListQuery.parse({})));
  return coupons.data?.items.length === 0 && codes.data?.items.length === 0;
}

export function Coupons() {
  const search = useLocation({ select: (location) => location.search as Record<string, unknown> });
  const coupons = search.tab === "coupons";
  const narrowed = ["q", "active", "coupon", "cursor"].some((key) => search[key] !== undefined);
  // A search or filter keeps the list, whose own empty state offers to clear it.
  const nothing = useNothingYet() && !narrowed;

  return (
    <Page
      title="Coupons"
      note="Read live from Stripe."
      actions={
        nothing ? null : coupons ? (
          <NewCoupon
            trigger={
              <Button size="sm">
                <Plus size={14} aria-hidden />
                New coupon
              </Button>
            }
          />
        ) : (
          <NewPromotionCode
            trigger={
              <Button size="sm">
                <Plus size={14} aria-hidden />
                New code
              </Button>
            }
          />
        )
      }
    >
      {nothing ? <NothingYet /> : (
        <>
          <Tabs />
          {coupons ? <CouponTable /> : <CodeTable />}
        </>
      )}
    </Page>
  );
}

/** Both lists live on one address, told apart by `?tab`, so each starts with no filters. */
function Tabs() {
  const tabs = [
    { label: "Promotion codes", tab: undefined },
    { label: "Coupons", tab: "coupons" as const },
  ];
  return (
    <Flex as="nav" aria-label="Sections" gap="4" borderBottomWidth="1px" borderColor="border.subtle">
      {tabs.map(({ label, tab }) => (
        <chakra.span
          key={label}
          css={{
            "& a": {
              display: "block",
              paddingBlock: "10px",
              paddingInline: "4px",
              fontSize: "13px",
              lineHeight: "20px",
              fontWeight: "500",
              color: "var(--chakra-colors-fg-muted)",
              borderBottomWidth: "2px",
              borderColor: "transparent",
            },
            "& a:hover": { color: "var(--chakra-colors-fg)" },
            "& a[aria-current=page]": {
              color: "var(--chakra-colors-fg)",
              borderColor: "var(--chakra-colors-accent-solid)",
            },
          }}
        >
          <Link
            to="/coupons"
            search={{ tab }}
            // `tab: undefined` must not match the coupons address.
            activeOptions={{ includeSearch: true, explicitUndefined: true }}
            replace
            resetScroll={false}
          >
            {label}
          </Link>
        </chakra.span>
      ))}
    </Flex>
  );
}

function NothingYet() {
  return (
    <Panel label="Coupons">
      <Flex direction="column" align="center" textAlign="center" gap="3" py="10">
        <Box maxW="44ch">
          <Text fontSize="14px" lineHeight="20px" fontWeight="600">
            No coupons yet
          </Text>
          <Text fontSize="13px" lineHeight="20px" color="fg.muted" mt="1">
            Create a coupon, then add a code customers enter at checkout.
          </Text>
        </Box>
        <NewCoupon trigger={<Button size="sm">New coupon</Button>} />
      </Flex>
    </Panel>
  );
}

const codeColumn = createResourceColumns<AdminPromotionCode>();

function buildCodeColumns(deactivate: (code: AdminPromotionCode) => void) {
  return codeColumn.columns([
    codeColumn.accessor("code", {
      header: "Code",
      meta: { lines: 2 },
      cell: (cell) => {
        const code = cell.row.original;
        return (
          <Identity
            title={
              <Text as="span" fontFamily="mono">
                {cell.getValue()}
              </Text>
            }
            detail={[code.couponName, restrictions(code)].filter(Boolean).join(" · ")}
          />
        );
      },
    }),
    // The words, not `percentOff`: an amount discount has none, and a phone drops empty values.
    codeColumn.accessor((code) => discountAmount(code), {
      id: "discount",
      header: "Discount",
      meta: { width: "104px", mobile: "detail" },
      cell: (cell) => cell.getValue(),
    }),
    codeColumn.accessor("duration", {
      header: "Duration",
      meta: { width: "112px" },
      cell: (cell) => discountDuration(cell.row.original),
    }),
    codeColumn.accessor("timesRedeemed", {
      header: "Redeemed",
      meta: { align: "end", width: "104px", mobile: "detail", mobileLabel: "Redeemed" },
      cell: (cell) => <Redeemed record={cell.row.original} />,
    }),
    codeColumn.accessor("expiresAt", {
      header: "Expires",
      meta: { width: "120px" },
      cell: (cell) => (cell.getValue() ? <RelativeTime value={cell.getValue()} absolute /> : "Never"),
    }),
    codeColumn.accessor("status", {
      header: "Status",
      meta: { width: "104px", mobile: "status" },
      cell: (cell) => <CodeStatusBadge status={cell.getValue()} />,
    }),
    codeColumn.accessor("createdAt", {
      header: "Created",
      meta: { width: "128px", hidden: true },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    codeColumn.accessor("id", {
      header: "Code ID",
      meta: { width: "240px", hidden: true },
      cell: (cell) => <StripeIdCell value={cell.getValue()} />,
    }),
    codeColumn.display({
      id: "actions",
      header: "Actions",
      meta: { align: "end" },
      cell: (cell) => {
        const code = cell.row.original;
        return (
          <ActionsMenu
            iconOnly
            label={`Actions for ${code.code}`}
            groups={[
              { actions: [{ key: "copy", label: "Copy code", icon: Copy, onSelect: () => void copyText(code.code) }] },
              {
                danger: true,
                actions:
                  code.status === "active"
                    ? [{ key: "deactivate", label: "Deactivate", icon: Ban, permission: "coupons.manage", onSelect: afterMenu(() => deactivate(code)) }]
                    : [],
              },
            ]}
          />
        );
      },
    }),
  ]);
}

const StripeIdCell = ({ value }: { value: string }) => (
  <Text as="span" fontFamily="mono" fontSize="12px" color="fg.muted" title={value}>
    {value}
  </Text>
);

const CODE_FILTERS: FilterDefinition[] = [{ key: "active", label: "Active", type: "boolean" }];
const CODE_VIEWS = [
  { name: "All", search: {} },
  { name: "Active", search: { active: true } },
  { name: "Inactive", search: { active: false } },
];

function CodeTable() {
  const list = useListQuery(adminPromotionCodesListQuery);
  const record = useOpenRecord("/coupons");
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminPromotionCodeListOptions(transport, scope, list.query));
  const deactivate = useMenuDialogs<AdminPromotionCode>((code) => code.id);
  const [columns] = useState(() => buildCodeColumns(deactivate.choose));

  return (
    <>
      <ResourceList
        id="promotion-codes"
        label="Promotion codes"
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="Exact code"
        chips={
          list.query.coupon ? (
            <Flex align="center" gap="2" fontSize="12px" color="fg.muted" wrap="wrap">
              Codes of coupon <Text as="code" fontFamily="mono">{list.query.coupon}</Text>
              <Button size="xs" variant="ghost" onClick={() => list.update({ coupon: undefined })}>
                Show all codes
              </Button>
            </Flex>
          ) : null
        }
        filters={CODE_FILTERS}
        views={CODE_VIEWS}
        getRowId={(code) => code.id}
        rowLink={(code) => record.link(code.id)}
        empty={{ title: "No promotion codes yet", description: "Make a code for a coupon to share it with customers." }}
      />
      <CodeDrawer
        open={record.openId !== undefined && result.data !== undefined}
        code={result.data?.items.find((code) => code.id === record.openId)}
        onClose={record.close}
      />
      {deactivate.dialogs.map(({ key, choice, opening }) => (
        <DeactivateCode key={key} code={choice} {...opening} />
      ))}
    </>
  );
}

const couponColumn = createResourceColumns<AdminCoupon>();

type CouponAction = "code" | "delete";

function buildCouponColumns(choose: (coupon: AdminCoupon, action: CouponAction) => void) {
  return couponColumn.columns([
    couponColumn.accessor("name", {
      header: "Coupon",
      cell: (cell) => <Identity title={cell.getValue() ?? cell.row.original.id} />,
    }),
    couponColumn.accessor((coupon) => discountAmount(coupon), {
      id: "discount",
      header: "Discount",
      meta: { width: "104px", mobile: "detail" },
      cell: (cell) => cell.getValue(),
    }),
    couponColumn.accessor("duration", {
      header: "Duration",
      meta: { width: "112px", mobile: "detail" },
      cell: (cell) => discountDuration(cell.row.original),
    }),
    couponColumn.accessor("timesRedeemed", {
      header: "Redeemed",
      meta: { align: "end", width: "104px" },
      cell: (cell) => <Redeemed record={cell.row.original} />,
    }),
    couponColumn.accessor("redeemBy", {
      header: "Expires",
      meta: { width: "120px" },
      cell: (cell) => (cell.getValue() ? <RelativeTime value={cell.getValue()} absolute /> : "Never"),
    }),
    couponColumn.accessor("valid", {
      header: "Status",
      meta: { width: "168px", mobile: "status" },
      cell: (cell) => <CouponStatusBadge coupon={cell.row.original} />,
    }),
    couponColumn.accessor("createdAt", {
      header: "Created",
      meta: { width: "128px", hidden: true },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    couponColumn.accessor("id", {
      header: "Coupon ID",
      meta: { width: "200px", hidden: true },
      cell: (cell) => <StripeIdCell value={cell.getValue()} />,
    }),
    couponColumn.display({
      id: "actions",
      header: "Actions",
      meta: { align: "end" },
      cell: (cell) => {
        const coupon = cell.row.original;
        return (
          <ActionsMenu
            iconOnly
            label={`Actions for ${coupon.name ?? coupon.id}`}
            groups={[
              {
                actions: [
                  { key: "copy", label: "Copy coupon ID", icon: Copy, onSelect: () => void copyText(coupon.id) },
                  {
                    key: "code",
                    label: "Create promotion code",
                    icon: Plus,
                    permission: "coupons.manage",
                    blocked: coupon.valid ? undefined : "Expired or used up",
                    onSelect: afterMenu(() => choose(coupon, "code")),
                  },
                ],
              },
              {
                danger: true,
                actions: [
                  { key: "delete", label: "Delete coupon", icon: Trash2, permission: "coupons.manage", onSelect: afterMenu(() => choose(coupon, "delete")) },
                ],
              },
            ]}
          />
        );
      },
    }),
  ]);
}

function CouponTable() {
  const list = useListQuery(adminCouponsListQuery);
  const record = useOpenRecord("/coupons");
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminCouponListOptions(transport, scope, list.query));
  const menu = useMenuDialogs<{ coupon: AdminCoupon; action: CouponAction }>(
    ({ coupon, action }) => `${action}:${coupon.id}`,
  );
  const [columns] = useState(() => buildCouponColumns((coupon, action) => menu.choose({ coupon, action })));

  return (
    <>
      <ResourceList
        id="coupons"
        label="Coupons"
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="Exact coupon ID"
        getRowId={(coupon) => coupon.id}
        rowLink={(coupon) => record.link(coupon.id)}
        empty={{ title: "No coupons yet", description: "A coupon takes money off a subscription." }}
      />
      <CouponDrawer
        open={record.openId !== undefined && result.data !== undefined}
        coupon={result.data?.items.find((coupon) => coupon.id === record.openId)}
        onClose={record.close}
      />
      {menu.dialogs.map(({ key, choice, opening }) =>
        choice.action === "code" ? (
          <NewPromotionCode key={key} couponId={choice.coupon.id} {...opening} />
        ) : (
          <DeleteCoupon key={key} coupon={choice.coupon} {...opening} />
        ),
      )}
    </>
  );
}
