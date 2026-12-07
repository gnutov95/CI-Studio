const { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } = require('electron');
const path = require('node:path');
const { writeFile } = require('node:fs/promises');
const { readProjectDirectory } = require('./project-files.cjs');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, 'dist');
const entryUrl = 'ci-studio://app/index.html';
protocol.registerSchemesAsPrivileged([
  { scheme: 'ci-studio', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
ipcMain.handle('ci:fetch', async (event, url, options) => {
  if (event.senderFrame.url !== entryUrl) throw new Error('Недоступный источник запроса');
  const target = new URL(url);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
    throw new Error('Допустимы только адреса HTTP(S) без встроенных учётных данных');
  }
  const response = await fetch(target, { ...options, redirect: 'error', signal: AbortSignal.timeout(45000) });
  return { status: response.status, text: await response.text() };
});

ipcMain.handle('ci:open-project', async event => {
  if (event.senderFrame.url !== entryUrl) throw new Error('Недоступный источник запроса');
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    title: 'Открыть папку проекта',
    properties: ['openDirectory'],
  });
  return result.canceled ? null : readProjectDirectory(result.filePaths[0]);
});

ipcMain.handle('ci:save', async (event, yaml, filename) => {
  if (event.senderFrame.url !== entryUrl || typeof yaml !== 'string') throw new Error('Недоступный источник запроса');
  const result = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), { defaultPath: /^(?:\.gitlab-ci|ci-studio(?:-\d+)?)\.yml$/.test(filename) ? filename : '.gitlab-ci.yml' });
  if (result.canceled) return false;
  await writeFile(result.filePath, yaml, 'utf8');
  return true;
});

function openWindow() {
  const window = new BrowserWindow({
    title: 'CI Studio',
    icon: path.join(__dirname, 'packaging', 'icon.png'),
    width: 1440, height: 980, minWidth: 620, backgroundColor: '#11111a',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true },
  });
  window.setMenuBarVisibility(false);
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (new URL(url).protocol === 'https:') void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.loadURL(entryUrl);
}
app.whenReady().then(() => {
  protocol.handle('ci-studio', request => {
    const url = new URL(request.url);
    const file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
    if (url.hostname !== 'app' || !file.startsWith(root + path.sep)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });
  openWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) openWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
