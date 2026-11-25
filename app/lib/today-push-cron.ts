// /today の寄り前の通知（T6）の cron 本体。route（app/api/cron/today/route.ts）から切り出して、
// ネットワーク・DB に出ずにテストできるようにしている。server-only・web-push・@vercel/postgres を読み込まない。
//
// 1回の実行:
//   1. Authorization: Bearer ${CRON_SECRET} を定数時間で比べる。CRON_SECRET が未設定（空白だけを含む）なら 503 で何もしない。
//   2. 東京の今日が土日・東証の休場日なら何もしない（{ skipped: "tse-closed" }）。
//   3. 端末のある所有者を、直近の判定が古い順（today-push-db.ts の listQueue）に、最大 200 人・時間の予算 240 秒・
//      取りに行く銘柄の種類 300 まで処理する。打ち切った所有者は判定の時刻が古いまま残り、翌朝は先頭に来る。
//      所有者1人: 入力を組み立て → computeTodayBrief → decideTodayPush → 送るなら送信権を取って全端末へ → recordRun。
//      1人の失敗で全体を止めない（verdict: "error" を last_run に残して次へ）。
//   4. 応答は件数だけ。所有者の ID・銘柄・宛先を応答にもログにも出さない。
//
// 既知の挙動（独立レビュー L3。直さない）: 一部の端末だけが 5xx を返した朝も、1台に届けば key を進める。
// 届かなかった端末には、その変化は翌朝以降も送られない。

import { createHash, timingSafeEqual } from "node:crypto";
import { computeTodayBrief, zonedNow } from "./today-brief";
import { decideTodayPush } from "./today-push-digest";
import { SERVER_TODAY_BENCHMARKS, SERVER_TODAY_WITNESSES } from "./today-server-input.server";
import { tseClosureReason } from "./tse-calendar";
import type { TodayPushOwnerRow, TodayPushRepository } from "./today-push-db";
import { classifyPushFailure, type TodayPushSender } from "./today-push-validate";
import type { TodayPushKind, TodayPushRun } from "./today-push-types";
import type { TodayBrief, TodayInput } from "./today-types";

export const TODAY_CRON_MAX_OWNERS = 200;
export const TODAY_CRON_BUDGET_MS = 240_000;
/** 1回の実行で取りに行く銘柄の種類の上限（参照系列を含む）。超える所有者は今回は処理せず、翌朝に回す。 */
export const TODAY_CRON_MAX_TICKERS = 300;

/** CRON_SECRET との照合。未設定・空白だけは 503（開いたままにしない）、不一致は 401。 */
export function checkCronAuthorization(header: string | null, secret: string | undefined): 200 | 401 | 503 {
  const s = secret?.trim();
  if (!s) return 503;
  const given = header ?? "";
  // 長さの違いも漏らさないよう、両方を SHA-256 にしてから比べる。
  const a = createHash("sha256").update(given, "utf8").digest();
  const b = createHash("sha256").update(`Bearer ${s}`, "utf8").digest();
  return timingSafeEqual(a, b) ? 200 : 401;
}

/** 東京の今日が東証の休場日（土日を含む）なら理由、立会日なら null。 */
export function tokyoClosedReason(now: Date): string | null {
  const { date } = zonedNow(now, "Asia/Tokyo");
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (dow === 0 || dow === 6) return dow === 0 ? "日曜日" : "土曜日";
  return tseClosureReason(date);
}

/** その所有者のために取りに行く銘柄（保有と参照系列。記録のある銘柄は保有に含まれる）。 */
export function tickersOf(row: TodayPushOwnerRow): string[] {
  return [...new Set([...row.snapshot.holdings.map((h) => h.ticker), ...SERVER_TODAY_BENCHMARKS, ...SERVER_TODAY_WITNESSES])];
}

type CronRepo = Pick<TodayPushRepository, "listSubscriptions" | "removeEndpoint" | "recordRun" | "claimSend">;

export interface TodayPushOwnerDeps {
  repo: CronRepo;
  sender: TodayPushSender;
  buildInput: (row: TodayPushOwnerRow) => Promise<TodayInput>;
  compute?: (input: TodayInput) => TodayBrief;
  now: Date;
}

export interface TodayPushOwnerResult {
  verdict: TodayPushRun["verdict"];
  kind: TodayPushKind | null;
  sent: boolean;
  /** 送信権を別の実行が持っていたため送らなかった（同じ朝の重複起動）。このときは結果を記録しない。 */
  duplicate: boolean;
  /** 送ろうとした端末の数・届いた数・掃除で消した数・その他の失敗の数。 */
  attempted: number;
  delivered: number;
  gone: number;
  failed: number;
  /** last_run・last_key を書けなかった。翌朝、同じ通知をもう一度送りうる（key が進まないため）。 */
  recordFailed: boolean;
}

/**
 * 結果を残す。失敗は握りつぶさず recordFailed にし、ログには種類だけ出す（所有者 ID・銘柄・宛先は出さない）。
 * 書けなかった所有者は last_key が進まないので、翌朝に同じ通知を重ねて送ることがある。
 */
async function record(deps: TodayPushOwnerDeps, row: TodayPushOwnerRow, run: TodayPushRun, nextKey: string | null, result: TodayPushOwnerResult) {
  try {
    await deps.repo.recordRun(row.ownerId, run, nextKey, row.updatedAt);
  } catch {
    result.recordFailed = true;
    console.warn("[today-cron] recordRun failed");
  }
}

/** 所有者1人ぶん。例外は投げず、失敗は verdict: "error" として last_run に残す。 */
export async function runTodayPushForOwner(row: TodayPushOwnerRow, deps: TodayPushOwnerDeps): Promise<TodayPushOwnerResult> {
  const at = deps.now.toISOString();
  const result: TodayPushOwnerResult = { verdict: "error", kind: null, sent: false, duplicate: false, attempted: 0, delivered: 0, gone: 0, failed: 0, recordFailed: false };
  let brief: TodayBrief;
  try {
    brief = (deps.compute ?? computeTodayBrief)(await deps.buildInput(row));
  } catch {
    const run: TodayPushRun = { at, decisionDate: null, verdict: "error", sent: false, kind: null, reason: "サーバーでの計算に失敗しました" };
    await record(deps, row, run, row.lastKey, result);
    return result;
  }
  const decision = decideTodayPush(brief, row.lastKey);
  result.verdict = brief.verdict;
  result.kind = decision.kind;
  let nextKey = decision.nextKey;
  let reason = decision.reason;
  if (decision.send) {
    // 送信権（所有者ごと・判断日ごと。判断日が無い朝は東京の日付）。同じ朝に cron が重複して起動しても1本だけが送る（M5）。
    const claimKey = brief.decisionDate ?? `jst:${zonedNow(deps.now, "Asia/Tokyo").date}`;
    let claimed = false;
    try { claimed = await deps.repo.claimSend(row.ownerId, claimKey); } catch { claimed = false; }
    if (!claimed) {
      result.duplicate = true;
      return result;
    }
    let targets: Awaited<ReturnType<CronRepo["listSubscriptions"]>> = [];
    try { targets = await deps.repo.listSubscriptions(row.ownerId); } catch { result.failed++; }
    const rejected: string[] = [];
    let allClientError = targets.length > 0;
    for (const t of targets) {
      result.attempted++;
      let r: Awaited<ReturnType<TodayPushSender["send"]>>;
      try { r = await deps.sender.send(t.subscription, decision.send.payload); } catch { r = { ok: false, gone: false, status: null }; }
      if (r.ok) { result.delivered++; allClientError = false; continue; }
      const kind = classifyPushFailure(r.status);
      if (kind === "gone") {
        // 404/410 は宛先の失効。その宛先だけを消す。
        result.gone++;
        await deps.repo.removeEndpoint(row.ownerId, t.endpointHash).catch(() => {});
      } else {
        result.failed++;
        if (kind === "rejected") rejected.push(t.endpointHash);
        else allClientError = false;
      }
    }
    // 400/403 は、その所有者の全端末が 4xx（失効か拒否）だったときだけ消す（classifyPushFailure の注記）。
    if (allClientError) {
      for (const h of rejected) {
        await deps.repo.removeEndpoint(row.ownerId, h).catch(() => {});
        result.gone++;
        result.failed--;
      }
    }
    result.sent = result.delivered > 0;
    if (!result.sent) {
      // 1台にも届かなかったら key を進めない（翌朝もう一度送る）。
      nextKey = row.lastKey;
      reason = `通知を送れませんでした（${result.attempted}台中 消した宛先${result.gone}台・失敗${result.failed}台）`;
    }
  }
  const run: TodayPushRun = {
    at,
    decisionDate: brief.decisionDate,
    verdict: brief.verdict,
    sent: result.sent,
    kind: decision.kind,
    reason,
  };
  await record(deps, row, run, nextKey, result);
  return result;
}

export interface TodayCronDeps {
  secret: () => string | undefined;
  repo: CronRepo & Pick<TodayPushRepository, "listQueue" | "countOwners">;
  sender: TodayPushSender | null;
  /** 所有者1人ぶんの入力の組み立て（1回の実行で価格のメモを共有するため、実行ごとに作る）。 */
  makeBuildInput: (now: Date) => (row: TodayPushOwnerRow) => Promise<TodayInput>;
  /** 鍵・DB が無いときの理由。null なら設定済み。 */
  unconfigured: () => string | null;
  now?: () => Date;
  /** 経過時間の計測（テストで差し替える）。 */
  clock?: () => number;
  compute?: (input: TodayInput) => TodayBrief;
  maxOwners?: number;
  budgetMs?: number;
  maxTickers?: number;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

export function createTodayCronHandler(deps: TodayCronDeps) {
  return async function GET(req: Request): Promise<Response> {
    const auth = checkCronAuthorization(req.headers.get("authorization"), deps.secret());
    if (auth === 503) return json({ error: "cron is not configured" }, 503);
    if (auth === 401) return json({ error: "unauthorized" }, 401);
    const now = (deps.now ?? (() => new Date()))();
    const closed = tokyoClosedReason(now);
    if (closed) return json({ skipped: "tse-closed" });
    const why = deps.unconfigured();
    if (why || !deps.sender) return json({ skipped: "unconfigured" }, 503);
    const clock = deps.clock ?? (() => Date.now());
    const started = clock();
    const maxOwners = deps.maxOwners ?? TODAY_CRON_MAX_OWNERS;
    const budget = deps.budgetMs ?? TODAY_CRON_BUDGET_MS;
    const maxTickers = deps.maxTickers ?? TODAY_CRON_MAX_TICKERS;
    const buildInput = deps.makeBuildInput(now);
    const counts = { processed: 0, sent: 0, review: 0, undetermined: 0, noChange: 0, noBaseline: 0, errors: 0, recordFailed: 0, duplicate: 0, deferred: 0, delivered: 0, gone: 0, failed: 0 };
    let total = 0;
    let stopped: "budget" | "max-owners" | null = null;
    const seen = new Set<string>();
    try {
      total = await deps.repo.countOwners();
      const queue = await deps.repo.listQueue(maxOwners);
      for (const row of queue) {
        if (clock() - started > budget) { stopped = "budget"; break; }
        // 銘柄の種類の上限: この所有者を入れると超えるなら今回は回さない（判定の時刻が古いまま残り、翌朝は先頭に来る）。
        const need = tickersOf(row).filter((t) => !seen.has(t));
        if (seen.size + need.length > maxTickers) { counts.deferred++; continue; }
        for (const t of need) seen.add(t);
        const r = await runTodayPushForOwner(row, { repo: deps.repo, sender: deps.sender, buildInput, compute: deps.compute, now });
        if (r.duplicate) { counts.duplicate++; continue; }
        counts.processed++;
        if (r.sent) counts.sent++;
        // errors = 計算の失敗 ＋ 結果を記録できなかった所有者（重なれば1人として数える）。
        if (r.recordFailed) counts.recordFailed++;
        if (r.verdict === "error" || r.recordFailed) counts.errors++;
        if (r.verdict === "review") counts.review++;
        else if (r.verdict === "undetermined") counts.undetermined++;
        else if (r.verdict === "no-change") counts.noChange++;
        else if (r.verdict === "no-baseline") counts.noBaseline++;
        counts.delivered += r.delivered; counts.gone += r.gone; counts.failed += r.failed;
      }
      if (!stopped && total > queue.length) stopped = "max-owners";
    } catch {
      // 所有者の一覧そのものが読めない（DB の障害）。処理済みの件数だけ返す。
      return json({ error: "db_unavailable", ...counts }, 503);
    }
    // 残り = 今回判定しなかった所有者（上限・予算・銘柄の種類で回さなかった分。重複起動で譲った分は除く）。
    const remaining = Math.max(0, total - counts.processed - counts.duplicate);
    return json({ ok: true, ...counts, stopped, remaining, tickers: seen.size, elapsedMs: clock() - started });
  };
}
