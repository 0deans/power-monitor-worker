import { DurableObject } from "cloudflare:workers";
import { advance, timeout, type Snapshot } from "./status.ts";
import { notify, type TelegramSettings } from "./telegram.ts";

interface Env extends TelegramSettings {
  DEVICE_TOKEN: string;
  HOME: DurableObjectNamespace<Home>;
}
interface StoredHome extends Snapshot {
  queue: string[];
  retry: number;
}
export class Home extends DurableObject<Env> {
  private async update(heartbeat: boolean) {
    const storage = this.ctx.storage;
    const state = await storage.get<StoredHome>("home");
    const now = Date.now();
    const { last, offline, messages } = advance(state, now, heartbeat);
    const queue = [...(state?.queue ?? []), ...messages];
    if (queue.length > 64) {
      console.error("Telegram backlog exceeded 64 alerts, retaining latest events");
      queue.splice(0, queue.length - 64);
    }
    const retry = state?.retry ?? 0;
    await this.save({ last, offline, queue, retry });
  }

  private async save(state: StoredHome) {
    const storage = this.ctx.storage;
    const deadlines: number[] = [];
    if (!state.offline) deadlines.push(state.last + timeout);
    if (state.queue.length) deadlines.push(Math.max(Date.now() + 100, state.retry));
    // Schedule and persist as one SQLite-backed Durable Object transaction.
    await storage.transaction(async (txn) => {
      await txn.put("home", state);
      if (deadlines.length) await txn.setAlarm(Math.min(...deadlines));
      else await txn.deleteAlarm();
    });
  }

  async beat() {
    await this.ctx.blockConcurrencyWhile(async () => {
      await this.update(true);
    });
  }

  async alarm() {
    await this.ctx.blockConcurrencyWhile(async () => {
      await this.update(false);
      const state = await this.ctx.storage.get<StoredHome>("home");
      if (!state) throw new Error("Missing alarm state");
      const message = state.queue[0];
      if (!message || state.retry > Date.now()) return;
      const delay = await notify(this.env, message);
      if (!delay) state.queue.shift();
      state.retry = Date.now() + delay;
      await this.save(state);
    });
  }
}

export default {
  async fetch(request: Request, env: Env) {
    if (new URL(request.url).pathname !== "/heartbeat") return new Response(null, { status: 404 });
    if (request.method !== "POST") return new Response(null, { status: 405 });
    if (
      !/^[a-f0-9]{64}$/.test(env.DEVICE_TOKEN) ||
      !env.TELEGRAM_BOT_TOKEN ||
      !/^-[0-9]+$/.test(env.TELEGRAM_CHAT_ID)
    )
      return new Response(null, { status: 503 });
    const encoder = new TextEncoder();
    const expected = encoder.encode("Bearer " + env.DEVICE_TOKEN);
    const supplied = encoder.encode(request.headers.get("Authorization") ?? "");
    if (expected.length !== supplied.length || !crypto.subtle.timingSafeEqual(expected, supplied)) {
      return new Response(null, { status: 401 });
    }
    await env.HOME.getByName("home").beat();
    return new Response(null, { status: 204 });
  },
} satisfies ExportedHandler<Env>;
