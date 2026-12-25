/**
 * WCAG AA contrast for the admin palette, computed from the tokens in
 * app.css (light and dark admin scopes). Text pairs need 4.5:1.
 *
 * The destructive token does two jobs: a fill under
 * `text-destructive-foreground` (Button / Badge `destructive`, the error
 * toast) and a text colour on cards (`text-destructive`, the outline
 * "Erase personal data" button). Both have to pass, in both themes.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  new URL("../../../app.css", import.meta.url).pathname,
  "utf8",
);

/** Body of the first rule whose selector line is exactly `selector {`. */
function block(selector: string): string {
  const start = css.indexOf(`\n  ${selector} {`);
  if (start === -1) throw new Error(`no block ${selector}`);
  const open = css.indexOf("{", start);
  return css.slice(open + 1, css.indexOf("\n  }", open));
}

function tokens(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2];
  return out;
}

type RGB = [number, number, number];

function oklch(value: string): RGB {
  const m = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value.trim());
  if (!m) throw new Error(`not a plain oklch(): ${value}`);
  const [L, C, h] = m.slice(1).map(Number);
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  return [
    clamp(4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s),
    clamp(-1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s),
    clamp(-0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s),
  ];
}

const luminance = ([r, g, b]: RGB) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function contrast(a: string, b: string): number {
  const ya = luminance(oklch(a));
  const yb = luminance(oklch(b));
  return (Math.max(ya, yb) + 0.05) / (Math.min(ya, yb) + 0.05);
}

const light = tokens(block('[data-surface="admin"]'));
const dark = { ...light, ...tokens(block('.dark [data-surface="admin"]')) };

describe.each([
  ["light", light],
  ["dark", dark],
])("admin %s theme contrast", (_name, t) => {
  it("text on a filled destructive button / badge / toast is 4.5:1", () => {
    expect(
      contrast(t["--color-destructive-foreground"], t["--color-destructive"]),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("destructive text on card, background and popover is 4.5:1", () => {
    for (const surface of [
      "--color-card",
      "--color-background",
      "--color-popover",
    ]) {
      expect(
        contrast(t["--color-destructive"], t[surface]),
        surface,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});
