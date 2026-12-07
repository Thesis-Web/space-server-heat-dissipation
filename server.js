'use strict';

const express = require('express');
const path = require('path');
const { executeRunPacket } = require('./dist/runtime/runner/run-packet');

const app = express();
app.use(express.json({ limit: '10mb' }));

// ── CORS for orbital.exnulla.com ─────────────────────────────────────────────
app.use(function(req, res, next) {
  var origin = req.headers.origin || '';
  var allowed = [
    'https://orbital.exnulla.com',
    'https://exnulla.com',
    'http://localhost:8080',
    'http://127.0.0.1:8080'
  ];
  if (allowed.indexOf(origin) !== -1) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// ── Static UI ────────────────────────────────────────────────────────────────
// ── Public tool routes ───────────────────────────────────────────────────────
app.get('/', function(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'ui/app/landing.html'));
});
app.get('/readme', function(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'ui/app/readme.html'));
});

app.get('/tool', function(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'ui/app/index.html'));
});
app.get('/guide', function(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'ui/app/guide.html'));
});

app.use(express.static(path.join(__dirname, 'ui/app')));

// ── Public run endpoint — open to all, no token ─────────────────────────────
app.post('/api/run-packet', async function(req, res) {
  try {
    var result = executeRunPacket(req.body);
    res.json({ ok: true, result: result });
  } catch (err) {
    var message = (err && err.message) ? err.message : String(err);
    res.status(500).json({ ok: false, error: message });
  }
});

var PORT = process.env.PORT || 8080;
app.listen(PORT, function() {
  console.log('Orbital Thermal Trade System running on http://localhost:' + PORT);
});
