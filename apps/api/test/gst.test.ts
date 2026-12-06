import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeGst, fyOf } from '../src/core/gst.ts';

test('worked example from docs/GST.md §4 (prices include tax, same state)', () => {
  const r = computeGst([
    { unitPricePaise: 59000, qty: '2', rateBps: 500 },
    { unitPricePaise: 99900, qty: '1', rateBps: 1800 },
  ], { roundToRupee: true });
  assert.deepEqual(r.lines.map(l => [l.taxablePaise, l.cgstPaise, l.sgstPaise, l.totalPaise]), [
    [112381, 2810, 2809, 118000],
    [84661, 7620, 7619, 99900],
  ]);
  assert.equal(r.taxablePaise, 197042);
  assert.equal(r.totalPaise, 217900);
  assert.equal(r.roundOffPaise, 0);
});

test('every line adds up, halves sum to the tax, bill discount is spread exactly', () => {
  for (let i = 0; i < 500; i++) {
    const lines = Array.from({ length: 1 + (i % 5) }, (_, j) => ({
      unitPricePaise: 1 + ((i * 7919 + j * 104729) % 500000), qty: String(1 + ((i + j) % 4)), rateBps: [0, 500, 1800, 4000][(i + j) % 4],
    }));
    const gross = lines.reduce((s, l) => s + l.unitPricePaise * Number(l.qty), 0);
    const r = computeGst(lines, { billDiscountPaise: Math.floor(gross * (i % 10) / 100), interState: i % 3 === 0, roundToRupee: true });
    for (const l of r.lines) {
      assert.equal(l.taxablePaise + l.cgstPaise + l.sgstPaise + l.igstPaise, l.totalPaise);
      assert.ok(l.taxablePaise >= 0 && l.cgstPaise >= 0 && l.sgstPaise >= 0);
    }
    assert.equal(r.subtotalPaise - r.discountPaise, r.totalPaise - r.roundOffPaise);
    assert.ok(Math.abs(r.roundOffPaise) <= 50 && r.totalPaise % 100 === 0);
  }
});

test('other state charges IGST; composition scheme charges none; decimal quantities', () => {
  assert.equal(computeGst([{ unitPricePaise: 11800, qty: '1', rateBps: 1800 }], { interState: true }).igstPaise, 1800);
  const comp = computeGst([{ unitPricePaise: 11800, qty: '1', rateBps: 1800 }], { noTax: true });
  assert.equal(comp.taxablePaise, 11800);
  assert.equal(comp.cgstPaise + comp.sgstPaise + comp.igstPaise, 0);
  assert.equal(computeGst([{ unitPricePaise: 8000, qty: '1.250', rateBps: 0 }]).totalPaise, 10000);
  assert.equal(computeGst([{ unitPricePaise: 10000, qty: '1', rateBps: 1800 }], { inclusive: false }).totalPaise, 11800);
});

test('financial year labels', () => {
  assert.equal(fyOf(new Date('2026-12-07T10:00:00Z')), '2627');
  assert.equal(fyOf(new Date('2027-03-31T10:00:00Z')), '2627');
  assert.equal(fyOf(new Date('2027-03-31T19:00:00Z')), '2728'); // 00:30 IST on 1 April
});
