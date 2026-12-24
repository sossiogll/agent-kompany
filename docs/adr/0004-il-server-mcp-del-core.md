# ADR 0004 — Il server MCP del core: identità, ammissione e nomi degli strumenti

- **Stato:** accettato il 2026-12-17 (proposto lo stesso giorno)
- **Decide:** @sossiogll

## Contesto

Il passo 2.6 dell'ADR 0001 è il server MCP del core: l'unico server di strumenti che gli agenti vedono. Sa chi lo
chiama da un JWT che kagent firma per la sessione, e riammette ogni chiamata contro lo statuto, argomenti compresi.
L'ADR 0003 ha portato lo statuto su kagent: per ogni agente e fase un `Agent`, e nel database la coppia
revisione → strumenti di ogni `Agent` pronto (`agent_revision`). Lascia al 2.6 il nome con cui il server espone gli
strumenti; Sossio, il 2026-12-17: «già prevederei un nome più lungo».

Fatti verificati il 2026-12-17:

- **Il JWT della sessione** (prove della fase 1): un `RemoteMCPServer` con `actorJwt` riceve a ogni richiesta un JWT
  ES256 dell'IdP di Substrate (`https://idp.ate-system.svc`, chiavi in `/openid/v1/jwks`), valido 15 minuti, con
  soggetto `actor/kagent/session-<id>`. Con `actorJwt` kagent non scopre gli strumenti da sé: la scoperta la fa la
  sessione, con il suo JWT. La richiesta arriva da `atenet-egress`.
- **kagent 1.0.2 risolve un JWT nell'`Agent` e nella revisione** (sorgente del tag `v1.0.2`,
  `proto/kagent/api/v1/agent_identity.proto` e `docs/architecture/agent-identity-lookup.md`):
  `AgentIdentityService/ResolveAgentIdentity`, con il JWT stesso come unica credenziale, restituisce namespace, nome e
  uid dell'`Agent`, l'id della sessione e la **revisione fissata nella sessione**. Il JWT deve avere fra i pubblici
  `kagent-agent-info`; può avere anche quello del servizio che lo riceve, ed è il caso previsto:
  `actorJwt: {audiences: ["<servizio>", "kagent-agent-info"]}`. kagent controlla che l'attore sia quello attuale della
  sessione e che l'`Agent` sia lo stesso (stesso uid): sessioni cancellate e `Agent` ricreati non si risolvono.
  Etichette e annotazioni sono quelle di adesso, non della revisione.
- **I nomi degli strumenti** (pagine ufficiali lette il 2026-12-17):

  | Chi | Caratteri | Lunghezza |
  |---|---|---|
  | Anthropic, `tools[].name` | `^[a-zA-Z0-9_-]{1,128}$` | 128 |
  | OpenAI, `function.name` | lettere, cifre, `_`, `-` | 64 |
  | Gemini (Vertex AI), `FunctionDeclaration.name` | lettere, cifre, `_`, `.`, `-`; inizia con una lettera o `_` | 64 |
  | MCP 2025-11-25 (SHOULD) | lettere, cifre, `_`, `-`, `.` | 1–128 |

  Il punto, che lo statuto usa (`github.get_issue`), non va bene per OpenAI e Anthropic.
- **Gli harness aggiungono un prefisso** (sorgente di `v1.0.2`): l'harness `claude` mostra al modello
  `mcp__<server>__<strumento>`, e così lo nomina nei permessi; l'harness predefinito (ADK) usa il nome così com'è.
- **L'approvazione di kagent** (`requireApproval`) ferma la sessione prima della chiamata; la decisione arriva come
  risposta nella conversazione della sessione, cioè da chi le parla. Nella richiesta MCP che segue non c'è traccia di
  chi ha approvato.

## Vincoli non negoziabili

1. **Il server MCP è raggiungibile solo da kagent** (ADR 0001) e gira in un processo suo, `kompany mcp`.
2. **Chi chiama si sa solo da una firma verificata.** Niente identità dedotte da intestazioni, nomi o etichette.
3. **Un'azione non concessa è vietata** (ADR 0002), anche se l'`Agent` su kagent la elenca.
4. **Ciò che manca rifiuta.** Una revisione che il core non ha registrato, uno strumento fuori dal catalogo, kagent che
   non risponde: la chiamata non passa, con un codice tipizzato.
5. **Il processo `mcp` ha il minimo:** nessuna credenziale verso l'API di kagent o di Kubernetes oltre al JWT che
   riceve.

## Opzioni considerate

### Da un JWT alla revisione

- **A. `ResolveAgentIdentity` con il JWT ricevuto.** Il core verifica il JWT (firma, emittente, il suo pubblico,
  scadenza), poi lo presenta a kagent e riceve nome dell'`Agent` e revisione della sessione. Il processo `mcp` non ha
  credenziali sue verso kagent: il JWT permette solo di leggere i dati del proprio `Agent`, fino alla scadenza.
  **Raccomandata.**
- **B. `GetSession` con la credenziale del core**, l'id della sessione preso dal soggetto del JWT. Funziona (verificato
  nella fase 1), ma il processo `mcp` avrebbe il token del core verso l'API di kagent, che in 1.0.2 non ha permessi
  (`NoopAuthorizer`): chi lo ruba fa tutto. Scartata per il vincolo 5.
- **C. Fidarsi delle annotazioni dell'`Agent`** (`kompany/agent`, `kompany/phase`): sono di adesso, non della revisione
  della sessione, e chiunque possa modificare l'`Agent` le cambia. Scartata: si usano solo nome e revisione, e il resto
  lo dice il database del core.

### Quale statuto vale per una chiamata

- **Solo la revisione della sessione:** una restrizione approvata oggi non varrebbe per le sessioni già aperte.
- **Solo lo statuto approvato:** uno strumento concesso oggi passerebbe in una sessione nata senza, che il modello non
  dovrebbe nemmeno vedere.
- **Entrambi: lo strumento deve essere nella revisione della sessione e concesso dallo statuto approvato; classe,
  tetti e argomenti sono quelli dello statuto approvato.** Una restrizione vale subito, un allargamento solo per le
  sessioni nuove. **Raccomandata.** Lo statuto approvato è quello delle tabelle, che l'approvazione riscrive (ADR 0002,
  modifica del 2026-12-17): può essere più nuovo di quello in vigore su kagent, e per restringere è giusto così.

### Le azioni di classe `approval`

- **Fidarsi di `requireApproval`:** la chiamata arriva dopo che qualcuno ha risposto nella conversazione della
  sessione, ma il core non sa chi né per quali argomenti. Contrario al vincolo 3.
- **Registrare l'approvazione nel core:** quando l'approvatore decide (dall'API di Kompany), il core salva
  l'approvazione di quella chiamata (sessione, strumento, hash degli argomenti), poi risponde alla sessione; la chiamata
  che arriva la consuma, una volta sola. Ha bisogno dei giri, che parlano alla sessione e non esistono ancora.
- **Nel 2.6 una chiamata di classe `approval` si rifiuta** (`approval_required`), finché l'approvazione registrata non
  esiste. **Raccomandata**, insieme alla precedente come disegno per quando arrivano i giri.

### Il nome esposto

- **Il nome dello statuto (`github.get_issue`):** il punto non passa da OpenAI né da Anthropic. Scartata.
- **Il solo nome dello strumento (`get_issue`):** due estensioni con lo stesso strumento collidono. Scartata.
- **`<estensione>__<strumento>` (`github__get_issue`), al più 48 caratteri.** Il nome di un'estensione non contiene
  `_` (`[a-z][a-z0-9-]*`), quindi il primo `__` separa sempre i due pezzi: il nome si traduce nei due sensi senza
  ambiguità. Gli strumenti del core diventano `kompany__<strumento>`. **Raccomandata.** I 48 caratteri sono i 64 di
  OpenAI e Gemini meno 16 per il prefisso di un harness (`mcp__kompany__` ne ha 14).
- **Un'impronta (`t_3f9a…`):** corta e sicura, ma il modello sceglie gli strumenti anche dal nome. Scartata.

## Raccomandazione

### Il processo `kompany mcp`

L'SDK ufficiale `mcp` (ADR 0001), trasporto HTTP in streaming **senza stato**: ogni richiesta porta il suo JWT e il
server non tiene sessioni MCP. Il `RemoteMCPServer` del core usa
`actorJwt: {audiences: ["<pubblico del core>", "kagent-agent-info"]}`; lo prepara l'installazione.

### Una richiesta

1. **Identità.** Il JWT dell'intestazione `Authorization` si verifica con PyJWT: ES256, chiavi dell'IdP (scaricate e
   tenute in memoria, riscaricate per un `kid` sconosciuto), emittente e pubblico della configurazione, scadenza.
   Senza un JWT valido la risposta è HTTP 401 e nessun dato.
2. **Revisione.** `ResolveAgentIdentity` con lo stesso JWT, gRPC verso l'API di kagent, con un tetto di tempo. Il
   namespace dell'`Agent` deve essere quello della configurazione. Ogni richiesta chiede di nuovo: una sessione
   cancellata smette subito di passare. Una cache si aggiunge solo se una misura la chiede.
3. **Chi è.** Dalla coppia (nome dell'`Agent`, revisione) il core trova in `agent_revision` organizzazione, agente,
   fase e strumenti. Nessuna riga: `unknown_revision`.
4. **`tools/list`:** gli strumenti della revisione ancora concessi dallo statuto approvato, con nome esposto,
   descrizione e schema dei parametri presi dal catalogo.
5. **`tools/call`:** il nome esposto si traduce nell'id dello statuto; poi, in quest'ordine:
   - nella revisione e concesso dallo statuto approvato all'agente in quella fase, altrimenti `tool_not_granted`;
   - classe: `forbidden` o assente → `tool_not_granted`; `approval` → `approval_required`;
   - argomenti validi per lo schema del catalogo (`invalid_arguments`) e dentro i valori di `one_of`
     (`argument_not_allowed`, con il parametro);
   - tetti (`cap_reached`, con il periodo): contati per organizzazione e strumento, sulle chiamate ammesse, in una
     transazione con un lock su (organizzazione, strumento), così due chiamate insieme non superano il tetto;
   - ammessa: si esegue. L'esecuzione passa da un'interfaccia; il ponte verso le estensioni la implementa nel 2.7.
     Fino ad allora una chiamata ammessa risponde `tool_unavailable`.
6. **Risposte.** Un rifiuto è un risultato di strumento con `isError` e `{code, message}`, così il modello lo legge e
   può cambiare strada; un errore di protocollo resta un errore JSON-RPC. kagent irraggiungibile è
   `identity_unreachable`, che si riprova; kagent che non riconosce il JWT è `unknown_identity`, definitivo.

### I tetti

Una finestra mobile: `hour` è l'ultima ora, `day` le ultime 24 ore, `week` gli ultimi 7 giorni, `month` gli ultimi 30.
Non serve un fuso orario, che lo statuto non ha, e un tetto non si azzera tutto insieme a mezzanotte.

### Il registro delle chiamate

Una tabella `tool_call`: organizzazione, agente, fase, sessione, revisione, strumento, hash canonico degli argomenti,
esito (ammessa o rifiutata, con il codice) e data. Gli argomenti non si salvano: possono contenere dati che il core non
deve tenere. È il registro dei tetti e delle verifiche; nel registro a catena (`ledger`) non va ogni chiamata, che lo
serializzerebbe, ma le voci dei giri che arriveranno. La conservazione si decide con i giri.

### I nomi

`exposed_name` (oggi in `runs/desired.py`) diventa la funzione unica fra id dello statuto e nome esposto, nei due
sensi, nel modulo del catalogo. Il catalogo rifiuta uno strumento il cui nome esposto supera 48 caratteri
(`exposed_name_too_long`): il limite sta dove il nome nasce. Gli `Agent` elencano i nomi esposti, quindi cambiare la
funzione cambia la revisione di ogni `Agent`: succede ora, prima che esista una sessione vera.

### La configurazione del processo `mcp`

Tutte obbligatorie, controllate all'avvio: indirizzo e porta di ascolto, emittente e URL delle chiavi dell'IdP, il
pubblico del core, il CA per l'IdP, l'indirizzo gRPC di kagent, il tetto di tempo verso kagent, il namespace degli
agenti. L'API e il processo `runs` non le leggono.

### Le dipendenze

Un livello `mcp` accanto ad `api`: usa `org`, `catalog`, `kagent` (il client di `ResolveAgentIdentity`, generato con
grpcio dal solo `agent_identity.proto` della versione installata) e `storage`. `api` e `mcp` non si importano a
vicenda, e `mcp` non importa `runs`: lo verifica la prova di architettura.

## Compromessi

- **Una chiamata gRPC per ogni richiesta MCP:** latenza in più dentro il cluster, in cambio di revoche immediate e
  nessuna cache da invalidare.
- **Le azioni di classe `approval` non funzionano fino ai giri:** lo statuto le può già concedere, il core le rifiuta.
  Meglio di un'approvazione che il core non sa verificare.
- **48 caratteri per il nome esposto:** taglia estensioni e strumenti dai nomi lunghi, che dovranno accorciarsi
  nel manifest; in cambio un nome vale per ogni fornitore e harness noti.
- **Il pubblico `kagent-agent-info` nel JWT del core:** chi ruba il JWT può leggere i dati del suo `Agent` per al più
  15 minuti; nient'altro.

## Decisione

Accettato da Sossio il 2026-12-17: «Accetto». La decisione copre la raccomandazione e il piano 2.6a–2.6c.
Non copre il permesso di creare oggetti su `kagent-prova` per il 2.6a, che si chiede a parte, né le domande aperte.

## Conseguenze

- `kompany.kagent` aggiunge il client gRPC, con un fake nelle prove; il codice generato si rigenera a ogni
  aggiornamento di kagent.
- Il catalogo aggiunge il limite del nome esposto; `runs` usa la funzione del catalogo.
- Una migrazione aggiunge `tool_call`.
- L'installazione prepara il `RemoteMCPServer` con i due pubblici e la NetworkPolicy che apre `kompany mcp` solo a
  `atenet-egress`.

## Piano

| Passo | Contenuto |
|---|---|
| 2.6a | Verifiche su `kagent-prova`: la revisione di `ResolveAgentIdentity` è la stessa di `latestSuccessfulRevision`; un JWT con due pubblici; un nome con `__` attraverso l'harness predefinito. Crea un `Agent`, un server finto e una sessione, poi li cancella: serve il permesso di Sossio |
| 2.6b | Nomi esposti nel catalogo; `tool_call`; l'ammissione (identità finta, statuto, revisioni, tetti, argomenti) con le sue prove, comprese quelle di concorrenza sui tetti |
| 2.6c | Il processo `kompany mcp`: JWT, client gRPC, `tools/list` e `tools/call`, l'interfaccia di esecuzione |

Se il 2.6a trova revisioni diverse, l'ADR torna in discussione prima del 2.6b.

## Domande aperte

- I tetti a finestra mobile o per giorno di calendario (che chiede un fuso orario nello statuto).
- La conservazione di `tool_call`.
- L'approvazione registrata nel core, da disegnare con i giri.

## Modifiche

### 2026-12-17: le verifiche del 2.6a

Fatte su `kagent-prova` (kagent 1.0.2), con il permesso di Sossio del 2026-12-17 («Sì, procedi»): un server MCP finto
dietro `actorJwt: {audiences: [kompany-core, kagent-agent-info]}`, un `Agent` sull'harness predefinito con due
strumenti, una sessione. Tutto è stato cancellato alla fine.

- **La revisione è la stessa.** `ResolveAgentIdentity`, chiamata dal server con il JWT ricevuto, ha restituito per ogni
  richiesta la sessione del soggetto del JWT, l'uid dell'`Agent` e una `runtime_revision` uguale a
  `latestSuccessfulRevision` dello stato dell'`Agent` (un digest di 64 caratteri esadecimali). L'ammissione con
  `agent_revision` funziona come descritta.
- **Due pubblici funzionano:** il JWT porta `aud: [kagent-agent-info, kompany-core]`, emittente
  `https://idp.ate-system.svc`, durata 900 s.
- **I nomi con `__` passano intatti** fino al modello (Gemini, che li mostra come `default_api:prova__uno`) e tornano
  intatti nelle chiamate, anche uno di 47 caratteri con trattini.
- Non provati: l'harness `claude` (nessun `ModelConfig` Anthropic sulla VM), un JWT senza `kagent-agent-info` (la
  documentazione di kagent dice che è rifiutato).

Il 2.6b può partire senza cambiare l'ADR.

### 2026-12-18: lo schema degli strumenti nel catalogo

Precisazioni emerse scrivendo l'ammissione (passo 2.6b); la decisione non cambia.

- **Il catalogo rifiuta uno schema che non è un JSON Schema valido** (draft 2020-12): deve poter validare gli argomenti
  di ogni chiamata, e scoprirlo alla chiamata sarebbe tardi.
- **Uno schema può riferirsi solo a definizioni che contiene.** La libreria di validazione, lasciata com'è, scarica un
  `$ref` che non conosce (provato con `jsonschema` 4.26.0): il manifest di un'estensione farebbe chiamare al core un
  indirizzo a sua scelta, da dentro il cluster. Il catalogo rifiuta il riferimento e la validazione non usa mai la rete.
- **Ciò che non si riesce a controllare si rifiuta:** uno schema che si riferisce a sé stesso senza fine dà
  `invalid_arguments`.
- **`tool_call` registra anche un nome che non è uno strumento:** estensione e strumento restano vuoti insieme.

### 2026-12-18: il processo `kompany mcp`

Precisazioni emerse scrivendo il processo (passo 2.6c); la decisione non cambia.

- **Le chiavi dell'IdP che non si leggono non sono colpa di chi chiama:** la risposta è HTTP 503 `keys_unavailable`, che
  si riprova, non 401. Le chiavi si tengono 5 minuti; un `kid` sconosciuto le fa riscaricare al più ogni 30 secondi,
  così un JWT inventato non diventa una richiesta all'IdP ogni volta. Il file del CA si rilegge a ogni scaricamento,
  perché il cluster lo ruota.
- **Solo `POST /mcp`:** il server non tiene sessioni e non parla mai per primo. L'SDK terrebbe aperta una GET senza fine
  (provato con `mcp` 2.3.0): la risposta è 405.
- **Un errore interno non arriva al modello:** con le versioni del protocollo precedenti al 2026-07-28 l'SDK manda al
  client il testo dell'eccezione (provato), e quello di un errore del database contiene la query e i parametri. La
  risposta è sempre `internal_error`; la causa sta nel log.
- **`tools/list` senza un'identità è un errore JSON-RPC** con il codice in `data.code`, mai una lista vuota, che direbbe
  che l'agente non ha strumenti.
- **Il pubblico del core non può essere quello di un servizio di kagent** (`kagent-agent-info`, `kagent-runtime`): un JWT
  di qualunque agente passerebbe. Lo rifiuta la configurazione.
- **Uno strumento si esegue dopo il commit dell'ammissione:** uno lento non tiene né il lock del tetto né una
  connessione. Una chiamata ammessa conta nei tetti anche se poi lo strumento fallisce.
- **Limite noto: il gRPC verso kagent è in chiaro**, come kagent 1.0.2 lo serve nel cluster se non gli si dà un
  certificato, e in chiaro il JWT arriva anche al core. Chi legge il traffico dentro il cluster ha un JWT valido per al
  più 15 minuti, con cui può chiamare gli strumenti di quella sessione. Lo protegge la NetworkPolicy; il TLS si aggiunge
  quando kagent avrà un certificato.

### 2026-12-19: il vincolo 5 e le estensioni

Con l'accettazione dell'ADR 0005 (Sossio, «Accetto l'ADR») le chiamate ammesse le esegue il processo `mcp`, e il vincolo 5
diventa: **nessun segreto verso kagent e nessun permesso su Kubernetes; di kagent il processo usa solo identità, sandbox,
processi, file e lettura delle policy di uscita.**

Il vincolo di prima proteggeva meno di quanto dicesse: `mcp` deve comunque raggiungere l'API di kagent per risolvere le
identità, e in kagent 1.0.2 chi la raggiunge può fare tutto. La forma nuova vale dal codice del passo 2.7; fino ad allora
il processo usa solo `ResolveAgentIdentity`.

### 2026-12-24: il vincolo 5 e i modelli delle sandbox

Con la nota dell'ADR 0005 sull'esecutore (Sossio, «Accetto, procedi») il processo `mcp` legge anche i `SandboxTemplate`. Il
vincolo 5 diventa: **nessun segreto verso kagent e nessun permesso su Kubernetes; di kagent il processo usa solo identità,
sandbox, processi, file e lettura delle policy di uscita e dei modelli delle sandbox.** Il perché è in quella nota.

### 2026-12-24: anche i token firmati con ES384

Decisione di Sossio, il 2026-12-24: «sì aggiungi ES384». Il core accetta i JWT firmati con ES256 **o ES384**, dove questo ADR e
l'ADR 0001 nominano solo ES256.

- **Perché:** da kagent 1.1 le installazioni nuove firmano con ES384. Con il solo ES256 `kompany mcp` rifiuterebbe ogni richiesta.
- **Restano ammessi entrambi:** chi aggiorna tiene la chiave ES256 finché non la ruota, e durante la rotazione l'IdP pubblica
  tutte e due le chiavi.
- **L'algoritmo del token deve essere quello della chiave che nomina.** Tutti gli altri restano rifiutati prima di scaricare le
  chiavi, compreso RS256, che l'installazione di kagent permette di scegliere: nessuno lo ha chiesto.
- **Letto nei sorgenti di kagent `v1.1.1`, non provato** su un kagent vero.

### 2026-12-24: l'ammissione guarda il giro

Con l'ADR 0006 (Sossio, «Accetto»):

- **Una chiamata di una sessione senza un giro in corso è rifiutata** con `run_not_active`. Il perché: annullare un agente chiede
  tempo, mentre il rifiuto vale subito.
- **`tool_call` aggiunge l'id del giro.** Le righe non si cancellano da sole per ora: era la domanda aperta sulla conservazione.
- **L'approvazione registrata nel core** segue il disegno di questo ADR e si realizza nel passo 3.1f.

Vale dal codice di quei passi: fino ad allora l'ammissione resta com'è e le azioni di classe `approval` si rifiutano.
