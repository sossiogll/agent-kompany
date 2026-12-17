# ADR 0002 — Il formato della policy

- **Stato:** accettato il 2026-12-17 (proposto lo stesso giorno)
- **Decide:** @sossiogll

## Contesto

La policy è lo statuto di un'organizzazione: chi lavora e sotto chi, con quali strumenti in quale fase, cosa può fare
da sé e cosa chiede prima, quanto può spendere, per cosa lavora. L'ADR 0001 lascia aperto il suo formato (domanda 1) e
vieta di implementare il passo 2.3 prima di questa decisione.

Ciò che è già deciso e che il formato deve rispettare:

- la policy sta nel database e si cambia dall'interfaccia; ogni modifica è una **versione immutabile** che entra in
  vigore solo con l'**approvazione del proprietario**; nessuno strumento degli agenti la tocca;
- ogni versione approvata si **esporta su GitHub** in un file leggibile, nello **stesso formato dell'importazione**;
- il core **fa rispettare** la policy a ogni chiamata, argomenti compresi; un'azione non dichiarata è **vietata**;
- per ogni agente e fase il core scrive un `Agent` di kagent con i soli strumenti concessi, e ammette le chiamate con
  la revisione di quell'`Agent` (ADR 0001, «Gli strumenti di una sessione»);
- gli obiettivi si misurano con uno strumento, mai con la parola di un agente.

Da ai-company vengono le idee che hanno funzionato: la missione che apre il prompt di ogni giro, gli obiettivi con
traguardo, responsabile e cadenza del punto della situazione, l'organigramma in cui chi ha sottoposti decide per loro,
le fasi di analisi e consegna con la conferma del piano in mezzo, i permessi dati agente per agente, il «cosa cambia»
mostrato prima di salvare. In ai-company però i permessi sono regole del sandbox di Claude Code (cartelle, domini,
credenziali); in Kompany l'isolamento è di kagent e i permessi diventano **strumenti MCP concessi**.

### Il principio: lo stesso funzionamento, una struttura nuova

Kompany non cambia il funzionamento di ai-company, che Sossio ha visto lavorare bene: lo rende strutturato e sicuro,
con le idee di Sosia già entrate negli ADR (registro a catena, ammissione di ogni chiamata, revisioni). Cambia il
meccanismo dove la sicurezza lo chiede, non ciò che l'utente vede:

- proporre task, scrivere nel cervello e consegnare il resoconto, che in ai-company sono file scritti dall'agente,
  diventano strumenti del core, così ogni azione passa dall'ammissione;
- cartelle, credenziali e siti, che in ai-company sono regole del sandbox sul Mac, diventano strumenti concessi.

## Vincoli non negoziabili

1. **Ciò che il core fa rispettare è un dato strutturato.** Il testo libero orienta gli agenti, ma nessuna decisione
   del core dipende da come un modello lo legge.
2. **La coerenza la garantisce il database**, con vincoli dichiarati nello schema, non controlli sparsi nel codice.
3. **Chiuso per difetto:** azione non dichiarata vietata, campo sconosciuto rifiutato, budget senza regola per il costo
   sconosciuto rifiutato.
4. **Una sola verità per ogni cosa:** lo statuto in vigore ha una casa, le versioni passate un'altra, e nessuna delle
   due è una copia da tenere allineata a mano.
5. **Evoluzione solo per aggiunta**, con un numero di versione dello schema del documento.
6. **Nessun segreto** nella policy: credenziali e valori restano nei Secret.

## Opzioni considerate

- **A. Testo libero, come lo statuto di ai-company, interpretato da un modello.** Scartata: vincolo 1. Un modello che
  decide cosa è permesso è proprio ciò che la policy deve controllare.
- **B. Regole in un linguaggio di policy (Rego, Cedar).** Chi scrive lo statuto non è un programmatore, l'interfaccia
  non saprebbe mostrarle come moduli e il «cosa cambia» diventerebbe un diff di codice. Scartata; si riapre se i casi
  superano ciò che le tabelle sanno dire.
- **C. Solo un documento JSON per versione.** Versioni ed esportazione semplici, ma la coerenza (un responsabile che
  esiste, uno strumento concesso che ha la sua regola) resta nel codice, ogni modifica di un pezzo riscrive tutto il
  documento e ogni lettura lo scorre. Scartata: vincolo 2.
- **D. Solo tabelle relazionali, versioni comprese.** Vincoli nel database, ma ogni versione diventa una copia di molte
  tabelle e l'esportazione un formato in più. Scartata.
- **E. Tabelle relazionali per lo statuto in vigore, documenti JSON immutabili per le proposte e lo storico**,
  proposta da Sossio il 2026-12-17. Il database garantisce la coerenza di ciò che è in vigore; il JSON conserva le
  versioni, si confronta per il «cosa cambia» ed è il formato di esportazione e importazione. **Scelta.**

## Raccomandazione

### Due case, una verità ciascuna

- **Le tabelle sono l'unica verità sullo statuto in vigore.** L'API le legge per il front end, il core le legge a ogni
  chiamata.
- **Le versioni sono documenti JSON immutabili:** le proposte, e la fotografia di ogni versione approvata. La
  fotografia si ricava **solo dalle tabelle**, nella stessa transazione che le cambia, e il registro ne conserva
  l'hash: l'ultima fotografia e le tabelle coincidono sempre, e uno scarto si scopre.

### Il catalogo degli strumenti

Lo statuto concede strumenti, quindi gli strumenti devono esistere come righe prima dello statuto. La lista vera è il
**catalogo di Kompany**: le estensioni installate con la versione del manifest approvato, i loro strumenti e i loro
parametri, più gli strumenti del core. kagent conosce gli strumenti solo attraverso il gateway di Kompany, quindi la
sua lista è derivata e non è una fonte: leggerla vorrebbe dire dipendere dai suoi interni.

Le chiavi esterne verso il catalogo sono `ON DELETE RESTRICT`. Disinstallare un'estensione, o aggiornarla a una
versione senza uno strumento, è rifiutato finché lo statuto in vigore lo concede: prima si approva uno statuto senza
quello strumento, oppure l'aggiornamento genera la proposta che toglie le concessioni e il proprietario approva le due
cose insieme. Se il server di un'estensione sparisce senza passare da Kompany, il catalogo non cambia: le chiamate
falliscono con un errore tipizzato che si riprova e l'estensione risulta degradata. Lo statuto non cambia mai da solo.

Qui il catalogo serve nella sua forma minima (righe di estensioni, versioni, strumenti e parametri); come si installa
un'estensione e come si approva il suo manifest si decide in un ADR suo (deciso da Sossio il 2026-12-17). Per
cominciare bastano gli strumenti del core presi da ai-company e, dove esiste, un server MCP già pronto invece di codice
nuovo, come quello ufficiale di GitHub.

**Lo statuto fissa la versione di ogni estensione che usa.** Gli strumenti si cercano nel catalogo con estensione,
versione e nome, e la chiave esterna passa dalla versione fissata. Due ragioni:

- un server MCP già pronto cambia strumenti e argomenti da una versione all'altra: senza la versione fissata, un
  aggiornamento cambierebbe in silenzio ciò che lo statuto concede;
- il manifest di una versione è immutabile e dice quali host l'estensione raggiunge, quindi la fotografia dello statuto
  risponde anche a «alla data X, cosa potevano raggiungere gli agenti?».

Il manifest fissa il massimo che un'estensione può fare; lo statuto può solo restringerlo, con i vincoli sugli
argomenti.

### Le tabelle dello statuto in vigore

Ogni tabella porta l'organizzazione; qui è omessa.

| Tabella | Cosa tiene | Vincoli |
|---|---|---|
| `policy_extension` | estensione, versione fissata | verso la versione nel catalogo |
| `policy` | numero della versione in vigore, missione, budget mensile e valuta, regola per il costo sconosciuto, approvatore | una riga per organizzazione; `CHECK` su lunghezze, budget positivo, valori ammessi |
| `phase` | id, nome, `position`, conferma del piano a fine fase | `UNIQUE (position)` verificato al commit |
| `agent` | id, nome, ruolo, `ModelConfig`, `parent_id`, `depth`, `parent_depth` | vedi «L'organigramma» |
| `action_rule` | strumento, classe (`free`, `approval`, `forbidden`) | verso lo strumento del catalogo, nella versione fissata in `policy_extension` |
| `action_cap` | strumento, massimo, periodo | verso `action_rule`; periodo fra ora, giorno, settimana, mese |
| `argument_rule` | strumento, parametro, valori ammessi | `(strumento, parametro)` verso i parametri del catalogo |
| `tool_grant` | agente, fase, strumento | verso `agent`, `phase` e `action_rule`: uno strumento concesso ha sempre la sua regola |
| `goal` | titolo, traguardo, responsabile, fase e strumento di misura, cadenza, stato | `(responsabile, fase, strumento)` verso `tool_grant`: si misura solo con uno strumento che il responsabile ha |
| `goal_audience` | obiettivo, agente | il responsabile è fra gli agenti dell'obiettivo (chiave esterna verificata al commit) |

### L'organigramma

Un albero: ogni agente risponde a un altro agente o alla direzione (`parent_id` nullo). I cicli sono impossibili per
costruzione:

- `UNIQUE (id, depth)` e una chiave esterna composta `(parent_id, parent_depth) → (id, depth)`, verificata al commit;
- `CHECK`: senza responsabile `depth = 0`, altrimenti `depth = parent_depth + 1`.

Lungo un anello la profondità dovrebbe crescere all'infinito, quindi nessun anello rispetta i vincoli. Spostare un
ramo aggiorna la profondità del suo sottoalbero con una sola `UPDATE` ricorsiva: il costo cresce con il numero di
agenti, che resta piccolo. Scelta il 2026-12-17, preferita a un controllo ricorsivo nel codice perché la garanzia sta
nello schema.

Chi ha sottoposti decide per il suo ramo, come in ai-company: propone giri ai sottoposti diretti e indiretti, mai fuori
dal ramo né verso l'alto. In cima ci sono sempre le persone: nessun agente sta sopra a tutti, e chi decide cosa fare è
chi gestisce il reparto o l'organizzazione.

**Niente messaggi orizzontali fra agenti** (deciso da Sossio il 2026-12-17), come in ai-company: un'idea per un altro
agente va nel resoconto e la riprende il responsabile, e ciò che serve a tutti va nel cervello. I messaggi fra capi
reparto si valuteranno più avanti; nello schema sarebbero un'aggiunta, e «solo fra capi reparto» un vincolo su
`depth = 0`.

### Cosa vede un agente

Come in ai-company (deciso da Sossio il 2026-12-17): il prompt di ogni giro porta la missione, gli obiettivi attivi
che riguardano quell'agente con l'ultimo valore misurato, la sua posizione nell'organigramma (a chi risponde, per chi
decide, di quali obiettivi è responsabile) e a chi può proporre lavoro. Gli obiettivi e i permessi degli altri no. I
suoi accessi non si descrivono nel prompt: l'agente li vede già come strumenti.

Il cervello è l'unico canale che tutti gli agenti leggono: una nota può contenere un testo che spinge gli altri a fare
qualcosa. Resta come in ai-company, con la revisione delle note da parte delle persone, e il danno resta limitato
perché il core fa rispettare gli strumenti di ognuno qualunque cosa legga.

### Proposte e approvazione

1. **Una modifica è una proposta:** il documento intero della versione proposta, con il numero della versione da cui
   parte, chi la propone e perché. Si salva in forma canonica (chiavi ed elenchi in un ordine fisso), così il suo hash
   si confronta con quello della fotografia. Le proposte non si cambiano (trigger).
2. **Validare una proposta** è applicarla alle tabelle in un savepoint e annullare: se il database la accetta, è
   valida. Una sola strada controlla tutto. Gli errori dicono il campo e un codice stabile.
3. **Il «cosa cambia»** confronta la proposta con l'ultima fotografia, campo per campo, con in evidenza ciò che allarga
   i permessi: uno strumento concesso, una classe che passa da `approval` a `free`, un tetto più alto.
4. **Approvare** è una funzione transazionale, tutto o niente:
   - blocca la riga `policy` e verifica che la versione in vigore sia quella da cui la proposta parte, altrimenti la
     rifiuta con un codice (`stale_proposal`): una proposta su una versione vecchia non sovrascrive in silenzio;
   - applica le differenze alle tabelle, con i vincoli verificati al commit;
   - ricava la fotografia dalle tabelle e controlla che il suo hash sia quello della proposta;
   - scrive la voce del registro con l'hash e il numero della nuova versione.
5. **Dopo il commit** il core scrive gli `Agent` di kagent e aspetta le revisioni pronte: la versione è «approvata»,
   poi «in vigore». Le sessioni già aperte restano sulla loro revisione; un'azione tolta dalle tabelle è vietata
   subito anche per loro, perché un'azione senza regola è vietata.

**Chi approva** (deciso da Sossio il 2026-12-17): il «salva» del proprietario o di un amministratore è anche
l'approvazione, dopo il «cosa cambia». Il «salva» di chiunque altro fa solo una proposta, che un amministratore o il
proprietario approva salvandola. Nella fase 2 esiste solo il proprietario; gli amministratori arrivano con i ruoli
dell'organizzazione completa.

### Il documento JSON

Lo stesso formato per le proposte, le fotografie, l'esportazione e l'importazione:

```json
{
  "schema": 1,
  "mission": "Testo in markdown, al più 4000 caratteri: apre il prompt di ogni giro.",
  "phases": [
    {"id": "analysis", "name": "Analisi", "plan_confirmation": true},
    {"id": "delivery", "name": "Consegna", "plan_confirmation": false}
  ],
  "agents": [
    {
      "id": "dev",
      "name": "Sviluppatore",
      "role": "Testo libero: chi è e come lavora.",
      "reports_to": null,
      "model": "default-model-config",
      "tools": {
        "analysis": ["github.get_issue", "github.count_open_issues"],
        "delivery": ["github.get_issue", "github.create_pull_request"]
      }
    }
  ],
  "actions": {
    "github.get_issue": {"class": "free"},
    "github.count_open_issues": {"class": "free"},
    "github.create_pull_request": {
      "class": "approval",
      "caps": [{"max": 5, "per": "day"}],
      "arguments": {"repository": {"one_of": ["sossiogll/agent-kompany"]}}
    }
  },
  "extensions": {"github": "1.2.0"},
  "budget": {"currency": "EUR", "monthly": 30, "unknown_cost": "stop"},
  "approver": "owner",
  "goals": [
    {
      "id": "issue-aperte",
      "title": "Meno di 10 issue aperte",
      "target": {"max": 10},
      "measure": {"phase": "analysis", "tool": "github.count_open_issues"},
      "responsible": "dev",
      "for": ["dev"],
      "cadence": {"every": "week", "day": "mon"},
      "state": "active"
    }
  ]
}
```

- L'ordine delle fasi è l'ordine dell'elenco; nelle tabelle diventa `position`.
- Uno strumento si nomina `<estensione>.<strumento>`, nella versione fissata in `extensions`; gli strumenti del core
  con il prefisso `kompany.`, nella versione del core.
- `unknown_cost` è obbligatorio, fra `stop` (il giro si ferma) e `approval` (chiede all'approvatore).
- Nello schema 1 `approver` vale solo `owner` e i vincoli sugli argomenti sono solo `one_of`: altri si aggiungono
  quando un caso reale li chiede.
- Il valore di un obiettivo lo scrive il core dalla risposta dello strumento di misura, non l'agente.

Importare un documento è trasformarlo in una proposta: passa dalla stessa validazione e dalla stessa approvazione. Un
documento con uno schema precedente si porta allo schema attuale con una funzione di conversione per ogni passo di
versione; uno schema sconosciuto è un errore.

### Cosa la policy non contiene

- le credenziali e i domini di uscita delle estensioni: stanno nel manifest approvato dell'estensione;
- lo stato del lavoro (giri, valori misurati, spese): sta nel database e nel registro;
- i limiti dell'installazione (memoria, giri contemporanei): sono configurazione.

## Compromessi

- **Due rappresentazioni.** Tabelle e documento dicono la stessa cosa in due forme; restano una verità sola perché la
  fotografia nasce solo dalle tabelle, nella stessa transazione, e il suo hash finisce nel registro.
- **Le tabelle si migrano.** Un campo nuovo dello statuto è una migrazione più una funzione di conversione del
  documento; le fotografie vecchie restano come sono. È il prezzo dei vincoli nel database.
- **kagent resta fuori dalla transazione:** fra approvazione ed entrata in vigore c'è un intervallo, con uno stato
  visibile e un errore esplicito se kagent rifiuta.
- **Una classe per azione, non per agente:** una regola sola per azione; se servirà distinguere per agente, si
  aggiunge un campo facoltativo in uno schema successivo.

## Decisione

Accettato da Sossio il 2026-12-17, dopo l'unione della PR della proposta: «Accettato e le mr sono state unite». La
decisione copre il formato descritto in «Raccomandazione» e il piano 2.3a–2.3d; l'installazione delle estensioni, la
credenziale per l'esportazione su GitHub e i messaggi fra capi reparto restano fuori, ognuno con la sua decisione.

## Conseguenze

- **Modifica l'ADR 0001, sezione «La policy»:** la tabella delle versioni resta, ma lo statuto in vigore vive nelle
  tabelle e il contenuto di una versione è la sua fotografia. All'accettazione si aggiunge una modifica datata all'ADR
  0001.
- **Il catalogo minimo viene prima del passo 2.3:** estensioni, versioni, strumenti e parametri come righe, con gli
  strumenti del core. L'installazione delle estensioni ha un ADR suo.
- **L'estensione del passo 2.7** può essere il server MCP ufficiale di GitHub in sola lettura, invece di una scritta da
  zero.
- **Un elenco dei comportamenti di ai-company** (uguale, cambia solo il meccanismo, arriva dopo), nella cartella del
  lavoro: i test di ai-company diventano i criteri di accettazione del core.
- Il passo 2.3 implementa le tabelle, la validazione in savepoint, proposte, approvazione, fotografie e «cosa cambia».
- Il passo 2.5 scrive gli `Agent` da `tool_grant`; il 2.6 ammette le chiamate con `action_rule`, `action_cap` e
  `argument_rule`.
- L'esportazione su GitHub (2.4) esporta le fotografie; la sua credenziale resta da decidere.
- Il front end legge lo statuto dalle tabelle e costruisce i moduli dai dati del server, senza ricalcolare le regole.

## Piano

| Passo | Contenuto |
|---|---|
| 2.3a | Catalogo minimo: estensioni, strumenti, parametri, strumenti del core |
| 2.3b | Tabelle dello statuto con i loro vincoli, organigramma compreso; prove che ogni vincolo rifiuta il caso sbagliato |
| 2.3c | Documento JSON, schema 1, trasformazione in righe e ritorno; proposte e validazione in savepoint |
| 2.3d | Approvazione transazionale, fotografia, registro, «cosa cambia»; API per il front end |

## Domande aperte

Nessuna sul formato. Restano fuori da questo ADR, ognuna con la sua decisione:

- l'installazione delle estensioni e l'approvazione dei manifest;
- la credenziale per l'esportazione su GitHub (passo 2.4);
- i messaggi fra capi reparto.

## Modifiche

### 2026-12-17: approvare riscrive lo statuto

Il punto 4 di «Proposte e approvazione» dice che approvare applica le differenze alle tabelle. L'implementazione
(agent-kompany#13) cancella le righe dello statuto in vigore e scrive quelle della versione approvata, nella stessa
transazione e con gli stessi controlli: blocco dell'organizzazione, versione di partenza, vincoli verificati prima
dell'approvazione, impronta della fotografia uguale a quella della proposta.

Sossio ha accettato la scelta il 2026-12-17, perché:

- **il risultato è lo stesso:** nessun'altra tabella punta alle righe dello statuto, quindi nulla resta a indicare una
  riga cancellata;
- **una sola strada scrive lo statuto:** la stessa funzione serve alla validazione in savepoint e all'approvazione, e
  non serve una seconda logica che calcoli e applichi le differenze;
- **l'organigramma non si sposta mai con un aggiornamento:** le profondità si scrivono da capo e la `UPDATE` ricorsiva
  descritta in «L'organigramma» non viene eseguita, così sparisce anche il rischio di un ramo spostato sotto un suo
  discendente.

Vale finché nessuna tabella fuori dallo statuto punta alle sue righe. Quando task, giri o sessioni punteranno agli
agenti o agli obiettivi, cancellare e reinserire non basta più: l'approvazione dovrà applicare le differenze, e la
decisione si riapre con quel lavoro. Il modulo `org/approvals.py` lo dice nel suo commento iniziale.
