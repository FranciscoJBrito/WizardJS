import { app, dialog, shell } from 'electron';
import { t } from './mainI18n';

// The app is unsigned on macOS and uses Squirrel on Windows, so updates can't be
// installed automatically: we notify the user and open the release page instead.

const LATEST_RELEASE_API = 'https://api.github.com/repos/FranciscoJBrito/WizardJS/releases/latest';
const REQUEST_TIMEOUT_MS = 10_000;

interface LatestRelease {
  version: string;
  url: string;
}

async function fetchLatestRelease(): Promise<LatestRelease> {
  const response = await fetch(LATEST_RELEASE_API, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'WizardJS' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`GitHub API responded ${response.status}`);
  }
  const data = (await response.json()) as { tag_name?: string; html_url?: string };
  if (!data.tag_name || !data.html_url) {
    throw new Error('Unexpected GitHub API response');
  }
  return { version: data.tag_name.replace(/^v/, ''), url: data.html_url };
}

/** Compares "x.y.z" versions (pre-release suffixes ignored). Returns >0 if a > b. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => v.split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Checks GitHub Releases for a newer version.
 * @param interactive true when triggered from the menu: also reports "up to date"
 *   and errors. The automatic startup check only notifies when an update exists.
 */
export async function checkForUpdates({ interactive = false } = {}): Promise<void> {
  const current = app.getVersion();

  let latest: LatestRelease;
  try {
    latest = await fetchLatestRelease();
  } catch (err) {
    console.error('Update check failed:', err);
    if (interactive) {
      await dialog.showMessageBox({
        type: 'error',
        title: t('updateErrorTitle'),
        message: t('updateErrorMessage'),
      });
    }
    return;
  }

  if (compareVersions(latest.version, current) > 0) {
    const { response } = await dialog.showMessageBox({
      type: 'info',
      title: t('updateAvailable'),
      message: t('updateAvailableMessage', { latest: latest.version, current }),
      detail: t('updateAvailableDetail'),
      buttons: [t('downloadButton'), t('laterButton')],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) {
      await shell.openExternal(latest.url);
    }
  } else if (interactive) {
    await dialog.showMessageBox({
      type: 'info',
      title: t('upToDateTitle'),
      message: t('upToDateMessage', { current }),
    });
  }
}
