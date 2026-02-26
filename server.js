/**
 * MPD CSV Validator — Node.js Backend
 * 
 * Usage:
 *   node server.js
 *   Open: http://localhost:3000
 * 
 * Install deps first:
 *   npm install express multer
 */

const express = require('express');
const multer  = require('multer');
const path    = require('path');
const fs      = require('fs');

const app    = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const PORT   = process.env.PORT || 3000;

// ─── SCHEMA ──────────────────────────────────────────────────────────────────
const EXPECTED_COLUMNS = [
  'TANGGAL', 'OPSEL', 'KATEGORI',
  'KODE_ORIGIN_PROVINSI', 'ORIGIN_PROVINSI',
  'KODE_ORIGIN_KABUPATEN_KOTA', 'ORIGIN_KABUPATEN_KOTA',
  'KODE_DEST_PROVINSI', 'DEST_PROVINSI',
  'KODE_DEST_KABUPATEN_KOTA', 'DEST_KABUPATEN_KOTA',
  'KODE_ORIGIN_SIMPUL', 'ORIGIN_SIMPUL',
  'KODE_DEST_SIMPUL', 'DEST_SIMPUL',
  'KODE_MODA', 'MODA', 'TOTAL'
];

const DELIMITER  = ';';
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

// ─── VALIDATOR ────────────────────────────────────────────────────────────────
function validateCSV(text, filename, filesize) {
  const rawLines = text.split(/\r?\n/).filter(l => l.trim() !== '');

  if (rawLines.length === 0) {
    return { success: false, error: 'File is empty.' };
  }

  // ── Header Analysis ──
  const headerLine = rawLines[0];
  const actualCols = headerLine.split(DELIMITER).map(c => c.trim());

  const missingCols = EXPECTED_COLUMNS.filter(c => !actualCols.includes(c));
  const extraCols   = actualCols.filter(c => !EXPECTED_COLUMNS.includes(c));
  const colIssues   = missingCols.length + extraCols.length;
  const headerValid = colIssues === 0 && actualCols.length === EXPECTED_COLUMNS.length;

  // Column diff with position info
  const columnDiff = EXPECTED_COLUMNS.map((col, idx) => ({
    index:   idx + 1,
    column:  col,
    status:  actualCols.includes(col) ? 'present' : 'missing',
    actualPosition: actualCols.indexOf(col) + 1 || null
  }));

  extraCols.forEach(col => {
    columnDiff.push({
      index:  actualCols.indexOf(col) + 1,
      column: col,
      status: 'extra',
      actualPosition: actualCols.indexOf(col) + 1
    });
  });

  // ── Row Analysis ──
  const dataLines  = rawLines.slice(1);
  const rowResults = [];

  dataLines.forEach((line, idx) => {
    const rowNum = idx + 2; // +2 because 1-based and header is row 1
    const cells  = line.split(DELIMITER);
    const issues = [];

    // 1. Column count
    if (cells.length !== EXPECTED_COLUMNS.length) {
      issues.push({
        type:   'COLUMN_COUNT',
        field:  null,
        detail: `Expected ${EXPECTED_COLUMNS.length} columns, found ${cells.length}`,
        value:  String(cells.length)
      });
    }

    // 2. TANGGAL date format
    if (cells.length > 0) {
      const dateVal = cells[0].trim();
      if (!DATE_REGEX.test(dateVal)) {
        issues.push({
          type:   'INVALID_DATE_FORMAT',
          field:  'TANGGAL',
          detail: 'Must match YYYY-MM-DD',
          value:  dateVal
        });
      }
    }

    // 3. Required non-empty fields: TANGGAL, OPSEL, KATEGORI
    [0, 1, 2].forEach(ci => {
      const val = (cells[ci] || '').trim();
      if (val === '') {
        issues.push({
          type:   'EMPTY_REQUIRED_FIELD',
          field:  EXPECTED_COLUMNS[ci],
          detail: `"${EXPECTED_COLUMNS[ci]}" must not be empty`,
          value:  '(empty)'
        });
      }
    });

    // 4. TOTAL must be numeric
    const totalIdx = EXPECTED_COLUMNS.length - 1;
    if (cells.length > totalIdx) {
      const totalVal = cells[totalIdx].trim();
      if (isNaN(Number(totalVal)) || totalVal === '') {
        issues.push({
          type:   'INVALID_NUMERIC',
          field:  'TOTAL',
          detail: 'TOTAL must be a valid number',
          value:  totalVal
        });
      }
    }

    // 5. Kode fields must be alphanumeric
    const kodeIndices = [3, 5, 7, 9, 11, 13, 15]; // KODE_* columns
    kodeIndices.forEach(ci => {
      if (ci < cells.length) {
        const val = cells[ci].trim();
        if (val !== '' && !/^[a-zA-Z0-9_-]+$/.test(val)) {
          issues.push({
            type:   'INVALID_KODE_FORMAT',
            field:  EXPECTED_COLUMNS[ci],
            detail: 'Kode field must be alphanumeric',
            value:  val
          });
        }
      }
    });

    rowResults.push({
      rowNumber: rowNum,
      rawLine:   line.length > 120 ? line.substring(0, 120) + '…' : line,
      valid:     issues.length === 0,
      issueCount: issues.length,
      issues
    });
  });

  const validRows   = rowResults.filter(r => r.valid).length;
  const invalidRows = rowResults.filter(r => !r.valid).length;
  const overallValid = headerValid && invalidRows === 0;

  return {
    success: true,
    overallValid,
    file: {
      name:       filename,
      size:       filesize,
      totalLines: rawLines.length,
      dataRows:   dataLines.length
    },
    header: {
      valid:       headerValid,
      actualCols,
      expectedCols: EXPECTED_COLUMNS,
      colCount: {
        found:    actualCols.length,
        expected: EXPECTED_COLUMNS.length
      },
      missing:  missingCols,
      extra:    extraCols,
      colIssues,
      columnDiff
    },
    rows: {
      total:   dataLines.length,
      valid:   validRows,
      invalid: invalidRows,
      results: rowResults
    },
    summary: {
      validPercent:   dataLines.length > 0 ? ((validRows / dataLines.length) * 100).toFixed(1) : '0.0',
      invalidPercent: dataLines.length > 0 ? ((invalidRows / dataLines.length) * 100).toFixed(1) : '0.0'
    }
  };
}

// ─── ROUTES ───────────────────────────────────────────────────────────────────

// Serve the HTML frontend
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Validate endpoint
app.post('/api/validate', upload.single('csv'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No file uploaded.' });
    }

    const ext = path.extname(req.file.originalname).toLowerCase();
    if (!['.csv', '.txt'].includes(ext)) {
      return res.status(400).json({ success: false, error: 'Only .csv or .txt files are accepted.' });
    }

    const text   = req.file.buffer.toString('utf-8');
    const result = validateCSV(text, req.file.originalname, req.file.size);

    res.json(result);
  } catch (err) {
    console.error('Validation error:', err);
    res.status(500).json({ success: false, error: 'Internal server error during validation.' });
  }
});

// Schema info endpoint
app.get('/api/schema', (req, res) => {
  res.json({
    columns:   EXPECTED_COLUMNS,
    count:     EXPECTED_COLUMNS.length,
    delimiter: DELIMITER,
    rules: [
      { field: 'TANGGAL', rule: 'Format must be YYYY-MM-DD' },
      { field: 'OPSEL',   rule: 'Must not be empty' },
      { field: 'KATEGORI',rule: 'Must not be empty' },
      { field: 'TOTAL',   rule: 'Must be a numeric value' },
      { field: 'KODE_*',  rule: 'Must be alphanumeric (letters, numbers, underscore, hyphen)' }
    ]
  });
});

/// ─── START (Updated for Vercel) ──────────────────────────────────────────────

// Only listen if not running on Vercel (Production)
if (process.env.NODE_ENV !== 'production') {
  app.listen(PORT, () => {
    console.log(`\n🚀 MPD CSV Validator running at http://localhost:${PORT}`);
    console.log(`📋 Schema: ${EXPECTED_COLUMNS.length} columns, delimiter: "${DELIMITER}"`);
    console.log(`📡 API: POST /api/validate — GET /api/schema\n`);
  });
}

// Export the app for Vercel's Serverless environment
module.exports = app;
