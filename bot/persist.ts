// Serialized asynchronous atomic JSON persistence: one promise chain per file path so concurrent
// writes never collide on the same .tmp file and older snapshots never overwrite newer ones.

import { rename, unlink, writeFile } from "node:fs/promises";

export interface JsonStoreOps {
  writeFile?: typeof writeFile;
  rename?: typeof rename;
  unlink?: typeof unlink;
}

export interface JsonStore {
  saver(file: string): (state: unknown) => Promise<void>;
  drain(): Promise<void>;
}

export function createJsonStore(ops: JsonStoreOps = {}): JsonStore {
  const write = ops.writeFile ?? writeFile;
  const move = ops.rename ?? rename;
  const remove = ops.unlink ?? unlink;
  const chains = new Map<string, Promise<void>>();

  const saver = (file: string) => (state: unknown): Promise<void> => {
    // Serialize now, not when an earlier write finishes: the caller may mutate the state object while
    // this write waits in the chain, and this snapshot must reflect the moment save() was called.
    let json: string;
    try {
      json = JSON.stringify(state);
    } catch (e) {
      return Promise.reject(e);
    }
    const prev = chains.get(file) ?? Promise.resolve();
    const run = prev.then(async () => {
      const tmp = `${file}.tmp`;
      try {
        await write(tmp, json, { mode: 0o600 });
        await move(tmp, file);
      } catch (e) {
        await remove(tmp).catch(() => {});
        throw e;
      }
    });
    const tail = run.catch(() => {});
    chains.set(file, tail);
    void tail.finally(() => {
      if (chains.get(file) === tail) chains.delete(file);
    });
    return run;
  };

  const drain = async (): Promise<void> => {
    while (chains.size > 0) await Promise.all([...chains.values()]);
  };

  return { saver, drain };
}
