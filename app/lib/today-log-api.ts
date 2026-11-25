// /api/ledger/today-log の処理（設計書 §12 T4）。手本は decision-record-api.ts。
//   GET  … この所有者の確認の履歴（直近 2000 件・受付の古い順）
//   POST … { action: "create", input: TodayAckInput, submission: "direct" | "recovery" } で1件追記
// 所有権の出所は cookie だけ。x-today-owner-scope は「保存を始めたときの所有者」の事前条件で、
// cookie と食い違えば書かない（所有者を本文で指定する経路は作らない）。

import { NextResponse } from "next/server";
import { dbConfigured, resolveOwner, setOwnerCookie } from "./ledger-owner";
import { decisionOwnerScope } from "./decision-records";
import { TodayLogConflictError, todayLogRepository, type TodayLogRepository } from "./today-log-db";
import { TODAY_ACK_BODY_LIMIT, TODAY_OWNER_SCOPE_HEADER, validateTodayAckInput } from "./today-ack";

export function createTodayLogHandlers(repository: TodayLogRepository, configured = dbConfigured) {
  async function handle(req: Request, write: boolean) {
    let resolved: ReturnType<typeof resolveOwner>;
    try { resolved = resolveOwner(req); } catch { return NextResponse.json({ error: "所有者cookieの形式が不正です。" }, { status: 400 }); }
    const { ownerId, fresh } = resolved;
    const respond = (body: unknown, status = 200) => {
      const response = NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
      return fresh ? setOwnerCookie(response, ownerId) : response;
    };
    if (write && (fresh || req.headers.get(TODAY_OWNER_SCOPE_HEADER) !== await decisionOwnerScope(ownerId))) {
      return respond({ error: "保存開始時の所有者と現在の所有者が異なります。再読み込みしてください。", code: "owner_changed" }, 409);
    }
    if (!configured()) return respond({ error: "記録サーバーが未設定です。確認の履歴は端末だけに保存します。", code: "db_unconfigured", ownerId }, 503);
    try {
      if (!write) return respond({ ownerId, records: await repository.list(ownerId) });
      const raw = await req.text();
      if (raw.length > TODAY_ACK_BODY_LIMIT) return respond({ error: "確認の履歴の容量が上限を超えています。" }, 413);
      let body: unknown;
      try { body = JSON.parse(raw); } catch { return respond({ error: "リクエスト形式が不正です。" }, 400); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return respond({ error: "リクエスト形式が不正です。" }, 400);
      const value = body as Record<string, unknown>;
      if (value.action === "create" && Object.keys(value).sort().join() === "action,input,submission"
        && (value.submission === "direct" || value.submission === "recovery") && validateTodayAckInput(value.input)) {
        return respond({ ownerId, record: await repository.create(ownerId, value.input, value.submission) });
      }
      return respond({ error: "確認の履歴の形式が不正です。更新・削除や所有者の指定は受け付けません。" }, 400);
    } catch (error) {
      if (error instanceof TodayLogConflictError) return respond({ error: error.message, code: "conflict" }, 409);
      // 接続情報・本文・DB のエラー文はログにも応答にも出さない。
      return respond({ error: "記録サーバーに接続できません。確認の履歴は端末に残し、次に開いたときに再送します。", code: "db_unavailable", ownerId }, 503);
    }
  }
  return { GET: (req: Request) => handle(req, false), POST: (req: Request) => handle(req, true) };
}
export const todayLogHandlers = createTodayLogHandlers(todayLogRepository);
