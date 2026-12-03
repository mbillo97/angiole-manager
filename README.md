# Angiolè Manager

Gestionale PWA per HACCP e attività della pizzeria. Pubblica i file dell’app su un hosting statico HTTPS e apri lo stesso indirizzo in Safari da iPhone e iPad. Puoi aggiungere l’app alla schermata Home. Per Print Master, esporta l’etichetta PNG e importala con formato 50 × 30 mm.

## Attivazione cloud

1. In Supabase, verifica che `public.manager_records` abbia `id` UUID univoco, `owner_id` UUID, `module` testuale, `data` JSON/JSONB e `created_at` con valore predefinito o nullable.
2. Applica la migrazione SQL in `supabase/migrations` dal SQL Editor del progetto. La migrazione conserva le righe esistenti, impone il filtro per proprietario e limita l’accesso autenticato alla lettura e all’inserimento.
3. Esegui lo script `supabase/tests/manager_records_rls.sql` nel SQL Editor. Usa due proprietari di prova in una transazione con rollback.
4. Pubblica insieme `index.html`, `cloud-sync.js`, `cloud-ui.js`, `sw.js`, il manifest e le icone.

L’app usa la chiave Supabase pubblicabile e il token dell’utente. Le revisioni nel database sono accessibili al proprietario secondo RLS. L’archivio sul dispositivo è cifrato in IndexedDB con AES-GCM e una chiave derivata dalla password tramite PBKDF2. I token restano in memoria durante la sessione. Se cambi la password Supabase, la password precedente serve per ricifrare l’archivio esistente al primo accesso con la nuova password.

## Uso su iPhone e iPad

- Accedi con lo stesso account Supabase su entrambi i dispositivi. Il primo accesso su ogni dispositivo richiede una connessione.
- Sul dispositivo con i dati preesistenti, apri **Backup → Importa archivio locale** dall’account cloud. Usa username e PIN se l’archivio precedente è cifrato. L’importazione aggiunge le registrazioni, lascia disponibile l’archivio locale già cifrato e riconosce le importazioni ripetute della stessa copia su quel dispositivo. Un archivio precedente in chiaro viene rimosso dopo il salvataggio nell’archivio cifrato. Importa una sola volta le copie dello stesso archivio presenti su più dispositivi.
- Una volta effettuato il primo accesso, la stessa password apre l’archivio anche offline. La sincronizzazione riprende quando l’app è aperta, in primo piano e connessa. Lo stato mostra l’attesa, l’ultimo esito o un errore. Completa o annulla una modifica aperta affinché le revisioni remote possano comparire.
- Le modifiche concorrenti compaiono come versioni distinte. Scegli **Mantieni questa versione** dopo averle confrontate. Tutte le revisioni, incluse le cancellazioni, restano nella cronologia sincronizzata.
- Usa **Backup** per esportare con una password dedicata. Custodisci file e password: l’export cifrato contiene le registrazioni visibili al momento dell’esportazione. Il ripristino aggiunge le righe all’account cloud e sostituisce le righe in modalità locale. Sono supportati anche i vecchi backup JSON in chiaro. La rimozione dei dati del sito dal browser elimina la coda locale ancora in attesa.

## Test

- `node --test tests/cloud-sync.test.js`
- Avvia `python -m http.server 3000` dalla radice e poi esegui `python tests/browser_sync.py` con Playwright per Python e Chromium. Il test usa un endpoint Supabase simulato.
- Esegui `supabase/tests/manager_records_rls.sql` dopo la migrazione per verificare lettura e scrittura del proprietario, isolamento tra proprietari, blocco delle modifiche dirette e accesso anonimo.
