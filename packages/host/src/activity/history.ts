import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { HistoryConsumer } from "./events.js";

const maxRecordBytes = 64_384;
const maxPending = 64;

export function createFileHistory(filePath: string): HistoryConsumer {
  const path = resolve(filePath);
  const uid = process.getuid?.();
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND |
    constants.O_NOFOLLOW | constants.O_NONBLOCK;
  let tail = Promise.resolve();
  let pending = 0;

  async function append(line: string): Promise<void> {
    const parent = await stat(dirname(path));
    if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o077) !== 0) return;
    const file = await open(path, flags, 0o600);
    try {
      const info = await file.stat();
      if (info.isFile() && info.uid === uid && info.nlink === 1 && (info.mode & 0o077) === 0) {
        await file.appendFile(line);
      }
    } finally {
      await file.close();
    }
  }

  return (event) => {
    if (uid === undefined || pending >= maxPending) return;
    const serialized = JSON.stringify(event);
    if (Buffer.byteLength(serialized) + 1 > maxRecordBytes) return;
    pending += 1;
    tail = tail
      .then(() => append(`${serialized}\n`))
      .catch(() => {})
      .finally(() => { pending -= 1; });
    return tail;
  };
}
