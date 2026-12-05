import { afterAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  loadProviderBundle,
  unloadProviderModules,
} from "../../src/fleets/vega/providers/loader.js";
import type { UpstreamProviderEntry } from "../../src/fleets/vega/types.js";

function countAbortListeners(signal: AbortSignal): { get: () => number } {
  let count = 0;
  const original = signal.addEventListener.bind(signal);
  signal.addEventListener = ((type: string, listener: unknown, options?: unknown) => {
    if (type === "abort") count += 1;
    return original(type, listener as never, options as never);
  }) as typeof signal.addEventListener;
  return { get: () => count };
}

// Mirrors the vendored 4khdhub abortableTimeout leak pattern: a helper that
// attaches an abort listener per call and never removes it.
const LEAKY_MODULE = `
// @vega-provider leakytest
// @vega-version 1.0.0
"use strict";
function abortableTimeout(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    });
  });
}
function getStream(args) {
  const calls = [];
  for (let i = 0; i < 50; i += 1) {
    calls.push(abortableTimeout(1, args.signal).catch(() => {}));
  }
  return Promise.all(calls).then(() => []);
}
module.exports = { getStream };
`;

const STUB_MODULE = (name: string) => `
// @vega-provider leakytest
// @vega-version 1.0.0
"use strict";
module.exports = { ${name}: () => [] };
`;

describe("loader signal wrapping", () => {
  let dir: string;

  it("loads a leaky stream module and keeps the parent signal clean", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "vega-loader-"));
    const providerDir = path.join(dir, "leakytest");
    await mkdir(providerDir, { recursive: true });
    await writeFile(path.join(providerDir, "stream.js"), LEAKY_MODULE, "utf8");
    await writeFile(path.join(providerDir, "posts.js"), STUB_MODULE("getSearchPosts"), "utf8");
    await writeFile(path.join(providerDir, "meta.js"), STUB_MODULE("getMeta"), "utf8");

    const entry: UpstreamProviderEntry = {
      value: "leakytest",
      version: "1.0.0",
      disabled: false,
    };
    const bundle = await loadProviderBundle(entry, providerDir);
    try {
      const parent = new AbortController();
      const counter = countAbortListeners(parent.signal);
      // 50 internal leaky listener attachments happen inside the module, but
      // they must land on the per-call child signal, not the parent.
      const result = await bundle.modules.stream.getStream({
        link: "https://example.invalid",
        type: "movie",
        signal: parent.signal,
        providerContext: {},
      });
      expect(result).toEqual([]);
      expect(counter.get()).toBe(1); // only the guard's forwarder
    } finally {
      unloadProviderModules(providerDir);
    }
  });

  it("does not wrap modules without a signal contract", async () => {
    dir = dir ?? (await mkdtemp(path.join(tmpdir(), "vega-loader-")));
    const providerDir = path.join(dir, "nowrap");
    await mkdir(providerDir, { recursive: true });
    await writeFile(
      path.join(providerDir, "stream.js"),
      `// @vega-provider nowrap\n// @vega-version 1.0.0\n"use strict";\nfunction getStream() { return []; }\nmodule.exports = { getStream };\n`,
      "utf8",
    );
    await writeFile(
      path.join(providerDir, "posts.js"),
      "// @vega-provider nowrap\n// @vega-version 1.0.0\nmodule.exports = { getSearchPosts: () => [] };\n",
      "utf8",
    );
    await writeFile(
      path.join(providerDir, "meta.js"),
      "// @vega-provider nowrap\n// @vega-version 1.0.0\nmodule.exports = { getMeta: () => [] };\n",
      "utf8",
    );
    const entry: UpstreamProviderEntry = { value: "nowrap", version: "1.0.0", disabled: false };
    const bundle = await loadProviderBundle(entry, providerDir);
    try {
      expect(bundle.modules.stream.getStream({} as never)).toEqual([]);
    } finally {
      unloadProviderModules(providerDir);
    }
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });
});