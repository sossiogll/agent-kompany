# ADR 0005 — Le estensioni: manifest, sandbox e ponte

- **Stato:** accettato il 2026-12-19 (proposto lo stesso giorno)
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

- **Le origini** di un'`EgressPolicy` possono essere `http` o `https`, anche con una credenziale. Il gateway risolve il
  nome quando si collega: un nome pubblico può quindi portare a un indirizzo interno al cluster.
- **Salvare uno statuto identico a quello in vigore è permesso** (codice del core): nasce una versione nuova, con il suo
  dispiegamento. La riprova invece vale solo per un dispiegamento rifiutato.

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

### Quali destinazioni può avere un'estensione

In `trusted-proxy` chi raggiunge l'API di kagent con un'identità inventata può passare, e quell'API parla `http`. Il
gateway sostituisce l'intestazione solo verso l'indirizzo con cui kagent è configurato, non verso un altro nome dello
stesso servizio.

- **A. Solo `https` pubblico.** Semplice, ma lascia fuori i servizi del cluster, che sono proprio quelli che serviranno a
  Sosia. Scartata.
- **B. `http` e `https` verso tutto ciò che il manifest dichiara.** Il manifest lo scrive l'autore dell'estensione: un nome
  dall'aria innocua può puntare all'indirizzo di kagent, e chi approva non può accorgersene. Su Internet, poi, la
  credenziale viaggerebbe in chiaro. Scartata.
- **C. `https` per i siti pubblici; i servizi del cluster, anche in `http`, solo se li ammette anche l'installazione.** Con
  `https` il mascheramento non dovrebbe funzionare (da provare nel 2.7a): kagent risponde in chiaro, e se avesse un
  certificato non sarebbe quello del nome pubblico. I nomi `.svc.cluster.local` li assegna il cluster, non l'autore.
  **Raccomandata.**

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
- **`egress`** ammette solo origini esatte, senza caratteri jolly: `https` per i siti pubblici, `http` o `https` per i
  servizi del cluster (vedi «I servizi del cluster»).
- **`limits`** ha un tetto dell'installazione, che il manifest può solo abbassare: il tempo deve stare sotto quello che
  kagent concede al server MCP del core (30 secondi sulla macchina di prova), la dimensione sotto i 10 MiB del guest.
  CPU e memoria non ci sono: kagent non le applica per estensione (vincolo 6).
- **`effect`** dice se lo strumento legge o scrive. **Nel 2.7 si registrano solo estensioni con strumenti `read`:** una
  scrittura interrotta a metà ha un esito sconosciuto, e come trattarlo si decide con le azioni che scrivono.
- **`audience`** ammette solo `agent` nel 2.7; `core` arriva con gli obiettivi.

Il manifest entra nel catalogo con la versione, che resta immutabile, e la sua impronta copre tutto il documento. Lo
registra il proprietario con `POST /api/v1/extensions`, e due `GET` lo rileggono. Le persone decidono in due momenti:
**registrare** il manifest e **approvare lo statuto** che usa quella versione. In «cosa cambia» dell'approvazione
compaiono i domini, le credenziali e gli strumenti delle versioni nuove.

### I servizi del cluster

L'installazione ha una lista delle origini interne ammesse, per esempio `http://radarr.arr.svc.cluster.local:7878`. Vuota,
il valore predefinito, non ammette nulla. Un'estensione raggiunge un servizio del cluster solo se la stessa origine è
**sia nel manifest sia nella lista**: il manifest dice ciò che serve, l'installazione ciò che concede.

- **Una sola forma:** `<servizio>.<namespace>.svc.cluster.local`, con la porta. I nomi abbreviati (`.svc`, nomi senza punto)
  si rifiutano ovunque, così lo stesso servizio non si può scrivere in due modi.
- **Mai kagent, Substrate e Kompany.** L'installazione dichiara i loro namespace; se la lista ne contiene uno, i processi
  non partono. Un'estensione che li dichiara è rifiutata comunque.
- **Si controlla tre volte con la stessa funzione:** quando si registra il manifest, quando si applica lo statuto e a ogni
  chiamata. Togliere un'origine dalla lista ferma le chiamate nuove al riavvio, senza aspettare un nuovo statuto. Il
  codice è `origin_not_allowed`.

Il servizio chiamato deve accettare il traffico dal gateway di kagent: la sua NetworkPolicy è compito di chi installa.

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

### Riapplicare uno statuto

Aggiornare kagent o il suo guest cambia le revisioni di `Agent` e modelli, e il core rifiuta ciò che non ha registrato. Il
proprietario riapplica con `POST /api/v1/organizations/{id}/statute/reapply`, che porta la versione di partenza e un motivo.

**È un salvataggio dello stesso documento:** nasce una versione nuova, approvata, con il suo dispiegamento. Così la strada
per portare uno statuto in vigore resta una sola, le revisioni registrate restano immutabili, la versione precedente resta
in vigore finché la nuova non è pronta, e lo storico dice chi ha riapplicato e perché. Far tornare «in attesa» la versione
in vigore lascerebbe invece l'organizzazione senza statuto, e le sue revisioni andrebbero riscritte.

Si riapplica solo una versione in vigore. Se l'ultima approvata è ancora in corso o è stata rifiutata la risposta è 409: nel
primo caso si aspetta, nel secondo c'è già la riprova. Va fatto quando kagent ha finito di ripreparare i modelli; prima, il
core registrerebbe la revisione vecchia e servirebbe riapplicare ancora.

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
| `origin_not_allowed` | un'origine interna del manifest non è più nella lista dell'installazione | no, serve chi installa |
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
- **Aggiornare kagent o il suo guest ferma le chiamate** con `extension_changed` finché lo statuto non si riapplica. È voluto,
  ma va scritto nella procedura di aggiornamento.
- **Verso un servizio del cluster in `http` la credenziale viaggia in chiaro** fra gateway e servizio. Mettendolo in lista,
  chi installa lo accetta.
- **Ammettere un servizio interno chiede due passi,** lista e manifest, e un riavvio dei processi del core.

## Decisione

Accettato da Sossio il 2026-12-19: «Accetto l'ADR». La decisione copre la raccomandazione, il piano 2.7a–2.7f e queste
quattro scelte:

1. **`trusted-proxy` come condizione di sicurezza** dell'installazione, con la perdita dell'interfaccia di kagent.
2. **Il processo `mcp` esegue le chiamate,** e il vincolo 5 dell'ADR 0004 cambia in: «nessun segreto verso kagent e nessun
   permesso su Kubernetes; di kagent usa solo identità, sandbox, processi, file e lettura delle policy di uscita».
3. **Go per il ponte.**
4. **Il server di GitHub come prima estensione,** con un token creato da Sossio.

Sossio ha chiesto il 2026-12-19, commentando la proposta, di aggiungere i servizi del cluster ammessi da una lista
dell'installazione e il comando per riapplicare uno statuto: «Sì, aggiorna l'ADR con entrambe le aggiunte». Sono
parte di ciò che ha accettato.

Non copre i permessi che si chiedono a parte: cambiare la configurazione di kagent su `kagent-prova` (2.7a), pubblicare
un'immagine e usare il token di GitHub (2.7f). Non copre nemmeno le domande aperte.

## Conseguenze

- L'ADR 0004 ha una modifica datata per il vincolo 5.
- `kompany.kagent` aggiunge il client gRPC di sandbox, processi e file, con un fake nelle prove, e gli oggetti
  `SandboxTemplate` ed `EgressPolicy`. Il `Role` di `runs` si allarga a questi due tipi.
- La configurazione aggiunge la lista delle origini interne, facoltativa, e i namespace di kagent, Substrate e Kompany,
  obbligatori.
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
| 2.7a | Verifiche su un kagent di prova: un agente senza intestazione è rifiutato in `trusted-proxy` e accettato in `insecure`; il JWT senza firma del core funziona; il runtime degli agenti e `ResolveAgentIdentity` continuano a funzionare; cosa arriva al guest; `CreateSandbox` ripetuta; un'uscita `http` verso un servizio del cluster, e verso kagent con un altro nome, in `http` e in `https`. Cambia la configurazione di kagent: serve il permesso di Sossio |
| 2.7b | Manifest: schema, validazione, catalogo, API, «cosa cambia»; la lista delle origini interne |
| 2.7c | Il ponte in Go, con le sue prove contro un server MCP finto, e la sua CI |
| 2.7d | `runs` scrive e controlla `SandboxTemplate` ed `EgressPolicy`; il controllo `kagent_open`; il comando per riapplicare |
| 2.7e | L'esecutore in `kompany mcp`, con un fake di kagent; prove di concorrenza sulla sandbox |
| 2.7f | La suite su un kagent vero, a richiesta e mai in CI: agente, ammissione, ponte, GitHub. Pubblica un'immagine e usa un token: servono due permessi di Sossio |

Se il 2.7a smentisce uno dei fatti letti nel sorgente, l'ADR torna in discussione prima del 2.7b.

## Domande aperte

Nessuna blocca il 2.7b–2.7e.

- **Aprire il sito che un agente sta sviluppando** (requisito di Sossio, 2026-12-19): si decide dopo il 2.7, con un ADR suo.
  Il sito gira nella sandbox dell'agente, che un'estensione non raggiunge. Due strade, che si completano:
  - **un browser nell'immagine dell'harness,** che kagent lascia sostituire: l'agente apre il proprio `localhost` mentre
    sviluppa, senza uscire dalla sandbox. Da verificare che il modello riesca a guardare una foto;
  - **un'estensione browser su un'anteprima nel cluster,** ammessa dalla lista delle origini interne: serve alla verifica
    finale, anche da parte di un altro agente. Chiede di ammettere le immagini nelle risposte, oggi `unsupported_content`.
- **Gli strumenti che scrivono:** l'esito sconosciuto di una chiamata interrotta e l'approvazione registrata.
- **Permessi per metodo nell'API di kagent:** proporli a monte toglierebbe al processo `mcp` poteri che non usa.
- **Chi firma i pacchetti** e come si verifica: con il catalogo pubblico (domanda 1 dell'ADR 0011 di gllLab).
- **Disinstallare un'estensione** e ritirare una versione dal catalogo.

## Modifiche

### 2026-12-19: i risultati del 2.7a

Prove su `kagent-prova` (kagent 1.0.2), con il permesso di Sossio («Sì, procedi»). Alla fine kagent è tornato alla
configurazione di prima e gli oggetti di prova sono stati cancellati.

**Confermati:**

- **In `insecure` il `bash` di un agente usa l'API di kagent come amministratore:** senza intestazione elenca agenti e
  sessioni, crea una sandbox di un altro modello e ci avvia processi. Da quella sandbox la credenziale dell'estensione si
  aggiunge alle sue richieste, se portano l'intestazione. L'ammissione di Kompany si salta tutta.
- **In `trusted-proxy` la stessa strada è chiusa:** senza intestazione 401. Con un JWT inventato dall'agente il gateway lo
  sostituisce con quello dell'attore: l'agente vede solo sé stesso e la sandbox è negata. Non cambiano nulla `x-user-id`,
  `x-agent-name`, `x-forwarded-user`.
- **Il JWT senza firma del core funziona;** kagent rifiuta solo quelli scaduti, senza `sub` o non JWT.
- **In `trusted-proxy` l'agente, lo strumento MCP e `ResolveAgentIdentity` funzionano;** le revisioni di `pm` e `sosia`
  non sono cambiate.
- **`CreateSandbox` è idempotente** sullo stesso `request_id`; con dati diversi risponde `request_id was used for
  different input`.
- **Un'uscita `http` verso un servizio del cluster funziona** e il gateway aggiunge la credenziale solo se la richiesta
  porta già l'intestazione: il ponte deve mandare un segnaposto.
- **Un altro nome `https` per kagent non funziona** (503).
- **Dalla sandbox il token del chiamante non si legge:** il guest è il processo 1, e la sua memoria è negata anche a `root`
  nella sandbox; nessun altro processo contiene il token. Non è dimostrato che il token non arrivi al guest.

**Nuovi:**

- **kagent in `trusted-proxy` accetta anche un JWT con firma inventata o senza scadenza.** La sostituzione del gateway è
  quindi l'unica difesa: chi arriva all'API per un'altra strada si presenta come vuole.
- **Un altro nome `http` per kagent funziona:** un servizio `ExternalName` in un namespace di prova portava all'API di
  kagent. Il controllo dell'ADR guarda il nome e il namespace, quindi non lo vede, e lo stesso vale per un servizio con
  endpoint scritti a mano. Il rischio c'è solo se qualcuno può creare servizi in un namespace della lista.
- **Nella sandbox di un'immagine qualunque i processi girano come `root`** in `/data/workspace`: il ponte deve scegliere
  un utente non privilegiato, l'immagine non lo garantisce.

**Da decidere prima del 2.7d**, che scrive le uscite: come si esclude un servizio che porta a kagent. Le strade viste sono
tre: `runs` legge il `Service` e rifiuta `ExternalName` e i servizi senza selettore; una NetworkPolicy su kagent che non
accetta il gateway se non verso il proprio indirizzo; proporre a monte la verifica della firma. Non blocca il 2.7b e il 2.7c.

### 2026-12-19: un servizio che porta a kagent

Decisione di Sossio sul punto aperto dal 2.7a: «Runs legge il Service».

- **`runs` legge il `Service` di ogni origine interna** prima di scrivere l'`EgressPolicy`, a ogni dispiegamento.
  Rifiuta un `ExternalName` e un servizio senza selettore, i due modi visti di portare un nome altrove. Il codice è
  `origin_not_allowed`, come per un'origine fuori dalla lista.
- **Il permesso è solo `get` sui `services`,** e solo nei namespace della lista: un `Role` per namespace, scritto da chi
  installa insieme alla lista.
- **Limite:** un servizio cambiato dopo il controllo si vede al dispiegamento successivo. Il processo `mcp`, che non ha
  permessi su Kubernetes (vincolo 5 dell'ADR 0004), non lo ricontrolla a ogni chiamata. In quella finestra un'estensione
  potrebbe arrivare a kagent con un'identità inventata: chiudere davvero la strada spetta a chi può creare servizi nei
  namespace della lista.
- Il resto del 2.7d non cambia.

### 2026-12-19: un modello per versione

Decisione di Sossio, il 2026-12-19: «Confermo, un modello per versione».

- **Cosa cambia.** Il testo di «Cosa scrive il core su kagent» dice che modello e policy sono «per organizzazione ed
  estensione». Il nome di `SandboxTemplate` ed `EgressPolicy` comprende invece anche la **versione** dell'estensione:
  `organizzazione/estensione/versione`.
- **Perché.** La versione nuova si prepara accanto a quella in vigore: se kagent la rifiuta, l'altra continua a funzionare.
  Con un nome per estensione, scrivere la versione nuova cambierebbe l'oggetto che la versione in vigore sta usando. Una
  versione del catalogo è immutabile, quindi anche il contenuto di un nome non cambia.
- **Il `Secret` non cambia:** resta uno per organizzazione ed estensione, senza la versione, così chi installa lo scrive
  una volta sola e non a ogni aggiornamento.
- **Pulizia.** I modelli e le policy dell'organizzazione che la versione non usa si cancellano **dopo** che è entrata in
  vigore, modelli prima e policy poi, perché la versione precedente ne ha bisogno finché resta in vigore. Un errore nella
  pulizia non cambia l'esito: si registra un avviso e li cancella il dispiegamento successivo. Se un'approvazione più
  nuova ha già sostituito la versione, non si cancella nulla.

### 2026-12-24: la chiamata di controllo

Decisione di Sossio, il 2026-12-24, sulla proposta del 2026-12-19: «Accetto, procedi». Chiude ciò che «Cosa scrive il core su
kagent» lasciava aperto sulla chiamata di controllo in una sandbox.

- **Identità:** `runs` si presenta come il core, `iss: kompany` e `sub: core`. In kagent 1.0.2 chi raggiunge la porta si presenta
  come vuole, quindi una seconda identità non proteggerebbe nulla. `runs` cancella solo la sandbox che ha appena creato.
- **Durata:** la sandbox si cancella subito dopo il controllo, anche in caso di errore. Come rete ha una scadenza: il tempo
  massimo del manifest più 5 minuti. Una cancellazione fallita è un avviso nel log e non cambia l'esito.
- **Il `request_id` è casuale a ogni tentativo.** kagent non ricrea una sandbox cancellata con lo stesso `request_id`, e la
  riprova del proprietario riporta a zero il conto dei tentativi: un identificativo calcolato si ripeterebbe e bloccherebbe il
  dispiegamento.
- **Codici.** kagent che non risponde o non ha posto rimanda il tentativo, come per gli altri oggetti. Gli altri casi rifiutano la
  versione, e il proprietario può riprovare:

  | Codice | Vuol dire |
  |---|---|
  | `extension_failed` | il server o il ponte non parte, si chiude o risponde male; anche se nell'immagine manca il ponte |
  | `extension_timeout` | il server non elenca gli strumenti entro il tempo massimo del manifest |
  | `extension_changed` | uno strumento del manifest manca o ha descrizione o schema diversi |

  `extension_timeout` è nuovo: `tool_timeout` direbbe che è scaduto uno strumento, e qui non se ne chiama nessuno. Il messaggio
  dice estensione, versione e strumenti; ciò che il server scrive su stderr va solo nel log, perché non è fidato (vincolo 5).
- **Gli strumenti in più si ignorano,** e i loro nomi vanno nel log. Un agente non parla mai con il server: il core ammette solo gli
  strumenti del catalogo e il ponte chiama solo quello approvato. Rifiutarli escluderebbe i server che hanno strumenti di
  scrittura e non sanno spegnerli, perché per ora il manifest non può dichiararli.
- **Il ponte ha un comando in più,** `kompany-bridge check <file>`: confronta tutti gli strumenti del manifest e non ne chiama
  nessuno.
- **La revisione salvata è la `prepared_revision` della sandbox controllata,** cioè proprio quella verificata. Lo stato di un
  `SandboxTemplate` non la contiene. Il controllo si ripete a ogni dispiegamento, una sandbox per estensione.
- **Letto nei sorgenti, non provato:** il comportamento di kagent `v1.0.2` e del suo guest. Lo prova il 2.7f su un kagent vero. Il
  tempo che il controllo aggiunge a un dispiegamento non è misurato.

### 2026-12-24: l'esecutore

Decisione di Sossio, il 2026-12-24, su una proposta dello stesso giorno: «Accetto, procedi». Leggendo i sorgenti di kagent
`v1.0.2` sono emersi quattro punti che «Una chiamata» non diceva o diceva diversamente.

- **Si controlla anche l'elenco delle policy del modello.** Una sandbox prende le uscite dalle policy elencate nel suo
  `SandboxTemplate`, e quell'elenco non entra nella revisione: chi ne aggiunge una apre altri siti, anche alle sandbox già
  accese, con la revisione e l'`EgressPolicy` del core intatte. A ogni chiamata `mcp` pretende che il modello elenchi le sole
  policy attese, altrimenti `extension_changed`. kagent 1.0.2 non sa leggere un modello da solo, quindi si legge l'elenco dei
  modelli del namespace: costa in proporzione a quante estensioni sono installate. Il vincolo 5 dell'ADR 0004 si allarga di
  questa lettura.
- **Si esegue solo ciò che ha controllato il dispiegamento in vigore,** per la versione che lo statuto approvato indica. Se
  non coincidono, perché la versione nuova è ancora in preparazione o è stata rifiutata, la risposta è `tool_unavailable`, che si
  riprova. Durante un aggiornamento gli strumenti di quell'estensione si fermano. Scartato eseguire intanto la versione vecchia:
  il proprietario l'ha appena sostituita, magari perché difettosa.
- **Due prime chiamate insieme:** mentre una crea la sandbox, kagent risponde `ABORTED` all'altra, non la stessa sandbox. Il core
  ripete `CreateSandbox` con lo stesso `request_id` finché c'è tempo. È l'unica operazione che ripete, perché è idempotente:
  `StartProcess` non si ripete mai.
- **Tempo.** kagent smette di aspettare il server MCP del core dopo il `timeout` del `RemoteMCPServer`, 30 secondi se non è
  scritto. L'installazione lo dichiara al core in una variabile obbligatoria, e il core risponde sempre prima. La preparazione ha
  il tempo che resta tolto quello del manifest; se non basta la risposta è `extension_unreachable`, e la chiamata dopo continua la
  stessa creazione. `kompany mcp` non parte se il tempo massimo delle estensioni non lascia almeno 7 secondi.
- **Posti.** Le esecuzioni hanno 20 posti loro, separati dai thread che servono le altre richieste: altrimenti dieci strumenti
  lenti fermerebbero anche `tools/list`. Se sono tutti presi la risposta è subito `extension_unreachable`.

Conseguenze:

- `kompany mcp` chiede anche le variabili delle estensioni, perché ricontrolla le origini a ogni chiamata.
- **Il modello sa cosa manca:** se una risposta ha testi e altri contenuti, lo dice un testo in più.
- **Se lo strumento può essere già partito** quando kagent smette di rispondere, o il tempo finisce, il messaggio dice di
  controllare prima di riprovare: un «riprova» secco farebbe ripetere un'azione forse già riuscita.
- **Il file della richiesta** ha un nome casuale e resta nella sandbox fino alla scadenza, leggibile solo da `root`: il guest non sa
  cancellare un file. Contiene gli argomenti della chiamata, e la sandbox è di una sola sessione.
- **Una risposta oltre circa 4 MiB è `response_too_large`** anche se l'installazione ne concede di più: il guest la manda in un
  solo messaggio, e kagent non ne accetta di più grandi.
- **Limite:** una modifica fra il controllo e la chiamata non si vede, e kagent applica una policy cambiata con un ritardo.
- **Letto nei sorgenti, non provato:** lo prova il 2.7f.

### 2026-12-24: la prova su un kagent vero (2.7f, parti 1 e 2)

Permesso di Sossio del 2026-12-24 («Accetto, procedi») sulla proposta per il 2.7f: una macchina nuova, `kompany-prova`, con
k3s 1.37.3 e kagent 1.1.1 in `trusted-proxy`. **Nessuna immagine pubblicata,** al contrario di quanto diceva il piano: un
registro dentro la macchina basta. Il token di GitHub è la parte 3 e chiede un permesso a parte. Come si installa davvero
Kompany resta da progettare: i file in `cluster/` servono solo alla prova.

**Provati**, con un modello e un'origine finti. Tolta la difesa, le verifiche segnate con * sono state viste fallire:

- Lo statuto approvato diventa agenti pronti, e l'agente vede solo gli strumenti concessi.
- Il token `ES384` di kagent 1.1 è accettato.
- La chiamata attraversa ammissione, sandbox e ponte, e torna. La prima di una sessione dura circa 4 secondi, come le altre,
  sui 30 che kagent aspetta.
- Due chiamate insieme usano una sandbox sola; un'altra sessione ne ha un'altra.
- La credenziale arriva all'origine e nella sandbox non si trova: né nei file, né nell'ambiente dei processi. La memoria del
  guest e del ponte è negata al server, che pure gira con lo stesso utente e legge la propria.
- La sandbox apre solo l'origine del manifest: non il modello, non internet, non kagent, non `mcp`.
- Il `bash` di un agente non usa le sandbox di kagent, nemmeno con un token fatto come quello del core.
- Il `bash` di un agente **raggiunge** `mcp` con l'identità dell'agente, saltando l'elenco degli strumenti. Lo ferma
  l'ammissione: `tool_not_granted`*, `cap_reached`*.
- Uno strumento tolto sparisce subito anche dalle sessioni aperte, prima del dispiegamento.
- Un pod estraneo non raggiunge né kagent* né `mcp`*, grazie alle NetworkPolicy.
- Con kagent in `insecure`, `runs` e `mcp` non partono, e un `runs` già acceso rifiuta il dispiegamento: `kagent_open`.
- Il server ufficiale di GitHub 2.4.2 supera il controllo degli strumenti, senza token e senza chiamate.

**Correzioni a ciò che era scritto qui sopra:**

- **I processi di una sandbox girano con l'utente dell'immagine,** non sempre come `root`. E `root` lì non ha la capacità di
  cambiare utente, quindi il ponte non può lasciarlo. **Un'immagine che gira come `root` è rifiutata** con
  `extension_failed`: l'immagine di un'estensione deve dichiarare un utente non privilegiato. Quella ufficiale di GitHub gira
  come `root`, quindi la nostra derivata lo cambia. `SandboxTemplate` non permette di chiedere capacità in più.
- **Il file della richiesta** lo può quindi leggere anche il server, non solo `root`. Contiene gli argomenti di chiamate della
  stessa sessione alla stessa estensione, e nessun segreto.

**Conseguenze per chi installa:**

- **`config.sandboxes.guestImage` va scritto:** kagent lo lascia vuoto, e allora nessuna sandbox è mai pronta. Il
  dispiegamento finisce in `kagent_not_ready`, e il motivo sta solo nei log di kagent.
- **I posti si esauriscono in fretta:** ogni sessione tiene una sandbox per estensione fino a un'ora, con i valori di kagent
  1 CPU e 1 GiB ciascuna. Senza posto la risposta è `extension_unreachable`, che si riprova. Si regola con
  `config.sandboxes`; cancellare la sandbox a fine ciclo resta il rimedio previsto.

**Non provati:** una chiamata vera a GitHub (parte 3), gli harness `claude` e `codex`, più nodi, una risposta vicina ai
4 MiB, kagent che si riavvia durante una chiamata.
