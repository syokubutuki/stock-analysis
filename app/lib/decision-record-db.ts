import { sql } from "@vercel/postgres";
import { canonicalDecisionJson, decisionReceipt, type DecisionAmendment, type DecisionAmendmentInput, type DecisionRecord, type DecisionRecordInput, type DecisionReceipt } from "./decision-records";
export interface DecisionSql { query<T>(text: string, values?: unknown[]): Promise<{ rows: T[] }> }
export class DecisionConflictError extends Error {}
export class DecisionNotFoundError extends Error {}
type Row = { payload: DecisionRecordInput; receipt: DecisionReceipt; payload_text: string };
type AmendmentRow = { payload: DecisionAmendmentInput; payload_text: string; server_appended_at: string };
export function createDecisionRecordRepository(adapter: DecisionSql, now = () => new Date()) {
  let ready: Promise<void> | null = null;
  function ensure() {
    if (!ready) ready = (async () => {
      await adapter.query(`CREATE TABLE IF NOT EXISTS decision_records_v1 (
        owner_id UUID NOT NULL, id UUID NOT NULL, payload JSONB NOT NULL, payload_text TEXT NOT NULL,
        receipt JSONB NOT NULL, server_frozen_at TIMESTAMPTZ NOT NULL, PRIMARY KEY (owner_id,id)
      )`);
      await adapter.query(`CREATE TABLE IF NOT EXISTS decision_record_amendments_v1 (
        owner_id UUID NOT NULL, record_id UUID NOT NULL, id UUID NOT NULL,
        payload JSONB NOT NULL, payload_text TEXT NOT NULL, server_appended_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (owner_id,record_id,id),
        FOREIGN KEY (owner_id,record_id) REFERENCES decision_records_v1(owner_id,id)
      )`);
    })().catch((error) => { ready = null; throw error; });
    return ready;
  }
  async function amendments(owner: string, id: string): Promise<DecisionAmendment[]> {
    const { rows } = await adapter.query<AmendmentRow>("SELECT payload,payload_text,server_appended_at::text FROM decision_record_amendments_v1 WHERE owner_id=$1::uuid AND record_id=$2::uuid ORDER BY server_appended_at,id", [owner, id]);
    return rows.map((r) => ({ ...r.payload, serverAppendedAt: new Date(r.server_appended_at).toISOString() }));
  }
  async function get(owner: string, id: string): Promise<DecisionRecord> {
    await ensure();
    const { rows } = await adapter.query<Row>("SELECT payload,payload_text,receipt FROM decision_records_v1 WHERE owner_id=$1::uuid AND id=$2::uuid", [owner, id]);
    if (!rows[0]) throw new DecisionNotFoundError("記録がありません。");
    return { input: rows[0].payload, receipt: rows[0].receipt, amendments: await amendments(owner, id) };
  }
  return {
    get,
    async list(owner: string): Promise<DecisionRecord[]> {
      await ensure();
      const { rows } = await adapter.query<Row>("SELECT payload,payload_text,receipt FROM decision_records_v1 WHERE owner_id=$1::uuid ORDER BY server_frozen_at,id", [owner]);
      return Promise.all(rows.map(async (r) => ({ input: r.payload, receipt: r.receipt, amendments: await amendments(owner, r.payload.id) })));
    },
    async create(owner: string, input: DecisionRecordInput, submission: "direct" | "recovery"): Promise<DecisionRecord> {
      await ensure();
      const payload = canonicalDecisionJson(input), receipt = decisionReceipt(input, submission, now());
      await adapter.query("INSERT INTO decision_records_v1(owner_id,id,payload,payload_text,receipt,server_frozen_at) VALUES($1::uuid,$2::uuid,$3::jsonb,$4,$5::jsonb,$6::timestamptz) ON CONFLICT(owner_id,id) DO NOTHING", [owner, input.id, JSON.stringify(input), payload, JSON.stringify(receipt), receipt.serverFrozenAt]);
      const { rows } = await adapter.query<Row>("SELECT payload,payload_text,receipt FROM decision_records_v1 WHERE owner_id=$1::uuid AND id=$2::uuid", [owner, input.id]);
      if (!rows[0] || rows[0].payload_text !== payload) throw new DecisionConflictError("同じIDで異なる凍結内容は保存できません。");
      // A recovery after a lost response returns the original receipt, never a new origin/time.
      return { input: rows[0].payload, receipt: rows[0].receipt, amendments: await amendments(owner, input.id) };
    },
    async append(owner: string, input: DecisionAmendmentInput): Promise<DecisionRecord> {
      await get(owner, input.recordId);
      const payload = canonicalDecisionJson(input), timestamp = now().toISOString();
      await adapter.query("INSERT INTO decision_record_amendments_v1(owner_id,record_id,id,payload,payload_text,server_appended_at) VALUES($1::uuid,$2::uuid,$3::uuid,$4::jsonb,$5,$6::timestamptz) ON CONFLICT(owner_id,record_id,id) DO NOTHING", [owner, input.recordId, input.id, JSON.stringify(input), payload, timestamp]);
      const { rows } = await adapter.query<AmendmentRow>("SELECT payload,payload_text,server_appended_at::text FROM decision_record_amendments_v1 WHERE owner_id=$1::uuid AND record_id=$2::uuid AND id=$3::uuid", [owner, input.recordId, input.id]);
      if (!rows[0] || rows[0].payload_text !== payload) throw new DecisionConflictError("同じ追記IDで異なる内容は保存できません。");
      return get(owner, input.recordId);
    },
  };
}
export type DecisionRecordRepository = ReturnType<typeof createDecisionRecordRepository>;
export const decisionRecordRepository = createDecisionRecordRepository({ query: async <T>(text: string, values: unknown[] = []) => {
  const result = await sql.query(text, values);
  return { rows: result.rows as T[] };
} });
