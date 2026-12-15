import { readdirSync, readFileSync, openSync, writeSync, closeSync } from 'node:fs';

const NEEDS_QUOTE = /[,"\n\r]/;
const DQUOTE = /"/g;

function csvEscape(s) {
  if (NEEDS_QUOTE.test(s)) {
    return s.indexOf('"') === -1 ? '"' + s + '"' : '"' + s.replace(DQUOTE, '""') + '"';
  }
  return s;
}

function main() {
  const files = readdirSync('/input');
  let inName = files[0];
  for (let i = 0; i < files.length; i++) {
    if (files[i].endsWith('.in')) {
      inName = files[i];
      break;
    }
  }
  const outPath = '/output/' + inName.slice(0, -3) + '.out';
  const rows = JSON.parse(readFileSync('/input/' + inName, 'utf8'));
  const numRows = rows.length;

  if (numRows === 0) {
    const fd = openSync(outPath, 'w');
    writeSync(fd, '\n');
    closeSync(fd);
    return;
  }

  const colToId = Object.create(null);
  const colNames = [];
  let numCols = 0;

  const rootChildren = Object.create(null);
  const rowStart = new Int32Array(numRows + 1);
  let cellCap = Math.max(1024, numRows * 8);
  let cellCols = new Int32Array(cellCap);
  const cellVals = [];
  let cellLen = 0;

  function pushCell(colId, val) {
    if (cellLen === cellCap) {
      cellCap <<= 1;
      const next = new Int32Array(cellCap);
      next.set(cellCols);
      cellCols = next;
    }
    cellCols[cellLen] = colId;
    cellVals[cellLen] = val;
    cellLen++;
  }

  function registerCol(node) {
    let id = colToId[node.path];
    if (id === undefined) {
      id = numCols++;
      colToId[node.path] = id;
      colNames.push(node.path);
    }
    node.colId = id;
    return id;
  }

  function flatten(obj, children, dotPrefix) {
    for (const k in obj) {
      let node = children[k];
      if (node === undefined) {
        const path = dotPrefix ? dotPrefix + k : k;
        node = {
          path,
          dotPrefix: path + '.',
          colId: -1,
          children: null,
        };
        children[k] = node;
      }
      const val = obj[k];
      const t = typeof val;
      if (t === 'string') {
        const id = node.colId !== -1 ? node.colId : registerCol(node);
        if (val.length !== 0) {
          pushCell(id, csvEscape(val));
        }
      } else if (t === 'number') {
        const id = node.colId !== -1 ? node.colId : registerCol(node);
        pushCell(id, '' + val);
      } else if (t === 'boolean') {
        const id = node.colId !== -1 ? node.colId : registerCol(node);
        pushCell(id, val ? 'true' : 'false');
      } else if (val === null) {
        if (node.colId === -1) registerCol(node);
      } else if (Array.isArray(val)) {
        const id = node.colId !== -1 ? node.colId : registerCol(node);
        const len = val.length;
        if (len === 0) {
          pushCell(id, '[]');
        } else if (len === 1 && typeof val[0] !== 'object' && typeof val[0] !== 'string') {
          pushCell(id, '[' + val[0] + ']');
        } else {
          const s = JSON.stringify(val);
          if (s.indexOf('"') !== -1) {
            pushCell(id, '"' + s.replace(DQUOTE, '""') + '"');
          } else if (s.indexOf(',') !== -1) {
            pushCell(id, '"' + s + '"');
          } else {
            pushCell(id, s);
          }
        }
      } else {
        let sub = node.children;
        if (sub === null) {
          sub = Object.create(null);
          node.children = sub;
        }
        flatten(val, sub, node.dotPrefix);
      }
    }
  }

  for (let r = 0; r < numRows; r++) {
    rowStart[r] = cellLen;
    flatten(rows[r], rootChildren, '');
  }
  rowStart[numRows] = cellLen;

  const fd = openSync(outPath, 'w');

  if (numCols === 0) {
    writeSync(fd, '\n'.repeat(numRows + 1));
    closeSync(fd);
    return;
  }

  const sortedNames = colNames.slice().sort();
  const oldToNew = new Int32Array(numCols);
  const headerEsc = new Array(numCols);
  for (let i = 0; i < numCols; i++) {
    const name = sortedNames[i];
    oldToNew[colToId[name]] = i;
    headerEsc[i] = csvEscape(name);
  }

  let chunk = headerEsc.join(',') + '\n';
  const CHUNK_LIMIT = 262144;
  const commas = ','.repeat(numCols - 1);
  const emptyRow = commas + '\n';
  const rowBuf = new Array(numCols).fill('');
  const sparseThreshold = numCols >= 64 ? (numCols >> 3) : 0;
  const spCols = new Int32Array(sparseThreshold + 1);
  const spVals = new Array(sparseThreshold + 1);
  const lastCol = numCols - 1;

  for (let r = 0; r < numRows; r++) {
    const start = rowStart[r];
    const end = rowStart[r + 1];
    const cnt = end - start;
    if (cnt === 0) {
      chunk += emptyRow;
    } else if (cnt <= sparseThreshold) {
      for (let i = 0; i < cnt; i++) {
        const c = oldToNew[cellCols[start + i]];
        const v = cellVals[start + i];
        let j = i - 1;
        while (j >= 0 && spCols[j] > c) {
          spCols[j + 1] = spCols[j];
          spVals[j + 1] = spVals[j];
          j--;
        }
        spCols[j + 1] = c;
        spVals[j + 1] = v;
      }
      let prev = 0;
      for (let i = 0; i < cnt; i++) {
        const c = spCols[i];
        if (c > prev) chunk += commas.slice(0, c - prev);
        chunk += spVals[i];
        prev = c;
      }
      if (lastCol > prev) chunk += commas.slice(0, lastCol - prev);
      chunk += '\n';
    } else {
      for (let i = start; i < end; i++) {
        rowBuf[oldToNew[cellCols[i]]] = cellVals[i];
      }
      chunk += rowBuf.join(',') + '\n';
      for (let i = start; i < end; i++) {
        rowBuf[oldToNew[cellCols[i]]] = '';
      }
    }
    if (chunk.length >= CHUNK_LIMIT) {
      writeSync(fd, chunk);
      chunk = '';
    }
  }

  if (chunk.length > 0) {
    writeSync(fd, chunk);
  }
  closeSync(fd);
}

main();
