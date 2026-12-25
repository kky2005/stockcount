'use strict';
const $ = id => document.getElementById(id);

// ---------- storage (IndexedDB). Names and counts are also held in memory. ----------
let db;
const products = new Map();   // code -> {code, name}
const counts = new Map();     // code -> {code, qty, updated}

const done = req => new Promise((ok, fail) => { req.onsuccess = () => ok(req.result); req.onerror = () => fail(req.error); });

async function openDb() {
  const req = indexedDB.open('stockcount', 1);
  req.onupgradeneeded = () => {
    req.result.createObjectStore('products', { keyPath: 'code' });
    req.result.createObjectStore('counts', { keyPath: 'code' });
    req.result.createObjectStore('images');
  };
  db = await done(req);
  const t = db.transaction(['products', 'counts']);
  const [p, c] = await Promise.all([done(t.objectStore('products').getAll()), done(t.objectStore('counts').getAll())]);
  p.forEach(x => products.set(x.code, x));
  c.forEach(x => counts.set(x.code, x));
}

// Resolves only once the data is really on disk; shows a warning if it is not.
function write(stores, work) {
  return new Promise((ok, fail) => {
    const t = db.transaction(stores, 'readwrite');
    t.oncomplete = () => ok();
    t.onabort = t.onerror = () => { toast('NOT SAVED. Check the phone storage and try again.'); fail(t.error); };
    work(name => t.objectStore(name));
  });
}

async function saveProduct(code, name, image) {
  await write(['products', 'images'], store => {
    store('products').put({ code, name });
    if (image) store('images').put(image, code);
  });
  products.set(code, { code, name });
}

async function setCount(code, qty, updated = Date.now()) {
  const row = { code, qty, updated };
  await write(['counts'], store => store('counts').put(row));
  counts.set(code, row);
}

const getImage = code => done(db.transaction('images').objectStore('images').get(code));
const findProduct = code => products.get(code) || products.get(alternateCode(code));

// ---------- small screen helpers ----------
let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2500);
}

function el(tag, text, attrs) {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  Object.assign(e, attrs);
  return e;
}

// Shows a dialog. The first button is the main one. A button handler may return false to keep it open.
function dialog(title, parts, buttons) {
  const box = $('box');
  box.replaceChildren(el('h2', title), ...parts.filter(Boolean));
  let working = false;
  const press = async action => {
    if (working) return;
    working = true;
    try {
      const keep = action && action() === false;
      if (!keep) $('modal').hidden = true;
    } finally { working = false; }
  };
  buttons.forEach(([label, action], i) => {
    const b = el('button', label, { type: i ? 'button' : 'submit', className: i ? '' : 'primary' });
    if (i) b.onclick = () => press(action);
    box.append(b);
  });
  box.onsubmit = e => { e.preventDefault(); press(buttons[0][1]); };
  $('modal').hidden = false;
}

const picture = src => src ? el('img', '', { src, alt: '' }) : null;
const input = (placeholder, value, inputMode) => el('input', '', { placeholder, value, inputMode, autocomplete: 'off' });

function show(page) {
  for (const id of ['home', 'scan', 'list']) $(id).hidden = id !== page;
  if (page !== 'scan') stopCamera();
  if (page === 'home') {
    $('listBtn').textContent = 'Scanned items (' + counts.size + ')';
    $('status').textContent = products.size + ' products saved on this phone';
  }
  if (page === 'list') drawList();
}

// ---------- after a scan: confirm, then quantity ----------
let busy = false;   // true while dialogs are open, so the camera is ignored

function resume() {
  setTimeout(() => { busy = false; }, 1200);   // stops the same item being read twice
}

async function handleCode(code) {
  const item = findProduct(code);
  if (item) {
    const image = await getImage(item.code);
    dialog('Is this the item?', [picture(image), el('p', item.name), el('p', 'Barcode: ' + item.code)], [
      ['Yes', () => { askQuantity(item.code, item.name); return false; }],
      ['No, fix it', () => { editProduct(item.code, item.name, image, 'Correct this item'); return false; }],
      ['Cancel', resume]
    ]);
    return;
  }
  dialog('New barcode', [el('p', 'Looking it up...')], [['Skip', () => { skipped = true; editProduct(code, '', null, 'New item'); return false; }]]);
  let skipped = false;
  const found = await lookUp(code);
  if (skipped) return;
  editProduct(code, found ? found.name : '', found ? found.image : null,
    found ? 'Found online - check it is correct' : 'New item');
}

// Open Food Facts: free, volunteer-built, mostly food and drink, can be wrong.
async function lookUp(code) {
  if (!/^[0-9]{8,14}$/.test(code) || !navigator.onLine) return null;
  const get = url => fetch(url, { signal: AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined });
  try {
    const reply = await get('https://world.openfoodfacts.org/api/v2/product/' + code +
      '.json?fields=product_name,brands,quantity,image_front_small_url');
    const p = (await reply.json()).product;
    let name = (p && p.product_name || '').trim();
    if (!name) return null;
    const brand = (p.brands || '').split(',')[0].trim();
    const size = (p.quantity || '').trim();
    if (brand && !name.toLowerCase().includes(brand.toLowerCase())) name = brand + ' ' + name;
    if (size && !name.includes(size)) name += ' ' + size;
    let image = null;
    if (p.image_front_small_url) {
      try { image = await shrink(await (await get(p.image_front_small_url)).blob()); } catch (e) { /* name is enough */ }
    }
    return { name, image };
  } catch (e) {
    return null;
  }
}

// Keeps pictures at 320 px so storage stays small.
function shrink(blob) {
  return new Promise((ok, fail) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 320 / Math.max(img.width, img.height));
      const c = el('canvas', '', { width: Math.round(img.width * scale) || 1, height: Math.round(img.height * scale) || 1 });
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      ok(c.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => { URL.revokeObjectURL(url); fail(new Error('bad image')); };
    img.src = url;
  });
}

function editProduct(code, name, image, title) {
  let photo = image;
  const field = input('Item name and size', name, 'text');
  const preview = el('img', '', { alt: '', hidden: !image });
  if (image) preview.src = image;
  const file = el('input', '', { type: 'file', accept: 'image/*', capture: 'environment' });
  file.onchange = async () => {
    if (!file.files[0]) return;
    try { photo = await shrink(file.files[0]); preview.src = photo; preview.hidden = false; }
    catch (e) { toast('Could not read that photo'); }
  };
  const error = el('p', '', { className: 'error' });
  dialog(title, [el('p', 'Barcode: ' + code), preview, field, el('p', 'Photo (optional)'), file, error], [
    ['Save', () => {
      const value = field.value.trim();
      if (!value) { error.textContent = 'Enter a name'; return false; }
      saveProduct(code, value, photo).then(() => askQuantity(code, value), resume);
      return false;
    }],
    ['Cancel', resume]
  ]);
}

function askQuantity(code, name) {
  const existing = counts.has(code) ? counts.get(code).qty : -1;
  // "tel" gives a number pad that also has + and *
  const field = input('Quantity, e.g. 37 or 5x24+7', '', 'tel');
  const error = el('p', '', { className: 'error' });
  const save = add => () => {
    const n = parseQty(field.value);
    const total = add ? existing + n : n;
    if (n < 0 || total > MAX_QTY) { error.textContent = 'Enter a number, e.g. 37 or 5x24+7'; return false; }
    setCount(code, total).then(() => { $('modal').hidden = true; toast('Saved: ' + total); resume(); }, () => {});
    return false;
  };
  const buttons = existing < 0 ? [['Save', save(false)]]
    : [['Add to ' + existing, save(true)], ['Replace', save(false)]];
  buttons.push(['Cancel', resume]);
  dialog('Total count', [el('p', name), existing >= 0 ? el('p', 'Already counted: ' + existing) : null, field, error], buttons);
  field.focus();
}

// ---------- camera ----------
let stream = null, session = 0;
const canvas = document.createElement('canvas');
const context = canvas.getContext('2d', { willReadFrequently: true });
const readOptions = { formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'Code128', 'Code39', 'ITF'], tryHarder: true, maxNumberOfSymbols: 1 };

ZXingWASM.prepareZXingModule({ overrides: { locateFile: (path, prefix) => path.endsWith('.wasm') ? 'zxing_reader.wasm' : prefix + path } });

async function startCamera() {
  stopCamera();
  const mine = ++session;
  busy = false;
  $('camMsg').textContent = 'Starting camera...';
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: false,
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
    if (mine !== session) { s.getTracks().forEach(t => t.stop()); return; }
    stream = s;
    $('video').srcObject = s;
    await $('video').play();
    const caps = s.getVideoTracks()[0].getCapabilities ? s.getVideoTracks()[0].getCapabilities() : {};
    $('torchBtn').hidden = !caps.torch;
    $('camMsg').textContent = 'Hold the barcode across the red line';
    scanLoop(mine);
  } catch (e) {
    $('camMsg').textContent = 'Camera unavailable. Allow camera access, or type the barcode.';
  }
}

function stopCamera() {
  session++;
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null;
  $('video').srcObject = null;
}

let lastRead = '';
async function scanLoop(mine) {
  if (mine !== session) return;
  const v = $('video');
  if (!busy && v.videoWidth) {
    // Read only the middle band: faster, and ignores the shelf around the item.
    const w = v.videoWidth, h = v.videoHeight;
    canvas.width = Math.round(w * 0.9);
    canvas.height = Math.round(h * 0.5);
    context.drawImage(v, (w - canvas.width) / 2, (h - canvas.height) / 2, canvas.width, canvas.height,
      0, 0, canvas.width, canvas.height);
    try {
      const results = await ZXingWASM.readBarcodes(context.getImageData(0, 0, canvas.width, canvas.height), readOptions);
      const hit = results.find(r => r.isValid);
      if (hit && mine === session && !busy) {
        const code = hit.text.trim();
        // Code 39 and ITF have no check digit, so require the same reading twice.
        const twice = /39|ITF/i.test(hit.format);
        if (validCode(code) && (!twice || code === lastRead)) {
          busy = true;
          lastRead = '';
          if (navigator.vibrate) navigator.vibrate(60);
          handleCode(code);
        } else lastRead = code;
      }
    } catch (e) {
      $('camMsg').textContent = 'Scanner could not start. Connect to the internet and reopen the app.';
    }
  }
  setTimeout(() => scanLoop(mine), 120);
}

// ---------- list, edit, delete, export ----------
const nameOf = code => (products.get(code) || {}).name || '';
const newestFirst = () => [...counts.values()].sort((a, b) => b.updated - a.updated);

function drawList() {
  const q = $('search').value.trim().toLowerCase();
  let units = 0;
  const rows = [];
  for (const c of newestFirst()) {
    units += c.qty;
    const name = nameOf(c.code);
    if (q && !name.toLowerCase().includes(q) && !c.code.toLowerCase().includes(q)) continue;
    const li = el('li', name);
    li.append(el('small', c.code + '     Qty: ' + c.qty));
    li.onclick = () => editCount(c);
    rows.push(li);
  }
  const all = document.createDocumentFragment();
  rows.forEach(r => all.append(r));
  $('rows').replaceChildren(all);
  $('summary').textContent = counts.size + ' items, ' + units + ' units. Tap an item to edit or delete.';
}

async function editCount(c) {
  const image = await getImage(c.code);
  const name = input('Name', nameOf(c.code), 'text');
  const qty = input('Quantity', String(c.qty), 'tel');
  const error = el('p', '', { className: 'error' });
  dialog('Edit item', [el('p', 'Barcode: ' + c.code), picture(image), el('p', 'Name'), name, el('p', 'Quantity'), qty, error], [
    ['Save', () => {
      const n = parseQty(qty.value), value = name.value.trim();
      if (!value) { error.textContent = 'Enter a name'; return false; }
      if (n < 0) { error.textContent = 'Enter a number, e.g. 37 or 5x24+7'; return false; }
      saveProduct(c.code, value).then(() => n === c.qty ? null : setCount(c.code, n)).then(drawList, () => {});
    }],
    ['Delete', () => {
      dialog('Delete item?', [el('p', 'Remove ' + nameOf(c.code) + ' from this count?')], [
        ['Delete', () => { write(['counts'], s => s('counts').delete(c.code)).then(() => { counts.delete(c.code); drawList(); }, () => {}); }],
        ['Cancel']
      ]);
      return false;
    }],
    ['Cancel']
  ]);
}

function makeCsv() {
  const two = n => String(n).padStart(2, '0');
  const time = ms => { const d = new Date(ms); return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()); };
  return '\ufeffBarcode,Item Name,Quantity,Counted At\r\n' + newestFirst().map(c =>
    csvBarcode(c.code) + ',' + csvCell(nameOf(c.code)) + ',' + c.qty + ',' + time(c.updated) + '\r\n').join('');
}

async function exportCsv() {
  if (!counts.size) return toast('Nothing to export yet');
  const stamp = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', '_').replace(':', '');
  const file = new File([makeCsv()], 'stock_count_' + stamp + '.csv', { type: 'text/csv' });
  // iPhone: opens the share sheet, where "Save to Files" keeps the CSV.
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = el('a', '', { href: URL.createObjectURL(file), download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function confirmClear() {
  const field = input('Type CLEAR', '', 'text');
  dialog('Erase all quantities?', [el('p', 'Export first. Item names and photos are kept. Type CLEAR to confirm.'), field], [
    ['Erase', () => {
      if (field.value.trim().toUpperCase() !== 'CLEAR') return void toast('Nothing erased');
      write(['counts'], s => s('counts').clear()).then(() => { counts.clear(); drawList(); }, () => {});
    }],
    ['Cancel']
  ]);
}

async function importCsv(file) {
  if (file.size > 5000000) return toast('File is over 5 MB');
  const good = [];
  let skipped = 0;
  parseCsv(await file.text()).forEach((row, i) => {
    const code = cleanCell(row[0] || ''), name = cleanCell(row[1] || '');
    if (i === 0 && code.toLowerCase().includes('barcode')) return;
    if (validCode(code) && name) good.push({ code, name });
    else if (code || name) skipped++;
  });
  await write(['products'], s => good.forEach(p => s('products').put(p)));
  good.forEach(p => products.set(p.code, p));
  toast('Imported ' + good.length + ' products, skipped ' + skipped + ' rows');
  show('home');
}

// ---------- start ----------
$('scanBtn').onclick = () => { show('scan'); startCamera(); };
$('listBtn').onclick = () => show('list');
$('scanDone').onclick = $('listBack').onclick = () => show('home');
$('search').oninput = drawList;
$('exportBtn').onclick = exportCsv;
$('clearBtn').onclick = confirmClear;
$('importBtn').onclick = () => $('importFile').click();
$('importFile').onchange = () => { const f = $('importFile').files[0]; if (f) importCsv(f).catch(() => toast('Import failed')); $('importFile').value = ''; };
$('typeBtn').onclick = () => {
  if (busy) return;
  busy = true;
  const field = input('Barcode number', '', 'numeric');
  dialog('Type barcode', [field], [
    ['OK', () => {
      const code = field.value.trim();
      if (!validCode(code)) { toast('Barcode too short'); resume(); return; }
      handleCode(code);
      return false;
    }],
    ['Cancel', resume]
  ]);
  field.focus();
};
$('torchBtn').onclick = () => {
  const track = stream && stream.getVideoTracks()[0];
  if (!track) return;
  const on = !track.getSettings().torch;
  track.applyConstraints({ advanced: [{ torch: on }] }).catch(() => toast('Light not available'));
};
// iPhone stops the camera when the app goes to the background.
document.addEventListener('visibilitychange', () => {
  if ($('scan').hidden) return;
  if (document.hidden) stopCamera();
  else { startCamera(); busy = !$('modal').hidden; }
});

const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent);
$('install').hidden = !(isIos && !navigator.standalone);

openDb().then(() => {
  show('home');
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
}, () => { document.body.textContent = 'This browser cannot save data. Open in Safari, not in Private mode.'; });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
