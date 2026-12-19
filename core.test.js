const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Manager } = require('./core');

const TAR = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
let dir, mgr;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bcmtest-')); mgr = new Manager(path.join(dir, 'user')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function tree(name, files) {
  const root = path.join(dir, name);
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), 'x');
  }
  return root;
}
function archive(name, files) {
  const root = tree(`src-${name}`, files);
  const out = path.join(dir, name);
  execFileSync(TAR, ['-a', '-cf', out, '-C', root, ...fs.readdirSync(root)]);
  return out;
}

test('zip standard : copié tel quel, aperçu et type détectés', async () => {
  const z = archive('my_car.zip', ['vehicles/car/a.jbeam', 'vehicles/car/default.png']);
  assert.deepEqual(await mgr.install(z), ['my_car.zip']);
  const [m] = await mgr.list();
  assert.equal(m.type, 'vehicle');
  assert.equal(m.name, 'my car');
  assert.ok(m.preview.startsWith('data:image/png'));
});

test('7z et dossier enveloppant : décompressés, exécutables écartés', async () => {
  assert.deepEqual(await mgr.install(archive('a.7z', ['Wrap/levels/m/info.json', 'Wrap/evil.exe'])), ['unpacked/Wrap']);
  assert.ok(!fs.existsSync(path.join(mgr.on, 'unpacked/Wrap/evil.exe')));
  assert.equal((await mgr.list())[0].type, 'map');
});

test('pack de plusieurs zips', async () => {
  const pack = tree('pack', ['readme.txt']);
  fs.copyFileSync(archive('one.zip', ['vehicles/a/a.jbeam']), path.join(pack, 'one.zip'));
  fs.copyFileSync(archive('two.zip', ['shaders/a.hlsl']), path.join(pack, 'two.zip'));
  assert.deepEqual((await mgr.install(pack)).sort(), ['one.zip', 'two.zip']);
  assert.deepEqual((await mgr.list()).map((m) => m.type), ['vehicle', 'graphics']);
});

test('véhicule sans dossier vehicles', async () => {
  await mgr.install(tree('loose', ['a.jbeam']));
  assert.ok(fs.existsSync(path.join(mgr.on, 'unpacked/loose/vehicles/loose/a.jbeam')));
});

test('désactiver, réactiver, réinstaller sans doublon', async () => {
  const z = archive('c.zip', ['vehicles/car/a.jbeam']);
  await mgr.install(z);
  await mgr.toggle('c.zip', false);
  assert.equal((await mgr.list())[0].enabled, false);
  await mgr.install(z);
  const l = await mgr.list();
  assert.equal(l.length, 1);
  assert.equal(l[0].enabled, true);
});

test('contenu invalide refusé', async () => {
  await assert.rejects(mgr.install(archive('n.zip', ['doc/readme.txt'])), /Aucun contenu/);
  const bad = path.join(dir, 'bad.zip');
  fs.writeFileSync(bad, 'pas un zip');
  await assert.rejects(mgr.install(bad), /illisible/);
  assert.deepEqual(await mgr.list(), []);
});

test('ids hors du dossier mods refusés', () => {
  for (const id of ['../x.zip', 'unpacked/..', 'unpacked/../../x', 'C:\\x.zip', 'repo/../../x.zip', '', null]) {
    assert.throws(() => mgr.resolve(id, true), /invalide/);
  }
});

test('annulation : copie et extraction interrompues sans trace', async () => {
  await mgr.install(archive('big.zip', ['vehicles/old/a.jbeam']));
  const before = fs.readFileSync(path.join(mgr.on, 'big.zip'));
  const src = tree('big', ['vehicles/car/a.jbeam']);
  fs.writeFileSync(path.join(src, 'vehicles/car/data.bin'), require('crypto').randomBytes(64 * 1024 * 1024));
  const z = path.join(dir, 'new', 'big.zip');
  fs.mkdirSync(path.dirname(z));
  execFileSync(TAR, ['-a', '-cf', z, '-C', src, 'vehicles']);
  // Même contenu dans un dossier enveloppant : passe par l'extraction.
  const wrapped = path.join(dir, 'wrapped.zip');
  execFileSync(TAR, ['-a', '-cf', wrapped, '-C', dir, 'big']);

  const temps = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('bcm-'));
  const known = new Set(temps());
  const abortWhen = async (file, started) => {
    const ac = new AbortController();
    let seen = false;
    const t = setInterval(() => { if (started()) { seen = true; ac.abort(); } }, 1);
    await assert.rejects(mgr.install(file, { signal: ac.signal }), { name: 'AbortError' });
    clearInterval(t);
    assert.ok(seen);
  };
  await abortWhen(z, () => fs.readdirSync(mgr.off).some((f) => f.startsWith('.part-')));
  await abortWhen(wrapped, () => temps().some((f) => !known.has(f)));

  assert.deepEqual(fs.readFileSync(path.join(mgr.on, 'big.zip')), before);
  assert.deepEqual(fs.readdirSync(mgr.off), []);
  assert.deepEqual(temps().filter((f) => !known.has(f)), []);
  assert.equal((await mgr.list()).length, 1);
});
