import { canonicalDecisionJson, decisionOwnerScope, validRecordId, validateDecisionAmendment, validateDecisionRecord, validateSavedDecisionRecord, type DecisionAmendmentInput, type DecisionRecord, type DecisionRecordInput } from "./decision-records";
export interface DecisionStoreState { records: DecisionRecord[]; ownerId: string | null; source: "server" | "local"; pending: number; reason: string | null; confirmedRecordIds?: string[] }
interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void }
interface Bucket { records: DecisionRecord[]; creates: string[]; amendments: { recordId: string; id: string }[] }
const ACTIVE = "decision-records:active-owner:v1", EPOCH = "decision-records:owner-epoch:v1", PREFIX = "decision-records:bucket:v1:";
const empty = (): Bucket => ({ records: [], creates: [], amendments: [] });
const fallbackLocks = new WeakMap<StorageLike, Map<string, Promise<void>>>();
async function lock<T>(storage: StorageLike, name: string, action: () => T): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    // Return a settled envelope so even runtimes with sync-throw lock bugs release it.
    const result = await navigator.locks.request(name, () => { try { return { ok: true as const, value: action() }; } catch (error) { return { ok: false as const, error }; } });
    if (!result.ok) throw result.error;
    return result.value;
  }
  let locks = fallbackLocks.get(storage); if (!locks) { locks = new Map(); fallbackLocks.set(storage, locks); }
  const previous = locks.get(name) ?? Promise.resolve(); let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; }); locks.set(name, previous.then(() => waiting));
  await previous; try { return action(); } finally { release(); }
}
export class DecisionOwnerChangedError extends Error { constructor() { super("所有者が変わったため、前の応答を破棄しました。記録を再読み込みしてください。"); } }
export class DecisionStoreConflictError extends Error {}
export function createDecisionRecordStore(options: { fetch: typeof fetch; storage: StorageLike }) {
  let generation = 0, loadSequence = 0;
  const storage = options.storage, marker = () => storage.getItem(EPOCH) ?? "initial";
  function guard(g: number, epoch: string, owner?: string) { if (g !== generation || epoch !== marker() || owner && storage.getItem(ACTIVE) !== owner) throw new DecisionOwnerChangedError(); }
  function bucket(owner: string): Bucket {
    const raw = storage.getItem(PREFIX + owner); if (raw === null) return empty();
    let value: Bucket; try { value = JSON.parse(raw); } catch { throw new Error("端末退避の形式が不正です。元データを保護し、自動同期を止めました。"); }
    if (!value || !Array.isArray(value.records) || !value.records.every((r) => validateSavedDecisionRecord(r)) || !Array.isArray(value.creates) || !value.creates.every((id) => validRecordId(id) && value.records.some((r) => r.input.id === id)) || !Array.isArray(value.amendments) || !value.amendments.every((a) => validRecordId(a.id) && value.records.some((r) => r.input.id === a.recordId && r.amendments.some((b) => b.id === a.id)))) throw new Error("端末退避の形式が不正です。元データを保護し、自動同期を止めました。");
    return value;
  }
  function recordIdCounts(records: readonly DecisionRecord[]) {
    const counts = new Map<string, number>();
    for (const record of records) counts.set(record.input.id, (counts.get(record.input.id) ?? 0) + 1);
    return counts;
  }
  function state(owner: string, source: "server" | "local", reason: string | null, currentResponse: readonly DecisionRecord[] = []): DecisionStoreState {
    const value = bucket(owner);
    // Ephemeral proof from this GET, never persisted or inherited from an earlier load/ACK.
    const localCounts = recordIdCounts(value.records), serverCounts = recordIdCounts(currentResponse);
    const localById = new Map(value.records.map((record) => [record.input.id, record]));
    const confirmedRecordIds = currentResponse.filter((server) => {
      const local = localById.get(server.input.id);
      return localCounts.get(server.input.id) === 1 && serverCounts.get(server.input.id) === 1 && local
        && canonicalDecisionJson(local.input) === canonicalDecisionJson(server.input)
        && canonicalDecisionJson(local.receipt) === canonicalDecisionJson(server.receipt);
    }).map((record) => record.input.id);
    return { ownerId: validRecordId(owner) ? owner : null, records: value.records, source, reason, pending: value.creates.length + value.amendments.length, confirmedRecordIds };
  }
  async function ownerScope() {
    const g = generation, epoch = marker();
    try {
      const res = await options.fetch("/api/ledger/owner", { credentials: "same-origin", cache: "no-store" }); const data = await res.json(); guard(g, epoch);
      if (!res.ok || !validRecordId(data.ownerId)) throw new Error("所有者を確認できません。");
      const previous = storage.getItem(ACTIVE); if (previous && previous !== data.ownerId) { generation++; storage.setItem(EPOCH, crypto.randomUUID()); }
      storage.setItem(ACTIVE, data.ownerId); return { owner: data.ownerId as string, verified: true, g: generation, epoch: marker() };
    } catch (error) { if (error instanceof DecisionOwnerChangedError) throw error; guard(g, epoch); const cached = storage.getItem(ACTIVE); return { owner: validRecordId(cached) ? cached : "unassigned-device", verified: false, g, epoch }; }
  }
  type Scope = Awaited<ReturnType<typeof ownerScope>>;
  function check(scope: Scope) { guard(scope.g, scope.epoch, scope.verified ? scope.owner : undefined); }
  function scopedState(scope: Scope, source: "server" | "local", reason: string | null, currentResponse: readonly DecisionRecord[] = []) { check(scope); return state(scope.owner, source, reason, currentResponse); }
  async function mutate(scope: Scope, action: (value: Bucket) => void) {
    return lock(storage, PREFIX + scope.owner, () => { check(scope); const value = bucket(scope.owner); action(value); try { storage.setItem(PREFIX + scope.owner, JSON.stringify(value)); } catch { throw new Error("端末の保存容量・保存設定により退避できませんでした。保存完了とは扱いません。既存記録を保護して停止しました。"); } });
  }
  async function call(scope: Scope, body?: unknown): Promise<{ records?: DecisionRecord[]; record?: DecisionRecord }> {
    const ownerHeader = body ? await decisionOwnerScope(scope.owner) : null; check(scope);
    const res = await options.fetch("/api/ledger/decisions", { method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", ...(body ? { headers: { "Content-Type": "application/json", "x-decision-owner-scope": ownerHeader! }, body: JSON.stringify(body) } : {}) });
    check(scope); const data = await res.json(); check(scope);
    if (data.code === "owner_changed" || data.ownerId && data.ownerId !== scope.owner) throw new DecisionOwnerChangedError();
    if ([409, 400, 404, 413].includes(res.status)) throw new DecisionStoreConflictError(data.error ?? "保存内容を確認してください。");
    if (!res.ok) throw new Error(data.error ?? `サーバー保存を確認できません（${res.status}）。`);
    if (body ? !validateSavedDecisionRecord(data.record) : !Array.isArray(data.records) || !data.records.every((r: unknown) => validateSavedDecisionRecord(r))) throw new Error("サーバー応答の形式が不正です。端末退避を上書きしません。");
    const verify = await options.fetch("/api/ledger/owner", { credentials: "same-origin", cache: "no-store" }); const active = await verify.json(); check(scope);
    if (!verify.ok || active.ownerId !== scope.owner) { generation++; storage.setItem(EPOCH, crypto.randomUUID()); if (validRecordId(active.ownerId)) storage.setItem(ACTIVE, active.ownerId); throw new DecisionOwnerChangedError(); }
    return data;
  }
  function merge(value: Bucket, record: DecisionRecord) {
    if (value.records.filter((entry) => entry.input.id === record.input.id).length > 1) throw new DecisionStoreConflictError("同じIDの端末記録が複数あります。自動上書き・統合しません。");
    const previous = value.records.find((r) => r.input.id === record.input.id);
    if (previous && canonicalDecisionJson(previous.input) !== canonicalDecisionJson(record.input)) throw new DecisionStoreConflictError("同じIDの凍結内容が端末とサーバーで異なります。自動上書きしません。");
    if (previous?.receipt && record.receipt && canonicalDecisionJson(previous.receipt) !== canonicalDecisionJson(record.receipt)) throw new DecisionStoreConflictError("同じ記録IDの受付内容が一致しません。保存済みの確認を上書きしません。");
    const amendments = new Map((previous?.amendments ?? []).map((entry) => [entry.id, entry]));
    for (const incoming of record.amendments) {
      const existing = amendments.get(incoming.id);
      if (existing) {
        const body = (entry: typeof incoming) => ({ id: entry.id, recordId: entry.recordId, clientCreatedAt: entry.clientCreatedAt, note: entry.note, nextFact: entry.nextFact, inspection: entry.inspection });
        if (canonicalDecisionJson(body(existing)) !== canonicalDecisionJson(body(incoming)) || existing.serverAppendedAt && incoming.serverAppendedAt && existing.serverAppendedAt !== incoming.serverAppendedAt) throw new DecisionStoreConflictError("同じ追記IDの本文または受付内容が一致しません。自動上書きしません。");
      }
      amendments.set(incoming.id, existing?.serverAppendedAt ? existing : incoming);
    }
    const merged: DecisionRecord = { input: record.input, receipt: previous?.receipt ?? record.receipt, amendments: [...amendments.values()].sort((a, b) => (a.serverAppendedAt ?? a.clientCreatedAt).localeCompare(b.serverAppendedAt ?? b.clientCreatedAt) || a.id.localeCompare(b.id)) };
    value.records = [...value.records.filter((r) => r.input.id !== record.input.id), merged];
    if (merged.receipt) value.creates = value.creates.filter((id) => id !== merged.input.id);
    value.amendments = value.amendments.filter((key) => key.recordId !== merged.input.id || !amendments.get(key.id)?.serverAppendedAt);
  }

  async function save(scope: Scope, input: DecisionRecordInput, submission: "direct" | "recovery") {
    const response = await call(scope, { action: "create", input, submission });
    if (!response.record || response.record.input.id !== input.id || canonicalDecisionJson(response.record.input) !== canonicalDecisionJson(input)) throw new Error("保存確認の内容が一致しません。");
    await mutate(scope, (v) => { merge(v, response.record!); v.creates = v.creates.filter((id) => id !== input.id); });
  }
  async function recover(scope: Scope) {
    for (const id of [...bucket(scope.owner).creates]) { const input = bucket(scope.owner).records.find((r) => r.input.id === id)?.input; if (input) await save(scope, input, "recovery"); }
    for (const key of [...bucket(scope.owner).amendments]) {
      const a = bucket(scope.owner).records.find((r) => r.input.id === key.recordId)?.amendments.find((r) => r.id === key.id); if (!a) continue;
      const input: DecisionAmendmentInput = { id: a.id, recordId: a.recordId, clientCreatedAt: a.clientCreatedAt, note: a.note, nextFact: a.nextFact, inspection: a.inspection }; const response = await call(scope, { action: "append", input });
      if (!response.record || response.record.input.id !== key.recordId || !response.record.amendments.some((r) => r.id === key.id)) throw new Error("追記確認の内容が一致しません。");
      await mutate(scope, (v) => { v.amendments = v.amendments.filter((p) => p.id !== key.id || p.recordId !== key.recordId); merge(v, response.record!); });
    }
  }
  const reason = (error: unknown) => error instanceof Error ? error.message : "サーバーを確認できません。";
  return {
    invalidateOwner() { generation++; },
    async restoreOwner(key: string): Promise<DecisionStoreState> {
      if (!validRecordId(key)) throw new Error("復元キーの形式が正しくありません。");
      generation++; const g = generation; storage.setItem(EPOCH, crypto.randomUUID()); const epoch = marker();
      const res = await options.fetch("/api/ledger/owner", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ownerId: key }) }); guard(g, epoch);
      if (!res.ok) throw new Error("復元キーを設定できません。"); storage.setItem(ACTIVE, key);
      return state(key, "local", "復元した所有者の記録を再読み込みしてください。別所有者の端末退避は送信しません。");
    },
    async load(): Promise<DecisionStoreState> {
      const sequence = ++loadSequence;
      const scope = await ownerScope();
      if (!scope.verified) return scopedState(scope, "local", "オフラインです。最後に確認した所有者の退避のみ表示します。未割当の退避は後から自動送信しません。");
      try {
        await recover(scope);
        const response = await call(scope), incoming = response.records ?? [];
        const conflicts = new Set<string>();
        await mutate(scope, (value) => {
          const localCounts = recordIdCounts(value.records), serverCounts = recordIdCounts(incoming);
          for (const record of incoming) {
            if (localCounts.get(record.input.id)! > 1 || serverCounts.get(record.input.id)! > 1) {
              conflicts.add("同じIDの記録が端末またはサーバー応答に複数あります。そのIDは保護し正本一致を未確認とします。");
              continue;
            }
            try { merge(value, record); }
            catch (error) {
              if (!(error instanceof DecisionStoreConflictError)) throw error;
              conflicts.add(error.message);
            }
          }
        });
        return scopedState(scope, conflicts.size ? "local" : "server", conflicts.size ? [...conflicts].join(" ") : null, sequence === loadSequence ? incoming : []);
      } catch (error) {
        if (error instanceof DecisionOwnerChangedError) throw error;
        check(scope);
        return scopedState(scope, "local", reason(error));
      }
    },
    async create(input: DecisionRecordInput): Promise<DecisionStoreState> {
      if (!validateDecisionRecord(input)) throw new Error("記録の形式が不正です。"); const scope = await ownerScope();
      const payload = !scope.verified && input.origin === "online-attempt" ? { ...input, origin: "local-created" as const } : input;
      await mutate(scope, (v) => { if (v.records.some((r) => r.input.id === input.id)) throw new DecisionStoreConflictError("端末に作成済みです。同期を再試行してください。"); v.records.push({ input: payload, receipt: null, amendments: [] }); v.creates.push(input.id); });
      if (!scope.verified) return scopedState(scope, "local", "オフラインの端末記録です。サーバー時刻は未確認です。");
      try { await save(scope, payload, "direct"); return scopedState(scope, "server", null); }
      catch (error) { if (error instanceof DecisionOwnerChangedError) throw error; check(scope); return scopedState(scope, "local", reason(error)); }
    },
    async append(input: DecisionAmendmentInput): Promise<DecisionStoreState> {
      if (!validateDecisionAmendment(input)) throw new Error("追記の形式が不正です。"); const scope = await ownerScope();
      await mutate(scope, (v) => { const record = v.records.find((r) => r.input.id === input.recordId); if (!record) throw new Error("この所有者の元記録がありません。"); if (record.amendments.some((a) => a.id === input.id)) throw new DecisionStoreConflictError("追記済みです。"); record.amendments.push({ ...input, serverAppendedAt: null }); v.amendments.push({ recordId: input.recordId, id: input.id }); });
      if (!scope.verified) return scopedState(scope, "local", "追記を端末に退避しました。");
      try { await recover(scope); return scopedState(scope, "server", null); } catch (error) { if (error instanceof DecisionOwnerChangedError) throw error; check(scope); return scopedState(scope, "local", reason(error)); }
    },
  };
}
