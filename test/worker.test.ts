import test from "node:test";
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";

await test("authenticated requests reach a durable alarm and a fake Telegram group", async () => {
  const token = "a".repeat(64);
  const bundle = await build({
    entryPoints: ["src/worker.ts"],
    bundle: true,
    write: false,
    format: "esm",
    external: ["cloudflare:workers"],
  });
  const script = bundle.outputFiles[0]?.text;
  assert.ok(script);
  const deliveries: { url: string; body: unknown }[] = [];
  const delivered = Promise.withResolvers<void>();
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: "monitor",
          modules: true,
          script,
          compatibilityDate: "2026-01-01",
          durableObjects: { HOME: { className: "Home", useSQLite: true } },
          bindings: { DEVICE_TOKEN: token, TELEGRAM_BOT_TOKEN: "dummy", TELEGRAM_CHAT_ID: "-123" },
          outboundService: async (request) => {
            deliveries.push({ url: request.url, body: await request.json() });
            delivered.resolve();
            return Response.json({ ok: true });
          },
        },
      ],
    }),
  );
  try {
    const url = "https://local.test/heartbeat";
    assert.equal((await runtime.dispatchFetch(url)).status, 405);
    assert.equal((await runtime.dispatchFetch(url, { method: "POST" })).status, 401);
    const forged = await runtime.dispatchFetch(url, {
      method: "POST",
      headers: { authorization: "Bearer " + "b".repeat(64) },
    });
    assert.equal(forged.status, 401);
    assert.equal((await runtime.dispatchFetch(url + "/other")).status, 404);
    for (let i = 0; i < 2; i++) {
      const response = await runtime.dispatchFetch(url, {
        method: "POST",
        headers: { authorization: "Bearer " + token },
      });
      assert.equal(response.status, 204);
    }
    await Promise.race([
      delivered.promise,
      new Promise((resolve, reject) => {
        setTimeout(() => {
          reject(new Error("No notification"));
        }, 8000).unref();
      }),
    ]);
    assert.equal(deliveries.length, 1);
    const [delivery] = deliveries;
    assert.ok(delivery);
    assert.equal(delivery.url, "https://api.telegram.org/botdummy/sendMessage");
    assert.ok(
      delivery.body &&
        typeof delivery.body === "object" &&
        "chat_id" in delivery.body &&
        "text" in delivery.body &&
        typeof delivery.body.text === "string",
    );
    assert.equal(delivery.body.chat_id, "-123");
    assert.match(delivery.body.text, /online/);
  } finally {
    await runtime.dispose();
  }
});
