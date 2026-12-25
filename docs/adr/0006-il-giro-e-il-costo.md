# ADR 0006 — Il giro e il suo costo

- **Stato:** accettato il 2026-12-24 (proposto lo stesso giorno)
- **Decide:** @sossiogll

## Contesto

Lo statuto ha già le fasi con la conferma del piano, il budget mensile e la regola per il costo sconosciuto (ADR 0002).
Gli `Agent` per fase sono su kagent (ADR 0003) e ogni chiamata a uno strumento è ammessa dal core (ADR 0004). Manca ciò che
li fa lavorare: nessun compito esiste, nessun giro parte da Kompany e il budget non è applicato.

Il riferimento è ai-company: un compito va a un agente, l'agente analizza e propone un piano, una persona dà il via o chiede
modifiche, l'agente consegna. Un giro alla volta per agente, due in tutto, e un agente con due piani in attesa non ne
comincia altri. Sossio, il 2026-12-24: «non voglio limitarlo per compiti ma per euro stimando la conversione [...] poi mi
regolo io sul suo limite rispetto a quanti ne usa davvero».

Fatti verificati il 2026-12-24, nei sorgenti di kagent `v1.1.1` e, dove indicato, con una prova dell'harness `claude`:

- **Mandare un messaggio.** `CreateSession` è idempotente su `request_id`. Un messaggio che apre un compito in una sessione,
  ripetuto con lo stesso `messageId`, non parte due volte. Con `returnImmediately` la risposta arriva subito;
  `SubscribeToTask` dà gli aggiornamenti e `GetTask` lo stato salvato.
- **kagent non ha un tetto di durata** per un compito che lavora, e una sessione che lavora non scade. Una sessione ferma
  scade dopo 7 giorni, e fra un messaggio e l'altro la sua macchina è sospesa.
- **Annullare** (`CancelTask`) aspetta che il processo dell'agente sia uscito. `DeleteSession`
  con `force` termina anche un giro in corso, salvo un'altra operazione aperta sulla stessa sessione: allora si riprova.
- **I token.** L'harness `kagent` li mette nella risposta; `claude` e `codex` no, solo nella telemetria (OpenTelemetry). Ogni
  chiamata al modello è uno span `chat` con modello, token in ingresso, in uscita, letti e scritti in cache, e
  `gen_ai.conversation.id`, che è l'id della sessione. **Nella prova ogni span è arrivato entro circa mezzo secondo dalla
  fine della chiamata,** mentre il giro era ancora in corso.
- **Gli span non bastano con i sottoagenti di Claude Code.** Le loro chiamate sono segnate `usage_partial`: l'ingresso è
  esatto, l'uscita è un minimo. La differenza va a fine giro nelle metriche `gen_ai.client.inference.usage.*`, che non portano
  l'id della sessione.
- **Nessuno dei due dice quanto dura la cache scritta** (5 minuti o un'ora), e il prezzo è diverso.
- **La telemetria nasce nella sandbox.** Un agente con `bash` potrebbe mandarne di falsa. L'`EgressPolicy` di kagent sa però
  aggiungere a una destinazione il JWT della sessione (`actorJwt`), lo stesso con cui il core riconosce chi chiama.

## Vincoli non negoziabili

1. **Un solo punto d'ingresso:** un giro parte solo dal processo `runs`, e solo se compito, statuto e budget lo ammettono.
2. **Niente parte due volte.** Un crash in qualunque punto non duplica un giro e non ne lascia uno senza fine.
3. **Una persona conferma il piano che ha letto,** non uno arrivato dopo.
4. **Un costo che non si conosce non è zero** (ADR 0011), e si vede.
5. **Un limite dichiarato è un limite applicato.**
6. **Ciò che scrive un agente è un dato non fidato:** piano, consegna e numeri della telemetria.
7. **Il core non conosce harness, modelli né fornitori:** legge attributi standard e un listino dichiarato.

## Opzioni considerate

### Da dove vengono i token

- **A. Solo la risposta di kagent.** Semplice, ma con `claude` e `codex` ogni costo sarebbe sconosciuto. Scartata.
- **B. Un raccoglitore OpenTelemetry che scrive nel database.** Un componente in più da installare e aggiornare, e il
  controllo dell'identità resterebbe da scrivere. Scartata.
- **C. Il core in mezzo fra agente e modello,** che conta da sé. Sarebbe l'unico conto che l'agente non può falsificare, ma il
  core vedrebbe ogni conversazione e la credenziale del modello, e diventerebbe un proxy da tenere al passo con ogni
  fornitore. Scartata.
- **D. Il core riceve la telemetria sulla porta di `kompany mcp`,** con la stessa identità. Nessun componente nuovo, stessa
  NetworkPolicy, stesso controllo del JWT. **Raccomandata.**

### Quando si arriva al limite

- **Finisce chi è partito:** non si perde lavoro, ma un giro che si avvita può spendere senza tetto. È contrario al vincolo 5.
- **Si prenota una cifra per giro:** servirebbe una stima prima di partire, che oggi sarebbe inventata. Scartata.
- **Si fermano anche i giri in corso,** e si riprendono dalla stessa sessione quando il limite si alza. **Raccomandata:** il
  lavoro fatto non si butta. Lo sforamento è al più quello delle chiamate già partite.

### Il mese

- **Ultimi 30 giorni,** come i tetti delle azioni (ADR 0004): nessun fuso, ma il totale non riparte mai e non si confronta con
  nulla.
- **Mese di calendario,** con il fuso dichiarato nella configurazione. È come contava ai-company. **Raccomandata.**

### «Chiedi modifiche»

- **Una sessione nuova con piano e commento:** una strada sola, ma l'agente rilegge tutto e si paga di nuovo.
- **La stessa sessione, se c'è ancora e ha la stessa revisione, altrimenti una nuova** con compito, piano e commento.
  **Raccomandata:** è come faceva ai-company, e una sessione ferma non consuma.

La fase successiva apre sempre una sessione nuova, perché è un altro `Agent` con altri strumenti. Riceve compito, piano
confermato e nota di chi ha confermato. ai-company riprendeva la stessa conversazione: qui il piano deve bastare a sé stesso.

## Raccomandazione

### Il compito

Un compito (`task`) ha titolo, descrizione, un agente, la fase in cui è e uno stato:

| Stato | Vuol dire | Chi lo cambia |
|---|---|---|
| `backlog` | scritto, nessuno ci lavora | una persona lo avvia |
| `queued` | aspetta il suo turno, con il motivo se è bloccato | il core |
| `working` | un giro è in corso | il core |
| `awaiting_confirmation` | c'è un piano da leggere | una persona: «Dai il via» o «Chiedi modifiche» |
| `stopped` | fermato da una persona o dal limite | una persona: «Riprendi» |
| `failed` | il giro è finito con un codice d'errore | una persona: «Riprova» |
| `done` | l'ultima fase è consegnata | |

Il compito attraversa le fasi dello statuto in vigore, nel loro ordine. Alla fine di una fase con `plan_confirmation` si ferma
e aspetta; dalle altre passa da solo alla successiva. Se nel frattempo la fase o l'agente non esistono più, il compito va in
`failed` con `phase_removed` o `agent_removed`.

- **Ogni passaggio è un `UPDATE` condizionato** allo stato di partenza: due clic insieme ne fanno passare uno.
- **La conferma nomina il giro che ha prodotto il piano.** Se il piano è cambiato, si rifiuta con `stale_plan`.
- **«Dai il via» può portare una nota** («solo i primi due documenti»). Sostituisce la scelta dei documenti di ai-company.

### Il giro

Un giro (`run`) è un agente, una fase e un messaggio. Il processo `runs`:

1. **sceglie** il prossimo compito: prima le decisioni delle persone, poi i compiti nuovi. Un giro alla volta per agente,
   garantito da un indice unico parziale; un tetto per tutta l'installazione; un tetto di piani in attesa per agente;
2. **controlla** le condizioni di sicurezza che `runs` già verifica, che lo statuto sia in vigore e che il budget ammetta un
   giro. Se qualcosa manca il compito resta `queued` con il motivo;
3. **salva il giro,** poi crea la sessione con l'id del giro come `request_id`, ne lega id e revisione al giro e manda il
   messaggio con un `messageId` derivato dallo stesso id. Rifare uno di questi passi dopo un crash non lo ripete;
4. **segue** il compito con `SubscribeToTask`; se la connessione cade legge `GetTask` e riprende;
5. **chiude** con un esito: `completed`, `failed`, `stopped` o `timed_out`, ognuno con un codice.

Ogni giro ha una scadenza, dalla configurazione. Alla scadenza, al limite di spesa o su «Ferma» il core annulla; se
l'annullo non finisce in tempo cancella la sessione. Il lease è un lock su una connessione dedicata, come per i
dispiegamenti: se il processo muore, un altro riprende il giro dal suo stato salvato, e ciò che è scaduto si chiude con un
errore. I giri si seguono in thread separati dai dispiegamenti, così uno lungo non ritarda uno statuto approvato.

**Modifica l'ADR 0011:** la sessione non si chiude a fine giro, ma quando il compito lascia la fase, è `done` o si elimina.

**L'ammissione guarda il giro.** Una chiamata MCP di una sessione senza un giro in corso è rifiutata con `run_not_active`: un
agente fermato non agisce più da quel momento, qualunque cosa faccia il suo processo. `tool_call` aggiunge l'id del giro.

### Il messaggio e il risultato

Il messaggio porta ciò che dice l'ADR 0002, «Cosa vede un agente»: missione, obiettivi che lo riguardano, posizione
nell'organigramma. Poi compito, fase, piano confermato e note. In una fase con conferma dice che una persona leggerà il piano
prima che si agisca. **Chi impedisce di agire prima sono gli strumenti della fase, non questa frase.**

**Il risultato è il testo finale dell'agente,** in markdown: il piano, o il resoconto della consegna. Funziona con ogni harness.
I documenti si consegnano con uno strumento del core, `kompany.attach_document` (nome, titolo, contenuto markdown): il core
li valida e l'agente può correggere un errore subito. Restano legati al giro; archivio, cartelle e ricerca hanno un ADR loro.
Testo e documenti hanno un tetto: oltre, il giro fallisce con `result_too_large`. L'interfaccia mostra il markdown ripulito.

### Le azioni che chiedono un'approvazione

Si realizza il disegno dell'ADR 0004: quando kagent si ferma su una chiamata di classe `approval`, il giro va in attesa e
l'interfaccia mostra strumento e argomenti. La decisione salva sessione, strumento e hash degli argomenti, poi risponde alla
sessione; la chiamata che arriva consuma l'approvazione, una volta sola. L'attesa non conta nella scadenza del giro.

### Il costo

**Ricevere.** `kompany mcp` aggiunge un ingresso OTLP. Prende la sessione dal JWT, non dal contenuto: un agente non può
addebitare i suoi token a un altro. Tiene solo modello e conteggi degli span di inferenza e delle metriche di consumo, e scarta
il resto. Uno span ricevuto due volte conta una (indice unico su traccia e span).

**Convertire.** Due tabelle a cui si aggiunge soltanto, con autore e data:

- **listino:** modello, valuta, prezzo per milione di token in ingresso, in uscita, letti e scritti in cache, fonte, da quando
  vale. Una riga può avere una soglia di lunghezza, perché alcuni modelli costano di più oltre una certa richiesta: il costo si
  calcola quindi per chiamata, non sul totale;
- **cambio:** da, a, valore, fonte, da quando vale.

Li scrive il proprietario; il core non ha prezzi predefiniti e non li scarica. Ogni chiamata salva il costo con le righe usate:
un prezzo nuovo non riscrive il passato, ma completa i costi rimasti sconosciuti per mancanza di listino.

**È una stima al prezzo delle chiavi API,** anche quando l'installazione paga in un altro modo. Dove la telemetria non
distingue, si dichiara il prezzo più alto: per la cache scritta, quello di un'ora. La stima così non sta sotto.

**Limitare.** Prima di ogni giro e a ogni chiamata ricevuta il core confronta la spesa del mese con il budget. Al limite non
parte nulla e i giri in corso si fermano con `budget_reached`. Alzare il limite è una modifica dello statuto.

**Non sapere.** Un costo è sconosciuto se manca il prezzo o se un giro finisce senza telemetria. Un modello senza prezzo si
vede prima di partire. Un totale che contiene costi sconosciuti o parziali si mostra come «almeno X €». Poi vale lo statuto:

- `stop`: nessun giro nuovo finché il proprietario non prende atto del costo sconosciuto o aggiunge il prezzo;
- `approval`: ogni giro nuovo chiede conferma al proprietario, finché il costo resta sconosciuto.

### Dati, registro, API, configurazione

- **Tabelle:** `task`, `run`, `run_document`, `run_usage`, `action_approval`, `model_price`, `exchange_rate`.
- **Nel registro a catena:** compito creato, avviato, fermato, eliminato; giro iniziato e finito con esito e costo; piano
  confermato o rimandato; azione approvata; prezzo o cambio aggiunto; presa d'atto di un costo sconosciuto. I testi no, solo
  il loro hash.
- **API:** compiti con le loro azioni, giri con risultato, documenti e costo, spesa del mese per agente, listino e cambio. Il
  server dice quali azioni sono possibili; l'interfaccia le mostra.
- **Configurazione, tutta obbligatoria:** giri contemporanei, piani in attesa per agente, durata massima di un giro, tetto del
  risultato, fuso orario. Per la prima installazione si propongono 2 e 2, come ai-company.

## Compromessi

- **Un agente può mentire sui propri token.** Il JWT impedisce di addebitarli ad altri, non di tacerli. La durata massima e il
  confronto con il consumo vero del fornitore limitano il danno, non lo escludono.
- **Il limite si supera di poco:** le chiamate in volo finiscono, e con un sottoagente l'uscita completa si sa solo alla fine.
- **`kompany mcp` fa due cose:** strumenti e consumi. Condividono identità e porta; se il carico lo chiederà si separano.
- **Tetti a finestra mobile e budget a mese di calendario** sono due modi di contare, ognuno per il suo scopo.

## Decisione

Accettato da Sossio il 2026-12-24: «Accetto», alla domanda se accettava l'ADR con le tre risposte raccomandate. Quindi:

- **al limite si fermano anche i giri in corso,** e si riprendono quando il limite si alza;
- **il mese è quello di calendario,** nel fuso dichiarato;
- **`tool_call`, risultati e consumi non si cancellano da soli** per ora; la conservazione si riprende con i volumi veri.

Non copre il permesso per le verifiche del 3.1a, che usano un modello vero e si chiedono a parte.

## Conseguenze

- L'ADR 0011 e l'ADR 0004 ricevono una modifica datata (vita della sessione; `run_not_active` e l'approvazione).
- `runs` diventa anche il ciclo dei giri; il suo tetto di memoria e di thread va rivisto.
- L'installazione aggiunge agli harness l'indirizzo della telemetria e all'`EgressPolicy` il JWT per quella destinazione.
- Fuori da qui, ognuno con il suo ADR: harness diversi, skill e strumenti per agente; lavoro sul codice, branch e PR; compiti
  proposti dagli agenti, attese, punto della situazione, cervello, archivio dei documenti, pausa e ruoli.

## Piano

| Passo | Contenuto |
|---|---|
| 3.1a | Verifiche su una macchina di prova (sotto). Serve il permesso di Sossio, perché usa un modello vero |
| 3.1b | Listino, cambio, calcolo del costo, spesa del mese |
| 3.1c | Compiti e giri nel database: stati, passaggi, code, con le prove di concorrenza |
| 3.1d | `runs` esegue i giri contro il kagent finto: crash in ogni punto, scadenza, annullo, ripresa |
| 3.1e | Ingresso della telemetria, limite applicato, costo sconosciuto |
| 3.1f | Approvazione delle singole azioni |
| 3.1g | API e pagine dei compiti e della spesa |
| 3.1h | Prova intera su kagent: un compito dall'analisi alla consegna, con il costo in euro |

**Le verifiche del 3.1a.** Se una fallisce, l'ADR torna in discussione prima del passo che ne dipende:

1. il JWT della sessione arriva con la telemetria, tracce e metriche;
2. span più metriche danno il totale giusto con un sottoagente, anche dopo una seconda richiesta nella stessa sessione;
3. una sessione annullata accetta un altro messaggio;
4. come si presenta la quota del fornitore esaurita: deve essere un codice suo, che non si riprova a raffica;
5. l'harness `kagent` manda gli stessi attributi, altrimenti si legge la sua risposta.

## Domande aperte

Nessuna. Le tre della proposta sono risolte in «Decisione».

## Modifiche

### 2026-12-25: gli esiti delle verifiche del 3.1a

Permesso di Sossio: «Sì, falle». Provate su kagent 1.1.1 con un finto fornitore che conta i token che dichiara; le prime tre
anche con un modello vero. **Nessuna rimette in discussione l'ADR.** Ciò che aggiungono:

1. **Il JWT arriva** con tracce, metriche e log, e un token scritto dall'agente è sostituito dal gateway. Il gateway sostituisce
   un'intestazione, non la aggiunge: l'harness deve mandarne una segnaposto.
2. **I totali sono giusti al token,** con un sottoagente e su più richieste. L'harness `claude` dà span e metriche cumulative, con una
   serie nuova a ogni richiesta; `kagent` solo span, con l'operazione `generate_content` invece di `chat`.
3. **Una sessione annullata accetta un altro messaggio** e ricorda i precedenti. Così anche dopo un errore del fornitore.
4. **Il codice dell'errore sta nella telemetria,** nell'`error.type` dello span della chiamata; il compito A2A dice solo che è fallito.
   `rate_limit`, `billing_error` e `authentication_failed` si fermano subito, senza raffica; per `server_error` Claude Code ritenta da
   solo per circa tre minuti. La quota finita è simulata: quella vera non è ancora stata vista.
5. **Un sottoagente in background fa fallire un giro riuscito.** Claude Code li avvia così di suo e, se finiscono dopo il giro,
   riparte; kagent 1.1.1 lo tratta come errore. L'installazione deve mettere `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` nell'harness
   `claude`, e `runs` controllarlo prima di usarlo, come le altre condizioni di sicurezza.
