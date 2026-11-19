/** Transport has no keys. Only fundamental-data.server builds provider URLs. Injection is for fixed tests. */
export function createSECReader(fetcher: typeof fetch = fetch, limits = { intervalMs: 1100, timeoutMs: 15000, maxBytes: 2000000 }) {
  let queue = Promise.resolve(); let lastStart = 0;
  return async (url: string): Promise<unknown> => {
    let release!: () => void;
    const before = queue; queue = new Promise<void>((resolve) => { release = resolve; });
    await before;
    try {
      const delay = Math.max(0, limits.intervalMs - (Date.now() - lastStart));
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      lastStart = Date.now();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), limits.timeoutMs);
      try {
        const response = await fetcher(url, { headers: { "User-Agent": "stock-analysis-local/0.1 (single-company development check)", Accept: "application/json" }, signal: controller.signal, cache: "no-store", redirect: "error" });
        if (!response.ok) throw new Error(`SEC HTTP ${response.status}`);
        if (Number(response.headers.get("content-length")) > limits.maxBytes) throw new Error("SEC応答が容量上限です。");
        const reader = response.body?.getReader(); if (!reader) throw new Error("SEC応答本文がありません。");
        const decoder = new TextDecoder(); let text = "", bytes = 0;
        try {
          while (true) { const result = await reader.read(); if (result.done) break; bytes += result.value.byteLength; if (bytes > limits.maxBytes) throw new Error("SEC応答が容量上限です。"); text += decoder.decode(result.value, { stream: true }); }
          text += decoder.decode();
        } finally { await reader.cancel().catch(() => {}); }
        return JSON.parse(text);
      } finally { clearTimeout(timeout); }
    } finally { release(); }
  };
}
