import { expect, test } from "bun:test";
import type { Prisma } from "@prisma/client";
import { recoverDubbingWakesPage } from "./dubbing-recovery";
import type { MaintenancePage, MaintenancePhaseHandler } from "./execution-maintenance";
import { recoverExportBundleWakesPage } from "./export-bundle-recovery";

const CUTOFF = new Date("2026-12-23T10:00:00.000Z"), DEADLINE = new Date("2026-12-23T10:30:00.000Z"), HOUR = 3_600_000;
const id = (digit: string) => `${digit.repeat(8)}-0000-4000-8000-000000000001`;
const [ROW, RUN, PROJECT, WORKSPACE, DRIVER] = ["1", "2", "3", "4", "5"].map(id) as [string, string, string, string, string];
type Row = Record<string, unknown>;

/** One live row of a family, its queued run and the ledger behind the page's exact statements. */
function store(stage: "export_bundle" | "dubbing", driver: Row) {
	const ledger: Row[] = [{ id: DRIVER, kind: "operation_driver", subjectKind: "workflow_run", subjectId: RUN, generation: 1, deploymentEpoch: 1, inputHash: "a".repeat(64), deliveryKey: "driver",
		dueAt: CUTOFF, nextDeliveryAt: CUTOFF, wakeKind: null, deadlineKind: null, observedDeadlineAt: null, acknowledgedAt: null, destinationId: null, deadLetteredAt: null, ...driver }];
	const accepted = { id: ROW, deploymentEpoch: 1, status: "queued", operationDeadlineAt: DEADLINE, frozenRequest: {}, requestHash: "b".repeat(64) };
	const tx = {
		$queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
			const sql = strings.join("?");
			if (sql.includes('"ExecutionEpoch"')) return [{ epoch: 1, admissionOpen: true }];
			if (sql.includes("LIMIT")) return [{ id: ROW, at: CUTOFF, workspaceId: WORKSPACE, projectId: PROJECT, workflowRunId: RUN }];
			if (sql.includes('INSERT INTO "ExecutionDispatch"')) {
				const [rowId, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt] = values;
				if (ledger.some(row => row.deliveryKey === deliveryKey)) return [];
				const row = { id: rowId, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt, acknowledgedAt: null, deadLetteredAt: null };
				ledger.push(row);
				return [row];
			}
			return sql.includes('SELECT * FROM "ExecutionDispatch"') ? ledger.filter(row => row.id === values[0] || row.deliveryKey === values[0]) : [];
		},
		executionDispatch: { findFirst: async () => ({ id: DRIVER }) },
		exportBundle: { findUniqueOrThrow: async () => accepted },
		clipDub: { findUniqueOrThrow: async () => accepted },
		workflowRun: { findUniqueOrThrow: async () => ({ id: RUN, stage, generation: 1, deploymentEpoch: 1, operationDeadlineAt: DEADLINE }) },
	};
	return { ledger, tx: tx as unknown as Prisma.TransactionClient };
}
const page = (cutoff = CUTOFF): MaintenancePage => ({ deploymentEpoch: 1, cutoff, after: null, limit: 32 });

const families: Array<["export_bundle" | "dubbing", string, MaintenancePhaseHandler]> = [
	["export_bundle", "bundle_safety_", recoverExportBundleWakesPage],
	["dubbing", "dubbing_safety_", recoverDubbingWakesPage],
];
for (const [stage, prefix, recover] of families) {
	for (const lost of ["acknowledgedAt", "deadLetteredAt"] as const) test(`${stage}: a driver that will never be delivered again (${lost}) gets a new row for each cutoff`, async () => {
		const { ledger, tx } = store(stage, { [lost]: CUTOFF });
		const first = await recover(tx, page());
		const wake = ledger.find(row => row.wakeKind === `${prefix}${CUTOFF.getTime()}`)!;
		expect(wake).toMatchObject({ kind: "operation_driver", subjectId: RUN, generation: 1, inputHash: "a".repeat(64), dueAt: CUTOFF, deadlineKind: null });
		expect(first.dispatchIds).toContain(String(wake.id));
		expect((await recover(tx, page())).dispatchIds).toEqual(first.dispatchIds!);
		await recover(tx, page(new Date(CUTOFF.getTime() + HOUR)));
		expect(ledger.filter(row => String(row.wakeKind).startsWith(prefix))).toHaveLength(2);
	});
	test(`${stage}: a driver still owed its first delivery is only delivered`, async () => {
		const { ledger, tx } = store(stage, {});
		expect((await recover(tx, page())).dispatchIds).toEqual([DRIVER, String(ledger[1]!.id)]);
		expect(ledger.map(row => row.wakeKind)).toEqual([null, null]);
	});
}
