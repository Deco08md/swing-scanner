// node tests/near_miss.test.js — sin dependencias. Cubre: nearMiss(), portfolio.json, panel de index.html, humo con data/*.json
const assert = require('assert'), fs = require('fs'), path = require('path');
const C = require('../scanner-core.js');
const ROOT = path.join(__dirname, '..');
let passed = 0;
function test(name, fn) { try { fn(); passed++; console.log('  ✓', name); } catch (e) { console.error('  ✗', name, '\n    ', e.message); process.exitCode = 1; } }
const near = (a, b, tol, m) => assert.ok(Math.abs(a - b) <= tol, `${m || ''} ${a} vs ${b}`);

// fila base: pasa todo menos R/R (hi20 pegado al precio). today = asOf = barDate para no disparar STALE.
const base = (o = {}) => Object.assign({
  price: 100, live: null, barDate: '2026-11-23', asOf: '2026-11-23', today: '2026-11-23',
  atr: 2, stopScanner: 96, hi20: 101, ema20: 97, ema50: 94, rsi: 60, earnNext: '2027-02-01', earnLast: '2026-10-28',
  earnGapInData: null, volRatio: 1.2, lastBarChgPct: 0.5, isEtf: false, holding: null,
}, o);
const nm = (o, p) => { const r = base(o); return C.nearMiss(r, C.computeFlags(r, p), p); };

console.log('nearMiss()');
test('caso base: único fallo = R/R → casi-señal', () => {
  const r = base(), F = C.computeFlags(r);
  assert.deepStrictEqual(F.flags.filter(f => f.level !== 'info').map(f => f.code), ['RR_LOW']); // premisa del fixture
  const m = C.nearMiss(r, F);
  assert.ok(m);
  near(m.entryRR, 101 - 3 * 2, 0.005, 'entry = hi20 - 3·ATR');   // 95.00
  near(m.stopAtEntry, 95 - 4, 0.005);
  assert.strictEqual(m.breakoutLevel, 101);
});
test('R/R en el precio de entrada calculado = minRR exacto', () => {
  const m = nm();
  near(C.realRR(m.entryRR, m.entryRR - 2 * 2, 101), 1.5, 1e-9);
});
test('pullbackValid: entry (95) <= EMA20 (97) → false; EMA20 baja a 92 → true', () => {
  assert.strictEqual(nm().pullbackValid, false);
  assert.strictEqual(nm({ ema20: 92, ema50: 88 }).pullbackValid, true);
});
test('distPct = % que falta caer desde el precio actual al entry', () => {
  const m = nm({ ema20: 92, ema50: 88 });
  near(m.distPct, (100 / 95 - 1) * 100, 0.01);
});
test('minRR parametrizable: minRR 2 → entry = hi20 - 4·ATR', () => {
  const m = nm({}, { minRR: 2 });
  near(m.entryRR, 101 - 8, 0.005);
});
test('NO es casi-señal si además falla otra bandera warn (RSI, pila, <EMA20, extendido, riesgo)', () => {
  assert.strictEqual(nm({ rsi: 52 }), null, 'RSI_OUT');
  assert.strictEqual(nm({ rsi: 75 }), null, 'RSI_OUT alto');
  assert.strictEqual(nm({ ema20: 93, ema50: 94 }), null, 'STACK_INV');
  assert.strictEqual(nm({ ema20: 101, ema50: 94 }), null, 'BELOW_EMA20');
  assert.strictEqual(nm({ ema20: 85, ema50: 80 }), null, 'EXTENDED');
});
test('NO si hay bloqueo: earnings ≤7d, ya en cartera, stop roto', () => {
  assert.strictEqual(nm({ earnNext: '2026-11-27' }), null);
  assert.strictEqual(nm({ holding: { type: 'position', note: '' } }), null);
  assert.strictEqual(nm({ live: 95, stopScanner: 96 }), null);
});
test('NO si faltan datos de earnings (NO_EARNINGS_DATA es warn) — regla dura pre-earnings', () => {
  assert.strictEqual(nm({ earnNext: null, earnLast: null }), null);
});
test('NO si el dato es viejo (STALE)', () => {
  assert.strictEqual(nm({ barDate: '2026-11-18' }), null);
});
test('volumen: <0.8 nunca; 0.8–1.0 solo con RSI en banda; ≥1 ok', () => {
  assert.strictEqual(nm({ volRatio: 0.79 }), null);
  assert.ok(nm({ volRatio: 0.85, rsi: 60 }));
  assert.ok(nm({ volRatio: 1.0 }));
  assert.strictEqual(nm({ volRatio: null }), null);
});
test('R/R ya ≥ minRR (señal completa, no casi-señal)', () => {
  assert.strictEqual(nm({ hi20: 110 }), null);
});
test('entradas inválidas → null, sin lanzar', () => {
  assert.strictEqual(C.nearMiss(null, null), null);
  assert.strictEqual(nm({ atr: 0 }), null);
  assert.strictEqual(nm({ atr: null }), null);
  assert.strictEqual(nm({ hi20: null }), null);
  // hi20 - 3·ATR <= 0
  assert.strictEqual(nm({ atr: 40, hi20: 101, stopScanner: 20 }), null);
});
test('precio vivo manda sobre el del scanner (cur)', () => {
  const m = nm({ live: 101.5, stopScanner: 96, ema20: 95, ema50: 90 });
  assert.ok(m); near(m.cur, 101.5, 0.001);
});

console.log('portfolio.json (contrato al 2026-12-01 — actualizar al cambiar la cartera real)');
const pf = JSON.parse(fs.readFileSync(path.join(ROOT, 'portfolio.json'), 'utf8'));
test('JSON válido con claves positions/orders/exclusions', () => {
  ['positions', 'orders', 'exclusions'].forEach(k => assert.ok(Array.isArray(pf[k]), k));
});
test('posiciones = KO y VOD; sin órdenes fantasma', () => {
  assert.deepStrictEqual(pf.positions.map(p => p.t).sort(), ['KO', 'VOD']);
  assert.deepStrictEqual(pf.orders, []);
});
test('exclusiones ZS y COST se conservan', () => {
  assert.deepStrictEqual(pf.exclusions.map(p => p.t).sort(), ['COST', 'ZS']);
});
test('tickers ya cerrados/cancelados ya no son HOLDING', () => {
  const m = C.holdingsMap(pf);
  ['ABBV', 'UPS', 'V', 'BLK', 'CB', 'MDT', 'PG', 'TMO', 'MSFT', 'ANT'].forEach(t => assert.strictEqual(m[t], undefined, t));
  assert.strictEqual(m.KO.type, 'position'); assert.strictEqual(m.VOD.type, 'position');
  assert.strictEqual(m.ZS.type, 'excluded');
});
test('sin duplicados ni tickers vacíos', () => {
  const all = [...pf.positions, ...pf.orders, ...pf.exclusions].map(x => x.t);
  assert.ok(all.every(t => /^[A-Z.]{1,6}$/.test(t))); assert.strictEqual(new Set(all).size, all.length);
});

console.log('index.html — panel');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
test('el <script> principal sigue siendo JS válido', () => {
  const scripts = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  assert.ok(scripts.length >= 1);
  scripts.forEach(s => new Function(s));   // lanza SyntaxError si está roto (no ejecuta)
});
test('processStock expone nearMiss y renderResults lo pinta antes de los tiers', () => {
  assert.ok(/nearMiss:CORE\.nearMiss\(/.test(html));
  const iNM = html.indexOf('renderNearMisses(actionable'), iT1 = html.indexOf("section(tier1,");
  assert.ok(iNM > 0 && iT1 > iNM);
});
const src = html.slice(html.indexOf('// NEAR-MISS-PANEL:BEGIN'), html.indexOf('// NEAR-MISS-PANEL:END'));
const renderNearMisses = new Function(src + '; return renderNearMisses;')();
test('renderNearMisses: vacío → ""; con filas → ticker, entry y ruptura', () => {
  assert.strictEqual(renderNearMisses([]), ''); assert.strictEqual(renderNearMisses(null), '');
  const m = nm({ ema20: 92, ema50: 88 });
  const out = renderNearMisses([{ t: 'XYZ', nearMiss: m }]);
  assert.ok(out.includes('XYZ') && out.includes('95.00') && out.includes('Ruptura') && out.includes('(1)'));
  const out2 = renderNearMisses([{ t: 'ABC', nearMiss: nm() }]);   // pullbackValid=false
  assert.ok(out2.includes('sin pullback válido'));
});

console.log('humo: pipeline real sobre data/*.json (mismas fórmulas que processStock)');
const files = fs.readdirSync(path.join(ROOT, 'data')).filter(f => /^[A-Z.]+\.json$/.test(f));
const earnAuto = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/earnings_auto.json'), 'utf8'));
const earnMan = JSON.parse(fs.readFileSync(path.join(ROOT, 'earnings.json'), 'utf8'));
const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/manifest.json'), 'utf8'));
const asOf = man.ref_date, E = C.mergeEarnings(earnAuto, earnMan, asOf), H = C.holdingsMap(pf);
const hits = [], seen = [];
files.forEach(f => {
  const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', f), 'utf8')); const t = d.t;
  const cl = d.closes, n = cl.length; if (n < 52) return;
  const atr = C.calcATR(d.highs, d.lows, cl), ema20 = C.calcEMA(cl, 20), ema50 = C.calcEMA(cl, 50), rsi = C.calcRSI(cl);
  const volRatio = C.volumeRatio(d.volumes, true), hi20 = Math.round(Math.max(...cl.slice(-20)) * 100) / 100;
  const price = Math.round(cl[n - 1] * 100) / 100, e = E[t] || {};
  const row = { price, live: null, barDate: d.dates[n - 1], asOf, today: asOf, atr, stopScanner: Math.round((price - 2 * atr) * 100) / 100,
    hi20, ema20, ema50, rsi, earnNext: e.next, earnLast: e.last, earnGapInData: null, volRatio, lastBarChgPct: (cl[n - 1] / cl[n - 2] - 1) * 100,
    isEtf: C.ETFS.has(t), holding: H[t] || null };
  const F = C.computeFlags(row), m = C.nearMiss(row, F); seen.push(t);
  if (m) hits.push({ t, m, row, F });
});
test(`se procesaron ≥100 tickers (${seen.length}) y casi-señales es un subconjunto pequeño y no vacío-forzado`, () => {
  assert.ok(seen.length >= 100); assert.ok(hits.length <= 25, 'demasiadas: ' + hits.length);
});
test('invariantes de cada casi-señal real', () => {
  hits.forEach(({ t, m, row, F }) => {
    assert.ok(m.entryRR < m.cur, t + ' entry debe estar bajo el precio (R/R actual < minRR)');
    near(C.realRR(m.entryRR, m.entryRR - 2 * row.atr, row.hi20), 1.5, 1e-6, t);
    assert.ok(row.rsi >= 55 && row.rsi <= 70, t + ' rsi'); assert.ok(row.ema20 > row.ema50 && m.cur > row.ema20, t + ' estructura');
    assert.ok(!row.holding, t + ' no debe estar en cartera/excluido'); assert.ok(F.rrLive < 1.5, t);
    assert.ok(!['ZS', 'COST', 'KO', 'VOD'].includes(t), t);
  });
});
console.log(`  → casi-señales al ${asOf}: ${hits.length} de ${seen.length}` + (hits.length ? '\n    ' + hits.map(h => `${h.t} $${h.m.cur} entry1.5=$${h.m.entryRR} (${h.m.distPct}%) pullback:${h.m.pullbackValid ? 'sí' : 'no'}`).join('\n    ') : ''));

console.log(process.exitCode ? `\nHAY TESTS FALLIDOS (${passed} ok)` : `\nTODOS LOS TESTS OK (${passed})`);
