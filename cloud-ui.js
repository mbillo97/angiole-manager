'use strict';

let cloudMode = false;
let cloudSession = null;
let cloudState = null;
let syncing = null;
const legacyVault = 'angiole-v3-vault';

const cloudDb = state => ManagerCloud.records(state.revisions);

function syncStatus(message) {
  const status = $('syncState');
  if (status.textContent !== message) status.textContent = message;
}

function selectAuthMode(useCloud) {
  if (busy) return;
  cloudMode = useCloud;
  authView();
}

function updateAuthMode() {
  $('cloudForm').hidden = !cloudMode;
  $('authForm').hidden = cloudMode;
  $('authTitle').textContent = cloudMode ? 'Accedi con email' : $('authTitle').textContent;
  $('authToggle').textContent = cloudMode ? 'Accedi all’archivio locale' : 'Accedi con email';
  $('authMsg').textContent = '';
  $('cloudForm').reset();
}

async function digestId(value) {
  const hash = await crypto.subtle.digest('SHA-256', enc.encode(value));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

let cloudStorage;

function openCloudStorage() {
  cloudStorage ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('angiole-encrypted-cloud', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('vaults');
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
        cloudStorage = null;
      };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => {
    cloudStorage = null;
    throw error;
  });
  return cloudStorage;
}

async function cloudVault(name, write) {
  const storage = await openCloudStorage();
  return new Promise((resolve, reject) => {
    const transaction = storage.transaction('vaults', write ? 'readwrite' : 'readonly');
    const vaults = transaction.objectStore('vaults');
    const read = vaults.get(name);
    let result, conflict;
    read.onsuccess = () => {
      result = read.result ?? null;
      if (!write) return;
      if (result !== write.expected) {
        conflict = Error('Archivio aggiornato in un’altra scheda. Blocca l’app e accedi di nuovo.');
        transaction.abort();
      } else {
        vaults.put(write.value, name);
      }
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(conflict ?? transaction.error);
  });
}

async function commitCloud(state, info = profile, encryptionKey = vaultKey) {
  const box = await seal(encryptionKey, JSON.stringify(state));
  const value = JSON.stringify({ ...info, ...box });
  await cloudVault(vaultName, { expected: vaultSnapshot, value });
  vaultSnapshot = value;
  cloudState = state;
  db = cloudDb(state);
}

$('cloudForm').onsubmit = async event => {
  event.preventDefault();
  if (busy) return;
  const email = $('cloudEmail').value.trim().toLowerCase();
  const password = $('cloudPassword').value;
  busy = true;
  $('cloudSubmit').disabled = true;
  $('authMsg').textContent = '';
  try {
    const name = 'angiole-cloud-' + await digestId(email);
    const raw = await cloudVault(name);
    const saved = raw && JSON.parse(raw);
    let salt = saved?.salt ?? b64(random(16));
    let k = await derive(email, password, salt);
    let rekey = false;
    let account = null;
    if (navigator.onLine) {
      try {
        account = await ManagerCloud.login(email, password);
      } catch (error) {
        if (error.status && error.status < 500) {
          throw Error(error.status === 429 ? 'Troppi tentativi. Riprova più tardi.' : 'Accesso Supabase rifiutato.');
        }
      }
    }
    if (!saved && !account) throw Error('Il primo accesso richiede una connessione a Supabase.');
    const owner = account?.user.id ?? saved.owner;
    if (saved && owner !== saved.owner) throw Error('L’archivio appartiene a un altro account.');
    let state = { owner, revisions: {}, pending: [], imports: [] };
    if (saved) {
      try {
        state = await openVault(k, saved);
      } catch {
        if (!account) throw Error('La password non apre l’archivio cifrato di questo dispositivo.');
        const oldPassword = prompt('Password precedente per recuperare l’archivio locale');
        if (oldPassword === null) return;
        try {
          state = await openVault(await derive(email, oldPassword, salt), saved);
        } catch {
          throw Error('La password precedente non apre l’archivio locale.');
        }
        salt = b64(random(16));
        k = await derive(email, password, salt);
        rekey = true;
      }
      if (state.owner !== owner) throw Error('L’archivio appartiene a un altro account.');
    }
    const info = { salt, owner };
    vaultName = name;
    vaultSnapshot = raw;
    if (!saved || rekey) await commitCloud(state, info, k);
    else {
      cloudState = state;
      db = cloudDb(state);
    }
    vaultKey = k;
    profile = info;
    cloudSession = { owner, email, password: account ? null : password, account, expires: expiry(account) };
    busy = false;
    unlock();
    void syncCloud();
  } catch (error) {
    $('authMsg').textContent = error.message;
  } finally {
    busy = false;
    $('cloudPassword').value = '';
    $('cloudSubmit').disabled = false;
  }
};

const expiry = account => Date.now() + (account?.expires_in ?? 0) * 1000;

async function syncCloud() {
  const session = cloudSession;
  if (!session || syncing === session || busy) return;
  if (!navigator.onLine) {
    syncStatus('Offline · ' + cloudState.pending.length + ' modifiche in attesa');
    return;
  }
  syncing = session;
  syncStatus('Sincronizzazione in corso…');
  try {
    if (!session.account || session.expires <= Date.now() + 30000) {
      const account = session.password
        ? await ManagerCloud.login(session.email, session.password)
        : await ManagerCloud.refresh(session.account.refresh_token);
      if (account.user.id !== session.owner) throw Error('Account diverso dall’archivio locale.');
      session.account = account;
      session.expires = expiry(account);
      session.password = null;
    }
    if (cloudSession !== session) return;
    const pending = new Set(cloudState.pending);
    const token = session.account.access_token;
    await ManagerCloud.upload(session.owner, token, [...pending].map(id => cloudState.revisions[id]));
    if (cloudSession !== session) return;
    const remote = await ManagerCloud.pull(session.owner, token, schemas);
    if (cloudSession !== session) return;
    if (busy || edit !== null) {
      syncStatus('Aggiornamento in attesa del completamento della modifica.');
      return;
    }
    const next = ManagerCloud.merge(cloudState, remote, pending);
    if (pending.size || Object.keys(next.revisions).length !== Object.keys(cloudState.revisions).length) {
      busy = true;
      try {
        await commitCloud(next);
        if (Object.hasOwn(schemas, page)) {
          renderRows();
          if (page === 'Magazzino') $('inventoryView').innerHTML = inventory();
        } else if (page === 'Home') render();
      } finally {
        busy = false;
      }
    }
    const conflicts = Object.values(db).flat().filter(row => row._conflict).length;
    syncStatus(cloudState.pending.length ? cloudState.pending.length + ' modifiche in attesa' :
      'Sincronizzato alle ' + new Date().toLocaleTimeString('it-IT') +
      (conflicts ? ' · ' + conflicts + ' versioni da verificare' : ''));
  } catch (error) {
    if (cloudSession !== session) return;
    if (error.status === 401) session.expires = 0;
    syncStatus(error.message?.startsWith('Archivio aggiornato') ? error.message : [400, 401, 403].includes(error.status)
      ? 'Accesso o sincronizzazione rifiutati. Blocca l’app e accedi di nuovo.'
      : (navigator.onLine ? 'Sincronizzazione interrotta · nuovo tentativo automatico' : 'Offline') +
        ' · ' + cloudState.pending.length + ' modifiche in attesa');
  } finally {
    if (syncing === session) syncing = null;
  }
}

function queueSync() {
  setTimeout(syncCloud, 0);
}

addEventListener('online', queueSync);
addEventListener('offline', () => {
  if (cloudSession) syncStatus('Offline · ' + cloudState.pending.length + ' modifiche in attesa');
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) queueSync();
});
setInterval(() => {
  if (!document.hidden) void syncCloud();
}, 20000);

async function chooseVersion(index) {
  if (busy || edit !== null || !cloudSession ||
      !confirm('Tenere questa versione? Le altre resteranno nella cronologia cifrata e su Supabase.')) return;
  busy = true;
  try {
    await commitCloud(ManagerCloud.resolve(cloudState, rows(page)[index]._revision));
    renderRows();
    if (page === 'Magazzino') $('inventoryView').innerHTML = inventory();
    queueSync();
  } catch (error) {
    saveMessage(error.message, true);
  } finally {
    busy = false;
  }
}

function validateArchive(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Archivio non valido.');
  const result = {};
  for (const [module, values] of Object.entries(data)) {
    if (!Object.hasOwn(schemas, module) || !Array.isArray(values)) throw Error('Registro non valido.');
    result[module] = values.map(value => {
      if (!value || typeof value !== 'object' || Array.isArray(value) ||
          Object.values(value).some(field => field !== null && !['string', 'number', 'boolean'].includes(typeof field))) {
        throw Error('Registrazione non valida.');
      }
      const { _revision, _conflict, ...fields } = value;
      return fields;
    });
  }
  return result;
}

function appendArchive(data) {
  const combined = { ...db };
  for (const [module, values] of Object.entries(data)) {
    combined[module] = [...rows(module), ...values];
  }
  return combined;
}

async function importLegacy() {
  if (busy || !cloudSession) return;
  const raw = localStorage.getItem(legacyVault);
  const old = localStorage.getItem(key);
  if (!raw && !old) return alert('Nessun archivio locale da importare.');
  const user = raw ? prompt('Username dell’archivio locale') : '';
  if (user === null) return;
  const pin = raw ? prompt('PIN dell’archivio locale') : '';
  if (pin === null || !confirm('Aggiungere le registrazioni locali a questo account Supabase?')) return;
  busy = true;
  try {
    const box = raw && JSON.parse(raw);
    const archive = validateArchive(raw
      ? await openVault(await derive(user.trim(), pin, box.salt), box)
      : JSON.parse(old));
    const receipt = await digestId(ManagerCloud.canonical(archive));
    if (cloudState.imports.includes(receipt)) return alert('Questo archivio è già stato importato.');
    const next = ManagerCloud.stage(cloudState, db, appendArchive(archive), schemas);
    await commitCloud({ ...next, imports: [...next.imports, receipt] });
    if (raw) {
      saveMessage('Archivio importato. La copia originale cifrata è ancora disponibile.');
    } else {
      if (localStorage.getItem(key) === old) localStorage.removeItem(key);
      saveMessage('Archivio importato e salvato nella copia cifrata su questo dispositivo.');
    }
    queueSync();
  } catch {
    alert('Importazione non riuscita. Verifica le credenziali locali e lo spazio disponibile.');
  } finally {
    busy = false;
  }
}

async function backup(event) {
  event.preventDefault();
  if (busy) return;
  busy = true;
  const password = $('backupPassword').value;
  $('backupPassword').value = '';
  try {
    const salt = b64(random(16));
    const k = await derive('angiole-backup', password, salt);
    const box = await seal(k, JSON.stringify(validateArchive(db)));
    download('angiole-backup-' + now().slice(0, 10) + '.json',
      JSON.stringify({ version: 2, salt, ...box }), 'application/json');
  } catch {
    alert('Esportazione del backup non riuscita.');
  } finally {
    busy = false;
  }
}

async function restore(event) {
  event.preventDefault();
  if (busy) return;
  const file = $('restoreFile').files[0];
  const password = $('restorePassword').value;
  $('restorePassword').value = '';
  let archive;
  busy = true;
  try {
    const payload = JSON.parse(await file.text());
    if (payload.version === 1) archive = validateArchive(payload.data);
    else if (payload.version === 2) {
      const k = await derive('angiole-backup', password, payload.salt);
      archive = validateArchive(await openVault(k, payload));
    } else throw Error('Versione del backup non valida.');
  } catch {
    alert('Backup non valido o password errata.');
    return;
  } finally {
    busy = false;
    $('restoreFile').value = '';
  }
  if (!confirm(cloudSession
    ? 'Aggiungere le registrazioni del backup a questo account?'
    : 'Sostituire tutti i dati locali con il backup?')) return;
  if (await save(cloudSession ? appendArchive(archive) : archive)) go('Home');
}
