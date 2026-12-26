import { DrizzleQueryError } from "drizzle-orm/errors";

/**
 * Since drizzle-orm 0.44, every failed query throws a `DrizzleQueryError`
 * whose message is `Failed query: <sql>\nparams: <values>` and whose
 * `cause` is the driver's own error (e.g. D1's
 * "D1_ERROR: UNIQUE constraint failed: shop_products.sku").
 *
 * Code that classifies database failures by message must look at the
 * driver error, not the wrapper: the wrapper's SQL text names every
 * column of the statement, so `includes("cart_id")` would match an
 * unrelated order_number violation. And a message shown to a user must
 * never carry the SQL and bound parameters.
 */
export function rootDbError(err: unknown): unknown {
  let current = err;
  for (let depth = 0; depth < 5; depth++) {
    if (current instanceof DrizzleQueryError && current.cause) {
      current = current.cause;
    } else {
      break;
    }
  }
  return current;
}

/** The driver-level message for a database error; other errors unchanged. */
export function dbErrorMessage(err: unknown): string {
  const root = rootDbError(err);
  return root instanceof Error ? root.message : String(root);
}
