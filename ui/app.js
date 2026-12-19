const $ = (id) => document.getElementById(id);
const TYPES = { all: 'Tous', vehicle: 'Véhicules', map: 'Maps', graphics: 'Graphismes', ui: 'Interface', other: 'Autres' };
const LABEL = { vehicle: 'Véhicule', map: 'Map', graphics: 'Graphismes', ui: 'Interface', other: 'Autre' };
let mods = [], dir = null, filter = 'all';

// textContent partout : les noms viennent de fichiers non fiables.
function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
}

function toast(text, cls = '') {
  const t = el('div', { className: `toast ${cls}`, textContent: text });
  $('toasts').append(t);
  if (cls !== 'busy') setTimeout(() => t.remove(), cls === 'err' ? 8000 : 4000);
  return t;
}

async function call(name, ...args) {
  const r = await api[name](...args);
  if (!r.ok) toast(r.error, 'err');
  return r;
}

async function refresh() {
  const r = await call('list');
  if (r.ok) ({ mods, dir } = r.data);
  render();
}

function card(m) {
  const size = m.size ? ` · ${(m.size / 1048576).toFixed(1)} Mo` : '';
  const sw = el('input', { type: 'checkbox', className: 'switch', checked: m.enabled, ariaLabel: `Activer ${m.name}` });
  sw.onchange = async () => { await call('toggle', m.id, sw.checked); refresh(); };
  const del = el('button', { textContent: 'Supprimer' });
  del.onclick = async () => {
    if ((await call('remove', m.id, m.enabled)).ok) toast(`${m.name} est dans la corbeille`);
    refresh();
  };
  return el('div', { className: `card${m.enabled ? '' : ' off'}` },
    el('div', { className: 'thumb' }, m.preview ? el('img', { src: m.preview, alt: '' }) : LABEL[m.type]),
    el('div', { className: 'info' },
      el('div', { className: 'name', textContent: m.name, title: m.id }),
      el('div', { className: 'meta', textContent: m.broken ? 'Archive illisible' : LABEL[m.type] + size }),
      el('div', { className: 'actions' }, sw, del)));
}

function render() {
  $('nav').replaceChildren(...Object.entries(TYPES).map(([k, label]) => {
    const n = k === 'all' ? mods.length : mods.filter((m) => m.type === k).length;
    const b = el('button', { className: k === filter ? 'active' : '' }, label, el('span', { textContent: n }));
    b.onclick = () => { filter = k; render(); };
    return b;
  }));
  const q = $('search').value.trim().toLowerCase();
  const shown = mods.filter((m) => (filter === 'all' || m.type === filter) && m.name.toLowerCase().includes(q));
  const [title, text] = !dir ? ['Dossier BeamNG introuvable', 'Utilise « Changer de dossier » pour l\'indiquer.']
    : mods.length ? ['Aucun résultat', 'Essaie une autre catégorie ou recherche.']
      : ['Glisse tes mods ici', 'Fichiers zip, 7z, rar ou dossiers : voitures, maps, graphismes…'];
  $('grid').replaceChildren(...(shown.length ? shown.map(card)
    : [el('div', { className: 'empty' }, el('b', { textContent: title }), text)]));
}

async function install(paths) {
  let cancelled = false;
  for (const p of paths) {
    if (cancelled) break;
    const job = crypto.randomUUID();
    const name = p.split(/[\\/]/).pop();
    const busy = toast(`Installation de ${name}…`, 'busy');
    const stop = el('button', { textContent: 'Annuler', ariaLabel: `Annuler l'installation de ${name}` });
    stop.onclick = () => { cancelled = true; stop.disabled = true; stop.textContent = 'Annulation…'; api.cancel(job); };
    busy.append(stop);
    const r = await api.install(p, job);
    busy.remove();
    if (r.cancelled) toast(`Installation de ${name} annulée`);
    else if (!r.ok) toast(`${name} : ${r.error}`, 'err');
    else toast(r.data.length > 1 ? `${name} : ${r.data.length} mods installés` : `${name} est installé`);
  }
  if (paths.length) refresh();
}

let depth = 0;
const dragging = (on) => document.body.classList.toggle('drag', on);
addEventListener('dragenter', () => { depth++; dragging(true); });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; dragging(false); } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  depth = 0;
  dragging(false);
  install([...e.dataTransfer.files].map(api.pathOf).filter(Boolean));
});

$('search').oninput = render;
$('add').onclick = async () => { const r = await call('pick'); if (r.ok) install(r.data); };
$('chooseDir').onclick = async () => { await call('chooseDir'); refresh(); };
$('openDir').onclick = () => call('openDir');
$('play').onclick = () => call('play');
addEventListener('focus', refresh);
render();
refresh();
