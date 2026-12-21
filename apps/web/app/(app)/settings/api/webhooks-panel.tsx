"use client";

import { useEffect, useMemo, useState } from "react";
import { IconButton, Table, Text } from "@chakra-ui/react";
import type { WorkspaceScope } from "@narriflow/api-client";
import { deleteWebhookMutation, enableWebhookMutation, testWebhookMutation, WEBHOOK_TEST_WAIT_MS, webhookTestObserved, webhookTestQuery } from "@narriflow/api-client/developer";
import { FOLLOW_UP_READS_MS } from "@narriflow/api-client/progress";
import { useMutation, useQuery } from "@tanstack/react-query";
import { MoreHorizontal, Play, RotateCcw, Trash2, Webhook } from "lucide-react";
import type { WebhookDisabledReason, WebhookView } from "@narriflow/validators";
import { useConfirm } from "@narriflow/ui/components/confirm-dialog";
import { EmptyState } from "@narriflow/ui/components/empty-state";
import { ActionMenu } from "@narriflow/ui/components/menu";
import { useApiRuntime } from "@/app/_components/api-provider";
import { EVENT_LABELS } from "./add-webhook-dialog";
import { developerFailureMessage } from "./failure-message";
import { formatUtcDateTime } from "@/lib/format";


const DISABLED_TEXT: Record<WebhookDisabledReason, string> = {
  consecutive_failures: "Paused after 20 failed deliveries",
  cursor_expired: "Paused: delivery fell more than 30 days behind",
  endpoint_gone: "Paused: the endpoint answered 410 Gone",
  delivery_attempts_exhausted: "Paused: the delivery attempt budget was used",
};

function Status({ webhook }: { webhook: WebhookView }) {
  const paused = webhook.status === "disabled";
  return (
    <Text
      as="span"
      display="inline-flex"
      alignItems="center"
      h="22px"
      px="2"
      borderRadius="6px"
      fontSize="12px"
      whiteSpace="nowrap"
      bg={paused ? "warning.subtle" : "bg.soft"}
      color={paused ? "warning.fg" : "fg.muted"}
    >
      {paused ? "Paused" : webhook.consecutiveFailures > 0 ? `Retrying (${webhook.consecutiveFailures})` : "Active"}
    </Text>
  );
}

function delivery(webhook: WebhookView) {
  if (webhook.status === "disabled" && webhook.disabledReason) return DISABLED_TEXT[webhook.disabledReason];
  if (webhook.consecutiveFailures > 0) {
    return webhook.lastResponseStatus ? `Last attempt answered ${webhook.lastResponseStatus}` : "Last attempt got no response";
  }
  return webhook.lastDeliveredAt ? `Delivered ${formatUtcDateTime(webhook.lastDeliveredAt)}` : "Nothing delivered yet";
}

export function WebhooksPanel({ scope, webhooks }: { scope: WorkspaceScope; webhooks: WebhookView[] }) {
  const runtime = useApiRuntime();
  const { confirm, dialog } = useConfirm();
  const scopeKey=`${scope.userId}:${scope.workspaceId}`;
  const [message, setMessage] = useState<{ text: string; tone: "info" | "error"; scopeKey: string } | null>(null);
  const [test,setTest]=useState<{deliveryId:string;webhookId:string;host:string;scopeKey:string;sentAt:number}|null>(null);
  const currentTest=test?.scopeKey===scopeKey?test:null;
  // No notice names a delivery: the creator's read follows up 2, 5, 10 and 20 s after the click, then the shared cadence.
  const [now,setNow]=useState(()=>Date.now());
  const [armedFor,setArmedFor]=useState<number|null>(null);
  const sentAt=currentTest?.sentAt??null;
  useEffect(()=>{
    if(sentAt===null)return;
    // The first read is armed by this timer, not by the clock; the second re-renders when the wait (about a minute) ends.
    const timers=[
      setTimeout(()=>setArmedFor(sentAt),Math.max(0,sentAt+FOLLOW_UP_READS_MS[0]-Date.now())),
      setTimeout(()=>setNow(Date.now()),Math.max(0,sentAt+WEBHOOK_TEST_WAIT_MS-Date.now())),
    ];
    return()=>{for(const timer of timers)clearTimeout(timer);};
  },[sentAt]);
  const testStatus=useQuery(webhookTestQuery(runtime.transport,scope,currentTest,{armed:sentAt!==null&&armedFor===sentAt}));
  const observingTest=sentAt!==null&&webhookTestObserved(testStatus.data,sentAt,Math.max(now,sentAt));
  const waitingForTest=Boolean(currentTest&&(!testStatus.data||testStatus.data.state==="pending")&&observingTest);
  const testText=currentTest?(testStatus.data?.status?`${currentTest.host} answered ${testStatus.data.status}.`:testStatus.data?.state==="unconfirmed"?"Delivery could not be confirmed.":!observingTest?"No delivery result yet. Send another test, or check the endpoint's logs.":testStatus.isError?"Delivery status is unavailable. Checking again.":"Test event queued. Waiting for delivery."):null;
  const visibleMessage=testText?{text:testText,tone:"info" as const}:message?.scopeKey===scopeKey?message:null;
  const deleteWebhook = useMutation(useMemo(() => deleteWebhookMutation(runtime, scope), [runtime, scope]));
  const enableWebhook = useMutation(useMemo(() => enableWebhookMutation(runtime, scope), [runtime, scope]));
  const testWebhook = useMutation(useMemo(() => testWebhookMutation(runtime, scope), [runtime, scope]));
  const pending = [deleteWebhook,enableWebhook,testWebhook].some(mutation=>mutation.isPending&&webhooks.some(webhook=>webhook.webhookId===mutation.variables)) || waitingForTest;

  const fail = (fallback: string) => (error: unknown) => {
    const text = developerFailureMessage(error, fallback);
    if (text) setMessage({ text, tone: "error",scopeKey });
  };

  async function remove(webhook: WebhookView) {
    const confirmed = await confirm({
      title: `Delete the webhook for ${webhook.urlHost}?`,
      description: "It stops receiving events right away.",
      confirmLabel: "Delete webhook",
      destructive: true,
    });
    if (!confirmed) return;
    setMessage(null);
    setTest(null);
    deleteWebhook.mutate(webhook.webhookId, { onError: fail("The webhook could not be deleted.") });
  }

  function enable(webhook: WebhookView) {
    setMessage(null);
    setTest(null);
    enableWebhook.mutate(webhook.webhookId, { onError: fail("The webhook could not be re-enabled.") });
  }

  function sendTest(webhook: WebhookView) {
    setMessage(null);
    setTest(null);
    testWebhook.mutate(webhook.webhookId, {
      onSuccess:result=>setTest({deliveryId:result.deliveryId,webhookId:webhook.webhookId,host:webhook.urlHost,scopeKey,sentAt:Date.now()}),
      onError: fail("The test event could not be sent."),
    });
  }

  if (!webhooks.length) {
    return (
      <EmptyState
        icon={<Webhook />}
        title="No webhooks yet"
        description="Webhooks push finished work to your tools as signed events, in order."
      />
    );
  }

  const cell = { border: "0", py: "3", px: "3", fontSize: "13px" } as const;
  const head = { border: "0", px: "3", pt: "0", pb: "1", fontSize: "12px", fontWeight: "400", color: "fg.subtle" } as const;

  return (
    <>
      <Table.Root size="sm" css={{ borderCollapse: "separate", borderSpacing: "0 4px", marginTop: "-4px" }}>
        <Table.Header>
          <Table.Row bg="transparent">
            <Table.ColumnHeader {...head}>Endpoint</Table.ColumnHeader>
            <Table.ColumnHeader {...head} display={{ base: "none", md: "table-cell" }}>
              Events
            </Table.ColumnHeader>
            <Table.ColumnHeader {...head}>Status</Table.ColumnHeader>
            <Table.ColumnHeader {...head} display={{ base: "none", sm: "table-cell" }}>
              Delivery
            </Table.ColumnHeader>
            <Table.ColumnHeader {...head} w="12">
              <Text srOnly>Actions</Text>
            </Table.ColumnHeader>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {webhooks.map((webhook) => (
            <Table.Row
              key={webhook.webhookId}
              bg="bg.subtle"
              css={{ "& > td:first-of-type": { borderStartRadius: "10px" }, "& > td:last-of-type": { borderEndRadius: "10px" } }}
            >
              <Table.Cell {...cell} fontWeight="500">
                {webhook.urlHost}
              </Table.Cell>
              <Table.Cell {...cell} display={{ base: "none", md: "table-cell" }} color="fg.muted">
                {webhook.types.map((type) => EVENT_LABELS[type].label).join(", ")}
              </Table.Cell>
              <Table.Cell {...cell}>
                <Status webhook={webhook} />
              </Table.Cell>
              <Table.Cell {...cell} display={{ base: "none", sm: "table-cell" }} color="fg.muted">
                {delivery(webhook)}
              </Table.Cell>
              <Table.Cell {...cell} py="1.5" textAlign="end">
                <ActionMenu
                  ariaLabel={`${webhook.urlHost} actions`}
                  trigger={
                    <IconButton size="sm" variant="ghost" color="fg.muted" aria-label={`${webhook.urlHost} actions`} disabled={pending}>
                      <MoreHorizontal size={16} />
                    </IconButton>
                  }
                  items={[
                    ...(webhook.status === "disabled"
                      ? [
                          {
                            value: "enable",
                            label: "Re-enable",
                            icon: <RotateCcw size={14} />,
                            onSelect: () => enable(webhook),
                          },
                        ]
                      : []),
                    {
                      value: "test",
                      label: "Send test event",
                      icon: <Play size={14} />,
                      onSelect: () => sendTest(webhook),
                    },
                    {
                      value: "delete",
                      label: "Delete webhook",
                      icon: <Trash2 size={14} />,
                      destructive: true,
                      onSelect: () => void remove(webhook),
                    },
                  ]}
                />
              </Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
      {visibleMessage ? (
        <Text fontSize="13px" color={visibleMessage.tone === "error" ? "danger.fg" : "fg.muted"}>
          {visibleMessage.text}
        </Text>
      ) : null}
      {dialog}
    </>
  );
}
