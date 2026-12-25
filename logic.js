// Pure helpers (no screen or storage code), so they can be tested on their own.
'use strict';
const MAX_QTY = 10000000;

// "37", "5x24+7" -> number. Returns -1 if it is not a valid quantity.
function parseQty(text) {
  const s = String(text).replace(/ /g, '').replace(/[xX×]/g, '*');
  if (!/^[0-9]{1,8}(\*[0-9]{1,8})*(\+[0-9]{1,8}(\*[0-9]{1,8})*)*$/.test(s)) return -1;
  const total = s.split('+').reduce((sum, term) =>
    sum + term.split('*').reduce((p, f) => p * Number(f), 1), 0);
  return total <= MAX_QTY ? total : -1;
}

// A UPC-A barcode is an EAN-13 with a leading zero.
function alternateCode(code) {
  if (/^[0-9]{12}$/.test(code)) return '0' + code;
  if (/^0[0-9]{12}$/.test(code)) return code.slice(1);
  return null;
}

function validCode(code) {
  return /^[0-9A-Za-z\-./$%]{3,40}$/.test(code) && !/^[0-9]+(\.[0-9]+)?[Ee]\+?[0-9]+$/.test(code);
}

// Quotes a cell and stops spreadsheet programs running it as a formula.
function csvCell(value) {
  let v = String(value);
  if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
  return '"' + v.replace(/"/g, '""') + '"';
}

// ="..." keeps all 13 digits in Excel.
function csvBarcode(code) {
  return /^[0-9]+$/.test(code) ? '="' + code + '"' : csvCell(code);
}

function cleanCell(cell) {
  let c = cell.trim();
  const wrapped = c.match(/^="(.*)"$/) || c.match(/^=([0-9]+)$/);
  if (wrapped) c = wrapped[1];
  else if (/^'[=+\-@]/.test(c)) c = c.slice(1);
  return c.trim();
}

function parseCsv(text) {
  text = text.replace(/^\ufeff/, '');
  const first = text.split('\n')[0];
  const sep = !first.includes(',') && first.includes(';') ? ';' : ',';
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === '"' && cell === '=' && text.indexOf('"', i + 1) > 0) {
      const end = text.indexOf('"', i + 1);
      cell = text.slice(i + 1, end);
      i = end;
    } else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
