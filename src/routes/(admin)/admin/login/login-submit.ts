/**
 * Why a sign-in failed, as a reason the page turns into a translated
 * message. Better Auth's own `message` is English only ("Invalid email or
 * password"), so it is never shown as is.
 */
export type LoginFailure =
  "invalid" | "rate_limited" | "unverified" | "unknown";

export type LoginSubmitResult =
  { ok: true } | { ok: false; reason: LoginFailure };

/** Maps a failed sign-in response (status and JSON body) to a reason. */
export function loginFailureReason(
  status: number,
  body: unknown,
): LoginFailure {
  if (status === 429) return "rate_limited";
  const code =
    body && typeof body === "object" && "code" in body
      ? Reflect.get(body, "code")
      : undefined;
  if (code === "EMAIL_NOT_VERIFIED") return "unverified";
  if (
    code === "INVALID_EMAIL_OR_PASSWORD" ||
    code === "INVALID_EMAIL" ||
    code === "INVALID_PASSWORD" ||
    code === "USER_NOT_FOUND" ||
    status === 401
  ) {
    return "invalid";
  }
  return "unknown";
}

export const submitEmailLogin = async (
  e: SubmitEvent,
  creds: { email: string; password: string },
): Promise<LoginSubmitResult> => {
  e.preventDefault();

  const res = await fetch("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(creds),
  });

  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    return { ok: false, reason: loginFailureReason(res.status, body) };
  }

  return { ok: true };
};
