import assert from "node:assert/strict";
import test from "node:test";
import { retryDelay } from "../src/telegram.ts";

await test("respects Telegram rate limits", () => {
  assert.equal(retryDelay({ parameters: { retry_after: 180 } }), 180000);
  assert.equal(retryDelay({ parameters: { retry_after: 2 } }), 60000);
});

await test("invalid responses cannot trigger a tight retry loop", () => {
  for (const response of [null, {}, { parameters: { retry_after: "1" } }, { parameters: null }]) {
    assert.equal(retryDelay(response), 60000);
  }
});
