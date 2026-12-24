/**
 * M20 (D-122): the twin's CPU on workerd, against the free plan's 10 ms a request. workerd's clock stands still while a
 * request computes, so the cost is timed from outside: a batch of runs minus a batch of none, the lowest of several
 * batches (wall time, an upper bound on CPU on a busy machine). Over budget, the Worker does not rehearse: its proposals
 * carry `rehearsed: false` with why, and the owner's "propose now" answers 501.
 */

import { afterAll, describe, expect, test, vi } from "vitest";
import { NOT_REHEARSED_HERE } from "../src/server/proposals.ts";
import { type RunningWorker, startWorker } from "./support/worker.ts";

vi.setConfig({ testTimeout: 240_000 });
let w: RunningWorker | undefined;
afterAll(async () => {
  await w?.stop();
});

async function post(base: string, path: string, body: unknown, cookie?: string) {
  const res = await fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  // biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
  return { status: res.status, body: (await res.json()) as any, cookie: res.headers.get("set-cookie")?.split(";")[0] };
}

describe("the twin on workerd", () => {
  test("a rehearsal's CPU on a 300-order day, and the Worker's proposals say why they are not rehearsed", async () => {
    w = await startWorker({ env: { DEMO: "1" } });
    const running = w;
    const timed = async (query: string) => {
      const t = performance.now();
      const res = await running.internal(`/__twin-cost?${query}`);
      const body = (await res.json()) as { tickets: number; days: number; storeTickets: number };
      expect(res.status, JSON.stringify(body)).toBe(200);
      return { ms: performance.now() - t, body };
    };
    const per = async (what: string, runs: number) => {
      let best = Number.POSITIVE_INFINITY;
      for (let batch = 0; batch < 5; batch++) {
        const none = await timed("runs=0");
        const some = await timed(`what=${what}&runs=${runs}`);
        best = Math.min(best, Math.max(0, some.ms - none.ms) / runs);
      }
      return best;
    };
    const { body } = await timed("runs=0");
    const rehearsal = await per("rehearse", 5);
    const basis = await per("basis", 3);
    const read = await per("read", 10);
    const { body: store } = await timed("what=read&runs=1");
    console.log(
      `workerd: rehearsal ${rehearsal.toFixed(1)} ms and calibration ${basis.toFixed(1)} ms over ${body.tickets} tickets ` +
        `(${body.days} days of a 300-order rush); reading the demo's own log ${read.toFixed(1)} ms for ${store.storeTickets} tickets`,
    );
    // A 300-order day is about 450 tickets; three of them is the basis the cost is measured on.
    expect(body.days).toBe(3);
    expect(body.tickets).toBeGreaterThan(900);
    expect(rehearsal).toBeGreaterThan(0);

    // Over the budget, so the Worker never rehearses: a proposal carries why, and "propose now" is refused.
    const demo = (await (await fetch(`${running.base}/api/demo`)).json()) as { owner: { pin: string } };
    const owner = (await post(running.base, "/api/login", { user: "owner", pin: demo.owner.pin })).cookie as string;
    const made = await post(
      running.base,
      "/api/proposals",
      { change: { lever: "availability", target: "masala-soda", to: false }, why: "a test" },
      owner,
    );
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.proposal.rehearsal).toEqual({ rehearsed: false, reason: NOT_REHEARSED_HERE });
    const now = await post(running.base, "/api/twin/propose", {}, owner);
    expect(now.status).toBe(501);
    expect(now.body.error).toBe("not_here");
  });
});
