/**
 * Wraps a provider invocation's AbortSignal in a fresh controller so that
 * vendored provider modules cannot accumulate abort listeners on the shared
 * per-request signal.
 *
 * Why: some upstream modules (e.g. the Zenda-Cross 4khdhub stream.js
 * `abortableTimeout` helper) call `signal.addEventListener("abort", ...)`
 * without `once` and never remove the listener. On Node 22 an EventTarget
 * warns past a hardcoded 1500-listener cap (MaxListenersExceededWarning) and
 * the retained closures grow memory until the container is OOM-killed. The
 * cap cannot be raised via config. Giving each invocation its own controller
 * bounds the listener count per signal regardless of how many calls a
 * provider makes internally.
 *
 * The wrapper is intentionally minimal: forward aborts from the parent signal
 * into the child controller and abort the child once the call settles, so the
 * parent signal only ever sees one listener per invocation.
 */

const PARENT_LISTENER_LIMIT = 1500;

export function createChildSignal(parent: AbortSignal | undefined): {
  signal: AbortSignal | undefined;
  dispose: () => void;
} {
  if (!parent) return { signal: undefined, dispose: () => {} };
  if (parent.aborted) return { signal: parent, dispose: () => {} };

  const controller = new AbortController();
  const forward = (): void => {
    controller.abort(parent.reason);
  };
  parent.addEventListener("abort", forward, { once: true });

  return {
    signal: controller.signal,
    dispose: () => {
      parent.removeEventListener("abort", forward);
      if (!controller.signal.aborted) {
        controller.abort(new Error("invocation settled"));
      }
    },
  };
}

/**
 * Wrap a module function so every call runs against its own child signal.
 * `modules` objects are shared across concurrent requests, so the wrap must
 * be stateless per call: it creates and disposes the child per invocation.
 */
export function withPerCallSignal<TArgs extends { signal?: AbortSignal }>(
  moduleName: string,
  fn: (args: TArgs) => unknown,
): (args: TArgs) => unknown {
  return (args) => {
    const child = createChildSignal(args.signal);
    const wrappedArgs = { ...args, signal: child.signal };
    let result: unknown;
    try {
      result = fn(wrappedArgs);
    } catch (error) {
      child.dispose();
      throw error;
    }
    if (result && typeof (result as Promise<unknown>).then === "function") {
      return (result as Promise<unknown>).finally(() => child.dispose());
    }
    // Synchronous module: dispose immediately after the call returns.
    child.dispose();
    return result;
  };
}

export function listenerCountForTest(signal: AbortSignal): number {
  // Node exposes no public listener counter on EventTarget. This helper is
  // only used by tests via a monkey-patched addEventListener shim; it reads
  // a WeakMap the shim maintains.
  return shimCounts.get(signal) ?? 0;
}

const shimCounts = new WeakMap<AbortSignal, number>();

/** Test-only: track addEventListener calls on a signal. */
export function trackSignalListeners(signal: AbortSignal): void {
  shimCounts.set(signal, 0);
  const original = signal.addEventListener.bind(signal);
  signal.addEventListener = ((type: string, listener: unknown, options?: unknown) => {
    const count = (shimCounts.get(signal) ?? 0) + 1;
    shimCounts.set(signal, count);
    if (type === "abort" && count > PARENT_LISTENER_LIMIT) {
      // Mirror Node's soft-cap warning so tests can assert on it.
      process.emitWarning(
        `Possible EventTarget memory leak detected. ${count} abort listeners added to [AbortSignal]. MaxListeners is ${PARENT_LISTENER_LIMIT}.`,
        "MaxListenersExceededWarning",
      );
    }
    return original(type, listener as never, options as never);
  }) as typeof signal.addEventListener;
}