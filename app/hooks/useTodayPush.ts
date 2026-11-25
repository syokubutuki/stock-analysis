"use client";

// /today の寄り前の通知（T6）の端末側の状態。通信とブラウザ API は today-push-client.ts。
//
// 約束:
//   ・開いただけでは何も書かない（GET /api/today/push で状態を読むだけ）。書くのは利用者が押したときと、
//     「確認した」の後の syncSnapshot だけ。
//   ・所有者が切り替わったら読み直す。見るキーは useTodayBrief の OWNER_KEYS と同じ（判断記録の store が書く。
//     ここは読むだけ）。
//   ・同期（syncSnapshot）の失敗は呼び出し元を失敗にしない。syncError に残し、画面に「サーバーの基準が古いまま」を出す。
//     同期は画面の phase（loading・error を含む）に関係なく行う。phase が on と確定していないときに黙って飛ばすと、
//     確認済みの変化を翌朝また通知するため（独立レビュー M3）。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { browserPushEnv, createTodayPushClient, type TodayPushActionResult, type TodayPushClient, type TodayPushClientState } from "../lib/today-push-client";
import type { TodayPushSnapshotInput, TodayPushStatus } from "../lib/today-push-types";

/** useTodayBrief の OWNER_KEYS と同じ（today-log-store.ts も同じ値を持つ）。 */
const OWNER_KEYS = new Set(["decision-records:owner-epoch:v1", "decision-records:active-owner:v1"]);

export type TodayPushPhase = "loading" | "unsupported" | "unconfigured" | "denied" | "off" | "on" | "error";

export interface TodayPushState {
  phase: TodayPushPhase;
  message: string | null;
  status: TodayPushStatus | null;
  busy: boolean;
  /** この端末にブラウザの購読があるか（denied・宛先がサーバーに無いときに「止める」を出すため）。 */
  hasLocalSubscription: boolean;
  /** このブラウザが有効ではないのに、サーバーに宛先か銘柄・構成比が残っている（「すべて消す」を出す）。 */
  serverResidual: boolean;
  /** 直近の syncSnapshot の失敗。成功・送り直しで消える。 */
  syncError: string | null;
}

export interface TodayPushHandle {
  state: TodayPushState;
  enable: (snapshot: TodayPushSnapshotInput) => Promise<void>;
  disable: () => Promise<void>;
  sendTest: () => Promise<void>;
  /** サーバーに残っている宛先・銘柄と構成比・基準をすべて消す（ほかの端末の通知も止まる）。 */
  purge: () => Promise<void>;
  refresh: () => Promise<void>;
  /**
   * 「確認した」の後に呼ぶ。phase に関係なく呼んでよい（このブラウザに購読が無ければ中で何もしない）。
   * 失敗しても例外を投げず、syncError に残す（画面の見出しに「サーバーの基準が古いままです」が出る）。
   */
  syncSnapshot: (snapshot: TodayPushSnapshotInput | (() => TodayPushSnapshotInput)) => Promise<void>;
  /** スナップショットを作れなかったとき（保有が多すぎる等）の理由を設定ブロックに出す。 */
  reportError: (message: string) => void;
}

const INITIAL: TodayPushState = { phase: "loading", message: null, status: null, busy: false, hasLocalSubscription: false, serverResidual: false, syncError: null };

const apply = (prev: TodayPushState, s: TodayPushClientState): TodayPushState => ({
  ...prev,
  phase: s.phase,
  message: s.message,
  status: s.status,
  hasLocalSubscription: s.hasLocalSubscription,
  serverResidual: s.serverResidual,
});

export function useTodayPush(enabled: boolean): TodayPushHandle {
  const client = useMemo<TodayPushClient | null>(() => {
    if (typeof window === "undefined") return null;
    return createTodayPushClient({ fetch: (...args) => fetch(...args), env: browserPushEnv() });
  }, []);
  const [state, setState] = useState<TodayPushState>(INITIAL);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    if (!client) return;
    const g = ++generation.current;
    try {
      const s = await client.status();
      if (g !== generation.current) return;
      setState((prev) => apply(prev, s));
    } catch (e) {
      if (g !== generation.current) return;
      setState((prev) => ({ ...prev, phase: "error", message: e instanceof Error && e.message ? e.message : "通知の状態を確かめられませんでした。", status: null, serverResidual: false }));
    }
  }, [client]);

  useEffect(() => {
    if (!enabled) return;
    // 初回の読み出し（外部の状態をこの画面の state に写すだけ）。
    void refresh();
    const onStorage = (ev: StorageEvent) => {
      if (ev.key && OWNER_KEYS.has(ev.key)) void refresh();
    };
    window.addEventListener("storage", onStorage);
    const gen = generation;
    return () => {
      // 外れた後に届いた応答を捨てる（世代を進める）。
      gen.current++;
      window.removeEventListener("storage", onStorage);
    };
  }, [enabled, refresh]);

  /**
   * 押した操作を1つずつ実行する。応答に状態（POST が返した TodayPushStatus から作ったもの）があればそれで更新し、
   * GET し直さない。無ければ（失敗・テスト通知）読み直す。操作の結果の文は、状態の文より優先して出す。
   */
  const run = useCallback(
    async (action: () => Promise<TodayPushActionResult>) => {
      if (!client) return;
      setState((prev) => ({ ...prev, busy: true }));
      let note: string | null = null;
      let next: TodayPushClientState | undefined;
      try {
        const r = await action();
        note = r.message;
        next = r.state;
      } catch (e) {
        note = e instanceof Error && e.message ? e.message : "操作に失敗しました。";
      }
      if (next) {
        generation.current++; // 走っている読み出しの古い応答で上書きしない
        const s = next;
        setState((prev) => apply(prev, s));
      } else {
        await refresh();
      }
      setState((prev) => ({ ...prev, busy: false, message: note ?? prev.message }));
    },
    [client, refresh],
  );

  const enable = useCallback((snapshot: TodayPushSnapshotInput) => run(async () => {
    const r = await client!.enable(snapshot);
    if (r.ok) setState((prev) => ({ ...prev, syncError: null }));
    return r;
  }), [client, run]);
  const disable = useCallback(() => run(async () => {
    const r = await client!.disable();
    if (r.ok) setState((prev) => ({ ...prev, syncError: null }));
    return r;
  }), [client, run]);
  const sendTest = useCallback(() => run(() => client!.sendTest()), [client, run]);
  const purge = useCallback(() => run(() => client!.purge()), [client, run]);

  const syncSnapshot = useCallback(async (snapshot: TodayPushSnapshotInput | (() => TodayPushSnapshotInput)) => {
    if (!client) return;
    try {
      const r = await client.syncSnapshot(snapshot);
      setState((prev) => ({ ...prev, syncError: r.ok ? null : r.message }));
      if (r.state) {
        generation.current++;
        const s = r.state;
        setState((prev) => apply(prev, s));
        return;
      }
    } catch (e) {
      setState((prev) => ({ ...prev, syncError: e instanceof Error && e.message ? e.message : "サーバーの基準を更新できませんでした。" }));
    }
    await refresh();
  }, [client, refresh]);

  const reportError = useCallback((message: string) => setState((prev) => ({ ...prev, message })), []);

  return { state, enable, disable, sendTest, purge, refresh, syncSnapshot, reportError };
}
