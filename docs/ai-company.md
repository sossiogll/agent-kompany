# ai-company

Una bacheca di task per gli agenti di un'organizzazione, vista come una piccola azienda: ha una missione, degli obiettivi con un responsabile, un organigramma e un ufficio in 3D dove si vede chi lavora. Scrivi un task (titolo e descrizione in markdown), lo assegni a un agente, confermi quello che propone e trovi i documenti nel task. Organizzazioni, permessi e agenti si gestiscono dall'app; i dati stanno in database SQLite, uno per organizzazione (vedi [Dove stanno i dati](#dove-stanno-i-dati)).

## Avvio

Serve Node 24, che sta sotto nvm: se `node` non è nel PATH, aggiungi `~/.nvm/versions/node/v24.13.0/bin`.

```bash
cd app
npm install      # la prima volta: installa anche le dipendenze di ../web (postinstall)
npm start        # build dell'app React in web/dist, poi i servizi
```

Al primo avvio, finché non c'è nessun utente, il terminale stampa il link `http://127.0.0.1:4700/crea-proprietario?codice=…`: aprilo per creare il proprietario (vedi [Accesso](#accesso)).

Da spento non succede nulla e non si consuma nulla. Ctrl-C ferma la coda e termina gli agenti in corso: il task che stava lavorando resta con l'errore e si può rilanciare con «Riprova». I giri in coda e non ancora partiti (una conferma, «Chiedi modifiche», «Riprova», un task appena assegnato) restano scritti nel task: al riavvio ripartono da soli con la loro fase, o aspettano senza errore se l'agente è disattivato.

Variabili utili: `AI_COMPANY_PORT` (porta, 4700), `AI_COMPANY_DATA` (cartella dati, vedi [Dove stanno i dati](#dove-stanno-i-dati)), `AI_COMPANY_CODICE_AVVIO` (il codice del link per creare il proprietario, almeno 32 caratteri; di base se ne genera uno a ogni avvio, vedi [Accesso](#accesso)), `AI_COMPANY_ROOT` (cartella dei file vecchi da importare, per le prove), `AI_COMPANY_DB` (il database unico di prima, sorgente del passaggio, per le prove), `AI_COMPANY_HOSTS` (host in più ammessi, separati da virgola, per chi la mette dietro un proxy; vedi [Accesso](#accesso)), `AI_COMPANY_PLUGIN_COPIES` (cartella delle copie dei plugin, per le prove), `CLAUDE_BIN` (percorso di `claude`, di solito `~/.local/bin/claude`), `CODEX_BIN` (percorso di `codex`, per i dipendenti GPT: vedi [AI collegate: Claude e GPT](#ai-collegate-claude-e-gpt)).

## App per il Mac

La cartella `desktop` è un'app Electron che fa partire il server da sola o si collega a un server già acceso, con l'icona nella barra dei menu e le notifiche dei task che aspettano te e delle uscite social da pubblicare.

**Fare il `.dmg`** (solo Mac con Apple Silicon):

```bash
cd app && npm install        # se non l'hai già fatto: serve anche per web
cd ../desktop
npm install                  # la prima volta
npm run prepara              # build di web, copia del server in build/ con le sole dipendenze di produzione
npm run dist                 # → dist/ai-company-1.0.0-arm64.dmg
```

Il `.dmg` pesa circa 130 MB. Dentro c'è tutto: Electron, il server (in `Contents/Resources/server`) e la bacheca già costruita (`Contents/Resources/web`). `build/` e `dist/` non vanno in git. Per provare l'app impacchettata prima di installarla: `AI_COMPANY_APP=dist/mac-arm64/ai-company.app/Contents/MacOS/ai-company npm run prova` (cartelle temporanee, mai i tuoi dati).

**Il primo avvio**: apri il `.dmg` e trascina ai-company in Applicazioni. Il pacchetto ha solo una firma ad-hoc: niente certificato Developer ID e niente notarizzazione di Apple.

- Sul Mac dove l'hai costruito si apre con il doppio clic.
- Su un altro Mac (scaricato, da AirDrop, da una chiavetta) macOS la blocca la prima volta: tasto destro sull'app → Apri → Apri. Da macOS 15 questo non basta più: prova ad aprirla, poi Impostazioni di Sistema → Privacy e sicurezza → «Apri comunque».

Alla prima apertura si aprono anche le Impostazioni dell'app, per scegliere il repository del sito, cioè la cartella di `bg_qr-codes` (si può fare anche dopo).

**Le due modalità**, da Impostazioni dell'app (nel menu della barra):

- **Questo Mac**: l'app avvia il server per conto suo, su `127.0.0.1` e una porta libera scelta dal sistema (non la 4700), e lo spegne quando esci. Serve almeno una delle due AI, `claude` o `codex` (vedi [AI collegate: Claude e GPT](#ai-collegate-claude-e-gpt)): l'app le cerca nel PATH della tua shell di login e nei posti di sempre; se non trova quella che ti serve, indichi il percorso nelle impostazioni (`CLAUDE_BIN`, `CODEX_BIN`). Serve anche `node` nel PATH di login (per esempio quello di nvm o di Homebrew): dentro l'app il server gira con Electron, e lo sviluppatore (npm, lo strumento `pagina`), il browser degli agenti e lo strumento `cervello` partono con quel `node`, che l'app passa al server in `AI_COMPANY_NODE`. Senza `node` il server parte lo stesso, l'app lo avvisa e le impostazioni dicono «Non trovo node»: lo sviluppatore e il browser degli agenti si fermano con un errore che nomina `AI_COMPANY_NODE`, gli altri agenti lavorano (senza lo strumento `cervello`, vedi [Cervello](#cervello)). Il repository del sito serve agli agenti che leggono il sito o lavorano sul tema; senza, il resto funziona. Al primo avvio la finestra apre «Crea il proprietario» (vedi [Accesso](#accesso)).
- **Un server**: l'app apre la bacheca di un server già acceso altrove, all'indirizzo che scrivi (`https://…`; `http://127.0.0.1:<porta>` e `http://localhost:<porta>` solo per prova). Nessun server parte sul Mac, e uscendo dall'app quel server resta acceso.

Chiudere la finestra la nasconde: l'app resta nella barra dei menu, con quanti agenti lavorano e quanti task aspettano te, e le notifiche continuano. «Esci» dalla barra (o Cmd+Q) spegne il server di questo Mac; se ci sono giri in corso chiede prima conferma, e i giri interrotti si possono riprovare. L'uscita dura al più 22 secondi: il server ha 20 secondi per chiudersi in ordine, poi l'app lo ferma e dopo altri 2 lo uccide (SIGKILL). Nelle impostazioni c'è anche «Avvia al login»: la casella dice quello che dice il sistema, quindi se lo spegni da Impostazioni di Sistema → Generali → Elementi login la casella lo mostra spento. Aperta dal login, l'app resta nella barra dei menu senza mostrare la finestra (si apre da «Apri ai-company»); un errore all'avvio la mostra comunque.

Se la pagina della finestra si chiude all'improvviso (il suo processo muore), al posto di una finestra bianca c'è la pagina d'errore con «Riprova»: se il server di questo Mac risponde ancora, «Riprova» riapre la pagina senza spegnerlo (i giri continuano); altrimenti lo riavvia.

**Dove stanno dati e impostazioni**:

- i dati del server (organizzazioni, task, utenti) nella stessa cartella di `npm start`, `~/Library/Application Support/ai-company` (vedi [Dove stanno i dati](#dove-stanno-i-dati)). Quindi l'app con «Questo Mac» e `npm start` non avviano due server insieme: se `npm start` è già acceso, l'app si collega a lui (la sua porta sta in `in-uso.pid`) invece di avviarne un altro; se invece è acceso il server dell'app, `npm start` trova la cartella occupata e lo dice;
- le impostazioni dell'app in `~/Library/Application Support/ai-company-app/impostazioni.json`, insieme alla cache di Electron. Cancellare quella cartella riporta l'app al primo avvio senza toccare i dati;
- il log del server di «Questo Mac» in `~/Library/Logs/ai-company-app/server.log` (si apre anche con Console.app), con una riga `--- … avvio del server ---` a ogni avvio. Le righe sono le stesse del terminale di `npm start`, senza colori e senza quelle con un segreto (il link `chiave=`, il codice di «Crea il proprietario»). Oltre 5 MB il file diventa `server.log.1` (una sola copia, quella di prima si perde) e si ricomincia. `AI_COMPANY_LOGS` sposta la cartella (lo usano le prove).

**Il telefono**: niente app da installare dallo store. Quando ci sarà un server raggiungibile in HTTPS (modalità «Un server»), apri il suo indirizzo nel browser del telefono e aggiungi la pagina alla schermata Home (Safari: Condividi → Aggiungi alla schermata Home; Chrome: menu → Installa app). Il server di «Questo Mac» ascolta solo su `127.0.0.1`, quindi il telefono non lo raggiunge.

**Limiti noti dell'app impacchettata**:

- dentro il pacchetto la radice di ai-company (`AI_ROOT`) è `ai-company.app/Contents/Resources`, la cartella che contiene `server/`. Il server la usa solo in lettura: per importare i file vecchi, dove non trova nulla, e come cartella vietata agli agenti. Il database di prima non c'è: chi viene da `npm start` ha i dati già nella cartella dati, che l'app usa così com'è;
- `npm run prepara` copia nel pacchetto solo i file di `app` tracciati da git (senza `test/` e `coverage/`): un `.env`, un log o una cartella `data/` locali non finiscono nel `.dmg`. Ogni file nuovo sotto `app/` (fuori da `test/`) va aggiunto a git prima di fare il pacchetto; `npm run prepara` si ferma e li elenca se ne manca uno. La bacheca di `web/` invece si costruisce dalla cartella com'è;
- la prova del pacchetto (`AI_COMPANY_APP=… npm run prova`) copre primo avvio, «Crea il proprietario», il `node` passato al server, il log su disco, impostazioni e uscita. I giri degli agenti lanciati dall'app impacchettata non sono ancora provati.

## Accesso

La bacheca si apre con un account: email e password. La chiave unica di prima non c'è più: il file `~/.config/ai-company/chiave` può restare dov'è, ma nessuno lo legge.

- **Primo avvio**: finché non c'è nessun utente, il terminale stampa `Crea il proprietario: http://127.0.0.1:4700/crea-proprietario?codice=…`. Aprilo, scegli nome, email e password (almeno 12 caratteri) e sei dentro come proprietario. Il codice vale finché il proprietario non esiste e si stampa solo allora; riavviando senza averlo creato ne esce uno nuovo, salvo che `AI_COMPANY_CODICE_AVVIO` lo fissi (almeno 32 caratteri), come fa l'app del Mac. Il link non va incollato in chat o ticket.
- **Chi c'è dopo**: il proprietario è uno solo e vede ogni organizzazione. Gli altri entrano con un invito e hanno un ruolo **per organizzazione**:
  - **Lettore**: guarda bacheca, task, agenti, documenti, pubblicazioni e Azienda (in sola lettura).
  - **Membro**: in più crea, sposta, conferma e ferma i task, e crea, modifica e segna pubblicate le uscite social.
  - **Amministratore**: in più gestisce agenti, azienda, impostazioni e persone dell'organizzazione.
  - **Proprietario**: in più crea le organizzazioni e dà il link per la password agli altri.
- **Inviti**: da *Persone* (solo amministratori) scrivi l'email e scegli il ruolo, poi «Crea il link» e lo mandi tu, a mano: l'app non spedisce email. Il link si vede solo in quel momento (per riaverlo, annulla l'invito e creane un altro), vale 7 giorni e una volta sola. Il link comincia con l'indirizzo da cui l'amministratore ha aperto la bacheca: se tu lavori su `127.0.0.1` e l'invitato passa dal proxy, nel messaggio metti l'indirizzo del proxy (stesso percorso `/invito/…`). Chi lo apre sceglie nome e password. Se l'email ha già un account non sceglie niente: entra con la sua password (o con la sessione già aperta di quell'account) e nome e password restano quelli; con la sessione di un altro utente il link dà 403, prima si esce. Se il suo nome è uguale a quello di un agente dell'organizzazione, la pagina lo dice: lo cambia da *Account* e riapre il link. Sempre da *Persone* si cambia un ruolo o si toglie una persona dall'organizzazione.
- **Password dimenticata**: il proprietario, da *Persone*, dà un «Link per la password» a un altro utente. Per il proprietario stesso, dal terminale del server:

  ```bash
  cd app
  npm run password -- alessandro@example.com
  ```

  stampa un percorso `/invito/…` da aprire sull'indirizzo della bacheca (7 giorni, una volta sola). Scrive direttamente in `sistema.sqlite`, anche a server acceso. Lancialo con lo stesso `AI_COMPANY_DATA` del server (per esempio `AI_COMPANY_DATA=/percorso/dati npm run password -- …`): con un'altra cartella dati scrive in un altro `sistema.sqlite` e risponde «Nessun utente con questa email».
- **Sessione**: un cookie `ai_company_sessione` (HttpOnly, SameSite=Strict), valido 30 giorni senza uso: ogni volta che la bacheca si usa riparte da 30 giorni. «Esci» chiude questo browser; *Account* → «Esci da tutti i dispositivi» li chiude tutti, e cambiare la password chiude le altre sessioni. Cinque password sbagliate per la stessa email in 15 minuti la bloccano per altri 15. Il limite è per email, non per indirizzo: chi prova tante email diverse non si ferma, quindi dietro un proxy pubblico serve anche un limite delle richieste nel proxy.
- **Più persone, dietro un proxy**: di base il server risponde solo su `127.0.0.1` e `localhost`. Per un altro indirizzo (per esempio `bacheca.esempio.it`, con HTTPS) mettilo in `AI_COMPANY_HOSTS`; l'host deve coincidere con l'intestazione `Host` che il proxy inoltra, porta compresa se la manda (altrimenti la risposta è «Host non ammesso»). Il cookie ha l'attributo `Secure` su ogni host tranne `127.0.0.1` e `localhost`.
- **Provarla da fuori con un tunnel Cloudflare** (senza dominio, senza installare nulla sul server): con `npm start` acceso sulla 4700, in un altro terminale lancia `cloudflared tunnel --url http://127.0.0.1:4700`. Cloudflared stampa un indirizzo `https://<parole-a-caso>.trycloudflare.com`. Riavvia il server con quell'host (senza `https://`): `cd app && AI_COMPANY_HOSTS=<parole-a-caso>.trycloudflare.com npm start`. Senza questo passo l'indirizzo risponde `{"error":"Host non ammesso"}` (403). Poi apri l'indirizzo del tunnel nel browser: gli inviti usano l'indirizzo da cui li crei, quindi crealo da lì. Il link «Crea il proprietario» stampato nel terminale comincia con `http://127.0.0.1:4700`: per aprirlo dal tunnel sostituisci quella parte con l'indirizzo del tunnel e tieni `/crea-proprietario?codice=…`. Il tunnel veloce cambia indirizzo a ogni riavvio di cloudflared, quindi `AI_COMPANY_HOSTS` va aggiornata e il server riavviato; per un indirizzo fisso serve un tunnel con nome su un dominio tuo. Chi conosce l'indirizzo raggiunge la pagina di login: tienilo acceso solo il tempo che serve.
- Il cookie vale per `127.0.0.1` e il browser lo manda a **ogni porta** di `127.0.0.1`: un altro server di sviluppo acceso in locale lo vede nell'intestazione `Cookie`. Non tenere accesi server locali di cui non ti fidi mentre usi la bacheca, oppure aprila in un profilo del browser a parte.
- Gli agenti non vedono nulla di tutto questo: la home è chiusa alla loro shell e `~/.config/ai-company` non si può dare come credenziale.

## Cosa si fa dall'app

L'aspetto è quello chiaro ed essenziale delle bozze approvate (stile A, `docs/superpowers/specs/bozze/2026-11-11-ridisegno/`): sidebar con le voci Dashboard, Tasks, Ufficio, Cervello, Dipendenti, Documenti, Pubblicazioni e Impostazioni e con la squadra, carattere Inter servito dall'app, icone Lucide, ogni pagina usabile anche sul telefono.

- **Dashboard**: in cima la missione, gli obiettivi attivi e l'ultimo punto della situazione; poi al lavoro, da confermare, speso del mese e task fatti; i task per colonna e la spesa degli ultimi 14 giorni come scene 3D che seguono il mouse; squadra, ultimi task e numeri del mese. Si aggiorna dal vivo; con «riduci movimento» del sistema resta ferma. Da qui si ferma e si riprende l'azienda (vedi Azienda): fermarla chiede conferma, riprendere no.
- **Ufficio**: l'azienda vista dall'alto in 3D, con una scrivania per agente, la sala riunioni, la lavagna, la libreria del Cervello e la macchinetta del caffè. Ogni agente ha il suo personaggio con il nome sopra. Chi lavora sta alla scrivania e ha un fumetto con l'ultima riga del diario; chi è in coda aspetta in piedi con «…»; chi aspetta te alza la mano con «!»; chi è libero va a prendere il caffè; la scrivania di un agente disattivato è vuota e grigia; con l'azienda in pausa tutti stanno in sala riunioni. La lavagna mostra la missione e gli obiettivi, lo schermo della sala l'ultimo punto della situazione. Fra la lavagna e il caffè c'è la libreria del Cervello: un libro per nota, del colore del suo argomento, e quelli da rivedere sporgono un poco; sopra, l'etichetta «Cervello» con quante note sono da rivedere. Si gira e si avvicina la vista col mouse o con le dita, un clic su un agente apre la sua pagina, uno sulla libreria il Cervello (sulla coda «Da rivedere», se ce ne sono). Accanto al 3D c'è l'elenco degli agenti con il loro stato e, in fondo, il Cervello con le sue note, per chi non vede il 3D o usa un lettore di schermo. Con «riduci movimento» del sistema i personaggi stanno fermi.
- **Azienda**:
  - **Missione e obiettivi**: la missione è un testo in markdown (al più 4 000 caratteri). Gli obiettivi (al più 12) hanno titolo, descrizione, scadenza facoltativa, un traguardo numerico facoltativo, per chi sono (tutti gli agenti o una scelta), un responsabile, la cadenza del punto della situazione e uno stato (attivo, in pausa o raggiunto). La missione e gli obiettivi attivi che riguardano un agente aprono il prompt di ogni suo giro, così sa per cosa lavora; con il traguardo c'è anche l'ultimo valore misurato. Sotto il modulo ogni obiettivo si legge con la barra verso il traguardo, il responsabile, il prossimo punto e i resoconti (vedi [Organigramma e obiettivi](#organigramma-e-obiettivi)).
  - **Pausa**: un pulsante, non un interruttore. «Ferma l'azienda», dopo la conferma, interrompe i giri in corso (il task va in errore «Fermato: l'azienda era in pausa», con «Riprova»), tiene in attesa i giri in coda e non lascia partire quelli nuovi. «Riprendi» fa ripartire la coda; «Riprendi e rilancia i fermati» rimette in coda anche i task fermati dalla pausa, davanti agli altri. La pausa resta salvata: dopo un riavvio l'azienda è ancora ferma. Si ferma e si riprende solo in Impostazioni › Azienda; sidebar e Dashboard mostrano «In pausa», e nella Dashboard l'etichetta porta lì.
- **Organigramma**: l'albero dell'azienda dall'alto, con la direzione in cima e sotto gli agenti, ognuno sotto chi decide su di lui (vedi [Organigramma e obiettivi](#organigramma-e-obiettivi)). Un clic su un agente apre la sua pagina.
- **Tasks**: le cinque colonne (Backlog, Da fare, In lavorazione, Da confermare, Fatto). Ogni task nuovo nasce nel Backlog e lì nessun agente ci lavora; trascinandolo in Da fare (o con «Sposta in Da fare») entra nella coda del suo agente, e un task da fare non ancora partito torna nel Backlog allo stesso modo. Un task che nessun agente sta lavorando si elimina in fondo al suo dettaglio, con la sua cartella; il ramo già importato e i giri nella spesa restano. Poi la striscia «Aspetta te» con i task da confermare, la ricerca nei titoli e nelle descrizioni. Un task nuovo ha titolo (al massimo 80 caratteri), «Assegna a» (un agente attivo o nessuno) e descrizione in markdown con l'anteprima; un `@Nome` nella descrizione è solo testo. Nel Backlog, e in Da fare finché non ha un agente, i tre campi si cambiano dal dettaglio. Poi il dettaglio del task a un indirizzo suo, la proposta da confermare, i documenti consegnati da leggere. Ogni giro mostra il costo a giro finito.
- **Dipendenti** (gli agenti; schede «Elenco» e «Organigramma»): lo stato di ogni agente (libero, al lavoro, in coda, aspetta te, disattivato), quanto ha speso questo mese, il task su cui lavora e il diario dei passi, aggiornato dal vivo. Dalla pagina dell'agente si disattiva, si riattiva e si rinomina (vedi [Rinominare un dipendente](#rinominare-un-dipendente)).
- **Documenti**: l'archivio dell'azienda, con i documenti dei dipendenti e quelli che carichi tu, in cartelle, con tag, ricerca, anteprima, modifica e download (vedi [Documenti](#documenti)).
- **Pubblicazioni**: i post social da pubblicare a mano, raggruppati per campagna e nel calendario, ognuno con una scheda per copiare testo e link, scaricare le grafiche e segnarlo pubblicato (vedi [Pubblicazioni](#pubblicazioni)).
- **Cervello**: le note dell'azienda, scritte dai dipendenti e riviste da te, che i dipendenti cercano con uno strumento invece di rileggere ogni volta task e indice (vedi [Cervello](#cervello)).
- **Impostazioni**: tre schede. **Generali**: nome e siti ammessi, uno per riga, che valgono per tutti gli agenti. Cartelle e credenziali non sono più dell'organizzazione: si danno a ogni agente, nei suoi permessi (all'aggiornamento quelle che c'erano sono passate a tutti gli agenti in lettura). L'identificativo si ricava dal nome e non cambia più. **Azienda**: pausa, missione e obiettivi (la vede anche chi non amministra: per lui Impostazioni porta lì). **Persone**: iscritti e inviti.
- **Agenti**: nome (diventa `@Nome`; si cambia con «Rinomina» dalla pagina dell'agente, vedi [Rinominare un dipendente](#rinominare-un-dipendente)), ruolo, uno o più plugin, le skill scelte fra quelle dei suoi plugin, il modello (Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.1 o il predefinito di Claude Code, passato a `claude --model`), istruzioni, i permessi (sotto), attivo sì/no. Un agente si elimina, in fondo al suo modulo, solo se non ha task in corso o in coda.
- **Sviluppatore**: un agente con «Sviluppo sul sito» acceso lavora sul tema del sito in una copia sua del ramo `website` (la cartella `repo` del task) e consegna un ramo. Il task segue due giri. Prima il piano: in «Da confermare» c'è il «Piano» in markdown, con «Dai il via» e «Chiedi modifiche». Dopo il via, la consegna: l'agente modifica la copia, prova le pagine sulla 8093 e fa un pacchetto git del ramo, che il programma porta nel repo vero come `agenti/<Nome>/<id-task>`. In «Fatto» il dettaglio mostra il ramo con il comando `git diff <base>..<ramo>` da copiare, i commit, i file con le righe aggiunte e tolte, il riassunto e, in un riquadro arancio, i file da guardare prima di lanciare build o test sul tuo Mac: quelli fuori dal tema e dai contenuti da migrare, quelli del tema che non sono contenuto (`package.json`, `tools/`, configurazioni del build, file che iniziano con un punto: passano solo `assets/`, `build/`, `inc/`, `parts/`, `patterns/`, `src/`, `styles/`, `templates/`, `functions.php`, `style.css`, `theme.json`), i link simbolici e i sottomoduli, e l'avviso «src/ cambiato ma build/ no» se il ramo porterebbe in rilascio il build vecchio. Il ramo non si fonde da solo: lo rileggi e lo porti in `website` tu. In «Fatto» il programma toglie la copia; se la consegna fallisce la copia resta per Riprova. **Non lanciare git dentro una copia dell'agente** (`tasks/<id>/repo`): config e hook di quel repo li ha scritti l'agente, e git li eseguirebbe sul tuo Mac fuori dal sandbox. Il ramo lo guardi dal repo vero, con il comando del dettaglio.
- **Cartelle in scrittura**: nei permessi di un agente (sviluppatore o no) una cartella del repository del sito (per esempio `.worktrees/website`) può essere in **scrittura**, con il ramo su cui deve stare (`website`); con i **siti locali** (per esempio `localhost:8090`) l'agente prova le pagine. Allora l'agente non lavora su una copia: in analisi legge la cartella, dopo la conferma ne modifica i file, e a fine consegna è il programma a fare un commit sul ramo, uno per cartella, a nome dell'agente, con il titolo del task (hook e firma spenti, solo i file dentro la cartella). Le modifiche si vedono subito sul sito che usa la cartella; nel dettaglio del task, in «Fatto», ci sono il commit da guardare con `git show <sha>` e i file cambiati. Il codice lo rileggi dopo e, se non va, annulli il commit con `git revert`. Lo sviluppatore con cartelle in scrittura non usa la 8093 né il pacchetto del ramo. L'agente non può usare git né scrivere nel `.git` della cartella. Il giro non parte se una cartella in scrittura è su un altro ramo; la consegna non parte se nel suo repository ci sono modifiche non salvate, che finirebbero nel commit dell'agente, né, per un piano scritto nelle cartelle, se l'agente non ne ha più. Un piano scritto quando lo sviluppatore lavorava sulla copia si conferma lo stesso: lo applica nelle cartelle e la copia si toglie. Due consegne sullo stesso repository vanno una alla volta. Se una consegna fallisce, le modifiche fatte fin lì restano nella cartella senza commit: guardale e salvale o annullale prima di riprovare.
- **Comandi per applicare**: una cartella in scrittura può avere dei comandi, uno per riga, che portano sul sito quello che l'agente cambia nei file quando il sito non li legge direttamente (per QRevely i contenuti di `migrazione/contenuti/`, che WordPress prende dal database: `docker compose --profile strumenti run --rm -T wpcli qrevely imposta-sito --applica` e `scripts/applica-contenuti.sh --applica`). Girano con `sh` nella cartella, fuori dal sandbox: nella consegna li lancia l'agente con lo strumento `applica` (per poi controllare le pagine con `pagina`), e dopo il commit li rilancia il programma. Nel dettaglio del task, sotto il commit, «Applicato sul sito» dice se sono andati e mostra l'uscita di ognuno; un comando che fallisce non toglie il commit, e il primo che fallisce ferma gli altri. I file che decidono cosa fanno sul Mac (lo script lanciato, i file passati con `-f`, il compose e il `.env` di docker compose, anche se non ci sono ancora) per l'agente sono in sola lettura, e prima di ogni lancio il programma controlla che siano quelli di inizio consegna: se no, i comandi non partono. Il codice che i comandi eseguono dentro un container (per esempio il PHP di `migrazione/`) resta modificabile dall'agente: è parte del lavoro da applicare, e quel container ha la rete. All'agente si chiede di non forzare quello che un comando non applica (per esempio un contenuto «cambiato» a mano): lo scrive nel riassunto, e `--forza` resta una tua scelta.
- La **8093** è il WordPress di prova dello sviluppatore: si accende solo durante le consegne e si spegne a fine giro. Usa una copia del database della 8090 ripulita (utenti, commenti, email, revisioni, bozze automatiche e modifiche del personalizzatore non pubblicate; le bozze e le pagine private restano) e non ha accesso a internet. In prova nel browser e nei test è finta (`AI_COMPANY_SITO_AGENTE=finto`): niente Docker, solo `start` e `stop` in `sito-agente.log`.
- Prima di salvare i permessi l'app mostra **«Cosa cambia»** (aggiunto, tolto) e chiede conferma. Un giro già partito tiene i permessi con cui è partito.

Coda: un task alla volta per agente, al massimo 2 giri contemporanei in tutto. I task di un agente disattivato aspettano senza errore. Le tue decisioni («Dai il via», «Conferma», «Chiedi modifiche», «Riprova») passano davanti ai piani nuovi dello stesso agente. Un agente con già 2 piani o proposte da confermare non ne comincia altri finché non ne confermi uno (il tetto si cambia con `AI_COMPANY_PIANI_IN_ATTESA`). Con l'azienda in pausa nessun giro parte.

### Rinominare un dipendente

Dalla pagina del dipendente, **Rinomina** (solo gli amministratori) chiede il nome nuovo, che segue le regole della creazione (lettere, cifre, `_` e `-`, al più 40; non «Alessandro», non il nome di una persona dell'organizzazione, non quello di un altro dipendente nemmeno cambiando maiuscole e minuscole). Cambiare solo le maiuscole dello stesso nome si può. La rinomina è tutto o niente.

- **Cosa cambia**: il nome nei task (assegnato a, proposto da, approvato da, creato da, modifiche), nel diario, nei giri e nei punti; l'autore dei documenti scritti da lui; la fonte delle note del Cervello; chi risponde a chi nell'organigramma e i responsabili e i destinatari degli obiettivi; i `@Vecchio` nelle richieste dei task e la parola intera «Vecchio» (scritta così) nelle istruzioni degli altri dipendenti e nel testo del diario («Leonardo» non cambia se il nome è «Leo»). Nei task ancora da fare (in qualunque fase tranne «Fatto») cambia la parola intera anche nel titolo, nella richiesta e nel testo delle condizioni d'attesa, perché sono le istruzioni che i dipendenti eseguiranno; `documenti/indice.md` si riscrive con l'autore nuovo. La pagina passa all'indirizzo nuovo; quello vecchio mostra «non trovato».
- **Cosa non cambia**: i task già fatti (titolo, richiesta e condizioni, a parte i `@`), il testo dei documenti consegnati e i file, i resoconti e le note dei task (`trovato`, `note`) e le sessioni di Claude e di Codex già aperte.
- **Quando no**: finché il dipendente ha un giro in corso o in coda l'app risponde «sta lavorando: rinominalo quando ha finito il giro». Un dipendente di prima che ha lo stesso nome di una persona dell'organizzazione non si rinomina dall'app («rinominalo a mano»): le sue righe e quelle della persona non si distinguono.
- **Limite**: una sessione di Claude o di Codex ripresa tiene il prompt del suo primo giro, quindi il nome vecchio fino alla sessione dopo. Vale già per le istruzioni.

### Organigramma e obiettivi

L'azienda ha una gerarchia, come una piccola azienda vera, e degli obiettivi che qualcuno segue.

- **Gerarchia**: nel modulo di ogni agente, «Risponde a» è la direzione (cioè tu e gli altri amministratori) o un altro agente; non può essere lui stesso né uno che risponde a lui (niente cicli). Chi ha agenti sotto di sé **decide** per loro, gli altri **eseguono**: non c'è un campo «tipo». Se un agente si elimina, chi gli rispondeva passa a chi stava sopra di lui.
- **Proposte di task**: a fine giro ogni agente può scrivere `work/nuovi-task.json` (al più 10 task: titolo, agente, descrizione). Può proporre a sé stesso; chi decide anche a tutto il suo ramo, cioè ai sottoposti diretti e indiretti. Nessuno propone fuori dal suo ramo né verso l'alto: chi esegue scrive le idee per gli altri nel resoconto del task, e il suo responsabile le riprende. Il programma controlla le proposte e le crea nel **Backlog** con «Proposto da <Nome>»: lì le decidi tu, spostandole in Da fare.
- **Può avviare senza approvazione**: un interruttore, spento di base, che compare nel modulo solo per chi ha sottoposti. Acceso, i task che quell'agente propone nascono subito in Da fare, senza passare dal Backlog (valgono anche quelli che propone a sé stesso). Se l'agente smette di avere sottoposti l'interruttore resta salvato ma non vale.
- **Organigramma** (scheda di Dipendenti): l'albero dall'alto, con «Direzione» in cima. Ogni scheda ha il nome, il ruolo, lo stato, «decide» o «esegue», «avvia da sé» se l'interruttore vale e, per gli obiettivi di cui l'agente è responsabile, la barra verso il traguardo e il prossimo punto. Gli agenti disattivati sono in grigio. Sul telefono l'albero scorre di lato dentro il suo riquadro, la pagina no.
- **Obiettivi**: oltre a titolo, descrizione e scadenza hanno un **traguardo** (un numero, un minimo: superarlo mostra «Traguardo superato» ma non chiude l'obiettivo, lo stato «raggiunto» lo metti tu), **per chi** (tutti o gli agenti scelti: l'obiettivo entra solo nelle loro istruzioni), un **responsabile** (fra quelli per cui è l'obiettivo), la **cadenza** del punto e lo stato **attivo**, **in pausa** o **raggiunto**. Un obiettivo in pausa o raggiunto resta nella pagina ma esce dalle istruzioni e non ha punti.
- **Punto della situazione**: il responsabile misura l'obiettivo con gli strumenti e le credenziali che ha, lo confronta con il punto di prima, scrive un resoconto in markdown e propone i task che servono, per sé e per chi gli sta sotto. È un task sulla bacheca, «Punto: <titolo dell'obiettivo>» con l'etichetta «Punto», che nasce in Da fare con un giro solo, di sola analisi (niente scrittura nelle cartelle, niente comandi per applicare), e va in Fatto da solo, senza un piano da confermare. Se il giro non scrive il resoconto, il punto resta «senza resoconto» e il task va in Fatto lo stesso. Se il giro fallisce, il task resta con «Riprova» e «Elimina», e finché non riesce o non lo elimini l'obiettivo dice «Cadenza ferma» e non ne parte un altro.
- **Cadenza**: «Ogni settimana» (un giorno a scelta, il lunedì di base) fa partire il punto alle **8:00 di Roma** di quel giorno; «Solo a mano» no. Serve un responsabile attivo e con dei plugin: se non c'è, l'obiettivo dice «Punto saltato». Il programma controlla all'avvio e poi ogni 10 minuti: se il Mac era spento, il punto parte alla prima accensione, uno solo, e le settimane perse non si recuperano. Un obiettivo nuovo (o appena passato a settimanale, o con un nuovo responsabile) aspetta il giorno della cadenza; con l'azienda in pausa non parte nulla.
- **«Fai il punto ora»**: nella scheda di ogni obiettivo (per gli amministratori) fa partire subito un punto, davanti agli altri task in coda, senza spostare la cadenza. Non ne parte un secondo finché il primo non è in Fatto.
- **Resoconti**: sotto ogni obiettivo ci sono gli ultimi punti, dal più recente: l'ultimo aperto, gli altri chiusi. Ognuno mostra chi l'ha fatto, il valore misurato, il resoconto e i task che ha proposto, con la colonna in cui sono ora e il link. Il valore più recente sale nella barra («31 / 50»), nella Dashboard e nell'Organigramma.
- **Comunicati**: non ci sono più. Il loro compito, far nascere lavoro su più agenti, passa al responsabile dell'obiettivo. All'aggiornamento il programma scarta la delega a mano dai permessi; la tabella dei comunicati resta, senza che nessuno la legga, nei file SQLite che l'avevano, e il passaggio dei database di prima li copia così come sono.

### Attese

Un task nel Backlog può aspettare qualcosa prima di poter partire. Le attese si leggono dalla bacheca, così vedi senza aprire i task quali si possono avviare e perché gli altri no. Il programma non avvia mai un task da solo: quando le attese finiscono il task diventa «pronto» e lo sposti tu in Da fare.

- **Tre tipi**: una **data** (soddisfatta dal giorno indicato, a mezzanotte di Roma, anche se il Mac è in un altro fuso), un **altro task** (soddisfatta quando è in Fatto) e una **condizione** a parole (al più 300 caratteri), che segni tu. Un task ha al più 5 attese e le attese si cambiano solo nel Backlog.
- **Quando un task è pronto**: quando tutte le sue attese sono soddisfatte (anche se non ne ha). Se il task da cui dipende viene eliminato, l'attesa resta non soddisfatta e dice «task eliminato»: la togli o la segni tu.
- **«È pronto»**: nel dettaglio del task, sul riquadro «Attese», accanto a una condizione o a un task che manca (non alle date, che si tolgono con ✕). Serve il ruolo di membro; il lettore le legge e basta. La riga mostra chi l'ha segnata e quando. Da lì si aggiungono e si tolgono anche le attese, e si salvano subito; nel «Nuovo task» c'è la stessa sezione, facoltativa (Invio in un campo aggiunge l'attesa, non crea il task).
- **Nel Backlog** i task sono in due gruppi, «Pronti» sopra e «In attesa» sotto. Sulla scheda di un task in attesa c'è una riga con l'attesa più vincolante (prima le condizioni, poi i task, poi la data più lontana: «dal 15 gen», «dopo «Pubblicare il cartello»», la condizione) e «+N» se ce ne sono altre; un task che aveva attese e ora è pronto ha il chip «Pronto». L'Elenco ha la colonna «Attesa», ordinabile. Dopo mezzanotte di Roma la pagina si aggiorna da sola.
- **«Aspetta te»**: sotto la riga dei task da confermare c'è «N task pronti da avviare» (con un solo task, il suo titolo) e «Vedi», che apre quello pronto da più tempo. Non è una decisione da confermare e non entra nel numero accanto a Tasks. Esce dalla riga quando il task va in Da fare o perde tutte le attese. La riga è per i membri.
- **Avviare un task che aspetta ancora**: si può, ma l'app chiede conferma («Questo task aspetta ancora: …. Avviarlo lo stesso?»), sia con «Sposta in Da fare» sia trascinando la scheda, sia dal dettaglio. «Annulla» (o Esc) lo lascia nel Backlog.
- **Come le dichiarano i dipendenti**: in `work/nuovi-task.json`, ogni task proposto può avere `attese`:

  ```json
  [{ "titolo": "Rimisurare i tipi di QR", "agente": "Sofia",
     "attese": [
       { "tipo": "data", "data": "2027-01-12" },
       { "tipo": "task", "proposta": 1 },
       { "tipo": "task", "taskId": "2026-11-16-pubblicare-il-cartello" },
       { "tipo": "condizione", "testo": "dopo il rilascio delle modifiche dei documenti 21-23" } ] }]
  ```

  `proposta: N` è il task N (da 1) dello stesso file; `taskId` un task che esiste già (il prompt dà ai dipendenti l'elenco dei task aperti con i loro id). Una data o un task possono avere anche un `testo` come nota. Un'attesa non valida si scarta, con una voce nel diario, e il task si crea lo stesso; se il task di una `proposta` è stato scartato, l'attesa diventa una condizione «dopo il task proposto «…» (non creato)». **Un task proposto con almeno un'attesa non ancora soddisfatta nasce sempre nel Backlog**, anche con «Può avviare senza approvazione» acceso.

### Documenti

L'archivio dei documenti dell'organizzazione: quello che i dipendenti producono nei task e quello che carichi tu (un brief, il PDF di un cliente). Un documento vive per conto suo: eliminare il task da cui viene non lo elimina (resta con il titolo del task e il link diventa testo).

- **Dalla bacheca** (voce **Documenti** fra Dipendenti e Pubblicazioni): a sinistra l'albero delle cartelle con i conteggi (una cartella conta anche le sottocartelle; sul telefono diventa una tendina), a destra l'elenco ordinabile con titolo, autore, cartella, tag, formato e data di modifica, di partenza i modificati più di recente in cima. Si filtra per **cartella**, **autore** (un dipendente o una persona) e **tag** (più tag: servono tutti), e si cerca per titolo, nome del file, tag e autore, senza badare a maiuscole e accenti. Cartella, autore, tag e ricerca stanno nell'indirizzo, quindi un link porta alla stessa vista.
- **Un documento** ha una pagina sua: autore, task d'origine, cartella, tag, date e dimensione, con **Scarica**, **Modifica**, **Sostituisci** ed **Elimina** (chiede conferma). Titolo, cartella e tag si cambiano dalla stessa pagina. L'anteprima c'è per i testi (`md`, `txt`, `csv`, `json`; il markdown resa), le immagini (`png`, `jpg`, `gif`, `webp`), i PDF e i video (`mp4`, `mov`, `webm`, con il player del browser); tutto il resto (anche `html` e `svg`) non ha anteprima e si scarica soltanto, sempre come allegato. Non c'è lo storico: modificare o sostituire riscrive il file.
- **Cartelle**: si creano, rinominano, spostano ed eliminano dal menu della cartella (`…`). Al più 5 livelli, e due cartelle con la stessa madre non hanno lo stesso nome. Eliminando una cartella, documenti e sottocartelle salgono alla madre (o in «Senza cartella»): non si perde niente.
- **Chi può**: chi ha ruolo lettore vede e scarica tutto, ma non carica, non modifica e non elimina; gli altri sì. I dipendenti non toccano i documenti esistenti.
- **Limiti**: al più **25 MB** per file, un video (`mp4`, `mov`, `webm`) al più **500 MB**; i testi che si riscrivono dalla bacheca (`md`, `txt`, `csv`, `json`) al più 2 MB. Il nome del file può avere lettere, cifre, `-`, `_`, `.` e spazi (al più 120 caratteri, con l'estensione): uno non valido si ripulisce, non si rifiuta. Un titolo al più 200 caratteri, un tag al più 40 (minuscolo, al più 20 per documento), un nome di cartella al più 80.
- **Dove stanno i file**: `orgs/<organizzazione>/documenti/<id>/<file>` nella cartella dati, un documento per cartella; i dati (titolo, tag, autore, cartella, task d'origine) sono nel database dell'organizzazione, tabelle `documenti` e `cartelle`. Eliminare un'organizzazione la sposta nel cestino con tutta la sua cartella, `documenti/` compresa.
- **Come salvano i dipendenti**: solo nel giro di consegna, un agente scrive i file in `tasks/<id>/deliverables/documenti/` e, accanto, `tasks/<id>/deliverables/documenti.json`:

  ```json
  [{ "file": "piano-editoriale.csv", "titolo": "Piano editoriale gen–mar 2027", "tag": ["seo", "piano"], "cartella": "Marketing/Piani" }]
  ```

  `cartella` è il percorso di una cartella che esiste; se manca o non esiste il documento va in «Senza cartella». A consegna riuscita il programma importa nell'archivio i `.md` confermati della consegna di sempre, i file elencati in `documenti.json` e quelli di `documenti/` che non sono elencati (con il nome del file per titolo). Un `documenti.json` rotto o mancante non fa fallire la consegna: si importa quello che c'è e il diario lo dice. I file che superano i 25 MB, con un nome non valido o che sono link (simbolici o fisici) o cartelle si saltano, e il diario lo dice; un `.md` confermato rimasto fuori dall'archivio si legge ancora nella pagina del task, fra i «Non archiviati». Si importa solo quello che l'agente ha scritto in quella consegna (prima di ogni giro `deliverables/documenti/` e `documenti.json` si svuotano). In una consegna ripetuta un documento con lo stesso nome e contenuto diverso ne sostituisce il contenuto e tiene titolo, tag e cartella che hai scelto; uno che hai eliminato non torna da solo, a meno che l'agente lo riscriva con un contenuto nuovo.
- **Come leggono i dipendenti**: in ogni giro (analisi, consegna, punto della situazione) l'archivio sta in sola lettura in `orgs/<organizzazione>/documenti/` e `documenti/indice.md` lo elenca: in testa l'albero delle cartelle, poi una riga per documento con titolo, file, cartella, tag, autore, data e task d'origine. Il programma lo riscrive a ogni modifica.
- **I documenti di prima**: all'avvio i `.md` già consegnati dei task (escluso il `riassunto.md` dello sviluppatore) entrano nell'archivio, una volta sola: autore il dipendente, titolo da quello scelto nella conferma, «Senza cartella», senza tag. I file originali restano dov'erano.

### Pubblicazioni

I post social che i dipendenti preparano e che pubblichi tu, a mano: gli agenti non pubblicano e non entrano negli account. Ogni post è un'**uscita**: un account di un canale in un giorno, con testo, eventuale variante, primo commento, link, avvertenze e le sue **grafiche** in ordine. Le uscite stanno in **campagne** («QR volantini»), ognuna con il link dell'articolo, se c'è, e una cartella sua nell'archivio, `Social/<nome>`, dove vanno le grafiche.

- **Dalla bacheca** (voce **Pubblicazioni**, dopo Documenti): l'elenco per campagna, con «N di M pubblicate» e una riga per uscita (miniatura, canale e account, inizio del testo, data e ora, stato). Prima le campagne con qualcosa in ritardo, poi per la prossima uscita da fare; quelle tutte pubblicate stanno in fondo, chiuse in una riga. «Da fare» (di partenza) nasconde le uscite pubblicate, «Tutte» le mostra, e il filtro sta nell'indirizzo. La scheda **Calendario** mostra la settimana (di partenza) o il mese, con frecce e «Oggi»; sotto, **Da sistemare** raccoglie le uscite in ritardo e quelle senza data. Sul telefono la settimana diventa un elenco per giorno. Le pagine si aggiornano da sole quando arriva una consegna, ogni minuto (per lo stato che segue l'ora) e a mezzanotte di Roma.
- **Lo stato** si calcola, non si scrive: **Pubblicato**, poi **In ritardo** (data e ora passate a Roma; senza ora, dalla mezzanotte dopo), poi **Manca la grafica** o **Manca il video** (un posto senza documento), altrimenti **Pronto**. Un'uscita senza data ha in più «Senza data».
- **La scheda** di un'uscita (`/o/<org>/pubblicazioni/<id>`) ha tutto per pubblicare: le avvertenze in giallo («Prima di pubblicare»), il testo con «Consigliato» e «Variante» e **Copia testo** (copia quello mostrato), il primo commento con **Copia commento** e **Copia solo il link**, **Copia link** (per Instagram «Copia link in bio»), le grafiche (una grande o la striscia del carosello, con il testo alternativo da copiare, **Scarica** e **Apri in archivio**; un video si guarda nel player) e, con almeno due grafiche, **Scarica tutte**: uno zip con i file numerati `01-…`, `02-…` nell'ordine di pubblicazione. In fondo **Segna pubblicato**, con il link del post uscito se vuoi; dopo dice quando e chi, e **Non ancora pubblicato** lo annulla. **Modifica** cambia tutto, grafiche comprese (un documento dell'archivio o un file caricato lì, che va nella cartella della campagna); **Nuova uscita**, dall'elenco, è lo stesso modulo vuoto (senza data l'uscita va in «Da sistemare»). La campagna si rinomina dal suo menu (`…`), insieme alla sua cartella, e si elimina solo quando non ha più uscite. Eliminare un'uscita, una grafica o una campagna non elimina mai i documenti dell'archivio.
- **Chi può**: il lettore guarda, copia e scarica; il membro (e sopra) crea, modifica, elimina e segna pubblicato. Un dipendente non segna mai «Pubblicato».
- **Come scrivono le uscite i dipendenti**: con l'interruttore **Pubblicazioni** acceso nei permessi (vedi [Permessi per agente](#permessi-per-agente)), nel giro di consegna l'agente scrive `tasks/<id>/deliverables/pubblicazioni.json` al posto dei post in `.md`; in analisi il prompt gli dà le uscite dei prossimi 30 giorni e quelle non pubblicate delle campagne che il task nomina, con il loro id. Per esempio:

  ```json
  [{ "campagna": { "nome": "QR volantini", "link": "https://qrevely.com/qr-code-volantini-direct-mail-brochure/" },
     "canale": "linkedin", "account": "Pagina QRevely", "formato": "post", "data": "2026-11-25", "ora": "10:30",
     "avvertenze": ["Il link solo nel primo commento."], "testo": "Hai messo lo stesso QR code su volantino, cartolina e brochure? …",
     "primoCommento": "L'articolo completo: https://qrevely.com/…?utm_source=linkedin",
     "grafiche": [{ "tipo": "immagine", "descrizione": "I tre stampati, 1080×1350", "alt": "Un volantino, una cartolina e una brochure" }] },
   { "campagna": { "nome": "QR volantini" }, "canale": "linkedin", "account": "Profilo Bullet Group", "formato": "post",
     "data": "2026-11-25", "ora": "12:30", "testo": "…", "grafiche": [{ "stessaDi": { "uscita": 1, "posizione": 1 } }] }]
  ```

  Canali `linkedin`, `facebook`, `instagram`, `youtube`, `tiktok`, `altro`; formati `post`, `carosello`, `storia`, `video`, `altro`; data `AAAA-MM-GG` e ora `HH:MM` di Roma (l'ora senza la data non vale). La campagna si trova per nome, senza badare a maiuscole e accenti, e se non c'è nasce con la sua cartella. `stessaDi` usa la grafica di una voce precedente dello stesso file; `"file"` in una grafica aggancia un'immagine che l'agente ha salvato in `deliverables/documenti/`; `"id": 41` corregge l'uscita 41 (solo i campi scritti; una pubblicata no; una che hai modificato tu solo se il task la nomina, con il link della sua scheda nella descrizione o con il nome della sua campagna) invece di crearne una nuova. Limiti: 50 voci, nome della campagna e account 80 caratteri, testo e variante 5 000, primo commento 1 000, avvertenze 10 righe da 300, 20 grafiche per uscita, link solo `https://`. Una voce sbagliata si scarta con una riga nel diario e le altre entrano; un file rotto o mancante non fa fallire la consegna. Senza l'interruttore il file si ignora e il diario lo dice. Una Riprova non crea doppioni, e un'uscita che hai eliminato non torna.
- **Come agganciano le grafiche**: un task che aspetta quello delle uscite (un'attesa di tipo task) o che nella descrizione ha il link di una scheda riceve nel prompt quelle uscite, con i posti vuoti da riempire (posizione, tipo, descrizione, testo alternativo e il testo del post). In consegna l'agente salva le immagini o i video in `deliverables/documenti/` e scrive `tasks/<id>/deliverables/grafiche.json`:

  ```json
  [{ "uscita": 41, "posizione": 3, "file": "slide-3.png" }]
  ```

  Il programma importa il file nell'archivio e lo mette in quel posto, con il titolo «<campagna> · <canale> <account> · <immagine | slide N | video>», nella cartella della campagna e con i tag della campagna e del canale. Le immagini e i video della consegna che non sono in `grafiche.json`, o che vi sono ma non si agganciano, vanno nella cartella della campagna come «<campagna> · non usata · N». Un posto che usa la grafica di un'altra uscita (`stessaDi`) non è fra quelli da fare. Un posto riempito da una persona si sostituisce solo se la descrizione del task collega quell'uscita. Quando tutti i posti sono pieni l'uscita passa a «Pronto».
- **Chiedi la grafica**: nella scheda, sotto un posto vuoto, crea un task nel **Backlog** per un dipendente che scegli (di partenza quello che ha fatto le altre grafiche della campagna), «Grafica per <campagna> · <canale> <account>», con il link alla scheda e i posti vuoti nella descrizione. Lo avvii tu, spostandolo in Da fare.
- **I video** (`mp4`, `mov`, `webm`) entrano nell'archivio fino a **500 MB** (gli altri file restano a 25 MB), si leggono e si copiano a pezzi e si servono a intervalli (`Range`), quindi il player parte senza scaricare tutto il file.
- **Gli avvisi**: le uscite di oggi non pubblicate e quelle in ritardo sono in «Aspetta te», sulla bacheca dei task e in Dashboard, con «Vedi» che apre la scheda (per i membri). L'app del Mac avvisa all'ora dell'uscita (senza ora, alle 9:00 di Roma) e le conta fra quelle che aspettano te nella barra dei menu; un clic sull'avviso apre la scheda.
- **Dove stanno**: nel database dell'organizzazione, tabelle `campagne`, `uscite` e `grafiche`; i file delle grafiche sono documenti dell'archivio (vedi [Documenti](#documenti)).

### Cervello

La memoria dell'azienda: note brevi, per argomento, collegate fra loro, che i dipendenti scrivono alla fine dei giri e che tu rivedi. I dipendenti non rileggono più l'elenco dei task e l'indice dei documenti a ogni giro: cercano nel cervello quello che serve, e il prompt non cresce con le note.

- **Una nota** ha un titolo (al più 120 caratteri), un argomento (libero, al più 60; senza, «Generale»), un tipo (`fatto`, `decisione`, `lezione` o `riferimento`), il testo in markdown (al più 4.000 caratteri) e la fonte: il dipendente e il task, oppure la persona. Un collegamento a un'altra nota si scrive `[[Titolo della nota]]`: si risolve per titolo (prima nell'argomento della nota, poi in tutti), alla nota confermata e, se non c'è, a una «da rivedere»; la pagina di ogni nota mostra anche da chi è citata. Un titolo è unico per argomento (senza badare a maiuscole e accenti) fra le note confermate e quelle «da rivedere».
- **Stati**: «da rivedere», «confermata» o «scartata». Quello che scrive un dipendente entra «da rivedere» e i colleghi lo leggono sempre con «(da rivedere: non confermata)» davanti: un indizio, mai una regola. Le note che scrivi tu (**Nuova nota**) nascono confermate.
- **Come scrivono i dipendenti**: alla fine di un giro riuscito (analisi, consegna o punto) possono lasciare `work/cervello.json`:

  ```json
  [{ "titolo": "Parola chiave dell'articolo 8", "argomento": "Blog", "tipo": "decisione",
     "testo": "La parola chiave è «qr code dinamico gratis». Vedi [[Calendario del blog]].",
     "sostituisce": "Parola chiave dell'articolo 8" }]
  ```

  Al più 10 note per giro. Con lo stesso titolo e argomento di una nota «da rivedere» dello stesso dipendente la aggiorna; con quello di una confermata (o di una «da rivedere» di un altro, o con `sostituisce`) nasce una **proposta di aggiornamento**, e la confermata non cambia finché non la applichi; con quello di una scartata nasce una nota nuova. `contrasta` (il titolo di una confermata) mette la nota in cima alla coda, «in contrasto». Una nota con un testo che ha la forma di un segreto (una chiave `sk-…`, `AKIA…`, `ghp_…`, una chiave privata, una riga `api_key: …` con un valore lungo) si scarta e il diario lo dice; una che nomina soltanto «password» resta. Il file si toglie a ogni giro; se è rotto non entra niente e il diario lo dice, il giro non fallisce. A giro finito il diario scrive «Nel cervello N note da rivedere».
- **Dalla bacheca** (voce **Cervello**, fra Ufficio e Dipendenti): tre schede. **Argomenti**: a sinistra gli argomenti con le note e quante sono da rivedere, a destra le note, con il pallino pieno se confermate e vuoto se da rivedere; la ricerca in alto non bada a maiuscole e accenti, e argomento e ricerca stanno nell'indirizzo. **Da rivedere (n)**: la coda, con le note in contrasto in cima e per ogni riga chi l'ha scritta e in quale task, **Conferma**, **Correggi** (modifica e conferma insieme) e **Scarta**; per una proposta, **Confronta e applica**. **Mappa**: le note come punti collegati dai `[[…]]`, colorati per argomento e vuoti se da rivedere; un clic su un punto apre la nota; sotto i 720 px la mappa lascia il posto all'elenco. La pagina di una nota ha testo e collegamenti, **Modifica**, **Conferma**, **Fissa nel prompt** e **Scarta**; per una proposta, il confronto fra la nota di adesso e quella proposta e **Applica**: la nota prende testo e tipo della proposta (titolo, argomento, fonte e posto nel prompt restano suoi) e la proposta si elimina. Chi ha ruolo lettore vede tutto e non tocca niente; le modifiche sono dei membri in su.
- **Come leggono i dipendenti**: uno strumento `cervello` in sola lettura (un server MCP per ogni giro, per Claude e per GPT, come `pagina`; apre il database dell'organizzazione senza poterlo scrivere): `cerca(testo, tipo?)` con `tipo` `note` (predefinito), `documenti` (titoli, tag e nomi dell'archivio, non il contenuto) o `task` (i task aperti); al più 10 risultati, ognuno una riga con id, titolo, argomento, stato e le prime lettere; `leggi(id)`, la nota intera con fonte, note collegate e note che la citano; `argomenti()`, con i conteggi. Le risposte sono brevi apposta: il dipendente spende token solo per quello che legge. Il recinto di Codex non cambia.
- **Il prompt più leggero**: al posto dell'elenco dei task aperti e dell'invito a leggere `documenti/indice.md` ogni giro porta una **mappa corta**: gli argomenti con i conteggi (al più 30 righe), le note fissate per intero e due righe su come usare lo strumento. L'id del task del giro resta; `indice.md` esiste ancora per chi lo apre a mano. Il prompt non cresce con le note: le righe degli argomenti sono al più 30 (fra il cervello vuoto e uno con 1.000 note ci sono circa 1.200 caratteri di differenza) e il resto sono le fissate.
- **Note fissate**: poche note confermate che vuoi sempre nel prompt (le regole del marchio, per esempio): **Fissa nel prompt** dalla pagina della nota. Al più **8** note e **6.000** caratteri di testo in tutto; oltre, l'app dice quale limite è superato. Applicare una proposta a una nota fissata non può portare le fissate oltre i 6.000 caratteri. Un dipendente su GPT con una sessione ripresa vede le note fissate nuove (o cambiate) dalla sessione dopo, come già le istruzioni: Codex non passa alla ripresa il prompt di sistema nuovo.
- **Senza un node vero** il giro parte lo stesso, senza lo strumento e con il prompt di prima (task aperti e `indice.md`), e il diario lo dice una volta per giro: lo strumento ha bisogno di `node` come `pagina` (vedi [App per il Mac](#app-per-il-mac)).
- **Quanto pesa il prompt**, misurato il 18 novembre su una copia dei dati veri (30 task aperti, ~token = caratteri / 3,5; «oggi» è il prompt prima del cervello, con il suo blocco sulle note):

  | Dipendente | oggi | strumento, 0 note | 1.000 note | 1.000 note e 8 fissate da 750 caratteri |
  |---|---|---|---|---|
  | Sofia | 39.570 caratteri (~11,3k token) | 35.183 (~10,1k) | 36.409 (~10,4k) | 42.767 (~12,2k) |
  | Marco | 22.272 (~6,4k) | 17.885 (~5,1k) | 19.111 (~5,5k) | 25.469 (~7,3k) |
  | Alessia | 16.309 (~4,7k) | 11.922 (~3,4k) | 13.148 (~3,8k) | 19.506 (~5,6k) |
  | Maria | 13.804 (~3,9k) | 9.417 (~2,7k) | 10.643 (~3,0k) | 17.001 (~4,9k) |
  | Leo | 12.748 (~3,6k) | 8.361 (~2,4k) | 9.587 (~2,7k) | 15.945 (~4,6k) |

  Il prompt cresce solo con le fissate; in più, a ogni giro non si apre più `documenti/indice.md` (43.588 caratteri, ~12k token) come prima lettura.
- **Dove stanno**: nel database dell'organizzazione, tabella `note` con la ricerca `note_fts` (FTS5: titolo, argomento e testo). Ogni modifica avvisa le pagine aperte, che si aggiornano da sole.

### Regole dei permessi

Decidono cosa un agente può toccare, e l'app rifiuta quello che non le rispetta:

- **cartelle** (di ogni agente, in lettura o in scrittura): percorsi dentro il repo `bg_qr-codes` (worktree compresi), che esistono e stanno in un repository git; mai la radice del repo, mai `ai-company/` né una cartella che la contiene. Di ogni cartella l'agente legge solo i file versionati, mai i `.env*` (in quelle in scrittura legge anche `node_modules`, che serve al build). Una cartella in scrittura ha il suo ramo; due cartelle in scrittura non stanno una dentro l'altra;
- **credenziali** (di ogni agente, in lettura): file che esistono sotto `~/.config/`, mai `~/.config/ai-company`, mai un `.env*`, mai un link che porta fuori da `~/.config/`. L'app mostra solo il percorso, mai il contenuto;
- **siti ammessi** (dell'organizzazione, per tutti i suoi agenti): nomi di dominio o `*.dominio`, uno per riga, salvati in minuscolo (un indirizzo incollato, `https://esempio.it/`, vale come `esempio.it`); niente indirizzi IP, niente nomi che portano a 127.0.0.1 (`localhost` e simili), niente jolly su suffissi pubblici.

### Permessi per agente

Nel modulo di ogni agente c'è una sezione **Permessi**: come a un dipendente, a ogni agente si danno i suoi accessi.

- **Ricerca sul web** e **Lettura di pagine web**: due interruttori. Gli agenti che c'erano prima li hanno accesi, quelli nuovi partono con tutto spento.
- **Sviluppo sul sito**: un interruttore anche questo, per gli agenti sviluppatori (vedi «Sviluppatore»). «Attivo» invece sta in alto a destra nel modulo.
- **Pubblicazioni**: un interruttore, spento di base, per chi scrive i post social: acceso, in consegna l'agente crea le uscite con `pubblicazioni.json` (vedi [Pubblicazioni](#pubblicazioni)).
- **Siti web** (domini in più per la shell): si aggiungono a quelli dell'organizzazione, uno per riga, con le stesse regole (niente indirizzi IP né nomi che portano in locale, niente jolly su suffissi pubblici).
- **Browser**: interruttore e, per ogni agente, l'elenco dei siti che può aprire (un nome di dominio comprende i suoi sottodomini). Ha due strumenti: `apri`, che dà titolo, stato, testo leggibile e link di una pagina, e `foto`, che salva un PNG nella cartella `work/foto/` del giro e l'agente lo guarda con Read.
- **Cartelle**: una riga per cartella del repository, con il permesso: **Lettura** (la legge sempre) o **Scrittura** (la legge e, dopo la conferma, la modifica; serve il ramo, vedi «Cartelle in scrittura», e può avere i «Comandi per applicare»). Il prompt di sistema dice all'agente quali cartelle legge e quali modifica.
- **Siti locali**: uno per riga, siti accesi su questo Mac, con la porta (`8090` o `localhost:8090`), al più 10; l'agente ne legge le pagine con lo strumento `pagina` su `127.0.0.1:<porta>` e, se sono più di uno, sceglie la porta a ogni lettura. Mai la porta della bacheca.
- **Credenziali**: file sotto `~/.config/`, in sola lettura, con le regole qui sopra.

La delega a mano non c'è più: chi può proporre task a chi lo decide l'organigramma (vedi [Organigramma e obiettivi](#organigramma-e-obiettivi)).

Come per i permessi dell'organizzazione, prima di salvare l'app mostra «Cosa cambia».

### Il browser degli agenti: cosa può e cosa no

Il browser è un server MCP del programma che usa Chrome del Mac in modalità headless (serve Google Chrome installato). Poiché Claude Code lo avvia fuori dal sandbox, i limiti stanno nel server stesso:

- **Solo lettura**: GET e basta. Niente clic, niente moduli, niente acquisti, iscrizioni o invii a nome di qualcuno.
- **Solo i siti ammessi** di quell'agente, controllati anche dopo ogni redirect. Le risorse della pagina (immagini, CSS, script) si caricano da dove servono, ma passano dagli stessi controlli.
- **Mai la rete locale**: ogni richiesta verso loopback, reti private, link-local, gli indirizzi del Mac o nomi che risolvono lì viene rifiutata. Il nome si risolve una volta sola e ci si collega all'indirizzo controllato, così un DNS che cambia risposta non passa.
- **Nessun profilo tuo**: ogni chiamata apre un Chrome nuovo senza cookie, cache né cartella utente, e lo chiude a fine chiamata. Niente scaricamenti e niente WebRTC. Ogni chiamata ha un tetto di richieste e di byte.
- **I task proposti non partono da soli**: nascono nel Backlog e li decidi tu spostandoli in Da fare, a meno che chi li propone abbia l'interruttore «Può avviare senza approvazione».

### Plugin e skill degli agenti

- Ogni agente ha i suoi plugin, uno o più fra quelli installati in Claude Code. Le skill si salvano come `plugin:skill` e devono essere di uno dei plugin scelti. Un agente senza plugin non parte: il task riceve l'errore «L'agente <Nome> non ha plugin: sceglili nel suo modulo».
- All'agente arrivano **solo le skill scelte**. A ogni giro l'app fa una copia temporanea di ogni suo plugin con le sole skill scelte (manifest, script e il resto del plugin restano) in `~/Library/Caches/ai-company/plugin-copies`, e la passa a `claude` con un `--plugin-dir` per plugin. L'agente può leggere la copia ma non scriverci; il plugin installato non si tocca mai.
- La copia si toglie alla fine del giro, anche dopo un errore o allo spegnimento. Le copie rimaste da un arresto brusco si tolgono al riavvio.
- Prima, il plugin era dell'organizzazione: all'avvio ogni agente ancora senza plugin prende quello della sua organizzazione, con le skill prefissate (`seo-audit` diventa `claude-seo:seo-audit`). La colonna vecchia resta nel database.

### AI collegate: Claude e GPT

Ogni dipendente lavora con una delle due AI, scelta nel suo modulo (sezione «AI», con il modello subito sotto):

- **Claude** è Claude Code (`claude`), come è sempre stato: plugin e skill, «Sviluppo sul sito», ricerca e lettura di pagine web.
- **GPT** è Codex, il programma di OpenAI (`codex`), con l'abbonamento ChatGPT: i giri non costano a token, e nel riepilogo e nell'elenco il costo è «—». Si installa con Homebrew, che dà la versione che abbiamo verificato: `brew install --cask codex`. Quello dell'app Codex (`/Applications/Codex.app`) viene dopo, perché spesso è più vecchio e non lavora con i modelli dell'account.

Basta una delle due AI: l'app per il Mac parte anche con una sola. Dove sta ogni programma si indica con `CLAUDE_BIN` e `CODEX_BIN` (l'app per Mac le imposta da sola, o dal campo nelle sue impostazioni); poi i posti noti, poi il PATH. La bacheca mostra il percorso e basta: non si cambia da lì.

**Impostazioni → AI collegate** (per chi amministra) mostra, per ogni AI: se il programma è collegato (trovato e con l'accesso fatto), la versione, l'accesso, i modelli e il percorso. «Verifica» rilegge tutto. L'interruttore «Usabile dai dipendenti» è dell'organizzazione: Claude è acceso, GPT è spento di base. Spento, il modulo non offre quell'AI ai dipendenti nuovi e i giri di quelli che già ce l'hanno si fermano con un avviso (nel modulo e nella loro pagina) finché non la riaccendi o non cambi AI al dipendente.

**L'accesso a GPT** si fa una volta, nel Terminale, nella casa Codex di ai-company (`<cartella dati>/fornitori/codex/`, mai quella personale di `~/.codex`). Se manca, «AI collegate» mostra il comando già pronto, con il percorso del programma e di `CODEX_HOME` fra apici, da copiare con «Copia»: è del tipo

```bash
CODEX_HOME='/Users/…/Library/Application Support/ai-company/fornitori/codex' '/opt/homebrew/bin/codex' login
```

ai-company non legge mai il file dell'accesso: chiede a Codex se è collegato, e basta.

**La verifica del recinto di Codex.** Un dipendente GPT lavora dentro un recinto di Codex (cartelle, rete, comandi) costruito per essere uguale a quello di Claude. Prima di lasciarlo partire serve la prova che regga con *quella* versione di Codex: `app/scripts/verifica-recinto-codex.mjs` prova le chiusure una per una (con prove gratuite e con giri veri) e scrive l'esito in `<cartella dati>/fornitori/codex-recinto.json`. Com'è andata sulla 0.170.0 è in `docs/superpowers/specs/2026-11-18-verifica-recinto-codex.md`. Da «AI collegate» la rifà il proprietario, con «Verifica il recinto»:

- **spende la quota del tuo abbonamento ChatGPT**: circa 20 giri brevi e qualche minuto, per questo prima chiede conferma («Procedi» / «Annulla»). Una alla volta; l'esito arriva sulla pagina da solo, senza ricaricare. Se non si conclude (per esempio manca l'accesso, il modello non fa una prova, il modello non c'è più, il limite d'uso o la rete verso OpenAI) la pagina lo dice e l'esito di prima resta: «non passata» si scrive solo quando una chiusura non regge davvero. I modelli dei giri veri li sceglie dall'elenco del tuo account (quelli fissati dalla verifica, o il predefinito se non ci sono più);
- **dopo un aggiornamento di Codex i dipendenti GPT si fermano**: l'esito vale solo per la versione per cui è stato fatto. Con un'altra versione, o senza esito, il giro non parte e il task riceve «Il recinto di Codex non è verificato per questa versione: rifai la verifica in Impostazioni → AI collegate». Finché non la rifai (e poi «Riprova» sul task) i dipendenti GPT restano fermi; quelli Claude non ne risentono. L'esito dice anche quali permessi il recinto non applica (oggi ricerca sul web e lettura di pagine web): con GPT restano spenti nel modulo e il server li rifiuta.

**Cosa non hanno i dipendenti GPT**: i plugin e le skill di Claude (contano le istruzioni, l'azienda e i permessi), «Sviluppo sul sito» (per ora solo con Claude), la ricerca sul web e la lettura di pagine web. Le immagini che GPT genera si archiviano come documenti del task, a consegna fatta. Il diario di un giro GPT può avere qualche voce in meno di quello di Claude: gli eventi di Codex non riportano tutto quello che fa. Se un dipendente cambia AI fra l'analisi e la consegna, la consegna riparte con una conversazione nuova, con la proposta confermata scritta nel prompt.

## Dove sta tutto

```
ai-company/
  app/                       il programma (Moleculer)
    services/
      api.service.js         l'app e le API, solo su 127.0.0.1
      tasks.service.js       le azioni della bacheca e la coda
      runner.service.js      lancia claude -p o codex exec nel sandbox, scrive il diario
      fornitori.service.js   le AI collegate: programmi, accesso, verifica del recinto
      orgs.service.js        organizzazioni e permessi
      agents.service.js      agenti
      db/                    i servizi dati sul database
    lib/                     la logica: flusso dei task, regole del sandbox, permessi, prompt
    lib/fornitori/           le AI dei dipendenti:
      index.js               l'elenco (Claude, GPT) e chi è usabile nell'organizzazione
      claude.js              l'adattatore di Claude Code (claude -p)
      codex.js               l'adattatore di Codex (codex exec), la casa Codex, l'esito della verifica
      codex-profilo.js       il recinto di Codex: il profilo di permessi, lo stesso per i giri e per la verifica
      codex-verifica.js      come si legge la verifica: esito di ogni prova, esito scritto o no, modelli dei giri veri
  web/                       l'app React (Vite); npm start la compila in web/dist
  desktop/                   l'app per il Mac (Electron), vedi «App per il Mac»
```

I dati non stanno più nel repo ma nella cartella dati (vedi sotto). Il database tiene organizzazioni e permessi, agenti, task, giri (fase, sessione, esito, costo) e il diario. Le cartelle dei task restano file perché le scrive l'agente nel sandbox. `claude --resume` cerca la sessione sotto la cartella di lavoro in cui è nata (`~/.claude/projects/<cartella codificata>`): il passaggio alla cartella dati copia le sessioni dei task sotto la cartella nuova, e se una manca Claude Code la cerca, più lentamente, fra le altre cartelle. I documenti consegnati (`deliverables/`) si committano a mano, copiandoli dalla cartella del task.

## Dove stanno i dati

Ogni organizzazione ha il suo database e la sua cartella dei task, dentro la **cartella dati**:

```
~/Library/Application Support/ai-company/     (su macOS; altrove ~/.local/share/ai-company)
  sistema.sqlite                elenco delle organizzazioni
  in-uso.pid                    il programma che sta usando la cartella
  sito-agente.log               start e stop della 8093 finta, nelle prove
  orgs/<organizzazione>/
    org.sqlite                  permessi, agenti, task, giri, diario e note del cervello dell'organizzazione
    documenti/
      indice.md                 l'elenco per i dipendenti, riscritto a ogni modifica
      <id>/<file>               un documento per cartella
    tasks/<data-titolo>/
      deliverables/             i md consegnati (l'agente di sviluppo ha anche ramo.bundle); documenti/ e documenti.json: quello che l'agente salva per l'archivio
      work/                     appunti e registri dell'agente
      repo/                     la copia del ramo website dello sviluppatore
```

- **Dove**: `AI_COMPANY_DATA` sposta la cartella dati (per le prove o per tenerla altrove). Un'organizzazione che non ha la sua cartella in `orgs/` non esiste: l'API risponde 404 e non crea nulla.
- **Una cartella, un programma**: `in-uso.pid` tiene il pid di chi la usa e, quando ascolta, la sua porta. Un secondo programma sulla stessa cartella non parte e dice quale pid la tiene e dove sta il file; se il pid non c'è più, il file si sostituisce da solo. Dopo un riavvio del Mac lo stesso numero può essere toccato a un altro programma: se quel pid non è ai-company, cancella `in-uso.pid` e riparti.
- **Alla prima partenza dopo l'aggiornamento** il programma trova il database unico di prima (`data/ai-company.sqlite` in questo repo, o `AI_COMPANY_DB`) e fa il passaggio, una volta sola:
  1. fa una copia di sicurezza accanto al database di prima, `prima-delle-istanze-AAAA-MM-GG.sqlite`;
  2. copia il database in ogni `orgs/<organizzazione>/org.sqlite` e toglie le righe delle altre organizzazioni;
  3. copia le cartelle dei task di `<organizzazione>/tasks/` (in questo repo) nella cartella dati, senza `repo/` e senza link simbolici (la copia dell'agente si rifà al prossimo giro di sviluppo), e le sessioni di Claude Code di ogni task da `~/.claude/projects/<vecchia work/>` a `~/.claude/projects/<nuova work/>`, senza sovrascrivere quelle che ci sono già; una copia di sessioni che non riesce è solo un avviso nel log (le sessioni si ritrovano lo stesso, più lentamente);
  4. controlla i conti, tabella per tabella, e registra le organizzazioni in `sistema.sqlite`;
  5. solo alla fine rinomina il database di prima in `ai-company.sqlite.migrato`.

  Il lavoro si prepara in una cartella di appoggio e va al suo posto solo alla fine. Se qualcosa non riesce, non resta niente a metà, il database di prima è come era e alla partenza dopo si riprova. I file dei task originali in `ai-company/<organizzazione>/tasks/` non si toccano né si spostano: restano lì, ma da qui in poi la bacheca lavora sulle copie nella cartella dati.
- **La bacheca di prima va chiusa**. Se un programma tiene aperto il database di prima (la bacheca vecchia, o una shell `sqlite3` rimasta aperta) il passaggio si rifiuta con un messaggio e il programma non parte: chiudi quel programma e riavvia, non è stato toccato niente.
- **Il database di prima c'è ancora, ma il passaggio non parte**: il log lo dice con un avviso e uno dei due motivi, «la cartella orgs/ ha già delle organizzazioni» o «l'elenco delle organizzazioni non è vuoto» (le organizzazioni sono già registrate). Succede anche quando il passaggio è riuscito ma l'ultima rinomina in `ai-company.sqlite.migrato` no: quella partenza si ferma con l'errore, che dice che il passaggio è fatto; la partenza dopo parte con l'avviso. Le organizzazioni sono già al loro posto: rinomina a mano il database di prima in `ai-company.sqlite.migrato` e l'avviso sparisce.
- **Senza database di prima** (installazione nuova) non succede niente: se l'elenco è vuoto, il programma importa una volta sola le organizzazioni (`org.json`), gli agenti (`agents/*.md`) e i task (`task.md`) dai file vecchi in `AI_COMPANY_ROOT`, con il costo dei giri dai registri `work/run-*.jsonl`.

**Il database di ogni organizzazione è l'unica copia di task, giri e diario**: tienine un backup (vedi [Backup](#backup)). `org.json` e `sofia.md` sono stati tolti dal repo; se servono si recuperano dalla storia:

```bash
git show 28ed381a:qrevely/org.json
git show 28ed381a:qrevely/agents/sofia.md
```

L'agente non legge né scrive i database: nella cartella dati il sandbox gli apre solo la cartella del suo task, mai `org.sqlite` né `sistema.sqlite`.

## Backup

- **Database**: uno per organizzazione, più `sistema.sqlite`. Usa il backup di SQLite, che funziona anche a programma acceso e dà un file solo, completo:

  ```bash
  D=~/Library/Application\ Support/ai-company
  sqlite3 "$D/orgs/qrevely/org.sqlite" ".backup copia.sqlite"
  sqlite3 "$D/sistema.sqlite" ".backup copia-sistema.sqlite"
  ```

  Copiare il solo `org.sqlite` non basta: dopo un arresto brusco le ultime scritture confermate possono stare ancora in `org.sqlite-wal` (con `-shm` accanto). Se copi i file, a programma spento, copia insieme i tre.

- **Cartelle dei task** (`orgs/<organizzazione>/tasks/`): sono file, non stanno in git; copiale insieme ai database.
- **Documenti consegnati**: quelli che vuoi in git li copi dalla cartella del task a mano.

## Sviluppo

Due terminali:

```bash
cd app && npm run dev    # servizi con ricarica, REPL di Moleculer, porta 4700
cd web && npm run dev    # Vite su 127.0.0.1:5173, con /api inoltrato a 127.0.0.1:4700
```

Crea il proprietario dal link stampato da `app` (sulla porta 4700), poi usa `http://127.0.0.1:5173`: il cookie vale per tutte le porte di `127.0.0.1`, ma non per `localhost`, che quindi non va usato.

## Test

Da `app`:

```bash
npx jest            # logica, servizi e API, con un claude finto e una cartella dati temporanea
npx eslint . && npx prettier --check lib services test
```

Dalla radice del repo:

```bash
python3 app/test/browser/board_check.py    # l'app nel browser (Playwright), claude e codex finti, dati temporanei, contrasti compresi
python3 app/test/browser/foto.py <cartella>  # foto delle pagine a 1280 e 390 px accanto alle bozze (cartella fuori dal repo)
node app/test/isolation/isolation.js       # isolamento dal vivo con il vero claude (haiku): consuma un po' di abbonamento
node app/test/isolation/isolation.js --a-secco  # stesse cartelle e regole, senza claude: non consuma
```

La prova di isolamento usa una copia dei permessi di QRevely scritta nello script e non tocca mai i database veri. Si costruisce una cartella dati di prova con la forma di quella vera e nello stesso posto, `~/Library/Application Support/ai-company-prova-isolamento/` (tolta alla fine): `sistema.sqlite` e `orgs/qrevely/org.sqlite` finti, e il task in `orgs/qrevely/tasks/<id>` accanto al database della sua organizzazione. Per provare che l'agente non legge né scrive i due database stampa «ATTESO» o «NON ATTESO» per ognuna delle otto prove (B14-B17 con Bash, T6-T9 con Read e Write) ed esce con 1 se una passa. Se la cartella di prova c'è già, da una prova interrotta, si ferma: toglila e rilancia.
