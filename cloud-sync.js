'use strict';

const ManagerCloud = (() => {
  const url = 'https://cvkdvifoocvsipghucfm.supabase.co';
  const publishableKey = 'sb_publishable_r7FA5hu13wT3x9-hYMl3dg_IEFvmMO3';
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  const format = 'angiole-revision-1';

  async function request(path, { method = 'GET', token, body, prefer } = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(url + path, {
        method, signal: controller.signal, cache: 'no-store',
        headers: {
          apikey: publishableKey,
          ...(token && { Authorization: 'Bearer ' + token }),
          ...(body && { 'Content-Type': 'application/json' }),
          ...(prefer && { Prefer: prefer })
        },
        body: body && JSON.stringify(body)
      });
      if (!response.ok) {
        const error = Error('Supabase HTTP ' + response.status);
        error.status = response.status;
        throw error;
      }
      return response.status === 204 || prefer?.includes('return=minimal') ? null : await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  const login = (email, password) =>
    request('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
  const refresh = refresh_token =>
    request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token } });

  function revision(module, value, parent = null, id = crypto.randomUUID()) {
    return { id, module, root: parent?.root ?? id, parent: parent?.id ?? null, value };
  }

  function headsOf(revisions) {
    const parents = new Set();
    for (const event of Object.values(revisions)) {
      for (const id of [event.parent, ...(event.resolved ?? [])]) {
        const parent = revisions[id];
        if (parent?.id !== event.id && parent?.root === event.root && parent.module === event.module) {
          parents.add(parent.id);
        }
      }
    }
    return Object.values(revisions).filter(event => !parents.has(event.id));
  }

  function records(revisions) {
    const heads = headsOf(revisions);
    const counts = new Map();
    for (const event of heads) counts.set(event.root, (counts.get(event.root) ?? 0) + 1);
    const db = {};
    for (const event of heads) {
      if (event.value === null) continue;
      (db[event.module] ??= []).push({
        ...event.value,
        _revision: event.id,
        _conflict: counts.get(event.root) > 1
      });
    }
    return db;
  }

  function decode(row, modules) {
    if (!uuid.test(row.id) || !Object.hasOwn(modules, row.module)) return null;
    const data = row.data;
    const object = value => value && typeof value === 'object' && !Array.isArray(value);
    if (!object(data)) return null;
    if (data.format !== format) return revision(row.module, data, null, row.id);
    if (!uuid.test(data.root) || (data.parent !== null && !uuid.test(data.parent)) ||
        (data.value !== null && !object(data.value))) return null;
    if (data.resolved !== undefined && (!Array.isArray(data.resolved) ||
        data.resolved.some(id => !uuid.test(id)))) return null;
    return {
      id: row.id, module: row.module, root: data.root, parent: data.parent, value: data.value,
      ...(data.resolved && { resolved: data.resolved })
    };
  }

  async function upload(owner, token, events) {
    for (let offset = 0; offset < events.length; offset += 100) {
      const body = events.slice(offset, offset + 100).map(({ id, module, root, parent, value, resolved }) => ({
        id, owner_id: owner, module, data: { format, root, parent, value, resolved }
      }));
      await request('/rest/v1/manager_records?on_conflict=id', {
        method: 'POST', token, body, prefer: 'resolution=ignore-duplicates,return=minimal'
      });
    }
  }

  async function pull(owner, token, modules) {
    const events = {};
    let lastId = null;
    for (;;) {
      const params = new URLSearchParams({
        select: 'id,module,data', owner_id: 'eq.' + owner, order: 'id.asc', limit: '100'
      });
      if (lastId) params.set('id', 'gt.' + lastId);
      const rows = await request('/rest/v1/manager_records?' + params, { token });
      if (!rows.length) return events;
      for (const row of rows) {
        const event = decode(row, modules);
        if (event) events[event.id] = event;
      }
      lastId = rows.at(-1).id;
    }
  }

  function stage(state, before, after, modules) {
    const revisions = { ...state.revisions };
    const pending = new Set(state.pending);
    const previous = new Map(Object.values(before).flat().map(row => [row._revision, row]));
    const retained = new Set();
    const add = event => {
      revisions[event.id] = event;
      pending.add(event.id);
    };
    for (const module of Object.keys(modules)) {
      for (const row of after[module] ?? []) {
        const { _revision, _conflict, ...value } = row;
        const parent = Object.hasOwn(revisions, _revision) ? revisions[_revision] : null;
        if (parent) {
          retained.add(parent.id);
          const { _revision: oldId, _conflict: oldConflict, ...oldValue } = previous.get(parent.id);
          if (JSON.stringify(value) === JSON.stringify(oldValue)) continue;
        }
        add(revision(module, value, parent));
      }
    }
    for (const id of previous.keys()) {
      if (!retained.has(id)) add(revision(revisions[id].module, null, revisions[id]));
    }
    return { ...state, revisions, pending: [...pending] };
  }

  function resolve(state, id) {
    const selected = state.revisions[id];
    const event = revision(selected.module, selected.value, selected);
    event.resolved = headsOf(state.revisions)
      .filter(head => head.root === selected.root && head.module === selected.module && head.id !== id)
      .map(head => head.id);
    return {
      ...state, revisions: { ...state.revisions, [event.id]: event },
      pending: [...state.pending, event.id]
    };
  }

  function merge(state, remote, uploaded) {
    const revisions = { ...state.revisions };
    for (const event of Object.values(remote)) revisions[event.id] ??= event;
    for (const id of uploaded) {
      const event = revisions[id];
      if (!remote[id] || JSON.stringify(event) !== JSON.stringify(remote[id])) {
        // JSONB can reorder object keys, so compare canonical values.
        if (!remote[id] || canonical(event) !== canonical(remote[id])) {
          throw Error('Supabase non ha confermato una registrazione.');
        }
      }
    }
    return { ...state, revisions, pending: state.pending.filter(id => !uploaded.has(id)) };
  }

  function canonical(value) {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object') {
      return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
    }
    return JSON.stringify(value);
  }

  return { login, refresh, records, stage, resolve, upload, pull, merge, canonical };
})();

if (typeof module !== 'undefined') module.exports = ManagerCloud;
