# ADR 0003 — Lo statuto su kagent

- **Stato:** accettato il 2026-12-17 (proposto lo stesso giorno)
- **Decide:** @sossiogll

## Contesto

Il passo 2.5 dell'ADR 0001 porta lo statuto approvato su kagent: per ogni agente e fase il core scrive un `Agent` con i
soli strumenti concessi (`tool_grant`, ADR 0002), aspetta che kagent lo prepari, e solo allora la versione passa da
«approvata» a «in vigore». L'ADR 0002 lascia kagent fuori dalla transazione dell'approvazione: fra le due cose c'è un
intervallo, con uno stato visibile e un errore esplicito se kagent rifiuta.

Ciò che è stato letto il 2026-12-17 dalle CRD di kagent 1.0.2, sulla macchina di prova:

- un `Agent` (`api.kagent.dev/v1alpha3`) è `harnessRef` (il runtime, per **solo nome**, quindi nello stesso namespace),
  `template` (scritto dentro, `inline`, oppure un riferimento a un `AgentTemplate`) ed `egressPolicyRefs`;
- il template ha `systemPrompt`, `modelConfig` (nome e namespace), `tools`: ogni collegamento MCP nomina un server
  (anche in un altro namespace), l'elenco `tools` e `requireApproval`, che ferma la sessione prima di ogni chiamata di
  quegli strumenti;
- lo stato riporta `observedGeneration`, `desiredRevision`, `latestSuccessfulRevision`, `warnings` e le condizioni
  `Accepted`, `EgressPoliciesApplied`, `ResolvedRefs`, `Compatible`, `Ready`;
- un runtime che non sa limitare l'elenco degli strumenti **può esporre tutto il server**, con un warning: l'elenco
  dell'`Agent` non è una garanzia, l'ammissione delle chiamate nel core (passo 2.6) sì. `kagent-default` lo limitava
  nella prova del 2026-12-15;
- un `Harness` nomina un `WorkerPool` (`ate.dev`) per nome; il pool ha repliche sue, cioè processi e memoria;
  `ModelConfig` e `RemoteMCPServer` invece si possono usare da altri namespace (`allowedNamespaces`).

## Vincoli non negoziabili

1. **Le chiamate si ammettono nel core**, con la revisione della sessione (ADR 0001): ciò che si scrive in kagent
   restringe ciò che il modello vede, non sostituisce l'ammissione.
2. **Una versione è «in vigore» solo quando kagent l'ha preparata tutta**; un rifiuto si vede con il suo motivo.
3. **Scrivere su kagent si ripete senza effetti doppi** e riprende dopo un crash: lo stato è nel database.
4. **Minimo privilegio:** il core ha su Kubernetes solo i permessi che usa.
5. **Le prove usano un kagent finto generico**; contro kagent vero gira una suite a parte (ADR 0001).

## Opzioni considerate

### Dove stanno gli `Agent`

- **A. Un namespace dichiarato in configurazione per tutte le organizzazioni.** Un `Harness` e il suo pool, preparati
  dall'installazione. **Scelta.**
- **B. Un namespace per organizzazione.** Isola gli oggetti di kagent di un'organizzazione da quelli delle altre, e
  cancellare un'organizzazione diventa cancellare un namespace. Ma ogni organizzazione vuole un `Harness` e un
  `WorkerPool` suoi (l'`Harness` nomina il pool per solo nome), quindi processi e memoria in più per ognuna; e il core
  dovrebbe creare namespace, ServiceAccount e RoleBinding, cioè permessi su tutto il cluster. In più l'isolamento che
  dà è parziale: le sandbox degli agenti girano nei worker di kagent, e la separazione che conta fra organizzazioni che
  non si fidano (identità della sessione, credenziali delle estensioni, quote) è da progettare comunque. Rimandata.

### Come si scrive il template

- **Dentro l'`Agent` (`inline`).** La revisione di kagent copre tutto ciò che l'agente è. **Scelta.**
- **Un `AgentTemplate` a parte.** Un oggetto in più per ogni agente e fase, e un cambio del template cambierebbe
  l'agente senza passare dall'`Agent` che il core osserva. Scartata.

### Le azioni di classe `approval`

- **L'approvazione di kagent:** gli strumenti di classe `approval` stanno in un collegamento MCP a parte con
  `requireApproval`; la sessione si ferma su quella chiamata e il core risponde quando l'approvatore decide
  nell'interfaccia di Kompany. Provata il 2026-12-15: un'approvazione vale per una chiamata, un rifiuto blocca davvero.
  **Scelta.**
- **Tenere la chiamata in sospeso nel server MCP del core:** una connessione aperta per minuti, o un errore e un agente
  che riprova a caso. Scartata.

### Chi porta lo statuto su kagent

- **Il processo dei giri (`kompany runs`, ADR 0001), da subito, con il solo compito di applicare lo statuto.** È il
  processo dei lavori lunghi con stato persistito. **Scelta.**
- **Il processo dell'API, dopo il commit dell'approvazione:** una richiesta resterebbe aperta per l'attesa di kagent, e
  un crash perderebbe il lavoro. Scartata.

## Raccomandazione

### Cosa scrive il core

Un `Agent` per ogni coppia agente-fase dello statuto in vigore, con il template `inline`:

- **`systemPrompt`:** il nome e il ruolo dell'agente, nient'altro. Missione, obiettivi e posizione nell'organigramma
  vanno nel messaggio di ogni giro (ADR 0002, «Cosa vede un agente»): cambiarli non crea revisioni né ferma sessioni;
- **`modelConfig`:** il `ModelConfig` che lo statuto nomina in `model`. Lo prepara l'installazione con la sua chiave;
  il core lo nomina soltanto, e se manca è kagent a dirlo (`ResolvedRefs`);
- **`tools`:** il server MCP del core, con gli strumenti concessi in quella fase; quelli di classe `approval` in un
  secondo collegamento con `requireApproval`. Le azioni di classe `forbidden` non si espongono;
- **`harnessRef`:** l'`Harness` dichiarato in configurazione.

Il nome di un `Agent` è un'impronta deterministica di organizzazione, agente e fase (`ka-` seguito da 20 caratteri
esadecimali), perché un UUID più due id non sta nei 63 caratteri di Kubernetes. Etichette e annotazioni portano gli
id leggibili; il core tocca solo gli oggetti con la sua etichetta. Il namespace si ricava da una sola funzione, che
oggi restituisce quello della configurazione: il giorno di un namespace per organizzazione cambia lì.

### Da «approvata» a «in vigore»

Ogni versione approvata ha uno stato di dispiegamento: `pending`, `applying`, `in_force`, `rejected` (con codice e
messaggio), `superseded` (una versione più nuova è arrivata prima). Applicare una versione:

1. scrivere gli `Agent` con *server-side apply* (`fieldManager: kompany`) e cancellare quelli delle coppie che non ci
   sono più;
2. aspettare, con un *watch* e un tetto di tempo dichiarato, che ogni `Agent` riporti la generazione scritta, una
   revisione pronta (`latestSuccessfulRevision` uguale a `desiredRevision`) e `Ready`;
3. salvare per ogni `Agent` la coppia revisione → strumenti (ADR 0001) e scrivere nel registro `org.policy_in_force`,
   oppure `org.policy_rejected` con il codice.

I fallimenti sono tipizzati: kagent non raggiungibile si riprova con attesa crescente e casuale; kagent che rifiuta
(condizione falsa, warning sugli strumenti) è definitivo finché il proprietario non chiede di riprovare. Il processo
`runs` prende il lavoro con un lease in Postgres, viene svegliato da `LISTEN/NOTIFY` all'approvazione e da un
controllo periodico che riprende ciò che un crash ha lasciato a metà.

Su Kubernetes il core ha un ServiceAccount con un `Role` nel solo namespace degli agenti: `get`, `list`, `watch`,
`create`, `patch`, `delete` sugli `Agent`.

### API

Due aggiunte al contratto: lo stato del dispiegamento della versione in vigore, con revisione e condizioni per ogni
agente e fase, e la richiesta di riprovare dopo un rifiuto. Solo per il proprietario.

## Compromessi

- **Un namespace per tutti:** le organizzazioni non sono separate a livello di oggetti di kagent. Oggi
  un'installazione serve una cerchia che si fida; quando non sarà più così servirà un ADR sulla separazione fra
  organizzazioni, di cui il namespace è solo una parte.
- **La classe `approval` dipende da kagent:** il meccanismo di approvazione è suo, e il core risponde attraverso A2A.
  Se kagent lo cambiasse, cambierebbe questo pezzo.
- **Un processo in più già adesso**, con un solo compito finché non arrivano i giri.

## Decisione

Decisioni di Sossio del 2026-12-17, in risposta al progetto del passo 2.5:

- **Namespace:** «per il futuro non sarà un gruppo di persone che si fidano tra di loro ad utilizzarlo, è una
  semplificazione per il momento. Se utilizzare più name space crea molta complessità, allora lasciamo stare.
  Altrimenti facciamolo già ora». La valutazione (opzione B) è che la complessità è alta: un `Harness` e un pool di
  worker per organizzazione e permessi sull'intero cluster. Da qui la proposta di un namespace solo, con il punto in cui
  cambiarlo già isolato.
- **La classe `approval` con l'approvazione di kagent:** «Va bene».
- **Il processo `runs` da subito:** «Va bene».
- **I nomi degli strumenti:** «già prevederei un nome più lungo». Il nome che il server MCP espone si decide nel passo
  2.6, verificando sui fornitori di modelli caratteri ammessi e lunghezze.
- **L'harness `claude`:** «Appena avremo finito gli sviluppi proveremo l'harness di claude».

Accettato da Sossio il 2026-12-17, dopo l'unione della PR della proposta: «Accetto ed ho unito le pr». Con
l'accettazione conferma la valutazione sul namespace: un namespace solo per ora.

## Conseguenze

- Il passo 2.5 si implementa con questo disegno; il 2.6 ammette le chiamate con le revisioni salvate qui.
- `kompany.kagent` è l'unico modulo che parla con Kubernetes e kagent, dietro un'interfaccia che le prove sostituiscono
  con un fake: un archivio di oggetti che calcola la revisione dal contenuto e lascia decidere condizioni e ritardi.
- La configurazione aggiunge, tutte obbligatorie: il namespace degli agenti, l'`Harness`, il `RemoteMCPServer` del core,
  il tetto di attesa.
- L'installazione prepara il namespace, l'`Harness` con il suo pool, i `ModelConfig` e il `Role` del core.
- La separazione fra organizzazioni che non si fidano avrà un ADR suo.

## Piano

| Passo | Contenuto |
|---|---|
| 2.5a | Stato del dispiegamento e revisioni nel database; `kompany.kagent` con il fake; dallo statuto agli `Agent` |
| 2.5b | Il processo `runs`: lease, risveglio, attesa, riprova; voci del registro |
| 2.5c | API dello stato e della riprova |

La suite contro kagent vero arriva con il passo 2.7, quando esiste anche il server MCP.

## Domande aperte

- Il nome degli strumenti esposti dal server MCP (passo 2.6).
- Il comportamento dell'harness `claude` sugli elenchi di strumenti, da provare a sviluppi finiti.
- La separazione fra organizzazioni che non si fidano.
