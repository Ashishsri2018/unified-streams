import path from "node:path";
import { Readable } from "node:stream";
import { Parser } from "tar";

const DEFAULT_MAX_ENTRIES = 5_000;
const DEFAULT_MAX_FILE_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const DEFAULT_MAX_COMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_DECOMPRESSION_RATIO = 200;

export interface TarballOptions {
  select?: (relativePath: string) => boolean;
  stripTopLevel?: boolean;
  maxEntries?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxCompressedBytes?: number;
}

export class TarballError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TarballError";
  }
}

function safeRelativePath(value: string): string | null {
  if (value.length === 0 || value.startsWith("/") || value.includes("\0") || value.includes("\\")) {
    return null;
  }
  const normalized = path.posix.normalize(value);
  if (
    normalized.length === 0 ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    return null;
  }
  return normalized;
}

export async function readTarGz(
  archive: Buffer,
  options: TarballOptions = {},
): Promise<Map<string, Buffer>> {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const maxCompressedBytes = options.maxCompressedBytes ?? DEFAULT_MAX_COMPRESSED_BYTES;
  const select = options.select ?? (() => true);
  const stripTopLevel = options.stripTopLevel ?? true;

  if (archive.length === 0) throw new TarballError("archive is empty");
  if (archive.length > maxCompressedBytes) {
    throw new TarballError(`archive exceeds the ${maxCompressedBytes} byte limit`);
  }

  const files = new Map<string, Buffer>();
  let root: string | null = null;
  let entryCount = 0;
  let totalBytes = 0;
  let failure: Error | null = null;
  let settled = false;
  const parserRef: { current?: Parser } = {};

  const fail = (error: Error): void => {
    if (failure) return;
    failure = error;
    parserRef.current?.abort(error);
  };

  const parser = new Parser({
    strict: true,
    maxDecompressionRatio: MAX_DECOMPRESSION_RATIO,
    onReadEntry: (entry) => {
      if (failure) {
        entry.resume();
        return;
      }
      if (entry.type !== "File") {
        entry.resume();
        return;
      }

      entryCount += 1;
      if (entryCount > maxEntries) {
        entry.resume();
        fail(new TarballError(`archive exceeds the ${maxEntries} entry limit`));
        return;
      }
      if (!Number.isFinite(entry.size) || entry.size < 0 || entry.size > maxFileBytes) {
        entry.resume();
        fail(new TarballError(`archive entry ${entry.path} exceeds the ${maxFileBytes} byte limit`));
        return;
      }
      totalBytes += entry.size;
      if (totalBytes > maxTotalBytes) {
        entry.resume();
        fail(new TarballError(`archive exceeds the ${maxTotalBytes} byte limit`));
        return;
      }

      let relative = safeRelativePath(entry.path);
      if (!relative) {
        entry.resume();
        fail(new TarballError(`archive contains an unsafe path: ${entry.path}`));
        return;
      }
      if (stripTopLevel) {
        const slash = relative.indexOf("/");
        if (slash <= 0) {
          entry.resume();
          fail(new TarballError(`archive entry ${entry.path} is missing a top-level directory`));
          return;
        }
        const entryRoot = relative.slice(0, slash);
        if (root === null) {
          root = entryRoot;
        } else if (root !== entryRoot) {
          entry.resume();
          fail(new TarballError(`archive contains multiple top-level directories`));
          return;
        }
        relative = relative.slice(slash + 1);
        relative = safeRelativePath(relative) ?? "";
      }
      const safePath = relative;
      if (!safePath) {
        entry.resume();
        fail(new TarballError(`archive contains an unsafe path: ${entry.path}`));
        return;
      }
      if (!select(safePath)) {
        entry.resume();
        return;
      }

      const chunks: Buffer[] = [];
      let size = 0;
      entry.on("data", (chunk: Buffer) => {
        if (failure) return;
        size += chunk.length;
        if (size > maxFileBytes) {
          fail(new TarballError(`archive entry ${entry.path} exceeds the ${maxFileBytes} byte limit`));
          return;
        }
        chunks.push(chunk);
      });
      entry.on("end", () => {
        if (failure) return;
        if (size !== entry.size) {
          fail(new TarballError(`archive entry ${entry.path} has an invalid size`));
          return;
        }
        files.set(safePath, Buffer.concat(chunks, size));
      });
      entry.on("error", (error: unknown) => {
        fail(error instanceof Error ? error : new Error(String(error)));
      });
    },
  });

  parserRef.current = parser;

  await new Promise<void>((resolve, reject) => {
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };
    parser.once("error", (error: unknown) => {
      finish(
        failure ??
          (error instanceof Error ? error : new Error(String(error))),
      );
    });
    parser.once("end", () => {
      finish(failure ?? undefined);
    });
    Readable.from([archive]).pipe(parser);
  });

  return files;
}
