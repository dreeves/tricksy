// In-memory stand-in for the Apps Script services, hosting the REAL
// apps-script/Code.gs. gas-quals asserts on the fake sheet directly;
// page-quals bridges headless Chrome's network to doGet/doPost.
//
// Only the calls Code.gs makes are modeled, and each refuses the way
// the real service does (a range outside the grid, a second tab of the
// same name, a lock already held), so Code.gs can't lean on leniency
// that Google doesn't offer.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// What a cell holds after Sheets is handed a value: setValues reads a
// string the way it reads typing. This is a MODEL of that reader,
// limited to the reinterpretations a visitor's name could trigger:
// a leading apostrophe is the "this is text" escape and is consumed;
// = or + starts a formula; number-, boolean- and date-shaped strings
// become numbers, booleans and dates.
function entered(v) {
  if (typeof v !== 'string') return v;
  if (v.startsWith("'")) return v.slice(1);
  if (/^[=+]/.test(v)) return '#FORMULA!';
  if (/^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
  if (/^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i.test(v)) return Number(v);
  if (/^\d{1,4}[/-]\d{1,2}([/-]\d{1,4})?$/.test(v)) return new Date(0);
  return v;
}

class FakeRange {
  constructor(sheet, row, col, numRows, numCols) {
    Object.assign(this, { sheet, row, col, numRows, numCols });
  }
  setValues(vals) {
    if (vals.length !== this.numRows
        || vals.some((r) => r.length !== this.numCols)) {
      throw new Error('The number of rows or columns in the data does'
        + ' not match the number of rows or columns in the range.');
    }
    const world = this.sheet.world;
    world.writes.push({ sheet: this.sheet.name, row: this.row,
                        locked: world.lock.held });
    vals.forEach((vrow, r) => {
      const at = this.row - 1 + r;
      while (this.sheet.cells.length <= at) this.sheet.cells.push([]);
      const cells = this.sheet.cells[at];
      vrow.forEach((v, c) => {
        while (cells.length <= this.col - 1 + c) cells.push('');
        cells[this.col - 1 + c] = world.mangle(entered(v));
      });
    });
    return this;
  }
  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const cells = this.sheet.cells[this.row - 1 + r] || [];
      const orow = [];
      for (let c = 0; c < this.numCols; c++) {
        const v = cells[this.col - 1 + c];
        orow.push(v === undefined ? '' : v);
      }
      out.push(orow);
    }
    return out;
  }
  setFontWeight(w) { this.sheet.weights[this.row] = w; return this; }
}

class FakeSheet {
  constructor(name, world) {
    this.name = name;
    this.world = world;
    this.cells = [];      // cells[r][c], 0-based, ragged
    this.maxRows = 1000;  // a newborn tab's grid depth
    this.frozenRows = 0;
    this.weights = {};
  }
  getMaxRows() { return this.maxRows; }
  // the last row with content in ANY column
  getLastRow() {
    for (let r = this.cells.length; r >= 1; r--) {
      if (this.cells[r - 1].some((v) => v !== '' && v !== undefined)) {
        return r;
      }
    }
    return 0;
  }
  insertRowsAfter(after, howMany) {
    if (howMany < 1 || after < 1 || after > this.maxRows) {
      throw new Error('Those rows are out of bounds.');
    }
    if (after < this.cells.length) {
      this.cells.splice(after, 0, ...Array.from({ length: howMany },
                                                () => []));
    }
    this.maxRows += howMany;
  }
  setFrozenRows(n) { this.frozenRows = n; }
  getRange(row, col, numRows = 1, numCols = 1) {
    if (numRows < 1 || numCols < 1) {
      throw new Error('The number of rows in the range must be at'
        + ' least 1.');
    }
    if (row < 1 || col < 1 || row + numRows - 1 > this.maxRows) {
      throw new Error('The coordinates of the range are outside the'
        + ' dimensions of the sheet.');
    }
    return new FakeRange(this, row, col, numRows, numCols);
  }
}

module.exports = function makeGas() {
  const world = {
    writes: [],            // every setValues: which row, lock held?
    mangle: (v) => v,      // a qual swaps this to model a Sheets surprise
    lock: {
      held: false,
      waitLock() {
        if (this.held) {
          throw new Error('Lock timeout: another process was holding'
            + ' the lock for too long.');
        }
        this.held = true;
      },
      releaseLock() { this.held = false; },
    },
  };
  const ss = {
    sheets: {},
    getSheetByName(n) { return this.sheets[n] || null; },
    insertSheet(n) {
      if (this.sheets[n]) {
        throw new Error('A sheet with the name "' + n + '" already'
          + ' exists. Please enter another name.');
      }
      return (this.sheets[n] = new FakeSheet(n, world));
    },
  };
  const ctx = {
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    LockService: { getScriptLock: () => world.lock },
    ContentService: {
      createTextOutput: (s) => ({
        body: s, mime: null,
        setMimeType(m) { this.mime = m; return this; },
      }),
      MimeType: { JSON: 'application/json' },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(
    path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8'), ctx);
  ctx.__ss = ss;        // the fake spreadsheet, for asserting on cells
  ctx.__world = world;  // the write log, the lock, the mangle knob
  return ctx;
};
