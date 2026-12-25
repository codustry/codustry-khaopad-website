/**
 * Updater configuration, read from Worker secrets and vars.
 *
 *   KHAOPAD_UPDATER_APP_ID           secret  GitHub App ID (or Client ID)
 *   KHAOPAD_UPDATER_PRIVATE_KEY      secret  the App's private key (PEM)
 *   KHAOPAD_UPDATER_INSTALLATION_ID  secret  installation on the site repo
 *   KHAOPAD_UPDATER_REPO             var     the site repo, `owner/name`
 *   KHAOPAD_UPDATER_STAGING_URL      var     optional, shown after Prepare
 *
 * Anything missing or malformed means "not configured": the page still
 * shows the available release and its notes, with manual instructions
 * and no buttons. The result names what is missing, never a value.
 */
import type { AppCredentials } from "./github-app";

export type UpdaterConfig =
  | { configured: true; creds: AppCredentials; stagingUrl: string | null }
  | { configured: false; missing: string[]; stagingUrl: string | null };

const REPO_PATTERN = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const APP_ID_PATTERN = /^(\d{1,20}|Iv[0-9A-Za-z.]{4,40})$/;
const INSTALLATION_ID_PATTERN = /^\d{1,20}$/;

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function httpsUrl(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

export function readUpdaterConfig(
  env: Record<string, unknown> | undefined,
): UpdaterConfig {
  const appId = str(env?.KHAOPAD_UPDATER_APP_ID);
  const privateKey = str(env?.KHAOPAD_UPDATER_PRIVATE_KEY);
  const installationId = str(env?.KHAOPAD_UPDATER_INSTALLATION_ID);
  const repo = str(env?.KHAOPAD_UPDATER_REPO);
  const stagingUrl = httpsUrl(env?.KHAOPAD_UPDATER_STAGING_URL);

  const missing: string[] = [];
  if (!APP_ID_PATTERN.test(appId)) missing.push("KHAOPAD_UPDATER_APP_ID");
  if (!privateKey.includes("PRIVATE KEY")) {
    missing.push("KHAOPAD_UPDATER_PRIVATE_KEY");
  }
  if (!INSTALLATION_ID_PATTERN.test(installationId)) {
    missing.push("KHAOPAD_UPDATER_INSTALLATION_ID");
  }
  if (!REPO_PATTERN.test(repo)) missing.push("KHAOPAD_UPDATER_REPO");

  if (missing.length) return { configured: false, missing, stagingUrl };
  return {
    configured: true,
    creds: { appId, privateKey, installationId, repo },
    stagingUrl,
  };
}
