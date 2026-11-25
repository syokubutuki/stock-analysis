// /today 確認の履歴の端末側（設計書 §12 T4）。手本は decision-record-store.ts の縮小版（追記 amendment は無い）。
//
// 約束:
// - 先に端末（所有者ごとの bucket `sa:today-ack:bucket:v1:<owner>`）へ書いてから送る。
//   503・オフラインなら端末に残し、次の load() で submission:"recovery" として再送する（→ local-import。
//   ただし最初の直送がサーバーで受け付け済みで応答だけ失っていたなら、元の受付が返る）。
// - 送信中の id は再送しない。別タブの直送と重ならないよう、作成から RECOVER_DELAY_MS 以内の未送信も再送しない
//   （次の load で拾う）。再送で直送を local-import に格下げしないため。
// - サーバーが 400/409/413 で拒んだ確認は「送れない」と印を付け、端末に残す（rejected）。毎回の load では送り直さず、
//   残りの未送信の再送とサーバーからの読み出しは止めない。503・ネットワーク失敗は従来どおり「後で再送」。
// - 同じ id で内容が食い違えば上書きせずエラーにする。
// - 所有者は /api/ledger/owner（cookie）で確かめる。判断記録ストアのキー（owner-epoch / active-owner）は
//   **読むだけで書かない**。所有者が確かめられないときは最後に確かめた所有者（active-owner）の bucket を使い、
//   作った確認は origin:"local-created" にする。所有者が一度も分からない端末（unassigned-device）の分は送らない。
// - 旧い端末だけの履歴（`sa:today-log:v1`、id 無し）は、端末で1回だけ現在の所有者の bucket に
//   origin:"local-created" で取り込む。取り込み済みの印は端末単位（2人目の所有者に複製しない）で、
//   bucket の書き込みが成功した後に書く。取り込みの id は内容から決まるので、印の書き込みに失敗して
//   取り込みをやり直しても二重にならない。旧キーは書き換えない。
// - 前向きに記録した確認として数えるのは receipt.origin === "server-online" だけ。

import { decisionOwnerScope } from "./decision-records";
import { canonicalTodayAckJson, isIsoMsZ, isTodayAckId, stripMalformedText, TODAY_OWNER_SCOPE_HEADER, validateSavedTodayAck, validateTodayAckInput } from "./today-ack";
import { createTodayStore, isTodayLogEntry } from "./today-baseline";
import type { TodayAckInput, TodayAckRecord, TodayLogEntry } from "./today-types";

/** サーバーが受け付けなかった（400/409/413）確認。端末に残し、自動では送り直さない。 */
export interface TodayAckRejection { id: string; status: number; message: string; at: string }

export interface TodayLogStoreState {
  records: TodayAckRecord[];
  ownerId: string | null;
  source: "server" | "local";
  /** 未送信（後で再送する）の件数。 */
  pending: number;
  /** 送れなかった（サーバーが拒んだ）件数。pending には入れない。 */
  rejected: number;
  /** 送れなかった理由（重複なし）。 */
  rejectedReasons: string[];
  reason: string | null;
}
interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void }
interface Bucket {
  records: TodayAckRecord[];
  /** 未送信の id。 */
  creates: string[];
  /** 未送信の id → 端末で作った時刻（ISO）。無ければ直ちに再送してよい（取り込み分など）。 */
  pendingSince?: Record<string, string>;
  rejected?: TodayAckRejection[];
}

const ACTIVE = "decision-records:active-owner:v1", EPOCH = "decision-records:owner-epoch:v1";
export const TODAY_ACK_BUCKET_PREFIX = "sa:today-ack:bucket:v1:";
export const TODAY_ACK_LEGACY_IMPORTED_KEY = "sa:today-ack:legacy-imported:v1";
/** 作成からこの時間内の未送信は再送しない（別タブの直送がまだ応答待ちかもしれない）。 */
export const TODAY_ACK_RECOVER_DELAY_MS = 60_000;
const UNASSIGNED = "unassigned-device";
const BROKEN = "確認の履歴の端末保存の形式が不正です。元データを保護し、自動同期を止めました。";

const empty = (): Bucket => ({ records: [], creates: [], pendingSince: {}, rejected: [] });
const fallbackLocks = new WeakMap<StorageLike, Map<string, Promise<void>>>();
async function lock<T>(storage: StorageLike, name: string, action: () => T): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    const result = await navigator.locks.request(name, () => { try { return { ok: true as const, value: action() }; } catch (error) { return { ok: false as const, error }; } });
    if (!result.ok) throw result.error;
    return result.value;
  }
  let locks = fallbackLocks.get(storage); if (!locks) { locks = new Map(); fallbackLocks.set(storage, locks); }
  const previous = locks.get(name) ?? Promise.resolve(); let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; }); locks.set(name, previous.then(() => waiting));
  await previous; try { return action(); } finally { release(); }
}

export class TodayLogOwnerChangedError extends Error { constructor() { super("所有者が変わったため、前の応答を破棄しました。確認の履歴を再読み込みしてください。"); } }
/** 内容の食い違い・サーバーの拒否（400/409/413）。status はサーバーの応答（端末で見つけた食い違いは 409）。 */
export class TodayLogStoreConflictError extends Error { constructor(message: string, readonly status = 409) { super(message); } }

/** create が端末の bucket に書いた後で失敗した例外（この確認は端末に残っている）。 */
const writtenErrors = new WeakSet<object>();
export function isTodayAckWrittenError(error: unknown): boolean {
  return typeof error === "object" && error !== null && writtenErrors.has(error);
}

const sortRecords = (records: TodayAckRecord[]) =>
  [...records].sort((a, b) => a.input.clientAckAt.localeCompare(b.input.clientAckAt) || a.input.id.localeCompare(b.input.id));

/** 旧履歴の取り込みの id。内容（と同じ内容の何番目か）から決まる UUID 形の文字列（照合用で、秘密ではない）。 */
function legacyImportId(key: string): string {
  const seeds = [0x811c9dc5, 0x2f1f6a3b, 0x9e3779b9, 0x85ebca6b];
  const hex = seeds.map((seed) => {
    let h = seed >>> 0;
    for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h ^= h >>> 12;
    return (h >>> 0).toString(16).padStart(8, "0");
  }).join("");
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function createTodayLogStore(options: { fetch: typeof fetch; storage: StorageLike; now?: () => Date }) {
  let generation = 0;
  const storage = options.storage, marker = () => storage.getItem(EPOCH) ?? "initial";
  const now = options.now ?? (() => new Date());
  /** この store が直送中の id（応答待ち）。recover から外す。 */
  const inFlight = new Set<string>();
  function guard(g: number, epoch: string) { if (g !== generation || epoch !== marker()) throw new TodayLogOwnerChangedError(); }
  function bucket(owner: string): Bucket {
    const raw = storage.getItem(TODAY_ACK_BUCKET_PREFIX + owner); if (raw === null) return empty();
    let value: Bucket; try { value = JSON.parse(raw); } catch { throw new Error(BROKEN); }
    if (!value || !Array.isArray(value.records) || !value.records.every((r) => validateSavedTodayAck(r))
      || new Set(value.records.map((r) => r.input.id)).size !== value.records.length
      || !Array.isArray(value.creates) || !value.creates.every((id) => isTodayAckId(id) && value.records.some((r) => r.input.id === id && r.receipt === null))) throw new Error(BROKEN);
    const pendingSince = value.pendingSince ?? {}, rejected = value.rejected ?? [];
    if (typeof pendingSince !== "object" || Array.isArray(pendingSince) || !Object.entries(pendingSince).every(([id, at]) => value.creates.includes(id) && isIsoMsZ(at))) throw new Error(BROKEN);
    if (!Array.isArray(rejected) || new Set(rejected.map((r) => r?.id)).size !== rejected.length
      || !rejected.every((r) => r && isTodayAckId(r.id) && !value.creates.includes(r.id) && value.records.some((x) => x.input.id === r.id && x.receipt === null)
        && Number.isInteger(r.status) && typeof r.message === "string" && isIsoMsZ(r.at))) throw new Error(BROKEN);
    return { records: value.records, creates: value.creates, pendingSince, rejected };
  }
  function state(owner: string, source: "server" | "local", reason: string | null): TodayLogStoreState {
    const value = bucket(owner), rejected = value.rejected ?? [];
    return {
      ownerId: isTodayAckId(owner) ? owner : null, records: sortRecords(value.records), source, reason,
      pending: value.creates.length, rejected: rejected.length, rejectedReasons: [...new Set(rejected.map((r) => `${r.message}（${r.status}）`))],
    };
  }

  async function ownerScope() {
    const g = generation, epoch = marker();
    try {
      const res = await options.fetch("/api/ledger/owner", { credentials: "same-origin", cache: "no-store" }); const data = await res.json(); guard(g, epoch);
      if (!res.ok || !isTodayAckId(data.ownerId)) throw new Error("所有者を確認できません。");
      return { owner: data.ownerId as string, verified: true, g, epoch };
    } catch (error) {
      if (error instanceof TodayLogOwnerChangedError) throw error;
      guard(g, epoch); const cached = storage.getItem(ACTIVE);
      return { owner: isTodayAckId(cached) ? cached : UNASSIGNED, verified: false, g, epoch };
    }
  }
  type Scope = Awaited<ReturnType<typeof ownerScope>>;
  const check = (scope: Scope) => guard(scope.g, scope.epoch);
  function scopedState(scope: Scope, source: "server" | "local", reason: string | null) { check(scope); return state(scope.owner, source, reason); }
  /** bucket を書き換える。after は bucket の書き込みが成功した後に、同じロックの中で呼ぶ。 */
  async function mutate<T>(scope: Scope, action: (value: Bucket) => T, after?: (result: T) => void): Promise<T> {
    return lock(storage, TODAY_ACK_BUCKET_PREFIX + scope.owner, () => {
      check(scope); const value = bucket(scope.owner); const out = action(value);
      try { storage.setItem(TODAY_ACK_BUCKET_PREFIX + scope.owner, JSON.stringify(value)); } catch { throw new Error("端末の保存容量・保存設定により確認の履歴を保存できませんでした。保存完了とは扱いません。"); }
      after?.(out);
      return out;
    });
  }
  async function call(scope: Scope, body?: unknown): Promise<{ records?: TodayAckRecord[]; record?: TodayAckRecord }> {
    const ownerHeader = body ? await decisionOwnerScope(scope.owner) : null; check(scope);
    const res = await options.fetch("/api/ledger/today-log", { method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", ...(body ? { headers: { "Content-Type": "application/json", [TODAY_OWNER_SCOPE_HEADER]: ownerHeader! }, body: JSON.stringify(body) } : {}) });
    check(scope); const data = await res.json(); check(scope);
    if (data.code === "owner_changed" || data.ownerId && data.ownerId !== scope.owner) throw new TodayLogOwnerChangedError();
    if ([409, 400, 413].includes(res.status)) throw new TodayLogStoreConflictError(data.error ?? "保存内容を確認してください。", res.status);
    if (!res.ok) throw new Error(data.error ?? `サーバー保存を確認できません（${res.status}）。`);
    if (body ? !validateSavedTodayAck(data.record, true) : !Array.isArray(data.records) || !data.records.every((r: unknown) => validateSavedTodayAck(r, true))) throw new Error("サーバー応答の形式が不正です。端末の履歴を上書きしません。");
    return data;
  }
  function dropPending(value: Bucket, id: string) {
    value.creates = value.creates.filter((x) => x !== id);
    if (value.pendingSince) delete value.pendingSince[id];
  }
  function merge(value: Bucket, record: TodayAckRecord) {
    const previous = value.records.find((r) => r.input.id === record.input.id);
    if (previous && canonicalTodayAckJson(previous.input) !== canonicalTodayAckJson(record.input)) throw new TodayLogStoreConflictError("同じIDの確認の内容が端末とサーバーで異なります。自動上書きしません。");
    if (previous?.receipt && record.receipt && canonicalTodayAckJson(previous.receipt) !== canonicalTodayAckJson(record.receipt)) throw new TodayLogStoreConflictError("同じIDの確認の受付内容が一致しません。保存済みの受付を上書きしません。");
    const merged: TodayAckRecord = { input: previous?.input ?? record.input, receipt: previous?.receipt ?? record.receipt };
    value.records = [...value.records.filter((r) => r.input.id !== record.input.id), merged];
    if (merged.receipt) {
      dropPending(value, merged.input.id);
      value.rejected = (value.rejected ?? []).filter((r) => r.id !== merged.input.id);
    }
  }
  /** サーバーが拒んだ確認に印を付ける（未送信から外し、端末には残す）。 */
  async function reject(scope: Scope, id: string, error: TodayLogStoreConflictError) {
    await mutate(scope, (v) => {
      if (!v.records.some((r) => r.input.id === id && r.receipt === null)) return;
      dropPending(v, id);
      v.rejected = [...(v.rejected ?? []).filter((r) => r.id !== id), { id, status: error.status, message: error.message, at: now().toISOString() }];
    });
  }
  async function save(scope: Scope, input: TodayAckInput, submission: "direct" | "recovery") {
    const response = await call(scope, { action: "create", input, submission });
    if (!response.record || canonicalTodayAckJson(response.record.input) !== canonicalTodayAckJson(input)) throw new Error("保存確認の内容が一致しません。");
    await mutate(scope, (v) => merge(v, response.record!));
  }
  async function recover(scope: Scope) {
    const nowMs = now().getTime();
    for (const id of [...bucket(scope.owner).creates]) {
      if (inFlight.has(id)) continue;
      const current = bucket(scope.owner);
      if (!current.creates.includes(id)) continue;
      const since = current.pendingSince?.[id];
      if (since && nowMs - Date.parse(since) < TODAY_ACK_RECOVER_DELAY_MS) continue;
      const input = current.records.find((r) => r.input.id === id)?.input;
      if (!input) continue;
      try { await save(scope, input, "recovery"); }
      catch (error) {
        // 1件の拒否で全体を止めない。503・ネットワーク失敗は後で再送するので、ここで打ち切る。
        if (error instanceof TodayLogStoreConflictError) { await reject(scope, id, error); continue; }
        throw error;
      }
    }
  }

  /**
   * 旧い端末だけの履歴を、端末で1回だけ現在の所有者の bucket に取り込む。返り値は state.reason に足す文（無ければ null）。
   * 旧キーが読めないときは取り込まず、印も付けない（直れば次の load で取り込む）。
   */
  async function importLegacy(scope: Scope): Promise<string | null> {
    if (scope.owner === UNASSIGNED || storage.getItem(TODAY_ACK_LEGACY_IMPORTED_KEY) !== null) return null;
    const legacy = createTodayStore({ getItem: (k) => storage.getItem(k), setItem: () => { throw new Error("read only"); }, removeItem: () => { throw new Error("read only"); } }).readLog();
    if (legacy.error) return `旧い確認の履歴（端末だけの保存）を読めないため、取り込んでいません。${legacy.error}`;
    let flagError: string | null = null;
    const result = await mutate(scope, (value) => {
      if (storage.getItem(TODAY_ACK_LEGACY_IMPORTED_KEY) !== null) return { imported: 0, skipped: 0, done: true };
      const known = new Set(value.records.map((r) => r.input.id));
      const seen = new Map<string, number>();
      let imported = 0, skipped = 0;
      for (const raw of legacy.value) {
        const entry = stripMalformedText(raw);
        const content = canonicalTodayAckJson(entry), nth = (seen.get(content) ?? 0) + 1; seen.set(content, nth);
        const id = entry.id ?? legacyImportId(`today-legacy-v1#${nth}#${content}`);
        if (known.has(id)) continue; // T4 以降に作った分、または前回途中まで取り込んだ分
        const t = Date.parse(entry.ackAt);
        const clientAckAt = isIsoMsZ(entry.ackAt) ? entry.ackAt : Number.isFinite(t) ? new Date(t).toISOString() : "";
        const input: TodayAckInput = { id, clientAckAt, briefVersion: 0, provisional: false, entry: { ...entry, changes: entry.changes.map((c) => ({ ...c })) }, origin: "local-created" };
        if (!validateTodayAckInput(input)) { skipped++; continue; }
        value.records.push({ input, receipt: null }); value.creates.push(id); known.add(id); imported++;
      }
      return { imported, skipped, done: false };
    }, (r) => {
      // 印は bucket の書き込みが成功した後にだけ書く。失敗しても、取り込みの id は内容から決まるので次の取り込みで二重にならない。
      if (r.done) return;
      try { storage.setItem(TODAY_ACK_LEGACY_IMPORTED_KEY, JSON.stringify({ owner: scope.owner, imported: r.imported, skipped: r.skipped })); }
      catch { flagError = "旧い確認の履歴は取り込みましたが、取り込み済みの印を保存できませんでした（次に開いたときに確かめ直します。二重には数えません）。"; }
    });
    const skippedNote = result.skipped > 0 ? `旧い確認の履歴のうち ${result.skipped} 件は送れる形にできないため取り込んでいません（端末の旧い履歴には残っています）。` : null;
    return [skippedNote, flagError].filter(Boolean).join(" ") || null;
  }

  const reasonOf = (error: unknown) => error instanceof Error ? error.message : "サーバーを確認できません。";
  const join = (...parts: (string | null)[]) => parts.filter(Boolean).join(" ") || null;
  return {
    invalidateOwner() { generation++; },
    async load(): Promise<TodayLogStoreState> {
      const scope = await ownerScope();
      const importNote = await importLegacy(scope);
      if (!scope.verified) {
        return scopedState(scope, "local", join(scope.owner === UNASSIGNED
          ? "所有者をサーバーで確認できません。所有者が一度も確認できていない端末の履歴は、後から自動送信しません。"
          : "オフラインです。最後に確認した所有者の端末の履歴だけを表示します。", importNote));
      }
      try {
        await recover(scope);
        const response = await call(scope), incoming = response.records ?? [];
        const conflicts = new Set<string>();
        await mutate(scope, (value) => {
          for (const record of incoming) {
            try { merge(value, record); } catch (error) { if (!(error instanceof TodayLogStoreConflictError)) throw error; conflicts.add(error.message); }
          }
        });
        return scopedState(scope, conflicts.size ? "local" : "server", join(conflicts.size ? [...conflicts].join(" ") : null, importNote));
      } catch (error) {
        if (error instanceof TodayLogOwnerChangedError) throw error;
        check(scope);
        return scopedState(scope, "local", join(reasonOf(error), importNote));
      }
    },
    /**
     * 「確認した」1回を端末に書いてから送る。opts は確認したときの計算の版と provisional。
     * 保存できない文字（NUL・対になっていないサロゲート）は取り除いてから書く。
     * 端末に書いた後の例外は isTodayAckWrittenError() が真になる（この確認は端末に残っている）。
     */
    async create(rawEntry: TodayLogEntry, opts: { briefVersion: number; provisional: boolean }): Promise<TodayLogStoreState> {
      if (!isTodayLogEntry(rawEntry)) throw new Error("確認の履歴の形式が不正です。");
      const entry = stripMalformedText(rawEntry);
      const id = entry.id ?? crypto.randomUUID();
      let written = false;
      inFlight.add(id);
      try {
        const scope = await ownerScope();
        const input: TodayAckInput = { id, clientAckAt: entry.ackAt, briefVersion: opts.briefVersion, provisional: opts.provisional, entry: { ...entry, id, changes: entry.changes.map((c) => ({ ...c })) }, origin: scope.verified ? "online" : "local-created" };
        if (!validateTodayAckInput(input)) throw new Error("確認の履歴の形式が送れる範囲を超えています（メモ2000文字・変化200件まで）。");
        const send = await mutate(scope, (v) => {
          const existing = v.records.find((r) => r.input.id === id);
          if (existing) {
            // 同じ id の作り直し: 端末側の出自（online / local-created）だけが違うのは同じ確認とみなし、元の内容を保つ。
            if (canonicalTodayAckJson({ ...existing.input, origin: null }) !== canonicalTodayAckJson({ ...input, origin: null })) throw new TodayLogStoreConflictError("同じIDで異なる確認の内容が端末にあります。上書きしません。");
            // 既に端末にある未送信の確認は、作り直しでも再送（recovery）として送る。格上げしない。送れない印の付いたものは送らない。
            return existing.receipt === null && v.creates.includes(id) ? "recovery" as const : null;
          }
          v.records.push({ input, receipt: null }); v.creates.push(id);
          v.pendingSince = { ...(v.pendingSince ?? {}), [id]: now().toISOString() };
          return "direct" as const;
        });
        written = true;
        if (!scope.verified) {
          return scopedState(scope, "local", scope.owner === UNASSIGNED
            ? "所有者をサーバーで確認できないため、端末だけに保存しました。所有者が一度も確認できていない端末の履歴は自動送信しません。"
            : "所有者をサーバーで確認できないため、端末だけに保存しました。後で送っても「端末から取り込んだ確認」に数えます。");
        }
        if (!send) return scopedState(scope, "server", null);
        const stored = bucket(scope.owner).records.find((r) => r.input.id === id)!.input;
        try { await save(scope, stored, send); return scopedState(scope, "server", null); }
        catch (error) {
          if (error instanceof TodayLogOwnerChangedError) throw error;
          if (error instanceof TodayLogStoreConflictError) await reject(scope, id, error);
          check(scope);
          return scopedState(scope, "local", reasonOf(error));
        }
      } catch (error) {
        if (written && typeof error === "object" && error !== null) writtenErrors.add(error);
        throw error;
      } finally {
        inFlight.delete(id);
      }
    },
  };
}
