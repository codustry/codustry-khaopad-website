/**
 * GitHub App authentication for the updater, on WebCrypto only.
 *
 * Flow: sign a short-lived App JWT (RS256) with the App's private key,
 * then exchange it for an installation access token that is narrowed at
 * mint time to ONE repository and the three permissions the updater
 * uses. A token is minted per request and never cached, logged, stored
 * or returned to the browser: it lives in this isolate for the duration
 * of one page load or action.
 *
 * GitHub hands out private keys as PKCS#1 PEM ("BEGIN RSA PRIVATE KEY");
 * WebCrypto only imports PKCS#8, so a PKCS#1 key is wrapped in the
 * PKCS#8 envelope here (a fixed ASN.1 header around the same bytes).
 */

export const GITHUB_API = "https://api.github.com";

/**
 * Permissions requested for every installation token. The App itself
 * must grant at least these (docs/UPDATING.md); asking for less than the
 * App has is how the token is kept narrower than the App.
 */
export const INSTALLATION_TOKEN_PERMISSIONS = {
  actions: "write",
  contents: "read",
  pull_requests: "read",
} as const;

export function githubHeaders(token?: string): Record<string, string> {
  const h: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "khaopad-updater",
  };
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

// ─── base64url / DER helpers ───────────────────────────────

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlEncodeJson(value: unknown): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
}

function base64Decode(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function derLength(len: number): number[] {
  if (len < 0x80) return [len];
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  return [0x80 | bytes.length, ...bytes];
}

function derWrap(tag: number, content: Uint8Array): Uint8Array {
  const len = derLength(content.length);
  const out = new Uint8Array(1 + len.length + content.length);
  out[0] = tag;
  out.set(len, 1);
  out.set(content, 1 + len.length);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** INTEGER 0 (version) + AlgorithmIdentifier { rsaEncryption, NULL }. */
const PKCS8_RSA_PREFIX = new Uint8Array([
  0x02, 0x01, 0x00, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d,
  0x01, 0x01, 0x01, 0x05, 0x00,
]);

/** Wrap a PKCS#1 RSAPrivateKey DER in a PKCS#8 PrivateKeyInfo DER. */
export function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  return derWrap(0x30, concat(PKCS8_RSA_PREFIX, derWrap(0x04, pkcs1)));
}

/**
 * Normalise a PEM from a Worker secret and return PKCS#8 DER bytes.
 * Accepts PKCS#1 or PKCS#8, real newlines or literal `\n` escapes (how a
 * multi-line key often survives a copy into a single-line secret field).
 */
export function pemToPkcs8(pem: string): Uint8Array {
  const text = pem.replace(/\\n/g, "\n").trim();
  const m =
    /-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----([\s\S]+?)-----END \1-----/.exec(
      text,
    );
  if (!m) throw new Error("Private key is not a PEM private key");
  const der = base64Decode(m[2]!.replace(/\s+/g, ""));
  return m[1] === "RSA PRIVATE KEY" ? pkcs1ToPkcs8(der) : der;
}

async function importSigningKey(pem: string): Promise<CryptoKey> {
  const der = pemToPkcs8(pem);
  return crypto.subtle.importKey(
    "pkcs8",
    der as unknown as ArrayBuffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

/**
 * Sign a GitHub App JWT. `iat` is backdated 60s for clock skew; `exp` is
 * 9 minutes ahead (GitHub's maximum is 10). `appId` is the App ID or its
 * Client ID — GitHub accepts either as `iss`.
 */
export async function signAppJwt(
  appId: string,
  privateKeyPem: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  const key = await importSigningKey(privateKeyPem);
  const header = base64UrlEncodeJson({ alg: "RS256", typ: "JWT" });
  const payload = base64UrlEncodeJson({
    iat: nowSeconds - 60,
    exp: nowSeconds + 9 * 60,
    iss: appId,
  });
  const signingInput = `${header}.${payload}`;
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

export type AppCredentials = {
  appId: string;
  privateKey: string;
  installationId: string;
  /** `owner/name` */
  repo: string;
};

/**
 * Mint an installation token restricted to `creds.repo` and
 * {@link INSTALLATION_TOKEN_PERMISSIONS}. Errors carry the HTTP status
 * only — GitHub's error body is not echoed, and the token never is.
 */
export async function mintInstallationToken(
  creds: AppCredentials,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const jwt = await signAppJwt(creds.appId, creds.privateKey);
  const repoName = creds.repo.split("/")[1]!;
  const res = await fetchFn(
    `${GITHUB_API}/app/installations/${encodeURIComponent(creds.installationId)}/access_tokens`,
    {
      method: "POST",
      headers: { ...githubHeaders(jwt), "content-type": "application/json" },
      body: JSON.stringify({
        repositories: [repoName],
        permissions: INSTALLATION_TOKEN_PERMISSIONS,
      }),
    },
  );
  if (!res.ok) {
    throw new GitHubError(
      `GitHub App token request failed (HTTP ${res.status})`,
      res.status,
    );
  }
  const body = (await res.json()) as { token?: unknown };
  if (typeof body.token !== "string" || !body.token) {
    throw new GitHubError("GitHub App token response had no token", 502);
  }
  return body.token;
}
