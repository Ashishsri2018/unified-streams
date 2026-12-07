import fs from 'node:fs';
import path from 'node:path';

export function fsyncDirSync(dir: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch {
    // Directory fsync is best effort; some filesystems reject opening dirs.
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close failures during best-effort fsync.
      }
    }
  }
}

export function writeFileAtomicSync(
  filePath: string,
  data: string | Buffer,
  options: { mode?: number } = {},
): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const mode = options.mode ?? 0o600;
  const temp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`,
  );
  let fd: number | undefined;
  try {
    fd = fs.openSync(temp, 'w', mode);
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } catch (error) {
    try {
      fs.unlinkSync(temp);
    } catch {
      // The temp file may not have been created.
    }
    throw error;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close failures after a write error.
      }
    }
  }
  try {
    fs.renameSync(temp, filePath);
  } catch (error) {
    try {
      fs.unlinkSync(temp);
    } catch {
      // The temp file may already be gone.
    }
    throw error;
  }
  try {
    fs.chmodSync(filePath, mode);
  } catch {
    // The temp file mode already limits access on POSIX systems.
  }
  fsyncDirSync(dir);
}
