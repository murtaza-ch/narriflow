import { Flex, IconButton, Text } from "@chakra-ui/react";
import { adminCouponListOptions, adminPromotionCodeListOptions } from "@narriflow/api-client/admin/coupons";
import { Button } from "@narriflow/ui/components/button";
import { ActionMenu, type ActionMenuItem } from "@narriflow/ui/components/menu";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { toaster } from "@narriflow/ui/components/toaster";
import {
  type AdminCoupon,
  type AdminPromotionCode,
  adminCouponsListQuery,
  adminPromotionCodesListQuery,
} from "@narriflow/validators/admin/coupons";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { Ellipsis } from "lucide-react";
import { useMemo } from "react";
import { discountAmount, discountDuration } from "../../components/billing/discount";
import { FilterBar } from "../../components/filters/filter-bar";
import type { FilterDefinition } from "../../components/filters/types";
import { Page } from "../../components/page";
import { useMenuDialogs } from "../../components/menu-dialogs";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceTable } from "../../components/table/resource-table";
import { useOpenRecord } from "../../lib/open-record";
import { useCan } from "../../lib/staff";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { DeactivateCode, DeleteCoupon, NewCoupon, NewPromotionCode } from "./actions";
import { CodeDrawer, CouponDrawer } from "./drawers";
import { CodeStatusBadge, CouponStatusBadge, dateText, redemptions, restrictions } from "./labels";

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

function RowMenu({ label, items }: { label: string; items: ActionMenuItem[] }) {
  return (
    <ActionMenu
      ariaLabel={label}
      items={items}
      trigger={
        <IconButton size="xs" variant="ghost" aria-label={label}>
          <Ellipsis size={14} />
        </IconButton>
      }
    />
  );
}

export function Coupons() {
  const tab = useLocation({ select: (location) => (location.search as { tab?: string }).tab });
  const navigate = useNavigate();
  const coupons = tab === "coupons";

  return (
    <Page
      title="Coupons"
      description="Coupons and promotion codes, read live from Stripe."
      actions={
        <>
          <NewPromotionCode
            trigger={
              <Button size="sm" variant="outline">
                New promotion code
              </Button>
            }
          />
          <NewCoupon trigger={<Button size="sm">New coupon</Button>} />
        </>
      }
    >
      <SegmentedControl
        aria-label="Codes or coupons"
        alignSelf="flex-start"
        value={coupons ? "coupons" : "codes"}
        items={[
          { value: "codes", label: "Promotion codes" },
          { value: "coupons", label: "Coupons" },
        ]}
        // The two lists share no filters, so the other one starts clean.
        onValueChange={(value) => void navigate({ to: "/coupons", search: value === "coupons" ? { tab: "coupons" } : {} })}
      />
      {coupons ? <CouponTable /> : <CodeTable />}
    </Page>
  );
}

const codeColumn = createResourceColumns<AdminPromotionCode>();

function buildCodeColumns(canManage: boolean, deactivate: (code: AdminPromotionCode) => void) {
  return codeColumn.columns([
    codeColumn.accessor("code", {
      header: "Code",
      cell: (cell) => <Text fontFamily="mono">{cell.getValue()}</Text>,
    }),
    codeColumn.accessor("percentOff", { header: "Discount", cell: (cell) => discountAmount(cell.row.original) }),
    codeColumn.accessor("duration", { header: "Lasts", cell: (cell) => discountDuration(cell.row.original) }),
    codeColumn.accessor("status", { header: "Status", cell: (cell) => <CodeStatusBadge status={cell.getValue()} /> }),
    codeColumn.accessor("timesRedeemed", {
      header: "Redemptions",
      meta: { align: "end" },
      cell: (cell) => redemptions(cell.row.original),
    }),
    codeColumn.accessor("firstTimeOnly", { header: "Restrictions", cell: (cell) => restrictions(cell.row.original) }),
    codeColumn.accessor("expiresAt", { header: "Expires", cell: (cell) => dateText(cell.getValue()) }),
    codeColumn.accessor("createdAt", { header: "Created", cell: (cell) => <RelativeTime value={cell.getValue()} /> }),
    codeColumn.display({
      id: "actions",
      header: "Actions",
      meta: { align: "end" },
      cell: (cell) => {
        const code = cell.row.original;
        return (
          <RowMenu
            label={`Actions for ${code.code}`}
            items={[
              { value: "copy", label: "Copy code", onSelect: () => void copyText(code.code) },
              ...(code.status === "active"
                ? [
                    {
                      value: "deactivate",
                      label: "Deactivate",
                      destructive: true,
                      disabled: !canManage,
                      onSelect: afterMenu(() => deactivate(code)),
                    },
                  ]
                : []),
            ]}
          />
        );
      },
    }),
  ]);
}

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
  const canManage = useCan("coupons.manage");
  const deactivate = useMenuDialogs<AdminPromotionCode>((code) => code.id);
  const columns = useMemo(() => buildCodeColumns(canManage, deactivate.choose), [canManage, deactivate.choose]);

  return (
    <>
      <FilterBar
        id="promotion-codes"
        list={list}
        searchPlaceholder="Search by exact code"
        filters={CODE_FILTERS}
        views={CODE_VIEWS}
      />
      {list.query.coupon ? (
        <Flex align="center" gap="2" fontSize="13px" color="fg.muted">
          Codes of coupon <Text as="code" fontFamily="mono">{list.query.coupon}</Text>
          <Button size="xs" variant="ghost" onClick={() => list.update({ coupon: undefined })}>
            Show all codes
          </Button>
        </Flex>
      ) : null}
      <ResourceTable
        id="promotion-codes"
        label="Promotion codes"
        columns={columns}
        list={list}
        result={result}
        getRowId={(code) => code.id}
        rowLink={(code) => record.link(code.id)}
        empty={{ title: "No promotion codes yet", description: "Make one for a coupon to share it with customers." }}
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

function buildCouponColumns(canManage: boolean, choose: (coupon: AdminCoupon, action: CouponAction) => void) {
  return couponColumn.columns([
    couponColumn.accessor("name", {
      header: "Coupon",
      cell: (cell) => cell.getValue() ?? cell.row.original.id,
    }),
    couponColumn.accessor("percentOff", { header: "Discount", cell: (cell) => discountAmount(cell.row.original) }),
    couponColumn.accessor("duration", { header: "Lasts", cell: (cell) => discountDuration(cell.row.original) }),
    couponColumn.accessor("valid", { header: "Status", cell: (cell) => <CouponStatusBadge coupon={cell.row.original} /> }),
    couponColumn.accessor("timesRedeemed", {
      header: "Redemptions",
      meta: { align: "end" },
      cell: (cell) => redemptions(cell.row.original),
    }),
    couponColumn.accessor("redeemBy", { header: "Redeem by", cell: (cell) => dateText(cell.getValue()) }),
    couponColumn.accessor("createdAt", { header: "Created", cell: (cell) => <RelativeTime value={cell.getValue()} /> }),
    couponColumn.display({
      id: "actions",
      header: "Actions",
      meta: { align: "end" },
      cell: (cell) => {
        const coupon = cell.row.original;
        return (
          <RowMenu
            label={`Actions for ${coupon.name ?? coupon.id}`}
            items={[
              { value: "copy", label: "Copy coupon ID", onSelect: () => void copyText(coupon.id) },
              {
                value: "code",
                label: "Create promotion code",
                disabled: !canManage || !coupon.valid,
                onSelect: afterMenu(() => choose(coupon, "code")),
              },
              {
                value: "delete",
                label: "Delete",
                destructive: true,
                disabled: !canManage,
                onSelect: afterMenu(() => choose(coupon, "delete")),
              },
            ]}
          />
        );
      },
    }),
  ]);
}

const NO_FILTERS: FilterDefinition[] = [];

function CouponTable() {
  const list = useListQuery(adminCouponsListQuery);
  const record = useOpenRecord("/coupons");
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminCouponListOptions(transport, scope, list.query));
  const canManage = useCan("coupons.manage");
  const menu = useMenuDialogs<{ coupon: AdminCoupon; action: CouponAction }>(
    ({ coupon, action }) => `${action}:${coupon.id}`,
  );
  const columns = useMemo(
    () => buildCouponColumns(canManage, (coupon, action) => menu.choose({ coupon, action })),
    [canManage, menu.choose],
  );

  return (
    <>
      <FilterBar id="coupons" list={list} searchPlaceholder="Search by exact coupon ID" filters={NO_FILTERS} />
      <ResourceTable
        id="coupons"
        label="Coupons"
        columns={columns}
        list={list}
        result={result}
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
