const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { Manager, defaultUserDir } = require('./core');

const configFile = () => path.join(app.getPath('userData'), 'config.json');
let win, mgr, userDir;

function setDir(dir) {
  userDir = dir;
  mgr = dir ? new Manager(dir) : null;
}

function explain(e) {
  if (['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) return 'Fichier verrouillé : ferme BeamNG puis réessaie';
  if (e.code === 'ENOSPC') return 'Espace disque insuffisant';
  return e.code ? `Erreur fichier (${e.code})` : e.message;
}

// Une opération à la fois : évite deux écritures simultanées sur le même mod.
let queue = Promise.resolve();
function enqueue(fn) {
  queue = queue.then(async () => {
    try { return { ok: true, data: await fn() }; } catch (e) { return { ok: false, error: explain(e) }; }
  });
  return queue;
}
const handle = (name, fn) => ipcMain.handle(name, (_e, ...args) => enqueue(() => fn(...args)));
const need = () => { if (!mgr) throw new Error('Choisis d\'abord le dossier BeamNG'); return mgr; };

handle('list', async () => ({ dir: userDir, mods: mgr ? await mgr.list() : [] }));
const jobs = new Map();
ipcMain.handle('install', async (_e, p, job) => {
  const ac = new AbortController();
  jobs.set(job, ac);
  const r = await enqueue(() => need().install(String(p), { signal: ac.signal }));
  jobs.delete(job);
  return !r.ok && ac.signal.aborted ? { ok: false, cancelled: true } : r;
});
// Hors de la file d'attente, sinon l'annulation attendrait la fin de l'installation.
ipcMain.handle('cancel', (_e, job) => { jobs.get(job)?.abort(); });
handle('toggle', (id, on) => need().toggle(id, !!on));
handle('remove', (id, on) => shell.trashItem(need().resolve(id, !!on)));
handle('pick', async () => {
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'], filters: [{ name: 'Mods', extensions: ['zip', '7z', 'rar'] }],
  });
  return r.filePaths;
});
handle('chooseDir', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Dossier utilisateur BeamNG (celui qui contient « mods »)', properties: ['openDirectory'],
  });
  if (r.canceled) return;
  let dir = r.filePaths[0];
  if (path.basename(dir).toLowerCase() === 'mods') dir = path.dirname(dir);
  else if (fs.existsSync(path.join(dir, 'current'))) dir = path.join(dir, 'current');
  if (!fs.existsSync(path.join(dir, 'mods'))) throw new Error('Aucun dossier « mods » à cet endroit');
  fs.writeFileSync(configFile(), JSON.stringify({ dir }));
  setDir(dir);
});
handle('openDir', async () => { await shell.openPath(need().on); });
handle('play', () => shell.openExternal('steam://rungameid/284160'));

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { win.restore(); win.focus(); } });
app.on('window-all-closed', () => { jobs.forEach((ac) => ac.abort()); queue.then(() => app.quit()); });

app.whenReady().then(() => {
  let saved;
  try { saved = JSON.parse(fs.readFileSync(configFile(), 'utf8')).dir; } catch { /* premier lancement */ }
  setDir(saved && fs.existsSync(saved) ? saved : defaultUserDir());

  win = new BrowserWindow({
    width: 1120, height: 740, minWidth: 760, minHeight: 500, backgroundColor: '#0e0f12', autoHideMenuBar: true,
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#0e0f12', symbolColor: '#9a9ca5', height: 40 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
});
