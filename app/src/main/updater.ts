// Auto-update from GitHub Releases (the same releases the website's download button points to).
import { app, dialog } from 'electron'
import electronUpdater from 'electron-updater'

export function setupAutoUpdate(): void {
  if (!app.isPackaged) return
  const { autoUpdater } = electronUpdater
  autoUpdater.autoDownload = true
  autoUpdater.on('update-downloaded', async (info) => {
    const r = await dialog.showMessageBox({
      type: 'info',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      message: `Vanta ${info.version} is ready to install`,
      detail: 'Restart Vanta to finish updating.'
    })
    if (r.response === 0) autoUpdater.quitAndInstall()
  })
  autoUpdater.on('error', (e) => console.warn('update check failed', e.message))
  // Unsigned macOS builds can't apply updates in place; electron-updater will report an error and
  // the user can download the new version from the website instead.
  void autoUpdater.checkForUpdates().catch(() => undefined)
}
