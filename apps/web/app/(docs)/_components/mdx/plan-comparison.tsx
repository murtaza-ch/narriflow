import { planTable } from "@/lib/docs/plan-table";
import { Table } from "./table";

/** `<PlanComparison group="Brand" />`: one group of the plan catalog's comparison, as a docs table. */
export function PlanComparison({ group }: { group: string }) {
  const { headers, rows } = planTable(group);
  return (
    <Table>
      <thead>
        <tr>
          {headers.map((header, index) => (
            <th key={header || index}>{header}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, ...values]) => (
          <tr key={label}>
            <td>{label}</td>
            {values.map((value, index) => (
              <td key={headers[index + 1]}>{value}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
