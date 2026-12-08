// Update check against GitHub Releases (the same releases the website's download button points to).
// Builds aren't code-signed, and macOS only installs signed updates in place, so instead of
// downloading silently we tell the user a new version exists and open the download page.
import { app, dialog, shell } from 'electron'
import electronUpdater from 'electron-updater'

const RELEASES = 'https://github.com/cogoods7-ctrl/vanta/releases/latest'

export function setupAutoUpdate(): void {
  if (!app.isPackaged) return
  const { autoUpdater } = electronUpdater
  autoUpdater.autoDownload = false
  autoUpdater.on('update-available', async (info) => {
    const r = await dialog.showMessageBox({
      type: 'info',
      buttons: ['Download', 'Later'],
      defaultId: 0,
      message: `Vanta ${info.version} is available`,
      detail: `You have ${app.getVersion()}. Download the new version and drag it into Applications to replace this one — your projects are kept.`
    })
    if (r.response === 0) void shell.openExternal(RELEASES)
  })
  autoUpdater.on('error', (e) => console.warn('update check failed', e.message))
  void autoUpdater.checkForUpdates().catch(() => undefined)
}
