import { describe, expect, it } from "vitest";
import {
  createPrivateKey,
  createVerify,
  generateKeyPairSync,
} from "node:crypto";
import {
  GitHubError,
  INSTALLATION_TOKEN_PERMISSIONS,
  mintInstallationToken,
  pemToPkcs8,
  signAppJwt,
} from "./github-app";

// A throwaway key generated per run: no real credential lives in the repo.
const { privateKey: pkcs1Pem, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const pkcs8Pem = createPrivateKey(pkcs1Pem).export({
  type: "pkcs8",
  format: "pem",
}) as string;

function decodePart(part: string) {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

function verifies(jwt: string): boolean {
  const [h, p, s] = jwt.split(".");
  const v = createVerify("RSA-SHA256");
  v.update(`${h}.${p}`);
  return v.verify(publicKey, Buffer.from(s!, "base64url"));
}

describe("signAppJwt", () => {
  it("signs an RS256 JWT that verifies with the public key (PKCS#1 key)", async () => {
    expect(pkcs1Pem).toContain("BEGIN RSA PRIVATE KEY");
    const jwt = await signAppJwt("12345", pkcs1Pem, 1_800_000_000);
    const [h, p] = jwt.split(".");
    expect(decodePart(h!)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decodePart(p!)).toEqual({
      iat: 1_800_000_000 - 60,
      exp: 1_800_000_000 + 540,
      iss: "12345",
    });
    expect(verifies(jwt)).toBe(true);
  });

  it("accepts a PKCS#8 key and a key pasted with literal \\n escapes", async () => {
    expect(verifies(await signAppJwt("1", pkcs8Pem))).toBe(true);
    const escaped = pkcs1Pem.trim().replace(/\n/g, "\\n");
    expect(verifies(await signAppJwt("1", escaped))).toBe(true);
  });

  it("keeps the token lifetime under GitHub's 10-minute limit", async () => {
    const [, p] = (await signAppJwt("1", pkcs1Pem, 1000)).split(".");
    const { iat, exp } = decodePart(p!);
    expect(exp - iat).toBeLessThanOrEqual(600);
  });

  it("produces the same DER for PKCS#1 as node's own PKCS#8 export", () => {
    const fromPkcs1 = Buffer.from(pemToPkcs8(pkcs1Pem));
    const fromPkcs8 = Buffer.from(pemToPkcs8(pkcs8Pem));
    expect(fromPkcs1.equals(fromPkcs8)).toBe(true);
  });

  it("rejects something that is not a private key", async () => {
    await expect(signAppJwt("1", "not a key")).rejects.toThrow();
    await expect(signAppJwt("1", publicKey)).rejects.toThrow();
  });
});

describe("mintInstallationToken", () => {
  const creds = {
    appId: "12345",
    privateKey: pkcs1Pem,
    installationId: "678",
    repo: "acme/site",
  };

  it("requests a token scoped to one repo and the updater permissions", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const token = await mintInstallationToken(creds, (async (
      url: string,
      init: RequestInit,
    ) => {
      seen = { url, init };
      return new Response(JSON.stringify({ token: "ghs_secret" }), {
        status: 201,
      });
    }) as unknown as typeof fetch);
    expect(token).toBe("ghs_secret");
    expect(seen!.url).toBe(
      "https://api.github.com/app/installations/678/access_tokens",
    );
    expect(seen!.init.method).toBe("POST");
    const body = JSON.parse(String(seen!.init.body));
    expect(body).toEqual({
      repositories: ["site"],
      permissions: {
        actions: "write",
        contents: "read",
        pull_requests: "read",
      },
    });
    expect(INSTALLATION_TOKEN_PERMISSIONS).toEqual(body.permissions);
    const auth = (seen!.init.headers as Record<string, string>).authorization!;
    expect(auth.startsWith("Bearer ")).toBe(true);
    expect(verifies(auth.slice(7))).toBe(true);
  });

  it("fails with the status only, never GitHub's body", async () => {
    const err = await mintInstallationToken(
      creds,
      (async () =>
        new Response('{"message":"Bad credentials","token":"leak"}', {
          status: 401,
        })) as unknown as typeof fetch,
    ).catch((e) => e);
    expect(err).toBeInstanceOf(GitHubError);
    expect(err.status).toBe(401);
    expect(String(err.message)).not.toContain("leak");
  });
});
