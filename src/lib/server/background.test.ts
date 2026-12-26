import { describe, expect, it, vi } from "vitest";
import { background, waitUntilOf } from "./background";

describe("background", () => {
  it("hands the work to platform.context.waitUntil, called as a method", async () => {
    const seen: Promise<unknown>[] = [];
    const context = {
      waitUntil(this: unknown, p: Promise<unknown>) {
        // The Workers ExecutionContext rejects a detached call.
        expect(this).toBe(context);
        seen.push(p);
      },
    };
    let done = false;
    background(
      { context },
      new Promise<void>((r) =>
        setTimeout(() => {
          done = true;
          r();
        }, 5),
      ),
    );
    expect(seen).toHaveLength(1);
    await seen[0];
    expect(done).toBe(true);
  });

  it("swallows rejections so background work never fails the request", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const seen: Promise<unknown>[] = [];
    background(
      { context: { waitUntil: (p) => void seen.push(p) } },
      Promise.reject(new Error("boom")),
    );
    await expect(seen[0]).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("still runs the work without a context (dev, tests)", async () => {
    const work = vi.fn(async () => {});
    expect(() => background(undefined, work())).not.toThrow();
    expect(() => background({}, work())).not.toThrow();
    expect(work).toHaveBeenCalledTimes(2);
    expect(waitUntilOf(undefined)).toBeUndefined();
  });
});
