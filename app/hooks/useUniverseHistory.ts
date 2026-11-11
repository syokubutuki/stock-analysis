"use client";
import { useEffect, useState } from "react";
import { HISTORY_STORAGE_PREFIX, importUniverseHistory, decodeHistoryBytes, encodeHistoryBytes, originalHistoryBytes, type ImportedUniverseHistory } from "../lib/universe-history";

export async function loadStoredUniverseHistory(contentId: string): Promise<ImportedUniverseHistory> {
  if (!/^[a-f0-9]{64}$/.test(contentId)) throw new Error("取込内容IDが未指定または不正です。");
  const raw = localStorage.getItem(HISTORY_STORAGE_PREFIX + contentId);
  if (!raw) throw new Error("この端末に指定された構成ファイルがありません。同じ原本を再取込してください。現行集合へは切り替えません。");
  const v = JSON.parse(raw);
  if (!["csv", "json"].includes(v.format) || (v.rawBytesBase64 === undefined ? typeof v.raw !== "string" : typeof v.rawBytesBase64 !== "string")) throw new Error("保存した構成ファイルの形式が不正です。");
  const imported = await importUniverseHistory(v.rawBytesBase64 !== undefined ? decodeHistoryBytes(v.rawBytesBase64) : v.raw, v.format, String(v.fileName ?? "端末内ファイル"));
  if (imported.contentId !== contentId) throw new Error("保存内容と内容IDが一致しません。原本を再取込してください。");
  return { ...imported, importedAt: typeof v.importedAt === "string" ? v.importedAt : imported.importedAt };
}
export function storeUniverseHistory(imported: ImportedUniverseHistory) {
  localStorage.setItem(HISTORY_STORAGE_PREFIX + imported.contentId, JSON.stringify({ storageVersion: 2, rawBytesBase64: encodeHistoryBytes(originalHistoryBytes(imported)), format: imported.format, fileName: imported.fileName, importedAt: imported.importedAt }));
  window.dispatchEvent(new Event("universe-history-changed"));
}
export function useUniverseHistory(contentId: string, enabled: boolean) {
  const [value, setValue] = useState<{ key: string; data?: ImportedUniverseHistory; error?: string } | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => { const changed = () => setRevision((v) => v + 1); window.addEventListener("storage", changed); window.addEventListener("universe-history-changed", changed); return () => { window.removeEventListener("storage", changed); window.removeEventListener("universe-history-changed", changed); }; }, []);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    loadStoredUniverseHistory(contentId).then((data) => { if (active) setValue({ key: `${contentId}|${revision}`, data }); }).catch((error: unknown) => { if (active) setValue({ key: `${contentId}|${revision}`, error: error instanceof Error ? error.message : "端末内ファイルを読めません。" }); });
    return () => { active = false; };
  }, [contentId, enabled, revision]);
  return enabled && value?.key === `${contentId}|${revision}` ? value : null;
}
