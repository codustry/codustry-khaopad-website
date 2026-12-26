import type { RequestHandler } from "./$types";
import { validatePlatformEnv } from "$lib/server/config/platform-status";
import { createAuth, authEnvFrom } from "$lib/server/auth";
import {
  guardedAuthHandler,
  warnIfLimiterMissing,
} from "$lib/server/auth/rate-limit-guard";

const handleAuth: RequestHandler = async ({ request, platform }) => {
  const env = platform?.env;
  const check = validatePlatformEnv(env);
  if (!check.ok) {
    return new Response(
      JSON.stringify({
        error: "configuration_required",
        message: check.message,
        missing: check.missing,
      }),
      {
        status: 503,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      },
    );
  }
  if (!env) {
    return new Response(
      JSON.stringify({
        error: "configuration_required",
        message: "Cloudflare bindings are not available.",
        missing: ["platform.env"],
      }),
      {
        status: 503,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      },
    );
  }

  const auth = createAuth(env.DB, authEnvFrom(env));
  warnIfLimiterMissing(
    env.AUTH_RATE_LIMITER,
    (env as { WORKERS_ENV?: string }).WORKERS_ENV,
  );

  return guardedAuthHandler(auth, request, env.AUTH_RATE_LIMITER);
};

export const GET = handleAuth;
export const POST = handleAuth;
