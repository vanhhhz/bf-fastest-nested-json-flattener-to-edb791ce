import { readdirSync, readFileSync, openSync, writeSync, closeSync } from 'node:fs';

function csvEscape(s) {
  const len = s.length;
  let needsQuote = false;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c <= 44) {
      if (c === 34) {
        let out = '"' + s.slice(0, i) + '""';
        let last = i + 1;
        for (let j = last; j < len; j++) {
          if (s.charCodeAt(j) === 34) {
            out += s.slice(last, j) + '""';
            last = j + 1;
          }
        }
        return out + s.slice(last) + '"';
      }
      if (c === 44 || c === 10 || c === 13) {
        needsQuote = true;
      }
    }
  }
  return needsQuote ? '"' + s + '"' : s;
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
  let cellCap = Math.max(1024, numRows * 16);
  let cellCols = new Int32Array(cellCap);
  const cellVals = new Array(cellCap);
  let cellLen = 0;

  function pushCell(colId, val) {
    if (cellLen === cellCap) {
      cellCap <<= 1;
      const next = new Int32Array(cellCap);
      next.set(cellCols);
      cellCols = next;
      cellVals.length = cellCap;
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
          pushCell(id, csvEscape(JSON.stringify(val)));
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
  const CHUNK_LIMIT = 16384;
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
        const gap = c - prev;
        if (gap === 1) {
          chunk += ',' + spVals[i];
        } else if (gap > 1) {
          chunk += commas.slice(0, gap) + spVals[i];
        } else {
          chunk += spVals[i];
        }
        prev = c;
      }
      const rem = lastCol - prev;
      if (rem === 1) {
        chunk += ',\n';
      } else if (rem > 1) {
        chunk += commas.slice(0, rem) + '\n';
      } else {
        chunk += '\n';
      }
    } else {
      let minC = numCols;
      let maxC = -1;
      for (let i = start; i < end; i++) {
        const c = oldToNew[cellCols[i]];
        rowBuf[c] = cellVals[i];
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
      }
      let prev = 0;
      for (let c = minC; c <= maxC; c++) {
        const v = rowBuf[c];
        if (v !== '') {
          const gap = c - prev;
          if (gap === 1) {
            chunk += ',' + v;
          } else if (gap > 1) {
            chunk += commas.slice(0, gap) + v;
          } else {
            chunk += v;
          }
          rowBuf[c] = '';
          prev = c;
        }
      }
      const rem = lastCol - prev;
      if (rem === 1) {
        chunk += ',\n';
      } else if (rem > 1) {
        chunk += commas.slice(0, rem) + '\n';
      } else {
        chunk += '\n';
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
