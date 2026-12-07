import { describe, expect, it } from "vitest";
import { readTarGz } from "../../src/core/tarball.js";
import { craftTarGz, createTarGz } from "./testTarballs.js";

describe("tarball reader", () => {
  it("extracts selected files and strips the archive root", async () => {
    const archive = await createTarGz({
      "nuvio-plugin/manifest.json": '{"scrapers":[]}',
      "nuvio-plugin/providers/a.js": "module.exports = 1;",
      "nuvio-plugin/README.md": "ignored",
    });

    const files = await readTarGz(archive, {
      select: (name) => name === "manifest.json" || name.startsWith("providers/"),
    });

    expect(Array.from(files.keys()).sort()).toEqual([
      "manifest.json",
      "providers/a.js",
    ]);
    expect(files.get("providers/a.js")?.toString("utf8")).toBe(
      "module.exports = 1;",
    );
  });

  it("rejects unsafe archive paths", async () => {
    const archive = craftTarGz([{ name: "../escape.js", content: "bad" }]);
    await expect(readTarGz(archive)).rejects.toThrow(/unsafe path/);
  });

  it("rejects archives with multiple top-level directories", async () => {
    const archive = await createTarGz({
      "root-a/manifest.json": "{}",
      "root-b/providers/a.js": "x",
    });
    await expect(readTarGz(archive)).rejects.toThrow(
      /multiple top-level directories/,
    );
  });

  it("rejects files that exceed the per-file limit", async () => {
    const archive = await createTarGz({
      "root/manifest.json": "12345",
    });
    await expect(readTarGz(archive, { maxFileBytes: 4 })).rejects.toThrow(
      /byte limit/,
    );
  });

  it("rejects archives without a top-level directory", async () => {
    const archive = await createTarGz({
      "manifest.json": "{}",
    });
    await expect(readTarGz(archive)).rejects.toThrow(
      /missing a top-level directory/,
    );
  });

  it("rejects archives that exceed the entry limit", async () => {
    const archive = await createTarGz({
      "root/a.txt": "a",
      "root/b.txt": "b",
      "root/c.txt": "c",
    });
    await expect(readTarGz(archive, { maxEntries: 2 })).rejects.toThrow(
      /entry limit/,
    );
  });

  it("rejects archives that exceed the total byte limit", async () => {
    const archive = await createTarGz({
      "root/a.txt": "aaaa",
      "root/b.txt": "bbbb",
    });
    await expect(readTarGz(archive, { maxTotalBytes: 5 })).rejects.toThrow(
      /byte limit/,
    );
  });

  it("rejects archives that exceed the compressed byte limit", async () => {
    const archive = await createTarGz({ "root/a.txt": "a" });
    await expect(readTarGz(archive, { maxCompressedBytes: 1 })).rejects.toThrow(
      /byte limit/,
    );
  });

  it("rejects archives with an excessive decompression ratio", async () => {
    const archive = craftTarGz([
      { name: "root/bomb.bin", content: Buffer.alloc(4 * 1024 * 1024) },
    ]);
    await expect(readTarGz(archive)).rejects.toThrow();
  });
});
