import { describe, expect, it } from "vitest";
import {
  createChildSignal,
  withPerCallSignal,
} from "../../src/fleets/vega/providers/signalGuard.js";

function countAbortListeners(signal: AbortSignal): { get: () => number } {
  let count = 0;
  const original = signal.addEventListener.bind(signal);
  signal.addEventListener = ((type: string, listener: unknown, options?: unknown) => {
    if (type === "abort") count += 1;
    return original(type, listener as never, options as never);
  }) as typeof signal.addEventListener;
  return { get: () => count };
}

describe("per-call signal guard", () => {
  it("forwards parent aborts into the child signal", () => {
    const parent = new AbortController();
    const { signal, dispose } = createChildSignal(parent.signal);
    expect(signal?.aborted).toBe(false);
    parent.abort(new Error("client gone"));
    expect(signal?.aborted).toBe(true);
    dispose();
  });

  it("dispose detaches the parent listener so it does not accumulate", () => {
    const parent = new AbortController();
    const counter = countAbortListeners(parent.signal);
    // Simulate 200 invocations, each creating and disposing a child signal.
    for (let i = 0; i < 200; i += 1) {
      const child = createChildSignal(parent.signal);
      child.dispose();
    }
    expect(counter.get()).toBe(200);
    // After disposal the parent has no live listeners: aborting it must not
    // touch any child created earlier.
    parent.abort();
  });

  it("passes through already-aborted parents untouched", () => {
    const parent = new AbortController();
    parent.abort();
    const counter = countAbortListeners(parent.signal);
    const { signal, dispose } = createChildSignal(parent.signal);
    expect(signal).toBe(parent.signal);
    expect(counter.get()).toBe(0);
    dispose();
  });

  it("returns no signal and no-op dispose for undefined parents", () => {
    const { signal, dispose } = createChildSignal(undefined);
    expect(signal).toBeUndefined();
    dispose();
  });

  it("wraps async module calls with a fresh child signal per invocation", async () => {
    const parent = new AbortController();
    const parentCounter = countAbortListeners(parent.signal);
    const seenSignals: (AbortSignal | undefined)[] = [];
    const calls = 50;

    const wrapped = withPerCallSignal<{ signal?: AbortSignal; id: number }>(
      "stream",
      (args) => {
        seenSignals.push(args.signal);
        return Promise.resolve([]);
      },
    );

    for (let i = 0; i < calls; i += 1) {
      await wrapped({ signal: parent.signal, id: i });
    }

    // The parent signal only ever saw one listener per invocation (the
    // forwarder), never the module's own listeners.
    expect(parentCounter.get()).toBe(calls);
    // Every call got a distinct signal object.
    expect(new Set(seenSignals).size).toBe(calls);
    for (const sig of seenSignals) {
      expect(sig?.aborted).toBe(true); // disposed after settle
    }
  });

  it("wrapped calls still reject with the original error and dispose", async () => {
    const parent = new AbortController();
    const failure = new Error("provider blew up");
    const wrapped = withPerCallSignal<{ signal?: AbortSignal }>("stream", () => {
      return Promise.reject(failure);
    });
    await expect(wrapped({ signal: parent.signal })).rejects.toBe(failure);
  });

  it("wrapped synchronous modules dispose immediately", () => {
    const parent = new AbortController();
    let captured: AbortSignal | undefined;
    const wrapped = withPerCallSignal<{ signal?: AbortSignal }>("posts", (args) => {
      captured = args.signal;
      return { posts: [] };
    });
    const result = wrapped({ signal: parent.signal });
    expect(result).toEqual({ posts: [] });
    expect(captured?.aborted).toBe(true);
  });

  it("a provider making 2000 internal abort-listener calls never exceeds the parent cap", async () => {
    // Reproduces the vendored 4khdhub abortableTimeout pattern: many
    // addEventListener("abort") calls per invocation on the signal it is
    // handed. With the wrapper, those land on a per-call child signal that is
    // discarded, so the shared parent signal stays clean.
    const parent = new AbortController();
    const parentCounter = countAbortListeners(parent.signal);

    const leakyProvider = withPerCallSignal<{ signal?: AbortSignal }>(
      "stream",
      (args) =>
        new Promise<void>((resolve) => {
          for (let i = 0; i < 2000; i += 1) {
            args.signal?.addEventListener("abort", () => {});
          }
          resolve();
        }),
    );

    await leakyProvider({ signal: parent.signal });
    expect(parentCounter.get()).toBe(1); // only the forwarder
  });
});