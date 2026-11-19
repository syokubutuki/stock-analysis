import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { createDecisionRecordRepository, type DecisionSql } from "../decision-record-db";
import { createDecisionHandlers } from "../decision-record-api";
import { decisionOwnerScope } from "../decision-records";
import { recordFixture, freezeTime } from "./helpers/decision-record";
const modulePath = process.env.DECISION_PGLITE_MODULE;
test("PGlite: 製品SQLとHTTPで不変性・所有者分離・改訂競合・503を実証", { skip: !modulePath, timeout: 60000 }, async () => {
  const { PGlite } = await import(pathToFileURL(modulePath!).href) as { PGlite: { create(args: { dataDir: string }): Promise<DecisionSql & { close(): Promise<void> }> } };
  const db = await PGlite.create({ dataDir: "memory://" });
  const repository = createDecisionRecordRepository(db, () => freezeTime); let configured = true;
  const handlers = createDecisionHandlers(repository, () => configured, () => freezeTime);
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const request = new Request(`http://127.0.0.1:3215${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, ...(req.method === "POST" ? { body: Buffer.concat(chunks).toString() } : {}) });
    const response = req.method === "POST" ? await handlers.POST(request) : await handlers.GET(request);
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(await response.text());
  });
  try {
    server.listen(3215, "127.0.0.1"); await once(server, "listening");
    const A = "00000000-0000-4000-8000-000000000001", B = "00000000-0000-4000-8000-000000000002", { input } = recordFixture();
    const request = async (owner: string, body?: unknown, id?: string, scope = owner) => fetch(`http://127.0.0.1:3215/api/ledger/decisions${id ? `?id=${id}` : ""}`, { method: body ? "POST" : "GET", headers: { cookie: `ledger_owner=${owner}`, "Content-Type": "application/json", "x-decision-owner-scope": await decisionOwnerScope(scope) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const direct = { action: "create", input, submission: "direct" }; let response = await request(A, direct); assert.equal(response.status, 200); const first = (await response.json()).record;
    response = await request(A, { ...direct, submission: "recovery" }); assert.equal(response.status, 200); assert.deepEqual((await response.json()).record.receipt, first.receipt);
    const altered = structuredClone(input); altered.thesis.reason += "変更";
    assert.equal((await request(A, { ...direct, input: altered })).status, 409);
    assert.equal((await request(B, undefined, input.id)).status, 404); assert.equal((await (await request(B)).json()).records.length, 0);
    const amendment = { id: crypto.randomUUID(), recordId: input.id, clientCreatedAt: freezeTime.toISOString(), note: "期限前の点検", nextFact: "次の事実", inspection: null };
    assert.equal((await request(B, { action: "append", input: amendment })).status, 404);
    assert.equal((await request(A, { action: "append", input: amendment })).status, 200);
    assert.equal((await request(A, { action: "append", input: amendment })).status, 200);
    assert.equal((await request(A, { action: "append", input: { ...amendment, note: "変更" } })).status, 409);
    assert.equal((await request(B, { ...direct, input: { ...input, id: crypto.randomUUID() } }, undefined, A)).status, 409);
    response = await request(A, undefined, input.id); const saved = (await response.json()).record; assert.equal(saved.input.frozen.basis.lastClose, input.frozen.basis.lastClose); assert.equal(saved.amendments.length, 1);
    configured = false; assert.equal((await request(A)).status, 503); configured = true;
    const broken = createDecisionHandlers(createDecisionRecordRepository({ query: async () => { throw new Error("transport unavailable"); } }), () => true, () => freezeTime);
    assert.equal((await broken.GET(new Request("http://localhost:3215/api/ledger/decisions", { headers: { cookie: `ledger_owner=${A}` } }))).status, 503);
    const version = await db.query<{ server_version: string }>("SHOW server_version");
    console.log(JSON.stringify({ productSql: true, http: true, checks: 16, serverVersion: version.rows[0].server_version, hostedTransport: "unverified", inputChars: JSON.stringify(input).length }));
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); await db.close(); }
});
