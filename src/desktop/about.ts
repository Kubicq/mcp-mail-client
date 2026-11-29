import { app } from 'electron';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Facts shown in "O aplikaci". The version comes from package.json (the release workflow sets it from the tag). */
export const REPO = 'https://github.com/Kubicq/mcp-mail-client';
export const RELEASES = `${REPO}/releases`;
/** GitHub redirects this to the newest release, whatever its version. */
export const LATEST_RELEASE = `${RELEASES}/latest`;
/** Direct download of the newest installer (the release workflow uploads it under this fixed name too). */
export const LATEST_INSTALLER = `${RELEASES}/latest/download/MCP-Mail-Client-Setup.exe`;

/**
 * The app's own version from its package.json (dist/desktop/../../package.json, the same layout in the
 * source tree and in the installed app). app.getVersion() is only a fallback: it reports Electron's own
 * version when the app is started through another entry script.
 */
export function appVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')) as { version?: string };
    if (pkg.version) return pkg.version;
  } catch {
    /* fall back */
  }
  return app.getVersion();
}

export interface AppInfo {
  name: string;
  version: string;
  author: string;
  license: string;
  description: string;
  repo: string;
  releases: string;
  latestRelease: string;
  latestInstaller: string;
  guide: string;
  /** When this build was made (time of the compiled main process file). */
  builtAt: string | null;
  /** false when started from source (npm run desktop / dev). */
  packaged: boolean;
  dataDir: string;
  runtime: { electron: string; chromium: string; node: string; os: string };
}

export function appInfo(dataDir: string): AppInfo {
  let builtAt: string | null = null;
  try {
    builtAt = statSync(fileURLToPath(import.meta.url)).mtime.toISOString();
  } catch {
    /* unknown */
  }
  return {
    name: 'MCP Mail Client',
    version: appVersion(),
    author: 'Jakub Loudát',
    license: 'GNU GPL verze 3 nebo novější',
    description: 'Desktopový e-mailový klient pro vás i vaši AI: aplikace je zároveň MCP server, takže Claude pracuje se stejnou poštou jako vy – s oprávněními, schvalováním a auditem.',
    repo: REPO,
    releases: RELEASES,
    latestRelease: LATEST_RELEASE,
    latestInstaller: LATEST_INSTALLER,
    guide: `${REPO}/blob/main/NAVOD.md`,
    builtAt,
    packaged: app.isPackaged,
    dataDir,
    runtime: {
      electron: process.versions.electron ?? '',
      chromium: process.versions.chrome ?? '',
      node: process.versions.node,
      os: `${process.platform} ${process.arch}`,
    },
  };
}

/** Compare dotted versions ("0.10.0" > "0.9.3"); a leading "v" is ignored. */
export function isNewer(candidate: string, current: string): boolean {
  const parse = (v: string) => v.replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const a = parse(candidate);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

export interface UpdateInfo {
  current: string;
  latest: string | null;
  newer: boolean;
  url: string;
  publishedAt: string | null;
  error: string | null;
}

/** Ask GitHub for the newest release (public API, nothing about the user is sent). */
export async function checkForUpdate(): Promise<UpdateInfo> {
  const current = appVersion();
  try {
    const r = await fetch('https://api.github.com/repos/Kubicq/mcp-mail-client/releases/latest', {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MCP-Mail-Client' },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return { current, latest: null, newer: false, url: LATEST_RELEASE, publishedAt: null, error: `GitHub odpověděl ${r.status}` };
    const j = (await r.json()) as { tag_name?: string; html_url?: string; published_at?: string };
    const latest = (j.tag_name ?? '').replace(/^v/i, '') || null;
    return { current, latest, newer: !!latest && isNewer(latest, current), url: j.html_url ?? LATEST_RELEASE, publishedAt: j.published_at ?? null, error: null };
  } catch (e) {
    return { current, latest: null, newer: false, url: LATEST_RELEASE, publishedAt: null, error: (e as Error).message };
  }
}
