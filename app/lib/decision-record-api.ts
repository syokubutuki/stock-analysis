import { NextResponse } from "next/server";
import { dbConfigured, resolveOwner, setOwnerCookie } from "./ledger-owner";
import { DecisionConflictError, DecisionNotFoundError, decisionRecordRepository, type DecisionRecordRepository } from "./decision-record-db";
import { decisionOwnerScope, validRecordId, validateDecisionAmendment, validateDecisionRecord } from "./decision-records";
export function createDecisionHandlers(repository: DecisionRecordRepository, configured = dbConfigured, now = () => new Date()) {
  async function handle(req: Request, write: boolean) {
    let resolved: ReturnType<typeof resolveOwner>;
    try { resolved = resolveOwner(req); } catch { return NextResponse.json({ error: "所有者cookieの形式が不正です。" }, { status: 400 }); }
    const { ownerId, fresh } = resolved;
    const respond = (body: unknown, status = 200) => {
      const response = NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
      return fresh ? setOwnerCookie(response, ownerId) : response;
    };
    if (write && (fresh || req.headers.get("x-decision-owner-scope") !== await decisionOwnerScope(ownerId))) return respond({ error: "保存開始時の所有者と現在の所有者が異なります。再読み込みしてください。", code: "owner_changed" }, 409);
    if (!configured()) return respond({ error: "記録サーバーが未設定です。端末退避を使用します。", code: "db_unconfigured", ownerId }, 503);
    try {
      if (!write) {
        const params = new URL(req.url).searchParams;
        if (params.getAll("id").length > 1) return respond({ error: "記録IDが重複しています。" }, 400);
        const id = params.get("id");
        if (id !== null && !validRecordId(id)) return respond({ error: "記録IDが不正です。" }, 400);
        return respond(id ? { ownerId, record: await repository.get(ownerId, id) } : { ownerId, records: await repository.list(ownerId) });
      }
      const raw = await req.text();
      if (raw.length > 8_100_000) return respond({ error: "記録の容量が上限を超えています。" }, 413);
      let body: unknown;
      try { body = JSON.parse(raw); } catch { return respond({ error: "リクエスト形式が不正です。" }, 400); }
      if (!body || typeof body !== "object") return respond({ error: "リクエスト形式が不正です。" }, 400);
      const value = body as Record<string, unknown>;
      if (value.action === "create" && Object.keys(value).sort().join() === "action,input,submission" && (value.submission === "direct" || value.submission === "recovery") && validateDecisionRecord(value.input, now())) {
        return respond({ ownerId, record: await repository.create(ownerId, value.input, value.submission as "direct" | "recovery") });
      }
      if (value.action === "append" && Object.keys(value).sort().join() === "action,input" && validateDecisionAmendment(value.input, now())) return respond({ ownerId, record: await repository.append(ownerId, value.input) });
      return respond({ error: "凍結・追記の形式が不正です。元記録の更新や所有者指定は受け付けません。" }, 400);
    } catch (error) {
      if (error instanceof DecisionConflictError) return respond({ error: error.message, code: "conflict" }, 409);
      if (error instanceof DecisionNotFoundError) return respond({ error: "この所有者の記録がありません。", code: "not_found" }, 404);
      // Do not log credentials, restoration keys, payloads, or database connection errors.
      return respond({ error: "記録サーバーに接続できません。端末退避から再試行できます。", code: "db_unavailable", ownerId }, 503);
    }
  }
  return { GET: (req: Request) => handle(req, false), POST: (req: Request) => handle(req, true) };
}
export const decisionHandlers = createDecisionHandlers(decisionRecordRepository);
