/** Minimal argument validation for tool inputs (the JSON schema is advisory for clients). */

export class ToolInputError extends Error {}

type Args = Record<string, unknown>;

export function str(
  args: Args,
  key: string,
  opts: { required?: boolean; max?: number } = {},
): string | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === "") {
    if (opts.required) throw new ToolInputError(`"${key}" is required`);
    return undefined;
  }
  if (typeof v !== "string")
    throw new ToolInputError(`"${key}" must be a string`);
  const max = opts.max ?? 500;
  if (v.length > max)
    throw new ToolInputError(`"${key}" is longer than ${max} characters`);
  return v;
}

export function int(
  args: Args,
  key: string,
  opts: {
    min?: number;
    max?: number;
    fallback?: number;
    required?: boolean;
  } = {},
): number | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === "") {
    if (opts.required) throw new ToolInputError(`"${key}" is required`);
    return opts.fallback;
  }
  const n = typeof v === "string" && /^-?\d+$/.test(v) ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n)) {
    throw new ToolInputError(`"${key}" must be an integer`);
  }
  if (opts.min !== undefined && n < opts.min)
    throw new ToolInputError(`"${key}" must be ≥ ${opts.min}`);
  if (opts.max !== undefined && n > opts.max)
    throw new ToolInputError(`"${key}" must be ≤ ${opts.max}`);
  return n;
}

export function oneOf<T extends string>(
  args: Args,
  key: string,
  allowed: readonly T[],
  fallback?: T,
): T | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === "") return fallback;
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
    throw new ToolInputError(`"${key}" must be one of: ${allowed.join(", ")}`);
  }
  return v as T;
}

export function bool(args: Args, key: string): boolean {
  return args[key] === true || args[key] === "true";
}

/** Opaque offset cursor. */
export function decodeCursor(raw: string | undefined): number {
  if (!raw) return 0;
  let n: number;
  try {
    n = Number.parseInt(atob(raw.replace(/-/g, "+").replace(/_/g, "/")), 10);
  } catch {
    throw new ToolInputError("invalid cursor");
  }
  if (!Number.isInteger(n) || n < 0 || n > 1_000_000)
    throw new ToolInputError("invalid cursor");
  return n;
}

export function encodeCursor(offset: number): string {
  return btoa(String(offset))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
