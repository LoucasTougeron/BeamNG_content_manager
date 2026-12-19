// Logique d'installation, sans dépendance à Electron.
const fs = require('fs/promises');
const { existsSync, readFileSync, createReadStream, createWriteStream } = require('fs');
const { pipeline } = require('stream/promises');
const path = require('path');
const os = require('os');
const { promisify } = require('util');
const execFile = promisify(require('child_process').execFile);

// tar.exe de Windows (libarchive) lit zip, 7z et rar, et refuse les chemins « .. » ou absolus.
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const ARCHIVE = /\.(zip|7z|rar)$/i;
const ROOTS = new Set(['vehicles', 'levels', 'art', 'shaders', 'lua', 'ui', 'scripts', 'settings', 'gameplay',
  'assets', 'sounds', 'core', 'renderer', 'postfx', 'campaigns', 'floweditor', 'trackeditor', 'mod_info']);
const EXECUTABLE = /\.(exe|dll|bat|cmd|com|ps1|vbs|js[ce]|msi|scr|lnk|reg)$/i;
const MAX_DEPTH = 4;
// Un tar.exe interrompu peut garder ses fichiers ouverts un court instant.
const RM = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };

const tar = (args, opts = {}) =>
  execFile(TAR, args, { maxBuffer: 128 * 1024 * 1024, windowsHide: true, ...opts });

async function listArchive(file, signal) {
  const { stdout } = await tar(['-tf', file], { signal });
  return stdout.split(/\r?\n/).filter(Boolean).map((e) => e.replace(/\\/g, '/').replace(/^\.\//, ''));
}

async function listDir(dir) {
  const entries = await fs.readdir(dir, { recursive: true });
  return entries.map((e) => e.replace(/\\/g, '/'));
}

const isModRoot = (entries) => entries.some((e) => {
  const i = e.indexOf('/');
  return i > 0 && ROOTS.has(e.slice(0, i).toLowerCase());
});

function classify(entries) {
  const has = (re) => entries.some((e) => re.test(e));
  if (has(/^levels\/[^/]+\/(info\.json|main|.*\.(ter|mis)$)/i)) return 'map';
  if (has(/^vehicles\//i)) return 'vehicle';
  if (has(/^(shaders|postfx|renderer)\/|^(core|art)\/.*(shader|postfx|skies|reshade)/i)) return 'graphics';
  if (has(/^ui\//i)) return 'ui';
  if (has(/^levels\//i)) return 'map';
  return 'other';
}

const findPreview = (entries) =>
  entries.find((e) => /^levels\/[^/]+\/[^/]*preview[^/]*\.(jpe?g|png)$/i.test(e)) ||
  entries.find((e) => /^vehicles\/(?!common\/)[^/]+\/default\.(jpe?g|png)$/i.test(e)) ||
  entries.find((e) => /^(vehicles\/(?!common\/)|levels\/)[^/]+\/[^/]+\.(jpe?g|png)$/i.test(e)) ||
  entries.find((e) => /^mod_info\/.*\.(jpe?g|png)$/i.test(e));

const safeName = (s) =>
  s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').replace(/^\.+/, '') || 'mod';

function defaultUserDir() {
  const base = path.join(process.env.LOCALAPPDATA || '', 'BeamNG');
  let root = path.join(base, 'BeamNG.drive');
  try {
    const custom = readFileSync(path.join(base, 'BeamNG.drive.ini'), 'utf8').match(/^\s*UserFolder\s*=\s*(.+?)\s*$/im);
    if (custom) {
      const nested = path.join(custom[1], 'BeamNG.drive');
      root = existsSync(nested) ? nested : custom[1];
    }
  } catch { /* pas de dossier personnalisé */ }
  const current = path.join(root, 'current');
  return existsSync(current) ? current : null;
}

class Manager {
  constructor(userDir) {
    this.on = path.join(userDir, 'mods');
    // Hors de « mods » : le jeu parcourt ce dossier récursivement.
    this.off = path.join(userDir, 'mods_disabled');
    this.cache = new Map();
  }

  async list() {
    const found = [];
    for (const [base, enabled] of [[this.on, true], [this.off, false]]) {
      for (const sub of ['', 'repo', 'unpacked']) {
        const items = await fs.readdir(path.join(base, sub), { withFileTypes: true }).catch(() => []);
        for (const it of items) {
          if (sub === 'unpacked' ? it.isDirectory() : it.isFile() && /\.zip$/i.test(it.name)) {
            found.push({ id: path.posix.join(sub, it.name), file: path.join(base, sub, it.name), enabled });
          }
        }
      }
    }
    const out = [];
    const worker = async () => {
      for (let m; (m = found.shift());) {
        const info = await this.inspect(m.file).catch(() => null);
        out.push({ id: m.id, enabled: m.enabled, name: prettyName(m.id), ...(info || { type: 'other', broken: true }) });
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async inspect(file) {
    const st = await fs.stat(file);
    const key = `${file}|${st.mtimeMs}|${st.size}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const dir = st.isDirectory();
    const entries = dir ? await listDir(file) : await listArchive(file);
    const info = { type: classify(entries), size: dir ? null : st.size, date: st.mtimeMs, preview: null };
    const img = findPreview(entries);
    if (img) {
      try {
        const data = dir
          ? await fs.readFile(path.join(file, img))
          : (await tar(['-xOf', file, img.replace(/[\\*?[\]]/g, '\\$&')], { encoding: 'buffer', maxBuffer: 8e6 })).stdout;
        if (data.length) info.preview = `data:image/${/png$/i.test(img) ? 'png' : 'jpeg'};base64,${data.toString('base64')}`;
      } catch { /* aperçu facultatif */ }
    }
    this.cache.set(key, info);
    return info;
  }

  // Renvoie la liste des ids installés ; une archive peut contenir plusieurs mods.
  async install(src, { signal, depth = 0 } = {}) {
    signal?.throwIfAborted();
    if (depth > MAX_DEPTH) return [];
    const st = await fs.stat(src);
    const name = safeName(path.basename(src).replace(ARCHIVE, ''));
    if (st.isDirectory()) return this.installDir(src, name, depth, signal);
    if (!ARCHIVE.test(src)) throw new Error('Format non pris en charge (zip, 7z, rar ou dossier)');

    let entries;
    try { entries = await listArchive(src, signal); } catch { signal?.throwIfAborted(); throw new Error('Archive illisible, corrompue ou protégée'); }
    if (/\.zip$/i.test(src) && isModRoot(entries)) return [await this.place(src, `${name}.zip`, '', signal)];

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'bcm-'));
    try {
      await tar(['-xf', src, '-C', tmp], { signal }).catch(() => { signal?.throwIfAborted(); throw new Error('Extraction impossible'); });
      const ids = await this.installDir(tmp, name, depth, signal);
      if (!ids.length && depth === 0) throw new Error('Aucun contenu BeamNG trouvé');
      return ids;
    } finally {
      await fs.rm(tmp, RM);
    }
  }

  async installDir(dir, name, depth, signal) {
    const items = await fs.readdir(dir, { withFileTypes: true });
    if (items.some((i) => i.isDirectory() && ROOTS.has(i.name.toLowerCase()))) {
      return [await this.place(dir, `unpacked/${name}`, '', signal)];
    }
    // Dossier de véhicule livré sans son parent « vehicles ».
    if (items.some((i) => i.isFile() && /\.jbeam$/i.test(i.name))) {
      return [await this.place(dir, `unpacked/${name}`, `vehicles/${name}`, signal)];
    }
    const ids = [];
    if (depth < MAX_DEPTH) {
      for (const i of items) {
        const p = path.join(dir, i.name);
        if (i.isDirectory()) ids.push(...await this.installDir(p, safeName(i.name), depth + 1, signal));
        else if (i.isFile() && ARCHIVE.test(i.name)) ids.push(...await this.install(p, { signal, depth: depth + 1 }));
      }
    }
    if (!ids.length && depth === 0) throw new Error('Aucun contenu BeamNG trouvé');
    return ids;
  }

  async place(src, id, inner, signal) {
    const dest = path.join(this.on, id);
    if (path.resolve(src).toLowerCase() === path.resolve(dest).toLowerCase()) return id;
    // Copie complète d'abord, remplacement ensuite : un échec ne casse pas la version en place.
    const part = path.join(this.off, `.part-${process.pid}-${Date.now()}`);
    try {
      await fs.mkdir(this.off, { recursive: true });
      if ((await fs.stat(src)).isDirectory()) {
        await fs.cp(src, path.join(part, inner), {
          recursive: true,
          filter: async (f) => {
            signal?.throwIfAborted();
            return f === src || (!EXECUTABLE.test(f) && !(await fs.lstat(f)).isSymbolicLink());
          },
        });
      } else {
        await pipeline(createReadStream(src), createWriteStream(part), { signal });
      }
      // Dernier point d'annulation : le remplacement qui suit doit aller au bout.
      signal?.throwIfAborted();
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.rm(dest, { recursive: true, force: true });
      await fs.rename(part, dest);
      await fs.rm(path.join(this.off, id), { recursive: true, force: true });
    } finally {
      await fs.rm(part, RM);
    }
    return id;
  }

  // Les ids viennent de l'interface : on n'accepte que la forme exacte produite par list().
  resolve(id, enabled) {
    if (typeof id !== 'string' || !/^((repo\/)?[^/\\:]+\.zip|unpacked\/[^/\\:]+)$/i.test(id) || /(^|\/)\.{1,2}$/.test(id)) {
      throw new Error('Mod invalide');
    }
    return path.join(enabled ? this.on : this.off, id);
  }

  async toggle(id, enabled) {
    const from = this.resolve(id, !enabled);
    const to = this.resolve(id, enabled);
    if (existsSync(to)) throw new Error('Un mod du même nom existe déjà');
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.rename(from, to);
  }
}

const prettyName = (id) =>
  path.posix.basename(id).replace(/\.zip$/i, '').replace(/[_]+/g, ' ').trim();

module.exports = { Manager, defaultUserDir, classify };
