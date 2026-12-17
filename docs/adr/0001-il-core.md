# ADR 0001 — Il core: processi, archivio, API e prove

- **Stato:** accettato il 2026-12-17 (proposto il 2026-12-16)
- **Decide:** @sossiogll

## Contesto

Kompany fa lavorare un gruppo di agenti come una piccola organizzazione: ruoli e organigramma, fasi, una policy di
ciò che ogni agente può fare, budget, obiettivi misurati. La decisione che lo fonda è stata presa il 2026-12-16; ciò che
serve qui la riassume.

- **Kompany usa [kagent](https://github.com/kagent-dev/kagent), non lo forka.** Lo usa attraverso le sue risorse
  Kubernetes (`Agent`, `RemoteMCPServer`, `EgressPolicy`, `SandboxTemplate`) e la sua API. kagent esegue agenti ed
  estensioni in sandbox, con le sole uscite permesse e credenziali che la sandbox non vede.
- **Il core è l'unico server di strumenti che gli agenti vedono.** Riammette ogni chiamata contro la policy, argomenti
  compresi. Sa chi lo chiama da un JWT che kagent firma per la sessione e che il modello non vede.
- **Ogni informazione ha una sola casa.** Ciò che kagent sa descrivere (quali strumenti ha un agente in una fase, dove
  può uscire un'estensione) sta in kagent e lo scrive solo il core. Il resto (organizzazioni, fasi, policy con le sue
  versioni, budget, obiettivi, giri, registro) sta nel database di Kompany: Postgres, schema `kompany`, sul server
  Postgres comune del cluster, con ruoli suoi.
- **La policy si cambia dall'interfaccia.** Ogni modifica è una versione nuova e immutabile, entra in vigore solo con
  l'approvazione del proprietario e viene esportata in un repository GitHub, in una sola direzione.
- **Un'installazione serve una persona o una cerchia di persone che si fidano fra loro.**
- **Il codice di partenza è ai-company** (Node, Moleculer, React, SQLite), di Alessandro Magri: le sue idee e i suoi
  test guidano il core, che si riscrive in Python. Il front end React resta suo.

Le condizioni di sicurezza da cui il core dipende sono state verificate su un kagent 1.0.2 di prova (k3s 1.37):
l'identità del chiamante, la NetworkPolicy che lascia parlare con l'API di kagent solo il core, i Secret in sola
scrittura, la cifratura a riposo dei Secret.

Il 2026-12-17 si è verificato anche come kagent versiona gli `Agent`, con un server MCP finto che registra ogni chiamata
e l'identità della sessione:

- ogni modifica di un `Agent` crea una **revisione immutabile, identificata dal contenuto**, che salva anche l'elenco
  degli strumenti; lo stesso contenuto dà la stessa revisione;
- **una sessione resta sulla revisione con cui è nata:** cambiati gli strumenti dell'`Agent`, la sessione aperta prima
  vede e chiama solo i vecchi, una nuova solo i nuovi;
- l'**API gRPC** di kagent (porta 8083) dice la revisione di una sessione (`SessionService/GetSession`,
  `preparedRevision`); gli strumenti MCP della stessa API non la riportano, e nessuna API restituisce il contenuto di una
  revisione passata;
- una revisione non crea pod, si prepara in circa 20 s (2 s se esiste già) e kagent la cancella quando nessuno la usa;
- kagent 1.1, in beta, aggiunge `UpgradeSession`, che sposta su richiesta una sessione inattiva a una revisione più
  nuova.

## Vincoli non negoziabili

1. **Il core è separato dalle interfacce.** Web, app per il telefono e altri client gli parlano solo con un'API
   pubblica e versionata.
2. **Il server MCP del core è raggiungibile solo da kagent.** Il resto della rete non lo deve poter chiamare, nemmeno
   per errore di configurazione dell'API pubblica.
3. **Niente default magici.** Se manca una configurazione necessaria (database, chiavi dell'IdP, pubblico del JWT), il
   processo non parte e dice cosa manca.
4. **Il registro non si riscrive in silenzio.** Ogni voce è legata alla precedente da un hash; una modifica o un buco
   si vedono.
5. **Le prove girano in container**, mai sulla macchina di chi sviluppa. kagent nelle prove è un fake generico; contro
   un kagent vero gira una suite a parte.
6. **Il contratto evolve solo aggiungendo** dentro una versione dell'API.

## Opzioni considerate

### Processi

- **A. Un processo con API, server MCP e giri insieme.** Semplice, ma un solo ascolto vuol dire che il vincolo 2 dipende
  da una regola di percorso, e un giro lungo condivide le risorse con le richieste. Scartata.
- **B. Tre processi dalla stessa immagine:** `kompany api`, `kompany mcp`, `kompany giro`. Ognuno ha la sua porta (o
  nessuna) e il suo `Service`; la NetworkPolicy chiude il server MCP a tutti tranne il gateway di kagent. **Scelta.**
- **C. Celery e Redis per i giri**, come Musizeer. Servono a code di tanti lavori brevi; qui i giri sono pochi e lunghi,
  e un ciclo con un lease in Postgres basta. Due servizi in più da tenere: scartata per ora.

### Framework

- **Python 3.14**, l'ultima versione stabile con un anno di correzioni alle spalle.
- **API: FastAPI**, come Musizeer: tipi Pydantic, OpenAPI generato. Gli schemi dell'API sono classi a parte da quelle
  del database, così il contratto non segue la forma delle tabelle.
- **Server MCP: l'SDK ufficiale `mcp`** con trasporto HTTP in streaming, in un'applicazione ASGI sua. Scrivere il
  protocollo a mano è stato fatto nella prova, ma l'SDK segue le versioni del protocollo.
- **Database: SQLAlchemy 2 con psycopg 3 e alembic.** SQLModel (Musizeer) lega tabelle e schemi dell'API, che qui
  vogliamo separati.
- **Kubernetes: httpx** verso l'API di Kubernetes, con il token del ServiceAccount, per le poche risorse che il core
  scrive (`Agent`, `RemoteMCPServer`, `EgressPolicy`, `SandboxTemplate`, `Secret`). Il client ufficiale è grande per
  così poco.
- **kagent: grpcio**, con il codice generato dai proto di kagent della versione installata. L'API vera di kagent è gRPC;
  gli strumenti MCP che la riespongono tolgono dei campi, fra cui la revisione di una sessione.

Kubernetes e kagent stanno in un modulo solo, `kompany.kagent`, dietro un'interfaccia che le prove sostituiscono con un
fake.
- **JWT: PyJWT** con le chiavi pubbliche dell'IdP di kagent (ES256), emittente e pubblico dichiarati in configurazione.

### Archivio nelle prove

- **SQLite nelle prove, Postgres in produzione:** scartata. Trigger, lock e tipi diversi: una prova verde direbbe poco.
- **Postgres anche nelle prove**, in un container della suite. **Scelta.**

## Raccomandazione

### La forma del repository

```
core/                       il core, un progetto Python (pyproject.toml)
  src/kompany/
    config.py               la configurazione: tutta obbligatoria, letta una volta
    registro/               il registro con la catena
    org/                    organizzazioni, fasi, policy e le sue versioni
    accesso/                il proprietario e le sessioni dell'API
    kagent/                 l'unico modulo che parla con kagent
    giro/                   il ciclo dei giri e il confronto fra approvato e in vigore
    api/                    l'API pubblica /api/v1
    mcp/                    il server MCP: identità e ammissione
    archivio/               motore, tabelle, migrazioni
  tests/
  Dockerfile
  compose.test.yml          Postgres e la suite
app/  web/  desktop/        ai-company, finché i suoi pezzi non passano al core e al front end
docs/adr/                   le decisioni
```

Le dipendenze vanno in una sola direzione: `api`, `mcp` e `giro` usano `org`, `registro` e `kagent`; questi usano
`archivio`. Un test legge gli import e fallisce a ogni violazione.

### Il registro

Una tabella sola, `evento`: numero progressivo, momento, tipo, dati (JSON canonico), hash della voce precedente, hash
della voce. Si scrive sotto un lock transazionale di Postgres, così due scritture concorrenti non prendono lo stesso
numero né lo stesso predecessore. Un trigger rifiuta `UPDATE` e `DELETE`. Una funzione rilegge la catena e dice dove si
rompe. Le prove: scritture concorrenti danno una catena senza buchi e valida; una riga alterata a mano viene trovata.

### La policy

Una tabella di versioni: organizzazione, numero, contenuto, hash, chi l'ha proposta, perché, chi l'ha approvata e
quando. Una versione approvata non si cambia (trigger); ne vale una sola per organizzazione, l'ultima approvata. Ogni
proposta e ogni approvazione è una voce del registro. L'esportazione su GitHub è un lavoro con stato persistito, che
riprova con attesa crescente e si può ripetere senza effetti doppi.

### Gli strumenti di una sessione: le revisioni di kagent

Il core riammette ogni chiamata con gli stessi strumenti che kagent ha dato alla sessione. Le usa così:

1. **Quando scrive un `Agent`,** il core aspetta che lo stato riporti la generazione scritta (`observedGeneration`) e
   una revisione pronta (`latestSuccessfulRevision` uguale a `desiredRevision`). Poi salva nel suo database la coppia
   revisione → strumenti, che non cambia più: la revisione è un'impronta del contenuto che il core stesso ha scritto.
2. **Quando crea la sessione di un giro,** legge con `GetSession` la sua `preparedRevision` e la lega al giro.
3. **A ogni chiamata** ammette solo gli strumenti di quella revisione. Una revisione che il core non ha registrato (un
   `Agent` scritto da altri) fa rifiutare la chiamata con un codice d'errore.
4. **Prima di ogni messaggio alla sessione** ne rilegge la revisione: se è cambiata, il giro si ferma con un errore. Il
   core non chiede mai `UpgradeSession`, e la NetworkPolicy impedisce ad altri di chiederla.

Le alternative scartate:

- **`Agent` immutabili,** uno nuovo per ogni versione della policy: kagent fa già la stessa cosa al livello delle
  revisioni, verificato. Si aggiungerebbero oggetti e una pulizia da scrivere, senza sicurezza in più.
- **Fotografare l'`Agent` alla creazione della sessione:** fra lettura e creazione l'`Agent` può cambiare, e la
  fotografia non lo vedrebbe. La revisione letta dalla sessione invece non sbaglia.

### L'accesso all'API

Nella fase 2 c'è solo il proprietario. Al primo avvio, finché non esiste, il processo stampa una volta un link con un
codice per crearlo, come ai-company. Password con argon2id; sessioni come token opachi, di cui si salva solo l'hash;
cookie per il web, intestazione `Authorization` per gli altri client. Inviti e ruoli arrivano con l'organizzazione
completa.

### La configurazione

Variabili d'ambiente, lette e controllate all'avvio da `config.py`. Nessun valore ha un default che decida qualcosa al
posto di chi installa; quelle mancanti si elencano tutte insieme e il processo esce.

### Le prove

- **unità:** senza database, con i fake;
- **database:** contro il Postgres della suite, con le migrazioni applicate da zero;
- **kagent:** contro un kagent di prova indicato da un kubeconfig, solo quando si chiede, mai in CI;
- **architettura:** direzione degli import, nessun nome di estensione nel core, API e server MCP su processi diversi.

Si lanciano con `docker compose -f core/compose.test.yml run --rm prove`. La CI di GitHub lancia unità, database e
architettura a ogni PR.

### Lingua

Codice, API e messaggi di errore in inglese: l'API è un contratto pubblico e il repository è pubblico. Documentazione e
ADR possono restare in italiano.

## Compromessi

- **Tre processi invece di uno:** tre `Deployment` da descrivere; in cambio il vincolo 2 sta nella rete e non in una
  regola di percorso.
- **Niente coda di lavori:** se un giorno i giri diventano tanti e brevi, si rivede con un ADR nuovo.
- **httpx invece del client di Kubernetes:** qualche riga in più per autenticazione e risorse; in cambio una dipendenza
  piccola e un solo punto da sostituire nelle prove.
- **gRPC verso kagent:** codice generato da rigenerare a ogni aggiornamento di kagent; in cambio i campi che servono,
  con i loro tipi. Una prova confronta la versione dei proto con quella di kagent installata.
- **Riscrivere in Python il core di ai-company:** si perde il codice Node che funziona; si tengono le sue regole e i
  suoi test come specifica.

## Decisione

Accettato da Sossio il 2026-12-17: «Accetto l'adr però prima dei punti 2.3 e 2.4 dobbiamo prendere una decisione e non
devono essere implementati prima. Per il punto 2.6 siamo pronti».

- **I passi 2.3 e 2.4 non si implementano prima di una decisione:** il formato della policy e la credenziale per
  l'esportazione su GitHub (domande aperte 1 e 2) si decidono prima, ognuno con la sua decisione scritta.
- **Il passo 2.6 è pronto:** la revisione di una sessione è risolta (vedi «Gli strumenti di una sessione»).

## Conseguenze

- Le prove hanno bisogno di Docker; nessuno strumento sulla macchina di chi sviluppa oltre a quello.
- Ogni processo ha la sua immagine dalla stessa build e il suo `Service`; l'installazione (fase 6) li descrive.
- Aggiornare kagent vuol dire rigenerare il codice gRPC e rifare la suite contro un kagent di prova.
- Le coppie revisione → strumenti sono una tabella del core che cresce solo: servono anche a sapere, dal registro, quali
  strumenti aveva un giro passato. È piccola: una riga per `Agent` scritto.
- Il front end di ai-company, quando passa al core, parla solo con `/api/v1`.

## Piano della fase 2

Ogni passo è una PR su `dev`, con le sue prove. I passi 2.3 e 2.4 aspettano le loro decisioni (vedi «Decisione»).

| Passo | Contenuto |
|---|---|
| 2.1 | Scheletro: pacchetto, configurazione, archivio e migrazioni, registro con la catena, prove in container, CI |
| 2.2 | Il proprietario e le sessioni dell'API |
| 2.3 | Organizzazione, fase, policy con versioni e approvazione |
| 2.4 | Esportazione della policy su GitHub |
| 2.5 | Scrittura degli `Agent` per fase e confronto fra approvato e in vigore |
| 2.6 | Server MCP: identità dal JWT e ammissione |
| 2.7 | Un'estensione di sola lettura con il ponte, provata dall'inizio alla fine su un kagent di prova |

## Domande aperte

1. **Il formato della policy:** un documento strutturato con schema (classi delle azioni, tetti, budget) e una parte di
   testo libero. Si decide al passo 2.3, partendo dallo statuto e dai permessi di ai-company. Risolta dall'ADR 0002
   (vedi «Modifiche», 2026-12-17).
2. **La credenziale per l'esportazione su GitHub:** quale (un'app GitHub o un token a grana fine sul solo repository
   della policy) e dove la tiene il core. Si decide al passo 2.4.

## Modifiche

### 2026-12-17: nomi dei moduli in inglese

La forma del repository dava ai moduli nomi italiani, in contrasto con la regola «codice in inglese». Sossio ha scelto
l'inglese: `config`, `storage` (archivio), `ledger` (registro), `org`, `access` (accesso), `kagent`, `runs` (giro),
`api`, `mcp`. La direzione delle dipendenze resta quella descritta: `api`, `mcp` e `runs` usano `org`, `ledger` e
`kagent`; questi usano `storage`.

Sossio ha anche fissato l'ordine: dopo 2.1 e 2.2 si decide il formato della policy (2.3); i passi 2.5, 2.6 e 2.7, che
hanno bisogno di sapere quali strumenti ha un agente in una fase, vengono dopo.

### 2026-12-17: il formato della policy (ADR 0002)

L'ADR 0002, accettato da Sossio il 2026-12-17, risolve la domanda aperta 1 e precisa la sezione «La policy»:

- lo statuto in vigore vive in tabelle relazionali con vincoli nel database; la tabella delle versioni resta, e il
  contenuto di una versione è un documento JSON immutabile: la proposta, e la fotografia ricavata dalle tabelle quando
  la versione è approvata;
- il «salva» del proprietario o di un amministratore è anche l'approvazione; quello di chiunque altro è una proposta;
- lo statuto punta a un catalogo minimo degli strumenti (estensioni con la versione fissata, strumenti, parametri),
  che viene prima.

Il passo 2.3 si divide così:

| Passo | Contenuto |
|---|---|
| 2.3a | Catalogo minimo: estensioni, strumenti, parametri, strumenti del core |
| 2.3b | Tabelle dello statuto con i loro vincoli, organigramma compreso |
| 2.3c | Documento JSON, schema 1, trasformazione in righe e ritorno; proposte e validazione in savepoint |
| 2.3d | Approvazione transazionale, fotografia, registro, «cosa cambia»; API per il front end |

Il passo 2.4 aspetta ancora la decisione sulla sua credenziale (domanda aperta 2).
