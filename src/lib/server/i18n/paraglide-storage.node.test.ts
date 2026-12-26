import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  installParaglideAsyncStorage,
  type ParaglideStorageRuntime,
} from "./paraglide-storage";

type Store = { locale: string };
type Storage = {
  run<T>(store: Store, cb: () => T): T;
  getStore(): Store | undefined;
};

function fakeRuntime() {
  const rt = {
    serverAsyncLocalStorage: undefined as Storage | undefined,
    overwriteServerAsyncLocalStorage(s: never) {
      rt.serverAsyncLocalStorage = s as Storage;
    },
  };
  return rt;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("installParaglideAsyncStorage", () => {
  it("keeps each concurrent request's locale isolated", async () => {
    const rt = fakeRuntime();
    installParaglideAsyncStorage(rt as ParaglideStorageRuntime);
    const als = rt.serverAsyncLocalStorage!;
    const read = () => als.getStore()?.locale;

    const render = (locale: string, delays: number[]) =>
      als.run({ locale }, async () => {
        const seen: (string | undefined)[] = [read()];
        for (const d of delays) {
          await sleep(d);
          seen.push(read());
        }
        return seen;
      });

    // th awaits longer than en, so en starts and finishes in the middle
    // of the th render — the interleaving that broke the old mock.
    const [th, en] = await Promise.all([
      render("th", [10, 30]),
      render("en", [5, 5]),
    ]);
    expect(th).toEqual(["th", "th", "th"]);
    expect(en).toEqual(["en", "en", "en"]);
    expect(read()).toBeUndefined();
  });

  it("does not replace an existing store", () => {
    const existing = { run: () => undefined, getStore: () => undefined };
    const rt = fakeRuntime();
    rt.serverAsyncLocalStorage = existing as unknown as Storage;
    installParaglideAsyncStorage(rt as ParaglideStorageRuntime);
    expect(rt.serverAsyncLocalStorage).toBe(existing);
  });

  it("is what hooks.server.ts installs (no module-global mock)", () => {
    const hooks = readFileSync(
      new URL("../../../hooks.server.ts", import.meta.url),
      "utf8",
    );
    expect(hooks).toMatch(/installParaglideAsyncStorage\(paraglideRuntime\)/);
    expect(hooks).not.toMatch(/store\.current/);
  });
});
