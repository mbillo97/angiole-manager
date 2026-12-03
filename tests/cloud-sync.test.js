const test = require('node:test');
const assert = require('node:assert/strict');
const cloud = require('../cloud-sync');

const modules = { Etichette: [], Pulizie: [] };
const empty = () => ({ revisions: {}, pending: [] });
const visible = state => cloud.records(state.revisions);
const stage = (state, data) => cloud.stage(state, visible(state), data, modules);
const seeded = () => stage(empty(), { Etichette: [{ Prodotto: 'A', archived: true }] });
const change = (state, value) => stage(state, {
  Etichette: [{ ...visible(state).Etichette[0], Prodotto: value }]
});

test('preserva modifiche indipendenti e tutte le versioni concorrenti', () => {
  const base = seeded();
  const a = change(base, 'iPhone');
  const edited = change(base, 'iPad');
  const iPad = stage(edited, { ...visible(edited), Pulizie: [{ Area: 'Bancone' }] });
  const remote = { ...a.revisions, ...iPad.revisions };
  const joined = cloud.merge(a, remote, new Set(a.pending));
  assert.deepEqual(visible(joined).Etichette.map(row => row.Prodotto).sort(), ['iPad', 'iPhone']);
  assert.ok(visible(joined).Etichette.every(row => row._conflict && row.archived));
  assert.deepEqual(joined.pending, []);
  assert.equal(visible(joined).Pulizie[0].Area, 'Bancone');
});

test('una cancellazione concorrente preserva la modifica e la risoluzione conserva la cronologia', () => {
  const base = seeded();
  const removed = stage(base, {});
  const updated = change(base, 'Modificato');
  const merged = cloud.merge(removed, updated.revisions, new Set());
  const [record] = visible(merged).Etichette;
  assert.equal(record._conflict, true);
  const resolved = cloud.resolve(merged, record._revision);
  assert.equal(visible(resolved).Etichette[0]._conflict, false);
  assert.equal(Object.keys(resolved.revisions).length, 4);
  assert.deepEqual(visible(removed), {});
});

test('caricamenti confermati in ordine JSONB svuotano solo la coda inviata', () => {
  const state = seeded();
  const id = state.pending[0];
  const next = change(state, 'dopo l’invio');
  const remote = { [id]: { ...state.revisions[id], value: { archived: true, Prodotto: 'A' } } };
  const merged = cloud.merge(next, remote, new Set([id]));
  assert.equal(merged.pending.length, 1);
  assert.equal(visible(merged).Etichette[0].Prodotto, 'dopo l’invio');
  assert.throws(() => cloud.merge(next, {}, new Set([id])), /confermato/);
});
