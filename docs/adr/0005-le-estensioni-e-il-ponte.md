# ADR 0005 — Le estensioni: manifest, sandbox e ponte

- **Stato:** proposto il 2026-12-19, in attesa di decisione
- **Decide:** @sossiogll

## Contesto

Il passo 2.7 dell'ADR 0001 è «un'estensione di sola lettura con il ponte, provata dall'inizio alla fine su un kagent di
prova». Oggi una chiamata ammessa dal server MCP del core si ferma lì: l'interfaccia di esecuzione (ADR 0004) risponde
sempre `tool_unavailable`.

Alcune scelte sono già prese e qui non si ridiscutono: un'estensione è un server MCP esistente, non riscritto, più un
manifest; gira in una sandbox di kagent; un programma generico, il ponte, traduce ogni chiamata del core in una
richiesta MCP; le credenziali le inserisce il gateway e nella sandbox non entrano mai. Per la prima estensione l'ADR 0002
indica il server ufficiale di GitHub in sola lettura.

Fatti verificati il 2026-12-19 nei sorgenti di kagent `v1.0.2` e, dove indicato, sulla macchina di prova in sola
lettura:

- **Le sandbox.** `CreateSandbox` è idempotente su `request_id` e restituisce la sandbox con la revisione del modello che
  la regge (`prepared_revision`). La durata si fissa alla creazione (al più 24 ore), l'attività non la allunga, e alla
  scadenza kagent la cancella da solo. Un `request_id` già usato non ricrea una sandbox scaduta. Una sandbox la vede solo
  chi l'ha creata.
- **I processi.** Si avvia un processo, se ne legge l'uscita in streaming fino al codice di ritorno, lo si ferma; si
  leggono e scrivono file. **Lo stdin non si può scrivere:** il guest lo prevede, l'API di kagent non lo inoltra.
  `StartProcess` non è idempotente. Il guest ammette 10 processi insieme e taglia ogni flusso a 10 MiB.
- **CPU e memoria** di una sandbox sono uguali per tutta l'installazione (`config.sandboxes`): il `SandboxTemplate` non le
  ha.
- **`Ready` non dice nulla sull'uscita di rete:** un'`EgressPolicy` mancante o un `Secret` assente si leggono solo nella
  condizione `EgressPoliciesApplied`. Le policy non entrano nella revisione del modello.
- **L'immagine del server di GitHub** è *distroless*: dentro non c'è una shell.

Due fatti cambiano le condizioni di sicurezza:

- **Con `auth.mode: insecure`, il valore predefinito, un agente può usare l'API di kagent come amministratore.** La regola
  di uscita di ogni agente ammette l'API di kagent per intero, perché serve al suo runtime; il gateway mette l'identità
  della sessione solo se la richiesta porta già l'intestazione `Authorization`. Una richiesta senza intestazione, fatta
  per esempio con lo strumento `bash` dell'harness, è accettata come utente `admin@kagent.dev`. Da lì un agente può
  creare una sandbox dal modello di un'estensione e usarne la credenziale **senza passare dall'ammissione del core**. Una
  NetworkPolicy non lo ferma: la richiesta arriva dal gateway, che deve passare. È letto nel sorgente, non ancora
  provato; la macchina di prova ha `insecure` e `bash` acceso.
- **kagent inoltra alla sandbox la credenziale di chi la usa.** Ogni chiamata ai processi e ai file arriva al guest con
  l'`Authorization` del chiamante, e il guest gira accanto al codice dell'estensione. Se il core si autenticasse con un
  token vero (per esempio quello del suo ServiceAccount), un'estensione ostile potrebbe leggerlo.

## Vincoli non negoziabili

1. **Nessuna strada verso un'estensione salta l'ammissione del core.**
2. **Nessun segreto entra in una sandbox:** né la credenziale dell'estensione né una credenziale del core.
3. **Si esegue solo ciò che è stato approvato:** se immagine, uscita di rete o strumento differiscono dal manifest, la
   chiamata non parte.
4. **Il core non conosce nessuna estensione.** Il nome di GitHub sta solo in un manifest e nella prova.
5. **Ciò che torna da un'estensione è un dato non fidato,** anche quando lo scrive il ponte, che gira nella stessa
   sandbox.
6. **Un limite dichiarato è un limite applicato,** e superarlo è un errore, non un taglio.

## Opzioni considerate

### Come si chiude l'API di kagent

- **A. `auth.mode: trusted-proxy`, più la NetworkPolicy.** Senza intestazione kagent risponde «non autenticato». Con
  un'intestazione qualunque, il gateway la sostituisce con l'identità della sessione, e a un agente kagent concede solo il
  proprio `Agent`, la propria sessione e la propria memoria: le sandbox no. La NetworkPolicy lascia passare solo il core
  e il gateway. **Raccomandata.**
- **B. Spegnere `bash` per tutta l'installazione.** Toglie uno strumento utile e protegge solo finché nessun harness ha un
  altro modo di fare una richiesta HTTP; `claude` e `codex` portano strumenti propri, non ancora verificati. Scartata
  come difesa.
- **C. Restare in `insecure` con la sola NetworkPolicy.** Non copre la strada dal gateway. Scartata per il vincolo 1.

### Come si presenta il core a kagent

In `trusted-proxy` kagent legge l'identità da un JWT senza verificarne la firma, perché si fida di chi gli sta davanti.

- **A. Un JWT senza firma e senza segreti** (`iss: kompany`, `sub: core`, scadenza breve), fatto dal core. Se finisce in una
  sandbox non dà nulla a chi lo legge: dalla sandbox kagent non si raggiunge, e dal gateway verrebbe sostituito.
  **Raccomandata.**
- **B. Il token del ServiceAccount, che kagent verifica.** Finirebbe nelle sandbox (vincolo 2) e non chiuderebbe nulla: in
  1.0.2 un JWT di altro tipo è accettato comunque. Scartata.

In entrambi i casi la protezione vera è **chi raggiunge la porta**. Va detto, perché il JWT sembra una credenziale e non
lo è.

### Chi esegue la chiamata

- **A. Il processo `kompany mcp`.** Ha già la connessione a kagent e la chiamata in mano. **Raccomandata.** Modifica il
  vincolo 5 dell'ADR 0004 («nessuna credenziale verso l'API di kagent oltre al JWT che riceve»): il processo non riceve
  un segreto in più, ma usa più metodi della stessa API. Con kagent 1.0.2 quel vincolo protegge meno di quanto dica:
  `mcp` deve raggiungere la porta per risolvere le identità, e chi la raggiunge può presentarsi come vuole.
- **B. Il processo `runs`, attraverso una coda nel database.** Argomenti e risposte finirebbero nel database, che l'ADR
  0004 ha scelto di non far contenere, e ogni chiamata aspetterebbe una coda. Scartata.
- **C. Un quarto processo con un'API interna.** Un'altra superficie da autenticare; e se `mcp` fosse compromesso potrebbe
  comunque chiamare kagent direttamente. Scartata finché kagent non ha permessi per metodo.

### Dove sta il ponte

- **A. Nell'immagine dell'estensione,** aggiunto all'immagine originale con una riga di Dockerfile. Il digest del manifest
  copre anche il ponte. **Raccomandata** (è la scelta dell'ADR 0011 di gllLab).
- **B. Nell'immagine del guest di kagent,** montata in ogni sandbox. Nessuna immagine da costruire per estensione, ma lega
  Kompany a un percorso interno di kagent e vale per tutta l'installazione. Scartata.
- **C. Caricato nella sandbox a ogni allocazione.** Fuori dal digest, e due chiamate insieme si sovrascriverebbero il file.
  Scartata.

### In che linguaggio

Deve girare in immagini senza shell né interprete: un eseguibile statico. **Go con l'SDK MCP ufficiale. Raccomandata.**
Python chiederebbe un interprete in ogni immagine; `sh` e `curl`, usati nella prova della fase 1, in un'immagine
distroless non ci sono; passare le richieste da un file allo stdin del server senza un ponte non è affidabile, perché
molti server si chiudono alla fine dell'input, prima di rispondere.

### Quanto vive il server dell'estensione

- **A. Un processo per chiamata, su stdio.** Il ponte avvia il server, fa una chiamata e lo chiude. Niente server da
  sorvegliare né avvii concorrenti. Costa l'avvio a ogni chiamata (1,7 s nella prova della fase 1). **Raccomandata.**
- **B. Un server HTTP acceso per la vita della sandbox.** Più veloce, e serve a un'estensione che tiene uno stato fra le
  chiamate; chiede un avvio unico sotto concorrenza e un controllo di salute. Rimandata: si aggiunge al manifest come
  altro valore di `transport` quando un'estensione lo richiede.

## Raccomandazione

### Il manifest

Un documento JSON con una versione di schema, che un'estensione pubblica insieme all'immagine:

```json
{
  "schema": 1,
  "name": "github",
  "version": "2.4.1-1",
  "image": "ghcr.io/…@sha256:…",
  "transport": "stdio",
  "command": ["/server/github-mcp-server", "stdio", "--read-only"],
  "env": {"GITHUB_PERSONAL_ACCESS_TOKEN": "ghp_000000000000000000000000000000000000"},
  "egress": [
    {"origin": "https://api.github.com",
     "credential": {"name": "token", "header": "Authorization", "prefix": "Bearer "}}
  ],
  "limits": {"timeout_seconds": 20, "max_response_bytes": 262144},
  "tools": [
    {"name": "get_file_contents", "effect": "read", "audience": "agent", "description": "…", "input_schema": {}}
  ]
}
```

- **`env`** contiene valori in chiaro, compreso il segnaposto con il formato che il server si aspetta. Mai segreti: chi
  installa lo legge per intero. I nomi che kagent riserva (`KAGENT_*`, `ATE_*` e quelli dei certificati) si rifiutano.
- **`egress`** ammette solo origini `https` esatte, senza caratteri jolly, e rifiuta i nomi interni al cluster (`.svc`,
  `.cluster.local`, nomi senza punto). Altrimenti un'estensione potrebbe dichiarare proprio l'API di kagent. I servizi
  nel cluster sono una domanda aperta.
- **`limits`** ha un tetto dell'installazione, che il manifest può solo abbassare: il tempo deve stare sotto quello che
  kagent concede al server MCP del core (30 secondi sulla macchina di prova), la dimensione sotto i 10 MiB del guest. CPU e memoria non ci sono: kagent non le
  applica per estensione (vincolo 6).
- **`effect`** dice se lo strumento legge o scrive. **Nel 2.7 si registrano solo estensioni con strumenti `read`:** una
  scrittura interrotta a metà ha un esito sconosciuto, e come trattarlo si decide con le azioni che scrivono.
- **`audience`** ammette solo `agent` nel 2.7; `core` arriva con gli obiettivi.

Il manifest entra nel catalogo con la versione, che resta immutabile, e la sua impronta copre tutto il documento. Lo
registra il proprietario con `POST /api/v1/extensions`, e due `GET` lo rileggono. Le persone decidono in due momenti:
**registrare** il manifest e **approvare lo statuto** che usa quella versione. In «cosa cambia» dell'approvazione
compaiono i domini, le credenziali e gli strumenti delle versioni nuove.

### Cosa scrive il core su kagent

Quando applica uno statuto, il processo `runs` aggiunge agli `Agent` (ADR 0003), per ogni estensione dello statuto:

- una **`EgressPolicy`** con le origini del manifest; una credenziale diventa il riferimento a un `Secret`;
- un **`SandboxTemplate`** con immagine, variabili e quella policy.

Sono **per organizzazione ed estensione**, con un nome a impronta come gli `Agent`: due organizzazioni possono usare la
stessa estensione con credenziali diverse. Lo statuto è in vigore quando, oltre agli `Agent`, ogni modello è `Ready` e ha
`EgressPoliciesApplied`, e quando una chiamata di controllo in una sandbox trova nel server gli strumenti del manifest. Un
fallimento rifiuta il dispiegamento con un codice, prima che un agente se ne accorga a metà lavoro. Con lo statuto in
vigore il core salva la revisione di ogni modello, come già fa per gli `Agent`.

**Il valore della credenziale lo scrive chi installa,** nel `Secret` che il core nomina e non legge, come per le chiavi dei
modelli. Se manca, il dispiegamento è rifiutato e il messaggio dice quale `Secret` e quale chiave servono. Inserirlo
dall'interfaccia, con un core che può solo creare e cancellare `Secret`, è un passo successivo.

### Una chiamata

Dopo l'ammissione e il suo commit, l'esecutore del processo `mcp`:

1. **Prende la sandbox** della coppia sessione-estensione con `CreateSandbox`. Il `request_id` è un'impronta di sessione,
   revisione salvata del modello e finestra di 30 minuti; la sandbox dura un'ora. Chiamate concorrenti, anche da processi
   diversi, ottengono la stessa sandbox senza che il core tenga uno stato, e quella ottenuta vive almeno altri 30 minuti.
   Due sessioni non la condividono mai.
2. **Controlla che sia quella approvata:** `prepared_revision` uguale alla revisione salvata, e l'`EgressPolicy` in vigore
   uguale a quella che il manifest produce. Se no, `extension_changed`.
3. **Scrive la richiesta** in un file della sandbox: definizione approvata dello strumento, argomenti, comando del server.
   Un file e non la riga di comando, che Linux limita a 128 KiB per argomento.
4. **Avvia il ponte** (`kompany-bridge call <file>`) con il tempo massimo del manifest, allo scadere del quale il guest
   ferma ponte e server insieme.
5. **Legge l'uscita** contando i byte: oltre `max_response_bytes` ferma il processo e risponde `response_too_large`.

Il ponte avvia il server, legge `tools/list`, confronta lo strumento richiesto con la definizione approvata e, **solo se
è identica**, lo chiama. Stampa un solo documento JSON. Il core lo valida con un modello rigoroso, come ogni ingresso
esterno.

Al modello arrivano il testo e le risorse testuali della risposta; un contenuto binario è `unsupported_content`, non un
testo vuoto.

### Gli errori

| Codice | Vuol dire | Si riprova |
|---|---|---|
| `extension_unreachable` | kagent o la sandbox non rispondono, o non c'è posto | sì |
| `extension_changed` | ciò che gira non è ciò che è stato approvato | no, serve il proprietario |
| `tool_timeout` | superato il tempo massimo | a scelta dell'agente: nel 2.7 si legge soltanto |
| `response_too_large` | superata la dimensione massima | con una richiesta più stretta |
| `unsupported_content` | la risposta contiene solo dati non testuali | no |
| `extension_failed` | il server o il ponte si sono chiusi senza una risposta valida | no |
| `tool_failed` | lo strumento ha risposto con un errore suo, riportato nel testo | dipende dal testo |

Il core non riprova mai da solo: `StartProcess` non è idempotente. I dettagli interni vanno nel log, mai al modello.

### Le condizioni di sicurezza

All'avvio `mcp` e `runs` chiamano kagent **senza credenziale** e pretendono un rifiuto. Se kagent risponde, il processo non
parte (`kagent_open`). È un controllo vero della condizione, non la lettura di una configurazione, e si ripete prima di
ogni dispiegamento. La NetworkPolicy non si può provare da dentro un processo ammesso: la prepara l'installazione e la
prova la suite su un kagent vero.

### La credenziale di GitHub per la prova

Un token a grana fine in sola lettura, sui soli repository pubblici, creato e caricato da Sossio. `--read-only` non basta a
rendere sicuro un token che può scrivere: il gateway lo mette su ogni richiesta verso quell'origine, anche su quelle che
il server non dovrebbe fare.

## Compromessi

- **`trusted-proxy` spegne l'interfaccia di kagent** finché non le si mette davanti un proxy di autenticazione, e ogni altro
  programma che usa l'API senza credenziali smette di funzionare.
- **Circa due secondi in più per chiamata,** per l'avvio del server. Accettabile accanto ai tempi di un modello; si misura
  nella prova.
- **Una sandbox vive fino a un'ora anche se la sessione finisce prima,** e occupa memoria. Quando ci saranno i giri, il giro
  la cancellerà alla fine; la scadenza di kagent resta come rete.
- **Una sandbox guasta resta tale fino alla finestra successiva,** al più 30 minuti, e solo per quella sessione.
- **Due linguaggi nel repository.** Il ponte è piccolo e senza stato, ma ha bisogno della sua CI.
- **Aggiornare kagent o il suo guest cambia le revisioni dei modelli:** le chiamate si fermano con `extension_changed` finché
  lo statuto non si riapplica. È voluto, ma va scritto nella procedura di aggiornamento.

## Decisione

In attesa di Sossio. Le scelte da confermare:

1. **`trusted-proxy` come condizione di sicurezza** dell'installazione, con la perdita dell'interfaccia di kagent.
2. **Il processo `mcp` esegue le chiamate,** e il vincolo 5 dell'ADR 0004 cambia in: «nessun segreto verso kagent e nessun
   permesso su Kubernetes; di kagent usa solo identità, sandbox, processi, file e lettura delle policy di uscita».
3. **Go per il ponte.**
4. **Il server di GitHub come prima estensione,** con un token creato da Sossio.

## Conseguenze

- All'accettazione, una modifica datata all'ADR 0004 (vincolo 5).
- `kompany.kagent` aggiunge il client gRPC di sandbox, processi e file, con un fake nelle prove, e gli oggetti
  `SandboxTemplate` ed `EgressPolicy`. Il `Role` di `runs` si allarga a questi due tipi.
- Una migrazione aggiunge il manifest alla versione del catalogo e la revisione salvata dei modelli. Gli strumenti del core
  non hanno un manifest.
- Una prova di architettura verifica che il core non contenga il nome di nessuna estensione, e un'altra che `mcp` usi solo i
  metodi di kagent elencati sopra.
- Il ponte e lo schema del manifest stanno in una cartella loro, sotto LGPL v3 o successiva (ADR 0011 di gllLab).
- **La condizione su `trusted-proxy` vale anche senza estensioni:** un agente con accesso amministrativo a kagent aggira già
  oggi statuto e tetti. L'installazione la deve rispettare da subito.

## Piano

| Passo | Contenuto |
|---|---|
| 2.7a | Verifiche su un kagent di prova: un agente senza intestazione è rifiutato in `trusted-proxy` e accettato in `insecure`; il JWT senza firma del core funziona; il runtime degli agenti e `ResolveAgentIdentity` continuano a funzionare; cosa arriva al guest; `CreateSandbox` ripetuta. Cambia la configurazione di kagent: serve il permesso di Sossio |
| 2.7b | Manifest: schema, validazione, catalogo, API, «cosa cambia» |
| 2.7c | Il ponte in Go, con le sue prove contro un server MCP finto, e la sua CI |
| 2.7d | `runs` scrive e controlla `SandboxTemplate` ed `EgressPolicy`; il controllo `kagent_open` |
| 2.7e | L'esecutore in `kompany mcp`, con un fake di kagent; prove di concorrenza sulla sandbox |
| 2.7f | La suite su un kagent vero, a richiesta e mai in CI: agente, ammissione, ponte, GitHub. Pubblica un'immagine e usa un token: servono due permessi di Sossio |

Se il 2.7a smentisce uno dei fatti letti nel sorgente, l'ADR torna in discussione prima del 2.7b.

## Domande aperte

Nessuna blocca il 2.7b–2.7e.

- **Estensioni verso servizi del cluster** (per esempio quelli di casa): come ammetterle senza aprire l'API di kagent.
- **Gli strumenti che scrivono:** l'esito sconosciuto di una chiamata interrotta e l'approvazione registrata.
- **Permessi per metodo nell'API di kagent:** proporli a monte toglierebbe al processo `mcp` poteri che non usa.
- **Chi firma i pacchetti** e come si verifica: con il catalogo pubblico (domanda 1 dell'ADR 0011 di gllLab).
- **Disinstallare un'estensione** e ritirare una versione dal catalogo.
