// /today の保存層: 基準・確認の履歴・現金（設計書 docs/today-screen-design.md §9・§3.1）。
//
// 方針:
// - 読み出しは壊れた値で落ちない。JSON として読めない・version が違う・形が合わないときは
//   null（履歴は空配列）を返す。形の検証は手書きの型ガードで行う（キャストで通さない）。
// - 書き込みは明示的な save / append / setCash のときだけ。読み出しの途中で既存の値を直さない。
// - 履歴に壊れた値が入っているときの appendLog は**例外にする**。空配列として追記すると、
//   読めなかった過去の履歴を黙って上書きして消すことになるからである。
// - 保存先は注入できる（createTodayStore）。既定はブラウザの localStorage で、
//   SSR（typeof window === "undefined"）や localStorage にアクセスできない環境では、
//   読みは null / 空配列、書きは何もしない（保存せずに値だけ返す）。
// - 時刻は引数の now からだけ取る。この中で Date.now() を呼ばない。
// - 既存の `stock-analysis-portfolio-snapshot`（/portfolio の差分基準）には触らない。

import { LIGHT_KEYS, type LightKey } from "./derisk-rule";
import {
  TODAY_BRIEF_VERSION,
  type ReviewTriggeredStatus,
  type Stage,
  type TodayBaseline,
  type TodayBaselineState,
  type TodayChange,
  type TodayLogEntry,
  type TodayVerdict,
} from "./today-types";

export const TODAY_BASELINE_KEY = "sa:today-baseline:v1";
export const TODAY_LOG_KEY = "sa:today-log:v1";
export const PORTFOLIO_CASH_KEY = "sa:portfolio-cash:v1";

/**
 * 確認の履歴の上限件数。超えたら**古い方から**落とす。
 * 毎営業日1回押しても約8年分あり、localStorage の容量（数MB）に対して十分小さい。
 * 落とした分は端末から消える（前向きの記録としては元々数えない。設計書 §9.2）。
 */
export const TODAY_LOG_LIMIT = 2000;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** 現金（円）。`sa:portfolio-cash:v1` の中身。 */
export interface PortfolioCash {
  yen: number;
  /** 端末の時刻（ISO）。 */
  updatedAt: string;
}

/** 読み出しの結果。error は「無い」と「壊れていて読めない」を画面で区別するため。 */
export interface StoredRead<T> {
  value: T;
  /** 保存値はあるが読めなかった理由。値が無い・読めたときは null。 */
  error: string | null;
}

/** 保存先へ書けなかった（容量・設定）。保存できたとは扱わない。 */
export class TodayStorageError extends Error {}

// ───────────────────────── 型ガード ─────────────────────────

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNonEmptyStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isIsoTime = (v: unknown): v is string => isNonEmptyStr(v) && Number.isFinite(Date.parse(v));
const own = (o: Obj, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STAGES: readonly Stage[] = ["normal", "high", "extreme"];
const VERDICTS: readonly TodayVerdict[] = ["no-change", "review", "undetermined", "no-baseline"];

const isStage = (v: unknown): v is Stage => isStr(v) && (STAGES as readonly string[]).includes(v);
const isStageOrNull = (v: unknown): v is Stage | null => v === null || isStage(v);
const isLightKey = (v: unknown): v is LightKey => isStr(v) && (LIGHT_KEYS as readonly string[]).includes(v);
const isLightKeys = (v: unknown): v is LightKey[] => Array.isArray(v) && v.every(isLightKey);
const isReviewStatus = (v: unknown): v is ReviewTriggeredStatus => v === "suspected-change" || v === "deadline";

export function isTodayBaselineState(v: unknown): v is TodayBaselineState {
  if (!isObj(v)) return false;
  if (!isNonEmptyStr(v.decisionDate) || !isStr(v.holdingsKey)) return false;
  if (!isObj(v.tickers)) return false;
  for (const [ticker, row] of Object.entries(v.tickers)) {
    if (!ticker || ticker === "__proto__" || !isObj(row) || typeof row.holding !== "boolean" || !isLightKeys(row.lit)) return false;
  }
  // volStage / corrStage は null を許すが、キー自体が無いのは形の違い。
  if (!own(v, "volStage") || !isStageOrNull(v.volStage)) return false;
  if (!own(v, "corrStage") || !isStageOrNull(v.corrStage)) return false;
  // 旧形式（記録の id の配列）は読めない基準として扱う。到達の種類が無いと、期限到達 → 前提変化の疑い を出せない。
  if (!isObj(v.reviewTriggered)) return false;
  for (const [id, status] of Object.entries(v.reviewTriggered)) {
    if (!id || id === "__proto__" || !isReviewStatus(status)) return false;
  }
  return true;
}

export function isTodayBaseline(v: unknown): v is TodayBaseline {
  // briefVersion は任意の正の整数を読める形とする。現在の版と違う基準は、計算層が比較に使わず理由を出す
  // （ここで捨てると「基準が無い」と区別できなくなる）。briefVersion の無い旧形式は読めない基準。
  return isObj(v) && v.version === 1 && Number.isInteger(v.briefVersion) && (v.briefVersion as number) >= 1 && isIsoTime(v.ackAt) && isTodayBaselineState(v);
}

export function isTodayChange(v: unknown): v is TodayChange {
  if (!isObj(v)) return false;
  switch (v.kind) {
    case "derisk-holding":
      return isNonEmptyStr(v.ticker) && typeof v.from === "boolean" && typeof v.to === "boolean";
    case "derisk-lights":
      return isNonEmptyStr(v.ticker) && isLightKeys(v.from) && isLightKeys(v.to);
    case "vol-stage":
    case "corr-stage":
      return isStage(v.from) && isStage(v.to);
    case "review-condition":
      return isNonEmptyStr(v.ticker) && isNonEmptyStr(v.recordId) && isReviewStatus(v.status) && own(v, "from") && (v.from === null || isReviewStatus(v.from));
    default:
      return false;
  }
}

export function isTodayLogEntry(v: unknown): v is TodayLogEntry {
  if (!isObj(v)) return false;
  if (!isIsoTime(v.ackAt) || !isStr(v.decisionDate)) return false;
  if (!isStr(v.verdict) || !(VERDICTS as readonly string[]).includes(v.verdict)) return false;
  if (!Array.isArray(v.changes) || !v.changes.every(isTodayChange)) return false;
  if (v.action !== "none" && v.action !== "changed") return false;
  // id は T4 以降のエントリだけが持つ（旧いエントリには無い）。持つなら UUID。
  if (v.id !== undefined && !(isStr(v.id) && UUID_RE.test(v.id))) return false;
  return v.note === undefined || isStr(v.note);
}

/** 現金として保存してよい値か。負数・NaN・無限大は拒否する（0 円は許す）。 */
export function isValidCashYen(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

export function isPortfolioCash(v: unknown): v is PortfolioCash {
  return isObj(v) && isValidCashYen(v.yen) && isIsoTime(v.updatedAt);
}

// ───────────────────────── 読み書きの共通部 ─────────────────────────

const UNREADABLE = "保存されている値の形式が読めません。既存の値は変更していません。";

/** raw が無ければ value=fallback・error=null。読めなければ value=fallback・error=理由。 */
function readJson<T>(storage: StorageLike | null, key: string, guard: (v: unknown) => v is T, fallback: T, normalize: (v: unknown) => unknown = (v) => v): StoredRead<T> {
  if (!storage) return { value: fallback, error: null };
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return { value: fallback, error: "端末の保存領域を読めません。" };
  }
  if (raw === null) return { value: fallback, error: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { value: fallback, error: UNREADABLE };
  }
  const value = normalize(parsed);
  return guard(value) ? { value, error: null } : { value: fallback, error: UNREADABLE };
}

/**
 * 旧形式（brief v1）の履歴の review-condition は from を持たない。v1 は「基準で到達していなかった記録が
 * 到達した」ときだけこの変化を出していたので、from: null（基準では未到達）と読むのが元の意味と一致する。
 * 読み出した値を直すだけで、保存値は書き換えない（次の追記のときに新しい形で書かれる）。
 */
function normalizeLegacyLog(v: unknown): unknown {
  if (!Array.isArray(v)) return v;
  return v.map((e) => {
    if (!isObj(e) || !Array.isArray(e.changes)) return e;
    return { ...e, changes: e.changes.map((c) => (isObj(c) && c.kind === "review-condition" && !own(c, "from") ? { ...c, from: null } : c)) };
  });
}

function write(storage: StorageLike | null, key: string, value: unknown): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    throw new TodayStorageError("端末の保存容量・保存設定により保存できませんでした。保存できたとは扱いません。");
  }
}

function isoOf(now: Date): string {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new RangeError("時刻が不正です。");
  return now.toISOString();
}

const isLogArray = (v: unknown): v is TodayLogEntry[] => Array.isArray(v) && v.every(isTodayLogEntry);

// ───────────────────────── 保存層 ─────────────────────────

export interface TodayStore {
  /** 基準。無い・読めないときは null。 */
  getBaseline(): TodayBaseline | null;
  /** 基準の読み出し。壊れているときは error に理由が入る（基準が無いのと区別する）。 */
  readBaseline(): StoredRead<TodayBaseline | null>;
  /**
   * 「確認した」で現在の状態を基準として保存する。ackAt は now から取り、briefVersion は TODAY_BRIEF_VERSION。
   * 既存の基準が読めない（旧形式・壊れた値・保存領域を読めない）ときは TodayStorageError にして上書きしない。
   * 画面で置き換えてよいと確かめたときだけ opts.replaceUnreadable を true にする。
   */
  saveBaseline(state: TodayBaselineState, now: Date, opts?: { replaceUnreadable?: boolean }): TodayBaseline;
  /** 確認の履歴（古い順）。無い・読めないときは空配列。 */
  getLog(): TodayLogEntry[];
  readLog(): StoredRead<TodayLogEntry[]>;
  /** 履歴の末尾に1件足し、足した後の履歴を返す。既存の履歴が読めないときは例外（上書きしない）。 */
  appendLog(entry: TodayLogEntry): TodayLogEntry[];
  /** 現金。無い・読めないときは null。 */
  getCash(): PortfolioCash | null;
  readCash(): StoredRead<PortfolioCash | null>;
  /** 現金を保存する。null は未入力に戻す（キーを消す）。負数・NaN・無限大は RangeError で拒否する。 */
  setCash(yen: number | null, now: Date): PortfolioCash | null;
}

/** 保存先を注入した保存層。storage が null なら読みは空、書きは何もしない。 */
export function createTodayStore(storage: StorageLike | null): TodayStore {
  const readBaseline = () =>
    readJson<TodayBaseline | null>(storage, TODAY_BASELINE_KEY, (v): v is TodayBaseline => isTodayBaseline(v), null);
  const readLog = () => readJson<TodayLogEntry[]>(storage, TODAY_LOG_KEY, isLogArray, [], normalizeLegacyLog);
  const readCash = () =>
    readJson<PortfolioCash | null>(storage, PORTFOLIO_CASH_KEY, (v): v is PortfolioCash => isPortfolioCash(v), null);

  return {
    readBaseline,
    getBaseline: () => readBaseline().value,
    saveBaseline(state, now, opts) {
      if (!isTodayBaselineState(state)) throw new TypeError("基準として保存する状態の形式が不正です。");
      const ackAt = isoOf(now);
      // 読めない基準（旧形式・壊れた値）を黙って上書きしない。画面で置き換えてよいと確かめたときだけ replaceUnreadable。
      const existing = readBaseline();
      if (existing.error && !opts?.replaceUnreadable) {
        throw new TodayStorageError(`保存されている基準を読めないため、上書きしません。${existing.error}`);
      }
      // 比較を順序に依存させないため、集合として扱うものは昇順に揃えて保存する（型の契約どおり）。
      const tickers: TodayBaseline["tickers"] = {};
      for (const t of Object.keys(state.tickers).sort()) {
        tickers[t] = { holding: state.tickers[t].holding, lit: [...state.tickers[t].lit].sort() };
      }
      const reviewTriggered: TodayBaseline["reviewTriggered"] = {};
      for (const id of Object.keys(state.reviewTriggered).sort()) reviewTriggered[id] = state.reviewTriggered[id];
      const baseline: TodayBaseline = {
        version: 1,
        briefVersion: TODAY_BRIEF_VERSION,
        ackAt,
        decisionDate: state.decisionDate,
        holdingsKey: state.holdingsKey,
        tickers,
        volStage: state.volStage,
        corrStage: state.corrStage,
        reviewTriggered,
      };
      write(storage, TODAY_BASELINE_KEY, baseline);
      return baseline;
    },
    readLog,
    getLog: () => readLog().value,
    appendLog(entry) {
      if (!isTodayLogEntry(entry)) throw new TypeError("確認の履歴に追記する内容の形式が不正です。");
      const current = readLog();
      if (current.error) throw new TodayStorageError(`確認の履歴を読めないため追記しません。${current.error}`);
      const copy: TodayLogEntry = { ...entry, changes: entry.changes.map((c) => ({ ...c })) };
      const next = [...current.value, copy];
      // 上限を超えた分は古い方から落とす（TODAY_LOG_LIMIT のコメント参照）。
      const kept = next.length > TODAY_LOG_LIMIT ? next.slice(next.length - TODAY_LOG_LIMIT) : next;
      write(storage, TODAY_LOG_KEY, kept);
      return kept;
    },
    readCash,
    getCash: () => readCash().value,
    setCash(yen, now) {
      if (yen === null) {
        if (storage) {
          try {
            storage.removeItem(PORTFOLIO_CASH_KEY);
          } catch {
            throw new TodayStorageError("端末の保存設定により現金を消去できませんでした。");
          }
        }
        return null;
      }
      if (!isValidCashYen(yen)) throw new RangeError("現金は0以上の有限の数で入力してください。");
      const cash: PortfolioCash = { yen, updatedAt: isoOf(now) };
      write(storage, PORTFOLIO_CASH_KEY, cash);
      return cash;
    },
  };
}

// ───────────────────────── ブラウザ既定 ─────────────────────────

/** ブラウザなら localStorage、SSR やアクセス不可（保存設定で拒否など）なら null。 */
export function browserStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

const browserStore = () => createTodayStore(browserStorage());

export const getBaseline = (): TodayBaseline | null => browserStore().getBaseline();
export const readBaseline = (): StoredRead<TodayBaseline | null> => browserStore().readBaseline();
export const saveBaseline = (state: TodayBaselineState, now: Date, opts?: { replaceUnreadable?: boolean }): TodayBaseline =>
  browserStore().saveBaseline(state, now, opts);
export const getLog = (): TodayLogEntry[] => browserStore().getLog();
export const readLog = (): StoredRead<TodayLogEntry[]> => browserStore().readLog();
export const appendLog = (entry: TodayLogEntry): TodayLogEntry[] => browserStore().appendLog(entry);
export const getCash = (): PortfolioCash | null => browserStore().getCash();
export const readCash = (): StoredRead<PortfolioCash | null> => browserStore().readCash();
export const setCash = (yen: number | null, now: Date): PortfolioCash | null => browserStore().setCash(yen, now);
