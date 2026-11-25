// /today の寄り前の通知（T6）の service worker。素の JavaScript（ビルドを通らない）。
//
// 契約: app/lib/today-push-types.ts の TodayPushPayload（{ kind, title, body, url, tag }）。
//
// やること: push を受けたら通知を1つ出す。通知を押したら /today を前面に出すか開く。
// やらないこと: fetch への介入（ページの取得に関わらない）、キャッシュ、外部への送信、analytics。
// kind（review / undetermined / test。有効化の確認の通知も含む）では分けず、どの通知も同じ形で出す。
//
// 既知の制限（独立レビュー L5・今回は作らない）: pushsubscriptionchange を扱わない。ブラウザが宛先を作り直すと、
// サーバーは古い宛先に送り続け（失効すれば消える）、端末は次に /today を開くまで「無効」と分からない。

const DEFAULT_URL = "/today";
const DEFAULT_TITLE = "今日の確認";
const DEFAULT_BODY = "/today を確認してください";

// 開いてよい URL の規則。app/lib/today-push-client.ts の safeNotificationUrl と同じ規則
// （sw はビルドを通らないので import できない。テストは向こうの純関数で行っている。変えるときは両方を直す）。
//   ・文字列で、"/" で始まり "//" で始まらない
//   ・バックスラッシュと制御文字（U+0000〜U+001F・U+007F）を含まない（"/\evil" や "/<TAB>/evil" は
//     URL の解釈で "//evil" と同じ扱いになり、別オリジンに化けるため）
//   ・このオリジンで解決しても同じオリジンのまま
// どれかを満たさなければ /today。
function safeNotificationUrl(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000) return DEFAULT_URL;
  if (!raw.startsWith("/") || raw.startsWith("//")) return DEFAULT_URL;
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return DEFAULT_URL;
  try {
    if (new URL(raw, self.location.origin).origin !== self.location.origin) return DEFAULT_URL;
  } catch {
    return DEFAULT_URL;
  }
  return raw;
}

const text = (v, fallback, max) => (typeof v === "string" && v.trim() ? v.slice(0, max) : fallback);

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// 本文が読めないときも必ず通知を1つ出す。iOS は通知を出さない push が続くと購読を取り消すため。
self.addEventListener("push", (event) => {
  event.waitUntil((async () => {
    let payload = null;
    try {
      payload = event.data ? event.data.json() : null;
    } catch {
      payload = null;
    }
    const ok = payload !== null && typeof payload === "object";
    const title = ok ? text(payload.title, DEFAULT_TITLE, 120) : DEFAULT_TITLE;
    const body = ok ? text(payload.body, DEFAULT_BODY, 500) : DEFAULT_BODY;
    const url = safeNotificationUrl(ok ? payload.url : null);
    const tag = ok && typeof payload.tag === "string" && payload.tag ? payload.tag.slice(0, 200) : "today";
    try {
      await self.registration.showNotification(title, { body, tag, data: { url } });
    } catch {
      // 選択肢の解釈で失敗したときも、最小の形で必ず1つ出す。
      await self.registration.showNotification(DEFAULT_TITLE, { body: DEFAULT_BODY, data: { url: DEFAULT_URL } });
    }
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data;
  const target = safeNotificationUrl(data && typeof data === "object" ? data.url : null);
  event.waitUntil((async () => {
    const targetPath = new URL(target, self.location.origin).pathname;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      let u = null;
      try { u = new URL(client.url); } catch { u = null; }
      if (u && u.origin === self.location.origin && u.pathname === targetPath && "focus" in client) {
        return client.focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(target);
    return undefined;
  })());
});
