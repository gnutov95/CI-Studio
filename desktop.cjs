const { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } = require('electron');
const path = require('node:path');
const { createWriteStream } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { rename, rm, writeFile } = require('node:fs/promises');
const { readProjectDirectory } = require('./project-files.cjs');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, 'dist');
const entryUrl = 'ci-studio://app/index.html';
protocol.registerSchemesAsPrivileged([
  { scheme: 'ci-studio', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
function webTarget(url) {
  const target = new URL(url);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
    throw new Error('Допустимы только адреса HTTP(S) без встроенных учётных данных');
  }
  return target;
}

async function fetchArchive(url, headers, signal) {
  let target = webTarget(url);
  for (let hop = 0; hop <= 5; hop++) {
    const response = await fetch(target, { headers, signal, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location) break;
    const next = webTarget(new URL(location, target));
    if (next.protocol !== 'https:' && next.origin !== target.origin) {
      throw new Error('Хранилище перенаправило запрос на другой адрес без HTTPS.');
    }
    if (next.origin !== target.origin) headers = {};
    target = next;
  }
  throw new Error('Не удалось перейти к хранилищу CI.');
}

ipcMain.handle('ci:fetch', async (event, url, options = {}) => {
  if (event.senderFrame.url !== entryUrl) throw new Error('Недоступный источник запроса');
  const { followArchive, ...init } = options;
  const signal = AbortSignal.timeout(45000);
  const response = followArchive
    ? await fetchArchive(url, init.headers, signal)
    : await fetch(webTarget(url), { ...init, redirect: 'error', signal });
  return { status: response.status, text: await response.text() };
});

ipcMain.handle('ci:download-artifact', async (event, url, headers, filename) => {
  if (event.senderFrame.url !== entryUrl) throw new Error('Недоступный источник запроса');
  const target = webTarget(url);
  const defaultPath = /^ci-artifact-\d+\.zip$/.test(filename) ? filename : 'ci-artifact.zip';
  const save = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), { defaultPath });
  if (save.canceled) return false;
  const temporary = `${save.filePath}.${randomUUID()}.part`;
  try {
    const response = await fetchArchive(target, headers, AbortSignal.timeout(10 * 60 * 1000));
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`Артефакт недоступен (HTTP ${response.status}).`);
    }
    await pipeline(response.body, createWriteStream(temporary, { flags: 'wx' }));
    await rename(temporary, save.filePath);
    return true;
  } finally {
    await rm(temporary, { force: true });
  }
});

ipcMain.handle('ci:open-http-gitlab', async (event, url, host) => {
  if (event.senderFrame.url !== entryUrl) throw new Error('Недоступный источник запроса');
  const target = webTarget(url);
  if (target.protocol !== 'http:' || target.origin !== webTarget(host).origin) {
    throw new Error('Ссылка не относится к подключённому GitLab.');
  }
  await shell.openExternal(target.href);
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
