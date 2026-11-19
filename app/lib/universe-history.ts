import { isDecisionDate, marketToday, type DecisionMarket } from "./decision-context";
import { yahooSymbolFromTicker } from "./instrument-resolver";

export const UNIVERSE_HISTORY_VERSION = "uh-v1.1";
export const HISTORY_STORAGE_PREFIX = "sa:universe-history:v1:";
export type CompositionScope = "current" | "imported";
/** Reference only: it does not change S03/S04's same-instrument path cohort. */
export interface UniverseHistoryReference { composition: CompositionScope; compositionId?: string }
export type UniverseExitReason = "active" | "index-drop" | "code-change" | "merger" | "bankruptcy" | "delisted" | "suspended" | "unknown";
export interface UniverseHistoryRecord {
  recordId: string;
  eventId: string;
  revision: number;
  companyId: string;
  securityId: string;
  ticker: string;
  name: string;
  from: string;
  to: string | null;
  reason: UniverseExitReason;
  publishedAt: string | null;
  revisedAt: string | null;
  /** User-supplied evidence for the exact ticker/security/interval. Never inferred from code alone. */
  priceIdentityBasis: string | null;
  terminal: { status: "unknown" | "documented"; value: number | null; currency: string | null; basis: string | null; source: string | null; publishedAt: string | null };
}
export interface UniverseHistoryData {
  version: 1;
  id: string;
  label: string;
  market: DecisionMarket;
  source: { name: string; url: string; rights: string; retrievedAt: string };
  coverage: { from: string; to: string; completeness: "partial" | "claimed-complete"; expectedCompanies: number | null; notes: string };
  records: UniverseHistoryRecord[];
}
export interface ImportedUniverseHistory { data: UniverseHistoryData; contentId: string; raw: string; rawBytesBase64?: string; byteSource?: "bytes" | "legacy-text"; format: "json" | "csv"; fileName: string; importedAt: string }
export interface HistorySelection {
  date: string;
  members: UniverseHistoryRecord[];
  exclusions: { recordId: string; companyId: string; ticker: string; reason: string }[];
  knownRecords: UniverseHistoryRecord[];
  /** All published latest alternatives, including contradictory or already-closed events. */
  latestRecords: UniverseHistoryRecord[];
  companyCount: number;
  confirmedCompanyIds: string[];
  unknownCompanyIds: string[];
  /** Later evidence constrains API identity only; it never removes historical membership. */
  priceExclusions: { recordId: string; companyId: string; ticker: string; reason: string }[];
  outsideCoverage: boolean;
  unknownPublication: number;
  futurePublication: number;
  duplicateRows: number;
}
const reasons: UniverseExitReason[] = ["active", "index-drop", "code-change", "merger", "bankruptcy", "delisted", "suspended", "unknown"];
const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const str = (v: unknown): string => typeof v === "string" ? v.trim() : "";
const nullable = (v: unknown): string | null => v === null || v === undefined || v === "" ? null : str(v) || null;
const timestamp = (v: unknown): boolean => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(Date.parse(v)) && isDecisionDate(v.slice(0, 10));

/** Strict, atomic validation: one invalid row prevents replacing an existing import. Prices are not accepted. */
export function validateUniverseHistory(input: unknown): { data: UniverseHistoryData | null; errors: string[] } {
  const v = object(input), source = object(v.source), coverage = object(v.coverage);
  const errors: string[] = [];
  if (v.version !== 1) errors.push("versionは1が必要です。");
  for (const key of ["id", "label"]) if (!str(v[key])) errors.push(`${key}が必要です。`);
  if (!["JP", "US", "UTC"].includes(str(v.market))) errors.push("marketはJP/US/UTCです。");
  for (const key of ["name", "url", "rights"]) if (!str(source[key])) errors.push(`source.${key}が必要です。`);
  if (!timestamp(source.retrievedAt)) errors.push("source.retrievedAtは時差付き日時が必要です。");
  if (!isDecisionDate(str(coverage.from)) || !isDecisionDate(str(coverage.to)) || str(coverage.from) > str(coverage.to)) errors.push("収録範囲の日付が不正です。");
  if (!["partial", "claimed-complete"].includes(str(coverage.completeness))) errors.push("coverage.completenessはpartial/claimed-completeです。");
  if (coverage.expectedCompanies !== null && (!Number.isInteger(coverage.expectedCompanies) || Number(coverage.expectedCompanies) < 1)) errors.push("expectedCompaniesは正の整数またはnullです。");
  if (!str(coverage.notes)) errors.push("coverage.notesに収録範囲と欠落を記載してください。");
  if (!Array.isArray(v.records) || !v.records.length || v.records.length > 4000) errors.push("recordsは1〜4000行です。");
  const ids = new Set<string>();
  const records: UniverseHistoryRecord[] = [];
  for (const [index, raw] of (Array.isArray(v.records) ? v.records : []).entries()) {
    const row = object(raw), terminal = object(row.terminal), prefix = `行${index + 1}: `;
    for (const key of ["recordId", "eventId", "companyId", "securityId", "ticker", "name"]) if (!str(row[key])) errors.push(prefix + `${key}が必要です。`);
    if (ids.has(str(row.recordId))) errors.push(prefix + "recordIdが重複しています。");
    ids.add(str(row.recordId));
    if (!Number.isInteger(row.revision) || Number(row.revision) < 1) errors.push(prefix + "revisionは1以上の整数です。");
    if (!/^[A-Z0-9][A-Z0-9.^=-]{0,31}$/i.test(str(row.ticker))) errors.push(prefix + "tickerが不正です。");
    if (!isDecisionDate(str(row.from)) || (row.to !== null && (!isDecisionDate(str(row.to)) || str(row.to) <= str(row.from)))) errors.push(prefix + "区間は有効日[from,to)で、toはnullまたはfromより後です。");
    if (!reasons.includes(row.reason as UniverseExitReason) || ((row.reason === "active") !== (row.to === null))) errors.push(prefix + "reason/toが不正です。");
    for (const key of ["publishedAt", "revisedAt"]) if (row[key] !== null && !timestamp(row[key])) errors.push(prefix + `${key}は時差付き日時またはnullです。`);
    if (row.revision === 1 && row.revisedAt !== null) errors.push(prefix + "初版のrevisedAtはnullです。");
    if (Number(row.revision) > 1 && row.revisedAt === null) errors.push(prefix + "訂正版にはrevisedAtが必要です。");
    if (timestamp(row.publishedAt) && timestamp(row.revisedAt) && Date.parse(str(row.revisedAt)) < Date.parse(str(row.publishedAt))) errors.push(prefix + "訂正公開は初回公表より前にできません。");
    if (row.priceIdentityBasis !== null && !str(row.priceIdentityBasis)) errors.push(prefix + "priceIdentityBasisは根拠文字列またはnullです。");
    if (!["unknown", "documented"].includes(str(terminal.status))) errors.push(prefix + "terminal.statusはunknown/documentedです。");
    if (terminal.status === "unknown" && terminal.value !== null) errors.push(prefix + "未知の終端値はnullです。");
    if (terminal.status === "documented" && (typeof terminal.value !== "number" || !Number.isFinite(terminal.value) || terminal.value < 0 || !str(terminal.currency) || !str(terminal.basis) || !str(terminal.source) || !timestamp(terminal.publishedAt))) errors.push(prefix + "既知終端には0以上の実値・通貨・株数/調整基準・出典・公表日時が必要です。");
    if (terminal.publishedAt !== null && !timestamp(terminal.publishedAt)) errors.push(prefix + "終端公表日時が不正です。");
    for (const published of [row.publishedAt, row.revisedAt, terminal.publishedAt]) {
      if (timestamp(published) && timestamp(source.retrievedAt) && Date.parse(str(published)) > Date.parse(str(source.retrievedAt))) errors.push(prefix + "公表・訂正・終端公表が原本の取得日時より後です。取得時点の内容として矛盾しています。");
    }
    if (["prices", "close", "open", "delistedPrices"].some((key) => Object.hasOwn(row, key)) || Object.hasOwn(v, "prices")) errors.push(prefix + "価格経路は取込対象外です。日足は/api/stockを使用します。");
    records.push({ recordId: str(row.recordId), eventId: str(row.eventId), revision: Number(row.revision), companyId: str(row.companyId), securityId: str(row.securityId), ticker: (yahooSymbolFromTicker(str(row.ticker)) ?? str(row.ticker)).toUpperCase(), name: str(row.name), from: str(row.from), to: nullable(row.to), reason: row.reason as UniverseExitReason, publishedAt: nullable(row.publishedAt), revisedAt: nullable(row.revisedAt), priceIdentityBasis: nullable(row.priceIdentityBasis), terminal: { status: terminal.status as "unknown" | "documented", value: terminal.value as number | null, currency: nullable(terminal.currency), basis: nullable(terminal.basis), source: nullable(terminal.source), publishedAt: nullable(terminal.publishedAt) } });
  }
  return { errors, data: errors.length ? null : { version: 1, id: str(v.id), label: str(v.label), market: v.market as DecisionMarket, source: { name: str(source.name), url: str(source.url), rights: str(source.rights), retrievedAt: str(source.retrievedAt) }, coverage: { from: str(coverage.from), to: str(coverage.to), completeness: coverage.completeness as "partial" | "claimed-complete", expectedCompanies: coverage.expectedCompanies as number | null, notes: str(coverage.notes) }, records } };
}

function csvRows(raw: string): string[][] {
  const rows: string[][] = [], row: string[] = [];
  let cell = "", quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') { if (quoted && raw[i + 1] === '"') { cell += '"'; i++; } else if (quoted || !cell) quoted = !quoted; else throw new Error("CSVの引用符が不正です。"); }
    else if (c === "," && !quoted) { row.push(cell); cell = ""; }
    else if ((c === "\n" || c === "\r") && !quoted) { if (c === "\r" && raw[i + 1] === "\n") i++; row.push(cell); if (row.some((x) => x.trim())) rows.push([...row]); row.length = 0; cell = ""; }
    else cell += c;
  }
  if (quoted) throw new Error("CSVの引用符が閉じていません。");
  row.push(cell); if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}
export const HISTORY_CSV_FIELDS = ["id", "label", "market", "sourceName", "sourceUrl", "rights", "retrievedAt", "coverageFrom", "coverageTo", "completeness", "expectedCompanies", "coverageNotes", "recordId", "eventId", "revision", "companyId", "securityId", "ticker", "name", "from", "to", "reason", "publishedAt", "revisedAt", "priceIdentityBasis", "terminalStatus", "terminalValue", "terminalCurrency", "terminalBasis", "terminalSource", "terminalPublishedAt"] as const;
export function parseUniverseHistory(raw: string, format: "csv" | "json"): ReturnType<typeof validateUniverseHistory> {
  try {
    if (raw.length > 2_000_000) throw new Error("取込上限は200万文字です。");
    if (format === "json") return validateUniverseHistory(JSON.parse(raw.replace(/^\uFEFF/, "")));
    const [headers, ...rows] = csvRows(raw.replace(/^\uFEFF/, ""));
    if (!headers || HISTORY_CSV_FIELDS.some((h) => !headers.includes(h)) || new Set(headers).size !== headers.length) throw new Error("CSVヘッダが不足または重複しています。雛形を使ってください。");
    if (headers.some((h) => !HISTORY_CSV_FIELDS.includes(h as typeof HISTORY_CSV_FIELDS[number]))) throw new Error("未対応のCSV列があります。価格列は取り込めません。");
    const values = rows.map((cells) => { if (cells.length !== headers.length) throw new Error("CSV列数が一致しません。"); return Object.fromEntries(headers.map((h, i) => [h, cells[i].trim()])); });
    const first = values[0]; if (!first) throw new Error("CSVが空です。");
    for (const row of values) for (const key of HISTORY_CSV_FIELDS.slice(0, 12)) if (row[key] !== first[key]) throw new Error("CSV内のデータセット出典・収録範囲は全行で一致させてください。");
    return validateUniverseHistory({ version: 1, id: first.id, label: first.label, market: first.market, source: { name: first.sourceName, url: first.sourceUrl, rights: first.rights, retrievedAt: first.retrievedAt }, coverage: { from: first.coverageFrom, to: first.coverageTo, completeness: first.completeness, expectedCompanies: first.expectedCompanies ? Number(first.expectedCompanies) : null, notes: first.coverageNotes }, records: values.map((r) => ({ recordId: r.recordId, eventId: r.eventId, revision: Number(r.revision), companyId: r.companyId, securityId: r.securityId, ticker: r.ticker, name: r.name, from: r.from, to: r.to || null, reason: r.reason, publishedAt: r.publishedAt || null, revisedAt: r.revisedAt || null, priceIdentityBasis: r.priceIdentityBasis || null, terminal: { status: r.terminalStatus, value: r.terminalValue ? Number(r.terminalValue) : null, currency: r.terminalCurrency || null, basis: r.terminalBasis || null, source: r.terminalSource || null, publishedAt: r.terminalPublishedAt || null } })) });
  } catch (error) { return { data: null, errors: [error instanceof Error ? error.message : "ファイル形式が不正です。"] }; }
}
export function encodeHistoryBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
export function decodeHistoryBytes(base64: string): Uint8Array {
  if (base64.length > 2_666_668 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) throw new Error("保存した原本バイトの形式が不正です。");
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}
export function originalHistoryBytes(imported: ImportedUniverseHistory): Uint8Array {
  return imported.rawBytesBase64 !== undefined ? decodeHistoryBytes(imported.rawBytesBase64) : new TextEncoder().encode(imported.raw);
}
/** File callers must supply bytes. String input remains compatible with ordinary pre-existing v1 saves. */
export async function importUniverseHistory(input: string | Uint8Array, format: "csv" | "json", fileName: string, now = new Date()): Promise<ImportedUniverseHistory> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  if (bytes.length > 2_000_000) throw new Error("原本バイトの上限は2MBです。");
  let raw: string;
  try { raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error("UTF-8以外のファイルは取り込めません。原本を保持したままUTF-8の別ファイルを用意してください。"); }
  const parsed = parseUniverseHistory(raw, format);
  if (!parsed.data) throw new Error(parsed.errors.slice(0, 12).join(" "));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return { data: parsed.data, contentId: Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(""), raw, rawBytesBase64: encodeHistoryBytes(bytes), byteSource: typeof input === "string" ? "legacy-text" : "bytes", format, fileName, importedAt: now.toISOString() };
}

/** Select published revisions first. Terminal evidence never selects membership or comparison candidates. */
export function selectHistoryMembership(data: UniverseHistoryData, date: string): HistorySelection {
  const out: HistorySelection = { date, members: [], exclusions: [], knownRecords: [], latestRecords: [], companyCount: 0, confirmedCompanyIds: [], unknownCompanyIds: [], priceExclusions: [], outsideCoverage: !isDecisionDate(date) || date < data.coverage.from || date > data.coverage.to, unknownPublication: 0, futurePublication: 0, duplicateRows: 0 };
  const events = new Map<string, UniverseHistoryRecord[]>();
  for (const r of data.records) {
    const publication = r.revision > 1 ? r.revisedAt : r.publishedAt;
    if (!publication || !r.publishedAt) { out.unknownPublication++; continue; }
    if (marketToday(data.market, new Date(publication)) > date || marketToday(data.market, new Date(r.publishedAt)) > date) { out.futurePublication++; continue; }
    const group = events.get(r.eventId) ?? []; group.push(r); events.set(r.eventId, group);
  }
  const selected: UniverseHistoryRecord[] = [];
  const certainConflictCompanies = new Set<string>(), uncertainCompanies = new Set<string>(), blockedCompanies = new Set<string>();
  const isActive = (r: UniverseHistoryRecord) => r.from <= date && (!r.to || date < r.to);
  for (const group of events.values()) {
    const latest = Math.max(...group.map((r) => r.revision)), rows = group.filter((r) => r.revision === latest);
    out.latestRecords.push(...rows);
    if (rows.length !== 1) {
      const meaning = (r: UniverseHistoryRecord) => JSON.stringify([r.companyId, r.securityId, r.ticker, r.from, r.to, r.reason, r.priceIdentityBasis]);
      if (new Set(rows.map(meaning)).size === 1) { selected.push(...rows); continue; }
      const possibleRows = rows.filter(isActive), possible = possibleRows.length > 0, companies = new Set(possibleRows.map((r) => r.companyId));
      if (possible) {
        const certain = rows.every(isActive) && companies.size === 1;
        for (const id of companies) { blockedCompanies.add(id); if (certain) certainConflictCompanies.add(id); else uncertainCompanies.add(id); }
        for (const r of possibleRows) out.exclusions.push({ recordId: r.recordId, companyId: r.companyId, ticker: r.ticker, reason: certain ? "同一イベント・版の証券が競合。在籍会社は確定、算出証券は不明" : "同一イベント・版で在籍の真偽が競合。在籍自体が不明（確定分母に含めない）" });
      }
      continue;
    }
    selected.push(rows[0]);
  }
  out.knownRecords = selected;
  if (out.outsideCoverage) return out;
  const byCompany = new Map<string, UniverseHistoryRecord[]>();
  for (const r of selected) if (r.from <= date && (!r.to || date < r.to)) { const rows = byCompany.get(r.companyId) ?? []; rows.push(r); byCompany.set(r.companyId, rows); }
  out.confirmedCompanyIds = [...new Set([...byCompany.keys(), ...certainConflictCompanies])];
  out.companyCount = out.confirmedCompanyIds.length;
  out.unknownCompanyIds = [...uncertainCompanies].filter((id) => !out.confirmedCompanyIds.includes(id));
  for (const row of out.exclusions) if (uncertainCompanies.has(row.companyId) && out.confirmedCompanyIds.includes(row.companyId)) row.reason = "同一イベント・版で在籍が競合。別イベントで会社在籍は確定、証券選択が曖昧（会社は1社として確定分母に含む）";
  for (const [companyId, rows] of byCompany) {
    if (blockedCompanies.has(companyId)) continue; // Independent evidence can confirm membership without resolving the competing security.
    // Only exactly equal meaning is de-duplicated; overlapping unequal boundaries may encode conflicting history.
    const key = (r: UniverseHistoryRecord) => JSON.stringify([r.securityId, r.ticker, r.from, r.to, r.reason, r.priceIdentityBasis]);
    const distinct = new Map(rows.map((r) => [key(r), r]));
    out.duplicateRows += rows.length - distinct.size;
    if (distinct.size > 1) { for (const r of distinct.values()) out.exclusions.push({ recordId: r.recordId, companyId: r.companyId, ticker: r.ticker, reason: "同一会社の証券・コード・区間が競合（暗黙に連結しない）" }); }
    else out.members.push([...distinct.values()][0]);
  }
  // One code can identify different securities over time. Without a validated API security identifier, reject it.
  const identities = new Map<string, Set<string>>();
  for (const r of data.records) { const set = identities.get(r.ticker) ?? new Set(); set.add(`${r.companyId}\u0000${r.securityId}`); identities.set(r.ticker, set); }
  for (const r of out.members) if ((identities.get(r.ticker)?.size ?? 0) > 1) out.priceExclusions.push({ recordId: r.recordId, companyId: r.companyId, ticker: r.ticker, reason: "後日判明分を含むコード再利用・別証券の可能性：当時の在籍は保持するが、現在のAPI価格の証券対応を保証できない" });
  return out;
}

export interface HistoricalTargetIdentity {
  state: "identified" | "outside" | "unidentified";
  companyId: string | null;
  securityId: string | null;
  priceUsable: boolean;
  reason: string;
  record?: UniverseHistoryRecord;
}
/** Resolve the code at the basis date before considering older aliases. Later reuse only constrains API identity. */
export function resolveHistoryTarget(data: UniverseHistoryData, selection: HistorySelection, ticker: string): HistoricalTargetIdentity {
  const latest = selection.latestRecords.filter((r) => r.ticker === ticker);
  const active = latest.filter((r) => r.from <= selection.date && (!r.to || selection.date < r.to));
  const codeRecords = data.records.filter((r) => r.ticker === ticker);
  const identities = new Set(codeRecords.map((r) => `${r.companyId}\u0000${r.securityId}`));
  const codeCompanies = new Set(codeRecords.map((r) => r.companyId));
  const companies = new Set(active.map((r) => r.companyId));
  if (companies.size === 1) {
    const companyId = active[0].companyId;
    const chosen = selection.members.find((r) => r.companyId === companyId && r.ticker === ticker);
    const priceUsable = !!chosen?.priceIdentityBasis && identities.size === 1;
    const reason = identities.size > 1 ? "対象コードの再利用があり、現在のAPI価格を基準日の証券と照合できません。対象会社は基準日の有効区間から識別し、比較の現在値・百分位は不明です。"
      : !chosen ? "対象会社は識別できますが、基準日の対象証券・区間を一意に選べません。比較の現在値・百分位は不明です。"
      : !chosen.priceIdentityBasis ? "対象会社は識別できますが、API価格と対象証券の対応根拠が未申告です。比較の現在値・百分位は不明です。"
      : "対象会社・証券を基準日の有効区間で識別。価格対応根拠は原本の申告です。";
    return { state: "identified", companyId, securityId: chosen?.securityId ?? null, priceUsable, reason, record: chosen };
  }
  if (companies.size > 1) return { state: "unidentified", companyId: null, securityId: null, priceUsable: false, reason: "同じ対象コードに複数会社の基準日在籍があり対象会社を識別できません。構成外とは扱わず、比較の現在値・百分位は不明です。" };
  const historicalCompanies = new Set(latest.map((r) => r.companyId));
  if (codeCompanies.size > 1 || historicalCompanies.size > 1 || (data.records.some((r) => r.ticker === ticker) && !latest.length)) return { state: "unidentified", companyId: null, securityId: null, priceUsable: false, reason: "対象コードの基準日の会社・証券を公表済み情報から識別できません。構成外と識別不明を区別し、比較の現在値・百分位は不明です。" };
  return { state: "outside", companyId: historicalCompanies.size === 1 ? [...historicalCompanies][0] : null, securityId: null, priceUsable: !latest.length && identities.size <= 1, reason: latest.length ? "対象証券は基準日の取込構成では在籍外です。過去コードの価格を現証券へ置き換えず、比較の現在値・百分位は不明です。" : "対象は取込構成の在籍として確認されていません（構成外・未収録）。対象API指標は構成の証券照合を保証するものではありません。" };
}

export interface HistoryTerminalAssessment {
  companyId: string; securityId: string; effectiveDate: string;
  status: "documented" | "unknown" | "conflicting" | "incomparable";
  value: number | null; currency: string | null; basis: string | null;
  sources: string[]; recordIds: string[];
}
/** Counts use (company, security, effective exit date); event IDs and company/security totals are separate. */
export function historyExitSummary(data: UniverseHistoryData, selection: HistorySelection) {
  const counts = Object.fromEntries(reasons.map((reason) => [reason, 0])) as Record<UniverseExitReason, number>;
  const sourceEvents = new Map<string, UniverseHistoryRecord[]>();
  for (const r of selection.latestRecords) { const rows = sourceEvents.get(r.eventId) ?? []; rows.push(r); sourceEvents.set(r.eventId, rows); }
  const exits = new Map<string, UniverseHistoryRecord[]>();
  let reportedEventCount = 0, ambiguousExitEvents = 0;
  for (const rows of sourceEvents.values()) {
    if (!rows.every((r) => r.to && r.to <= selection.date)) continue;
    reportedEventCount++;
    const keys = new Set(rows.map((r) => JSON.stringify([r.companyId, r.securityId, r.to])));
    if (keys.size > 1) { ambiguousExitEvents++; continue; }
    const key = [...keys][0], prior = exits.get(key) ?? []; prior.push(...rows); exits.set(key, prior);
  }
  let unknownTerminal = 0, documentedTerminal = 0, laterTerminal = 0, conflictingTerminal = 0, incomparableTerminal = 0;
  const companies = new Set<string>(), securities = new Set<string>(), terminals: HistoryTerminalAssessment[] = [];
  for (const rows of exits.values()) {
    const first = rows[0]; companies.add(first.companyId); securities.add(JSON.stringify([first.companyId, first.securityId]));
    const reasonSet = new Set(rows.map((r) => r.reason)), reason = reasonSet.size === 1 ? first.reason : "unknown";
    counts[reason]++;
    if (!["merger", "bankruptcy", "delisted", "unknown"].includes(reason)) continue;
    // Publication gating precedes value comparison. Later evidence cannot turn a past known value into a conflict.
    const available = rows.filter((r) => r.terminal.status === "documented" && r.terminal.publishedAt && marketToday(data.market, new Date(r.terminal.publishedAt)) <= selection.date);
    const units = new Set(available.map((r) => JSON.stringify([r.terminal.currency, r.terminal.basis])));
    const values = new Set(available.map((r) => JSON.stringify([r.terminal.value, r.terminal.currency, r.terminal.basis])));
    const assessment: HistoryTerminalAssessment = { companyId: first.companyId, securityId: first.securityId, effectiveDate: first.to!, status: "unknown", value: null, currency: null, basis: null, sources: [...new Set(available.map((r) => r.terminal.source!))].sort(), recordIds: available.map((r) => r.recordId).sort() };
    if (!available.length) { unknownTerminal++; if (rows.some((r) => r.terminal.status === "documented")) laterTerminal++; }
    else if (units.size > 1) { assessment.status = "incomparable"; incomparableTerminal++; unknownTerminal++; }
    else if (values.size > 1) { assessment.status = "conflicting"; conflictingTerminal++; unknownTerminal++; }
    else { assessment.status = "documented"; assessment.value = available[0].terminal.value; assessment.currency = available[0].terminal.currency; assessment.basis = available[0].terminal.basis; documentedTerminal++; }
    terminals.push(assessment);
  }
  return { counts, unknownTerminal, documentedTerminal, laterTerminal, conflictingTerminal, incomparableTerminal, exitCompanies: companies.size, exitSecurities: securities.size, exitEvents: exits.size, reportedEventCount, ambiguousExitEvents, terminals };
}
