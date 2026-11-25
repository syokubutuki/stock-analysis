// /today 確認の履歴のサーバー保存（設計書 §12 T4）。1回の「確認した」＝1行、追記のみ。
// UPDATE / DELETE の経路は作らない。同じ id の再送は、内容が同じなら最初の受付を返し、違えば Conflict。
// 手本: decision-record-db.ts（DecisionRecord には載せず、別テーブルにする）。

import { sql } from "@vercel/postgres";
import { canonicalTodayAckJson, todayAckReceipt, TODAY_ACK_LIST_LIMIT } from "./today-ack";
import type { TodayAckInput, TodayAckReceipt, TodayAckRecord } from "./today-types";

export interface TodayLogSql { query<T>(text: string, values?: unknown[]): Promise<{ rows: T[] }> }
export class TodayLogConflictError extends Error {}
type Row = { payload: TodayAckInput; receipt: TodayAckReceipt; payload_text: string };

export function createTodayLogRepository(adapter: TodayLogSql, now = () => new Date()) {
  let ready: Promise<void> | null = null;
  function ensure() {
    if (!ready) ready = (async () => {
      await adapter.query(`CREATE TABLE IF NOT EXISTS today_ack_log_v1 (
        owner_id UUID NOT NULL, id UUID NOT NULL, payload JSONB NOT NULL, payload_text TEXT NOT NULL,
        receipt JSONB NOT NULL, server_acked_at TIMESTAMPTZ NOT NULL, PRIMARY KEY (owner_id,id)
      )`);
    })().catch((error) => { ready = null; throw error; });
    return ready;
  }
  return {
    /** 直近 TODAY_ACK_LIST_LIMIT 件を、受付時刻の古い順で返す。 */
    async list(owner: string): Promise<TodayAckRecord[]> {
      await ensure();
      const { rows } = await adapter.query<Row>(
        "SELECT payload,payload_text,receipt FROM (SELECT payload,payload_text,receipt,server_acked_at,id FROM today_ack_log_v1 WHERE owner_id=$1::uuid ORDER BY server_acked_at DESC,id DESC LIMIT $2) AS recent ORDER BY server_acked_at,id",
        [owner, TODAY_ACK_LIST_LIMIT],
      );
      return rows.map((r) => ({ input: r.payload, receipt: r.receipt }));
    },
    async create(owner: string, input: TodayAckInput, submission: "direct" | "recovery"): Promise<TodayAckRecord> {
      await ensure();
      const payload = canonicalTodayAckJson(input), receipt = todayAckReceipt(input, submission, now());
      await adapter.query(
        "INSERT INTO today_ack_log_v1(owner_id,id,payload,payload_text,receipt,server_acked_at) VALUES($1::uuid,$2::uuid,$3::jsonb,$4,$5::jsonb,$6::timestamptz) ON CONFLICT(owner_id,id) DO NOTHING",
        [owner, input.id, JSON.stringify(input), payload, JSON.stringify(receipt), receipt.serverAckedAt],
      );
      const { rows } = await adapter.query<Row>("SELECT payload,payload_text,receipt FROM today_ack_log_v1 WHERE owner_id=$1::uuid AND id=$2::uuid", [owner, input.id]);
      if (!rows[0] || rows[0].payload_text !== payload) throw new TodayLogConflictError("同じIDで異なる確認の内容は保存できません。");
      // 応答を失った後の再送には、最初の受付（時刻・出自）を返す。再送で格上げも格下げもしない。
      return { input: rows[0].payload, receipt: rows[0].receipt };
    },
  };
}
export type TodayLogRepository = ReturnType<typeof createTodayLogRepository>;
export const todayLogRepository = createTodayLogRepository({ query: async <T>(text: string, values: unknown[] = []) => {
  const result = await sql.query(text, values);
  return { rows: result.rows as T[] };
} });
