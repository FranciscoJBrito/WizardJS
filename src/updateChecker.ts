import { app, dialog, shell } from 'electron';

// La app no está firmada (macOS) y se distribuye con Squirrel (Windows), así que
// no instalamos actualizaciones solos: avisamos y llevamos al usuario a la release.

const LATEST_RELEASE_API = 'https://api.github.com/repos/FranciscoJBrito/WizardJS/releases/latest';
const REQUEST_TIMEOUT_MS = 10_000;

// Textos centralizados para poder pasarlos a i18n del proceso main más adelante.
const strings = {
  availableTitle: 'Update available',
  availableMessage: (latest: string, current: string) =>
    `WizardJS ${latest} is available (you have ${current}).`,
  availableDetail: 'The download page will open in your browser.',
  download: 'Download',
  later: 'Later',
  upToDateTitle: 'No updates',
  upToDateMessage: (current: string) => `You're running the latest version (${current}).`,
  errorTitle: 'Update check failed',
  errorMessage: 'Could not check for updates. Please try again later.',
};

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

/** Compara versiones "x.y.z" (ignora sufijos de pre-release). Devuelve >0 si a > b. */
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
 * Busca una versión nueva en GitHub Releases.
 * @param interactive true cuando lo pide el usuario desde el menú: informa también
 *   "ya estás al día" y los errores. En el chequeo automático solo avisa si hay update.
 */
export async function checkForUpdates({ interactive = false } = {}): Promise<void> {
  const current = app.getVersion();

  let latest: LatestRelease;
  try {
    latest = await fetchLatestRelease();
  } catch (err) {
    console.error('Update check failed:', err);
    if (interactive) {
      await dialog.showMessageBox({ type: 'error', title: strings.errorTitle, message: strings.errorMessage });
    }
    return;
  }

  if (compareVersions(latest.version, current) > 0) {
    const { response } = await dialog.showMessageBox({
      type: 'info',
      title: strings.availableTitle,
      message: strings.availableMessage(latest.version, current),
      detail: strings.availableDetail,
      buttons: [strings.download, strings.later],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) {
      await shell.openExternal(latest.url);
    }
  } else if (interactive) {
    await dialog.showMessageBox({
      type: 'info',
      title: strings.upToDateTitle,
      message: strings.upToDateMessage(current),
    });
  }
}
