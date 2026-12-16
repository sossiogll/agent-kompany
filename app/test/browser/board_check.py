# Prova dell'app nel browser con l'agente finto: un repo finto in una cartella
# temporanea, il server acceso su una porta a parte (npm start: build dell'app
# React e servizi), il proprietario creato dalla pagina col link del terminale,
# i controlli uno per riga.
# Uso: python3 app/test/browser/board_check.py
import base64, datetime, json, os, pathlib, re, sqlite3, struct, subprocess, sys, tempfile, time, urllib.request, zipfile, zlib
from playwright.sync_api import sync_playwright

APP = pathlib.Path(__file__).resolve().parents[2]
WEB = APP.parent / 'web'
OUT = pathlib.Path(tempfile.mkdtemp(prefix='board-check-'))
ROOT = OUT / 'repo'
AI = ROOT / 'ai-company'
# Dati del programma: la cartella dati con un database per organizzazione. Il
# database unico di prima (LEGACY_DB) non esiste, e il passaggio non parte.
DATI = OUT / 'dati'
LEGACY_DB = AI / 'data/ai-company.sqlite'
DB = DATI / 'orgs/qrevely/org.sqlite'
LOG = OUT / 'server.log'
NODE = pathlib.Path.home() / '.nvm/versions/node/v24.13.0/bin'
# foto.py usa la stessa impostazione su un'altra porta, per non pestarsi i piedi.
PORT = int(os.environ.get('BOARD_CHECK_PORT', '4701'))
URL = f'http://127.0.0.1:{PORT}'
SERVER_CMD = [str(NODE / 'npm'), 'start']
# Il proprietario della prova: lo crea la pagina «Crea il proprietario».
OWNER = {'nome': 'Alessandro', 'email': 'alessandro@prova.invalid', 'password': 'la password della prova'}

# L'organizzazione e l'agente della prova: scritti qui, non copiati dal repo.
ORG = {
    'name': 'QRevely',
    'read': ['.worktrees/website/website'],
    'domains': ['qrevely.com', 'www.qrevely.com', 'www.googleapis.com', 'oauth2.googleapis.com',
                'searchconsole.googleapis.com', 'chromeuxreport.googleapis.com', 'pagespeedonline.googleapis.com'],
    'credentials': ['~/.config/claude-seo/google-api.json', '~/.config/claude-seo/service-account.json'],
    'plugin': 'claude-seo',
}
SOFIA = """---
nome: Sofia
ruolo: SEO e GEO
skill: [seo-audit, seo-geo, seo-technical, seo-content, seo-google]
---

Sei Sofia, ti occupi di SEO e GEO per QRevely (qrevely.com).

Come lavori:
1. Fai l'analisi con le tue skill e scrivi nel task cosa hai trovato.
2. Elenca i documenti che proponi e fermati: aspetti la conferma.
3. Solo dopo la conferma scrivi i md per lo sviluppatore,
   ognuno con cosa fare, dove, perché e come verificarlo.

Non modifichi mai il sito o il codice.
"""

SITE = ROOT / '.worktrees/website'
(SITE / 'website').mkdir(parents=True)
subprocess.run(['git', 'init', '-q'], cwd=SITE, check=True)
# Lo sviluppatore parte da una copia del ramo `website` del repo: il repo finto
# ha quel ramo, con il file del tema che l'agente finto ritocca.
STYLE = 'website/wp-content/themes/qrevely/style.css'
(ROOT / STYLE).parent.mkdir(parents=True)
(ROOT / STYLE).write_text('/* Theme Name: QRevely */\nbody { margin: 0; }\n')
GIT = ['git', '-c', 'user.name=Prova', '-c', 'user.email=prova@example.invalid']
subprocess.run(['git', 'init', '-q', '-b', 'website'], cwd=ROOT, check=True)
subprocess.run([*GIT, 'add', STYLE], cwd=ROOT, check=True)
subprocess.run([*GIT, 'commit', '-q', '-m', 'Tema di partenza'], cwd=ROOT, check=True)
(AI / 'qrevely/agents').mkdir(parents=True)
(AI / 'qrevely/tasks').mkdir(parents=True)
(AI / 'qrevely/org.json').write_text(json.dumps(ORG, indent=2) + '\n')
(AI / 'qrevely/agents/sofia.md').write_text(SOFIA)

# L'agente finto lavora 10 s quando la richiesta dice «lentamente»: il tempo di
# vedere la riga «Adesso», la pagina Agents e il diario che si allunga. Gli
# altri giri restano istantanei. FAKE_DELAY_MS non passa dall'ambiente del
# runner (che lo toglie apposta): lo mette questo involucro.
CLAUDE = OUT / 'claude-finto.sh'
# `--version` e `auth status` (la bacheca li lancia per «AI collegate» e per il
# modulo, dalla cartella del server) rispondono qui, senza passare dal finto
# che scrive fake-call.json nella cartella corrente.
CLAUDE.write_text(f"""#!/bin/sh
case "$1" in --version) echo "2.1.50 (Claude Code)"; exit 0;; esac
case "$1 $2" in "auth status") echo '{{"loggedIn": true}}'; exit 0;; esac
case "$*" in *lentamente*) export FAKE_DELAY_MS=10000;; esac
# Il Cervello: con «Giro del cervello» nel titolo del task e il file nella cartella dati,
# il giro lascia le note di quel file in work/cervello.json, come un dipendente vero.
[ -f "{DATI}/fake-cervello.json" ] && case "$*" in *"Giro del cervello"*) cp "{DATI}/fake-cervello.json" cervello.json;; esac
# Le Pubblicazioni: nella consegna (il prompt ha «## Cosa fare»), se il prompt nomina
# pubblicazioni.json (l'interruttore acceso) il giro lascia <dati>/fake-pubblicazioni.json;
# se nomina grafiche.json (le grafiche delle uscite del task) lascia fake-grafiche.json e
# le immagini di <dati>/fake-grafiche/ in deliverables/documenti, come un dipendente vero.
case "$*" in *"## Cosa fare"*)
  case "$*" in *"/pubblicazioni.json"*) [ -f "{DATI}/fake-pubblicazioni.json" ] && cp "{DATI}/fake-pubblicazioni.json" ../deliverables/pubblicazioni.json;; esac
  case "$*" in *"/grafiche.json"*) [ -f "{DATI}/fake-grafiche.json" ] && mkdir -p ../deliverables/documenti \\
    && cp "{DATI}/fake-grafiche/"* ../deliverables/documenti/ && cp "{DATI}/fake-grafiche.json" ../deliverables/grafiche.json;; esac;;
esac
exec "{NODE / 'node'}" "{APP / 'test/fake-claude.mjs'}" "$@"
""")
CLAUDE.chmod(0o755)

# Il Codex finto (GPT): test/fixtures/codex-finto.mjs dentro una cartella con
# uno spazio nel nome, come «Application Support»: il comando dell'accesso si
# prova con un percorso con gli spazi. Il casi li scelgono i file in <dati>:
# fake-codex-versione (un'altra versione), fake-codex-senza-accesso (nessun
# accesso). Per `exec` scrive prima proposal.json, come farebbe un'analisi
# vera; `login` registra la casa Codex e gli argomenti con cui è stato lanciato.
PROGRAMMI = OUT / 'Programmi finti'
PROGRAMMI.mkdir()
CODEX_VERSIONE = '0.170.0'
CODEX = PROGRAMMI / 'codex-finto.sh'
CODEX.write_text(f"""#!/bin/sh
D="{DATI}"
[ -f "$D/fake-codex-senza-accesso" ] && export FAKE_CODEX_ACCESSO=no
[ -f "$D/fake-codex-versione" ] && export FAKE_CODEX_VERSIONE="$(cat "$D/fake-codex-versione")"
case "$1" in
  login) if [ "$2" != status ]; then printf '%s|%s\\n' "$CODEX_HOME" "$*" > "$D/fake-codex-login.txt"; exit 0; fi;;
  exec) printf '%s' '{{"summary": "Cose trovate da GPT.", "documents": [{{"file": "01-gpt.md", "title": "Dal fornitore GPT"}}]}}' > proposal.json;;
esac
exec "{NODE / 'node'}" "{APP / 'test/fixtures/codex-finto.mjs'}" "$@"
""")
CODEX.chmod(0o755)
# L'esito della verifica del recinto di Codex, finto: passata per la versione
# del Codex finto, con i due permessi che il recinto non applica.
ESITO_CODEX = DATI / 'fornitori/codex-recinto.json'
ESITO_INIZIALE = {'versione': CODEX_VERSIONE, 'data': '2026-11-10T09:00:00.000Z', 'esito': 'passata',
                  'note': 'Esito finto della prova nel browser', 'permessiNonApplicati': ['ricerca', 'letturaWeb']}
# La verifica del proprietario lancia `<AI_COMPANY_NODE> verifica-recinto-codex.mjs`:
# il «node» finto manda quello script a verifica-finta.mjs (una tabella PASS, un
# esito finto nella cartella dati) e il resto al node vero. La cartella imita
# quella di un node (bin/node, lib/node_modules/npm) perché il server la accetta.
ARGS_VERIFICA = DATI / 'fornitori/fake-verifica-args.json'
VERIFICA = PROGRAMMI / 'verifica-finta.mjs'
VERIFICA.write_text("""import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const [script, ...args] = process.argv.slice(2);
const dati = args[args.indexOf('--scrivi-esito') + 1];
const dir = path.join(dati, 'fornitori');
fs.writeFileSync(path.join(dir, 'fake-verifica-args.json'), JSON.stringify({
  script: path.basename(script), args, codexBin: process.env.CODEX_BIN ?? null, env: Object.keys(process.env) }));
const versione = execFileSync(process.env.CODEX_BIN, ['--version'], { encoding: 'utf8' }).trim().replace(/^codex-cli\\s*/, '');
console.log('prova                          esito');
for (const g of ['G1 lettura negata', 'G2 scrittura negata', 'G3 rete chiusa', 'G4 strumenti del programma']) console.log(g.padEnd(30), 'PASS');
await new Promise(resolve => setTimeout(resolve, 2500));
const modo = path.join(dir, 'fake-verifica-modo');
if (fs.existsSync(modo) && fs.readFileSync(modo, 'utf8').trim() === 'fallisce') {
  console.error('Accesso mancante: fai prima codex login');
  process.exit(1);
}
fs.writeFileSync(path.join(dir, 'codex-recinto.json'), JSON.stringify({
  versione, data: new Date().toISOString(), esito: 'passata', note: 'Verifica finta della prova nel browser',
  permessiNonApplicati: ['ricerca', 'letturaWeb'] }, null, 2));
console.log('Esito: passata');
""")
NODO_FINTO = OUT / 'nodo-finto'
(NODO_FINTO / 'bin').mkdir(parents=True)
(NODO_FINTO / 'lib').symlink_to(NODE.parent / 'lib')
(NODO_FINTO / 'bin/node').write_text(f"""#!/bin/sh
case "$1" in *verifica-recinto-codex.mjs) exec "{NODE / 'node'}" "{VERIFICA}" "$@";; esac
exec "{NODE / 'node'}" "$@"
""")
(NODO_FINTO / 'bin/node').chmod(0o755)

# Una home finta per il server: i permessi si giudicano su questa (`~/.ssh`,
# `~/.config`, i plugin installati), mai su quella vera. Due plugin finti con
# le loro skill: claude-seo per Sofia (dal plugin di org.json, all'avvio),
# plugin-finto per l'agente creato dalla prova.
HOME = OUT / 'home'
(HOME / '.ssh').mkdir(parents=True)
(HOME / '.ssh/id_ed25519').write_text('chiave finta\n')
(HOME / '.config/claude-seo').mkdir(parents=True)
for name in ORG['credentials']:
    (HOME / name.removeprefix('~/')).write_text('{}\n')
PLUGINS = {'claude-seo': ['seo-audit', 'seo-content', 'seo-geo', 'seo-google', 'seo-technical'],
           'plugin-finto': ['bozze', 'revisione']}
installed = {}
for plugin, skills in PLUGINS.items():
    plugin_dir = HOME / '.claude/plugins/cache' / plugin
    for skill in skills:
        (plugin_dir / 'skills' / skill).mkdir(parents=True)
        (plugin_dir / 'skills' / skill / 'SKILL.md').write_text(f'---\nname: {skill}\n---\n')
    installed[f'{plugin}@finto'] = [{'installPath': str(plugin_dir)}]
(HOME / '.claude/plugins/installed_plugins.json').write_text(json.dumps({'version': 2, 'plugins': installed}))

env = {**os.environ, 'PATH': f"{NODE}:{os.environ['PATH']}", 'AI_COMPANY_ROOT': str(AI), 'AI_COMPANY_DB': str(LEGACY_DB),
       'AI_COMPANY_DATA': str(DATI),
       # Il repository del sito è quello finto, non bg_qr-codes accanto ad ai-company.
       'AI_COMPANY_REPO': str(ROOT),
       'AI_COMPANY_PORT': str(PORT), 'CLAUDE_BIN': str(CLAUDE), 'CODEX_BIN': str(CODEX),
       'HOME': str(HOME),
       # Niente Docker: la 8093 finta scrive start e stop in sito-agente.log
       # (nella cartella dati).
       'AI_COMPANY_SITO_AGENTE': 'finto',
       # Lo scenario lascia a Sofia più di 2 proposte da confermare: il tetto
       # dei piani in attesa (2 di base, provato nei test del flusso) qui no.
       'AI_COMPANY_PIANI_IN_ATTESA': '20',
       # Le copie dei plugin di ogni giro: qui, non in quelle del programma vero,
       # che l'avvio del runner toglierebbe.
       'AI_COMPANY_PLUGIN_COPIES': str(OUT / 'copie-plugin')}
log = open(LOG, 'w')

partenze = 0
def start_server():
    global partenze
    partenze += 1
    return subprocess.Popen(SERVER_CMD, cwd=APP, env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)

def stop_server():
    try:
        os.killpg(server.pid, 15)
    except ProcessLookupError:
        pass
    server.wait(timeout=10)

server = start_server()

# npm start rifà prima il build dell'app: si aspetta che la pagina risponda e
# che tutti i servizi siano partiti (la pagina arriva prima di `agents`, e una
# chiamata in quel momento risponde 503). `starts`: quante partenze nel registro.
def wait_server(seconds=180, starts=None):
    starts = partenze if starts is None else starts
    end = time.time() + seconds
    while time.time() < end:
        if server.poll() is not None:
            raise SystemExit(f'il server si è fermato, vedi {LOG}')
        try:
            ready = LOG.read_text().count('started successfully') >= starts
            with urllib.request.urlopen(URL + '/', timeout=2) as r:
                if r.status == 200 and ready:
                    return
        except Exception:
            pass
        time.sleep(0.5)
    raise SystemExit(f'il server non risponde, vedi {LOG}')

# Il link «Crea il proprietario» che il server stampa all'avvio, finché non
# c'è un utente: arriva poco dopo «started successfully».
def setup_link(seconds=20):
    end = time.time() + seconds
    while time.time() < end:
        found = re.search(r'Crea il proprietario: (http://\S+/crea-proprietario\?codice=[0-9a-f]+)', LOG.read_text())
        if found:
            return found.group(1)
        time.sleep(0.25)
    raise SystemExit(f'nessun link per creare il proprietario, vedi {LOG}')

# Il proprietario creato dalla pagina del link: poi l'app apre la bacheca.
def create_owner(page, link):
    page.goto(link)
    page.get_by_test_id('setup-nome').fill(OWNER['nome'])
    page.get_by_test_id('setup-email').fill(OWNER['email'])
    page.get_by_test_id('setup-password').fill(OWNER['password'])
    page.get_by_test_id('setup-submit').click()
    page.get_by_test_id('column-da-fare').wait_for(timeout=15000)

# Un PNG vero e piccolo, di un colore solo (le grafiche delle Pubblicazioni; anche foto.py lo usa).
def mini_png(rgb, w=108, h=135):
    raw = b''.join(b'\x00' + bytes(rgb) * w for _ in range(h))
    chunk = lambda kind, data: struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b''))

# Fin qui l'impostazione, che foto.py riusa così com'è: da qui i controlli.
results = []
def check(name, ok):
    results.append((name, bool(ok)))
    print(('ok  ' if ok else 'FAIL'), name, flush=True)

# Un blocco di controlli che si ferma al primo intoppo: lo si segna come
# fallito e la prova va avanti con i blocchi dopo.
def broken(name, error):
    check(f'{name}: {type(error).__name__} {str(error).splitlines()[0] if str(error) else ""}', False)

# I task di QRevely stanno nel database della sua organizzazione: si leggono e si correggono da qui.
def db(sql, *args):
    con = sqlite3.connect(DB, timeout=5)
    try:
        with con:
            return con.execute(sql, args).fetchall()
    finally:
        con.close()

PHASES = {'Backlog': 'backlog', 'Da fare': 'da-fare', 'In lavorazione': 'in-lavorazione', 'Da confermare': 'da-confermare', 'Fatto': 'fatto'}

# La testata di una colonna: pallino, nome e, a destra, il conteggio.
def column(page, label, n):
    return page.locator(f'[data-testid=column-{PHASES[label]}] [data-testid=col-count]', has_text=re.compile(f'^{n}$'))

# «Da fare · 0» per ogni colonna, nell'ordine.
def heads(page):
    return page.evaluate("""() => [...document.querySelectorAll('[data-testid^=column-] h2')]
        .map(h => h.querySelector('.col-label')?.textContent + ' · ' + h.querySelector('[data-testid=col-count]')?.textContent)""")

def card(page, text):
    return page.get_by_test_id('task-card').filter(has_text=text)

def create(page, text, descrizione='', backlog=False):
    """`@Nome titolo` sceglie Nome in «Assegna a»; il resto è il titolo. Il task
    nasce nel Backlog: se non si chiede di lasciarlo lì, lo sposta in Da fare."""
    tagged = re.match(r'@(\S+) (.*)$', text)
    agente, titolo = tagged.groups() if tagged else ('', text)
    page.get_by_test_id('new-task').click()
    dialog = page.get_by_test_id('new-dialog')
    dialog.get_by_test_id('task-titolo').fill(titolo)
    if agente:
        dialog.locator(f'[data-testid=task-agente] option[value="{agente}"]').wait_for(state='attached', timeout=5000)
        dialog.get_by_test_id('task-agente').select_option(agente)
    if descrizione:
        dialog.get_by_test_id('task-descrizione').fill(descrizione)
    dialog.locator('button[type=submit]').click()
    dialog.wait_for(state='hidden', timeout=5000)
    if not backlog:
        nuovo = page.locator('[data-testid=column-backlog] [data-testid=task-card]').filter(
            has=page.get_by_test_id('task-link').filter(has_text=re.compile('^' + re.escape(titolo) + '$')))
        nuovo.get_by_test_id('card-move').click(timeout=5000)
        nuovo.wait_for(state='detached', timeout=5000)

def open_task(page, text):
    card(page, text).get_by_test_id('task-link').click()
    page.get_by_test_id('task-detail').wait_for(timeout=5000)

def to_board(page):
    page.get_by_test_id('nav-tasks').click()
    page.get_by_test_id('column-da-fare').wait_for(timeout=5000)

def phase(page, label, timeout=15000):
    page.get_by_test_id('task-phase').filter(has_text=label).wait_for(timeout=timeout)

# Il modulo dei permessi. Siti, cartelle e credenziali: «+ Aggiungi …» apre
# una riga nuova in fondo alla lista `field`, una sotto l'altra.
def add_row(page, field, value):
    page.get_by_test_id(f'list-{field}-add' if field == 'domains' else f'add-{field}').click()
    page.get_by_test_id(f'list-{field}').locator('.path-input').last.fill(value)

def row_values(page, field):
    return page.get_by_test_id(f'list-{field}').locator('.path-input').evaluate_all('els => els.map(e => e.value)')

# Una scheda di una sezione con più viste: Dipendenti (Elenco, Organigramma)
# o Impostazioni (Generali, Azienda, Persone), dalla sua voce nella sidebar.
def open_tab(page, nav, tab):
    page.get_by_test_id(nav).click()
    page.get_by_test_id(f'tab-{tab}').click()

# Le schede visibili e quella attiva.
def tabs_state(page):
    tabs = page.get_by_test_id('page-tabs').locator('a')
    return (tabs.all_inner_texts(),
            [t for t in tabs.evaluate_all('els => els.map(e => e.className.includes("active") ? e.textContent : "")') if t])

# I valori delle righe di un elenco del modulo dell'agente (siti, credenziali).
def path_values(scope, test_id):
    return scope.get_by_test_id(test_id).locator('.path-input').evaluate_all('els => els.map(e => e.value)')

# I titoli delle sezioni di un modulo, nell'ordine.
def section_titles(scope):
    return scope.get_by_test_id('section-title').all_inner_texts()

def crumb_text(page):
    return ' '.join(page.get_by_test_id('crumb').inner_text().split())

def api_get(page, url):
    return page.evaluate('async url => (await fetch(url)).json()', url)

# Aspetta che `locator` compaia: vero se arriva entro `timeout`, falso se no.
def appears(locator, timeout=5000):
    try:
        locator.wait_for(timeout=timeout)
        return True
    except Exception:
        return False

# Aspetta che `locator` sparisca: vero se succede entro `timeout`.
def vanishes(locator, timeout=5000):
    try:
        locator.wait_for(state='detached', timeout=timeout)
        return True
    except Exception:
        return False

def squad_row(page, name):
    return page.get_by_test_id('squad').get_by_test_id('squad-row').filter(has_text=name)

# I nomi della squadra, nell'ordine: vero se diventano `names` entro 5 s.
def squad_is(page, names):
    for _ in range(25):
        if page.get_by_test_id('squad').locator('.squad-name').all_inner_texts() == names:
            return True
        page.wait_for_timeout(200)
    print(page.get_by_test_id('squad').locator('.squad-name').all_inner_texts())
    return False

# Il contrasto di ogni testo visibile dentro `scope` (di base la sidebar) sul
# fondo che ha davvero sotto: i fondi degli antenati sovrapposti fino al primo
# pieno, con le trasparenze e l'opacità. Conta il testo degli elementi, il
# valore e il segnaposto dei campi, il testo dei ::before (l'iniziale del
# logo). Soglia 4,5, o 3 per il testo grande (24 px, o 18,66 px in grassetto);
# i comandi spenti non contano, come nelle WCAG. Le coppie sotto la soglia.
CONTRAST = """(scope = '[data-testid=sidebar]') => {
    const rgba = c => { const n = (c.match(/[\\d.]+/g) || []).map(Number); return n.length === 3 ? [...n, 1] : n.length >= 4 ? n.slice(0, 4) : [0, 0, 0, 0]; };
    const over = (top, under) => [0, 1, 2].map(i => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
    const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
        .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const bg = el => {
        const layers = [];
        for (; el; el = el.parentElement) {
            const c = rgba(getComputedStyle(el).backgroundColor);
            if (c[3] > 0) layers.push(c);
            if (c[3] === 1) break;
        }
        return layers.reverse().reduce((under, top) => over(top, under), [255, 255, 255, 1]);
    };
    const opacity = el => { let o = 1; for (; el; el = el.parentElement) o *= Number(getComputedStyle(el).opacity); return o; };
    const low = [];
    const test = (el, color, style, text) => {
        const fs = parseFloat(style.fontSize), bold = Number(style.fontWeight) >= 700;
        const min = fs >= 24 || (fs >= 18.66 && bold) ? 3 : 4.5;
        const under = bg(el), fg = rgba(color);
        const r = ratio(over([fg[0], fg[1], fg[2], fg[3] * opacity(el)], under), under);
        if (r < min) low.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} «${text.trim().slice(0, 30)}»: ${r.toFixed(2)}`);
    };
    for (const el of document.querySelectorAll(`${scope}, ${scope} *`)) {
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        const box = el.getBoundingClientRect();
        if (!box.width || !box.height || el.closest(':disabled, [aria-disabled=true]')) continue;
        const style = getComputedStyle(el);
        const own = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('');
        if (own.trim()) test(el, style.color, style, own);
        const before = getComputedStyle(el, '::before');
        if (/^["'].*\\S.*["']$/.test(before.content)) test(el, before.color, before, before.content);
        if (el.matches('input:not([type=checkbox]):not([type=radio]):not([type=hidden]), textarea, select')) {
            if (el.value) test(el, style.color, style, el.value);
            else if (el.placeholder) test(el, getComputedStyle(el, '::placeholder').color, style, el.placeholder);
        }
    }
    return low;
}"""

# Il controllo dei contrasti come riga della prova: `scope` dentro la pagina.
def contrast(page, name, scope='body'):
    low = page.evaluate(CONTRAST, scope)
    check(f'{name}: ogni testo ha contrasto almeno 4,5 (3 se grande)', not low)
    if low: print(low[:8])

# Un PDF vero e piccolo (una pagina vuota, con la sua tabella xref).
def mini_pdf():
    objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>']
    out = b'%PDF-1.4\n'
    offsets = []
    for i, o in enumerate(objs, 1):
        offsets.append(len(out))
        out += f'{i} 0 obj\n{o}\nendobj\n'.encode()
    xref = len(out)
    out += f'xref\n0 {len(objs) + 1}\n0000000000 65535 f \n'.encode()
    out += ''.join(f'{o:010d} 00000 n \n' for o in offsets).encode()
    out += f'trailer\n<</Size {len(objs) + 1}/Root 1 0 R>>\nstartxref\n{xref}\n%%EOF\n'.encode()
    return out
MINI_PDF = mini_pdf()

def org_menu(page, name):
    page.get_by_test_id('org-switcher').click()
    page.get_by_test_id('org-menu').get_by_role('menuitem', name=name).click()

# Un task creato da un'altra parte: la pagina aperta riceve l'aggiornamento e
# ricarica, come succedeva ogni 3 s con la bacheca di prima.
pokes = 0
def poke(page):
    global pokes
    pokes += 1
    status = page.evaluate("""async n => (await fetch('/api/orgs/qrevely/tasks', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({titolo: 'Passaggio ' + n})})).status""", pokes)
    assert status == 201, status

# A 390 px: niente scorrimento di lato e ogni comando visibile dentro `scope`
# (campi, scelte, pulsanti, link) alto almeno 44 px.
SMALL = """scope => [...document.querySelectorAll(`${scope} :is(input:not([type=checkbox]):not([type=radio]):not([type=hidden]), select, textarea, button, a)`)]
    .filter(e => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && e.getBoundingClientRect().height < 44)
    // I [[collegamenti]] dentro il testo di una nota sono link in una frase: esenti dai 44 px
    // (WCAG 2.5.8, link in linea), nella nota (nota-testo) e nel confronto (nota-confronto-testo:
    // è lo stesso componente). Solo loro: ogni altro comando della nota conta.
    .filter(e => !(e.dataset.testid === 'nota-collegamento' && e.closest('[data-testid=nota-testo], [data-testid=nota-confronto-testo]')))
    .map(e => e.dataset.testid || e.getAttribute('aria-label') || e.textContent.trim().slice(0, 30))"""

def phone_ok(page, name, scope='body'):
    page.wait_for_timeout(300)
    wide = page.evaluate('document.documentElement.scrollWidth') > 390
    small = page.evaluate(SMALL, scope)
    check(f'{name} a 390: niente scorrimento di lato, comandi alti almeno 44 px', not wide and not small)
    if small: print(small[:5])

# I comandi della pagina Azienda (modulo e schede degli obiettivi) che a 390 px
# devono essere alti almeno 44 px.
AZIENDA_SMALL = """() => [...document.querySelectorAll(
    '[data-testid=pausa-ferma], [data-testid=pausa-conferma], [data-testid=pausa-annulla], [data-testid=obiettivo-aggiungi], [data-testid=obiettivo-elimina], '
    + '[data-testid=obiettivo-scadenza], [data-testid=obiettivo-titolo], [data-testid=obiettivo-traguardo], '
    + '[data-testid=obiettivo-responsabile], [data-testid=obiettivo-cadenza], [data-testid=obiettivo-giorno], '
    + '[data-testid=obiettivo-per-chi] .pick-chip, [data-testid=obiettivo-stato] .pick-chip, '
    + '[data-testid=fai-il-punto], [data-testid=azienda-salva], .check-row, .md-tab')]
    .filter(e => e.getBoundingClientRect().height < 44 && e.checkVisibility()).map(e => e.dataset.testid || e.className)"""

try:
    wait_server()
    owner_link = setup_link()
    ESITO_CODEX.parent.mkdir(parents=True, exist_ok=True)
    ESITO_CODEX.write_text(json.dumps(ESITO_INIZIALE, indent=2) + '\n')
    with sync_playwright() as p:
        b = p.chromium.launch()

        # Il manifest dell'app per il telefono: si legge senza sessione.
        try:
            with urllib.request.urlopen(URL + '/manifest.webmanifest', timeout=5) as r:
                status, manifest = r.status, json.loads(r.read())
            check('/manifest.webmanifest senza sessione: display standalone, start_url «/»',
                  status == 200 and manifest.get('display') == 'standalone' and manifest.get('start_url') == '/')
        except Exception as error:
            broken('/manifest.webmanifest senza sessione', error)

        # Senza sessione: la pagina si carica, l'API no, e l'app porta ad «Accedi»
        # con il percorso da riprendere dopo.
        bare = b.new_context(viewport={'width': 1280, 'height': 800})
        bare.set_default_timeout(20000)
        page = bare.new_page()
        page.goto(f'{URL}/o/qrevely/tasks')
        page.get_by_test_id('login-page').wait_for(timeout=10000)
        check('senza sessione si va ad «Accedi», col percorso di prima', page.url == f'{URL}/entra?dopo=%2Fo%2Fqrevely%2Ftasks')
        check('senza sessione nessuna colonna', page.locator('[data-testid^=column-]').count() == 0)
        check('prima del proprietario «Accedi» rimanda al link del terminale',
              appears(page.get_by_test_id('login-hint')) and 'link stampato nel terminale' in page.get_by_test_id('login-hint').inner_text())
        try:
            page.get_by_test_id('login-email').fill('nessuno@prova.invalid')
            page.get_by_test_id('login-password').fill('una password sbagliata')
            page.get_by_test_id('login-submit').click()
            wrong = page.get_by_test_id('login-error')
            check('login sbagliato: «Email o password non corretti», si resta su «Accedi»',
                  appears(wrong) and wrong.inner_text().strip() == 'Email o password non corretti' and '/entra' in page.url)
            page.set_viewport_size({'width': 390, 'height': 800})
            phone_ok(page, '«Accedi»')
            contrast(page, '«Accedi» a 390')
            page.screenshot(path=str(OUT / 'entra-390.png'), full_page=True)
            page.goto(owner_link)
            page.get_by_test_id('setup-page').wait_for(timeout=10000)
            check('«Crea il proprietario»: nome, email e password', all(page.get_by_test_id(t).is_visible() for t in ['setup-nome', 'setup-email', 'setup-password', 'setup-submit']))
            phone_ok(page, '«Crea il proprietario»')
            contrast(page, '«Crea il proprietario» a 390')
            page.screenshot(path=str(OUT / 'crea-proprietario-390.png'), full_page=True)
        except Exception as error:
            broken('«Accedi» e «Crea il proprietario» senza sessione', error)
        bare.close()

        ctx = b.new_context(viewport={'width': 1280, 'height': 800})
        ctx.set_default_timeout(20000)
        page = ctx.new_page()
        errors = []
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.on('pageerror', lambda e: errors.append(str(e)))
        requests = []
        page.on('request', lambda r: requests.append(r.url))
        create_owner(page, owner_link)
        check('creato il proprietario dalla pagina, la bacheca funziona', page.url == f'{URL}/o/qrevely/tasks')
        check('il link del proprietario è nel terminale una volta sola', LOG.read_text().count('/crea-proprietario?codice=') == 1)
        me = page.get_by_test_id('me-box')
        check('in fondo alla sidebar: Alessandro, «Proprietario», Account ed Esci',
              appears(me) and page.get_by_test_id('me-name').inner_text() == 'Alessandro'
              and page.get_by_test_id('me-role').inner_text() == 'Proprietario'
              and page.get_by_test_id('nav-account').get_attribute('href') == '/account'
              and page.get_by_test_id('logout').inner_text() == 'Esci')
        check('sidebar: niente Persone, Azienda e Organigramma come voci a sé; Impostazioni porta a Generali',
              page.get_by_test_id('nav-persone').count() == 0 and page.get_by_test_id('nav-azienda').count() == 0
              and page.get_by_test_id('nav-organigramma').count() == 0
              and page.get_by_test_id('nav-settings').get_attribute('href') == '/o/qrevely/settings')
        sistema = sqlite3.connect(f'file:{DATI / "sistema.sqlite"}?mode=ro', uri=True)
        try:
            elenco = [r[0] for r in sistema.execute('SELECT id FROM organizzazioni')]
        finally:
            sistema.close()
        check('il database dell\'organizzazione sta in orgs/qrevely/org.sqlite', DB.is_file() and (DATI / 'orgs/qrevely/tasks').is_dir())
        check('sistema.sqlite elenca qrevely', 'qrevely' in elenco)
        html = (WEB / 'dist/index.html').read_text()
        check('nessuno script o stile in linea', '<style' not in html and all('src=' in s for s in html.split('<script')[1:]))

        check('cinque colonne, prima il Backlog', heads(page) == ['Backlog · 0', 'Da fare · 0', 'In lavorazione · 0', 'Da confermare · 0', 'Fatto · 0'])
        dots = page.locator('[data-testid^=column-] h2 .col-dot').evaluate_all('els => els.map(e => getComputedStyle(e).backgroundColor)')
        check('ogni colonna ha il suo pallino colorato', len(dots) == 5 and len(set(dots)) == 5)
        empties = page.get_by_test_id('column-empty').all_inner_texts()
        check('colonne vuote con il testo che spiega', empties == ['I task nuovi arrivano qui: spostali in Da fare per farli partire', 'Trascina qui un task dal Backlog per farlo lavorare', 'Nessun agente sta lavorando',
                                                                   'Niente da confermare', 'Qui finiscono i task consegnati'])
        check('nessun task da confermare: nessuna striscia «Aspetta te»', page.get_by_test_id('inbox').count() == 0)
        search = page.get_by_test_id('task-search')
        check('la ricerca «Cerca task…» con la lente', search.get_attribute('placeholder') == 'Cerca task…'
              and page.get_by_test_id('task-search-box').locator('svg').count() == 1)
        sidebar = page.get_by_test_id('sidebar').inner_text()
        check('sidebar con QRevely, Tasks e Dipendenti', all(t in sidebar for t in ['QRevely', 'Tasks', 'Dipendenti'])
              and page.get_by_test_id('nav-tasks').inner_text() == 'Tasks' and page.get_by_test_id('nav-agents').inner_text() == 'Dipendenti')
        check('nome organizzazione', 'QRevely' in page.get_by_test_id('org-switcher').inner_text())

        # La sidebar dello stile A: voci con icona, Impostazioni, la squadra.
        settings_link = page.get_by_test_id('nav-settings')
        check('sidebar: Tasks, Dipendenti e Impostazioni con icone SVG',
              all(page.get_by_test_id(t).locator('svg').count() == 1 for t in ['nav-tasks', 'nav-agents', 'nav-settings'])
              and settings_link.inner_text() == 'Impostazioni' and settings_link.get_attribute('href') == '/o/qrevely/settings')
        check('nessun task da confermare: Tasks senza numero', page.get_by_test_id('nav-tasks-count').count() == 0)
        check('squadra: Sofia «Libero»', appears(squad_row(page, 'Sofia').get_by_text('Libero', exact=True)))
        check('squadra: sotto il nome il ruolo di Sofia, al posto dello stato', squad_row(page, 'Sofia').get_by_test_id('squad-role').inner_text() == api_get(page, '/api/orgs/qrevely/agents/Sofia')['ruolo'] != '')
        contrast(page, 'bacheca vuota e sidebar')
        fonts = page.evaluate("""async () => { await document.fonts.ready;
            return { family: getComputedStyle(document.body).fontFamily,
                     loaded: [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family) }; }""")
        check('il font del body è Inter, caricato dalla bacheca', 'Inter' in fonts['family']
              and any('Inter' in f for f in fonts['loaded'])
              and any(u.startswith(URL) and u.endswith('.woff2') for u in requests))
        outside = [u for u in requests if not u.startswith(URL) and not u.startswith('data:')]
        check('nessuna richiesta fuori dalla bacheca durante il caricamento', not outside)
        if outside: print(outside[:5])
        try:
            squad_row(page, 'Sofia').click(timeout=5000)
            page.get_by_test_id('agent-detail').wait_for(timeout=5000)
            check('cliccando Sofia nella squadra si va al suo dettaglio', page.url == f'{URL}/o/qrevely/agents/Sofia')
        except Exception as error:
            broken('Sofia nella squadra', error)
        to_board(page)

        page.get_by_test_id('org-switcher').click()
        menu = page.get_by_test_id('org-menu')
        menu.wait_for(timeout=3000)
        check('menu con nuova organizzazione e impostazioni', '+ Nuova organizzazione' in menu.inner_text() and 'Impostazioni' in menu.inner_text())
        page.get_by_test_id('org-switcher').click()
        check('pulsante «Nuovo task» con l\'icona', page.get_by_test_id('new-task').inner_text() == 'Nuovo task'
              and page.get_by_test_id('new-task').locator('svg').count() == 1)

        # org.json aveva il plugin: all'avvio passa a Sofia, con le skill prefissate.
        sofia = api_get(page, '/api/orgs/qrevely/agents/Sofia')
        check('Sofia ha il plugin di QRevely e le skill col suo nome',
              sofia['plugins'] == ['claude-seo']
              and sofia['skill'] == [f'claude-seo:{s}' for s in ['seo-audit', 'seo-geo', 'seo-technical', 'seo-content', 'seo-google']]
              and 'plugin' not in api_get(page, '/api/orgs/qrevely'))
        # Cartelle e credenziali di org.json: all'avvio passano a Sofia, in lettura.
        qrevely = api_get(page, '/api/orgs/qrevely')
        check('cartelle e credenziali di QRevely passano a Sofia, in lettura, e l\'organizzazione resta senza',
              sofia['permessi']['cartelle'] == [{'percorso': '.worktrees/website/website', 'permesso': 'lettura', 'ramo': ''}]
              and sofia['permessi']['credenziali'] == ORG['credentials']
              and qrevely['read'] == [] and qrevely['credentials'] == [])

        create(page, '@Sofia Analisi SEO e GEO di qrevely.com')
        column(page, 'Da confermare', 1).wait_for(timeout=15000)
        check('arriva in Da confermare', True)
        count = page.get_by_test_id('nav-tasks-count')
        check('un task da confermare: il badge di Tasks dice 1', appears(count) and count.inner_text() == '1')
        page.screenshot(path=str(OUT / 'board-1280.png'))

        open_task(page, 'Analisi SEO')
        detail_url = page.url
        detail = page.get_by_test_id('task-detail')
        boxes = detail.locator('input[type=checkbox]')
        check('due documenti spuntati', boxes.count() == 2 and boxes.nth(0).is_checked() and boxes.nth(1).is_checked())
        check('«Cosa ha trovato Sofia»', 'Cosa ha trovato Sofia' in detail.inner_text())
        link = page.get_by_test_id('task-agent-link')
        check("l'agente è un link", link.inner_text() == 'Sofia' and link.get_attribute('href') == '/o/qrevely/agents/Sofia')
        # Il dettaglio su due colonne (bozza dettagli-A.html §1).
        try:
            crumb = page.get_by_test_id('crumb')
            check('briciole «Tasks › titolo», Tasks porta alla bacheca', crumb.inner_text().replace('\n', ' ').split() == 'Tasks › Analisi SEO e GEO di qrevely.com'.split()
                  and crumb.get_by_role('link', name='Tasks').get_attribute('href') == '/o/qrevely/tasks')
            check('chip di fase arancio «Da confermare»', page.get_by_test_id('task-phase').inner_text() == 'Da confermare'
                  and page.get_by_test_id('task-phase').evaluate('e => getComputedStyle(e).color') == 'rgb(194, 65, 12)')
            confirm_btn = page.get_by_test_id('task-confirm')
            check('«Conferma e scrivi 2 documenti»', confirm_btn.inner_text() == 'Conferma e scrivi 2 documenti')
            check('«2 su 2 scelti · Deseleziona tutti»', page.get_by_test_id('doc-count').inner_text() == '2 su 2 scelti'
                  and page.get_by_test_id('toggle-all').inner_text() == 'Deseleziona tutti')
            first_row = page.get_by_test_id('doc-row').first
            check('documento: titolo e nome del file monospazio', 'Indicizzazione' in first_row.inner_text()
                  and first_row.get_by_test_id('doc-file').inner_text() == '01-indicizzazione.md'
                  and 'monospace' in first_row.get_by_test_id('doc-file').evaluate('e => getComputedStyle(e).fontFamily'))
            agent_card = page.get_by_test_id('agent-card')
            check('scheda agente: nome, «SEO e GEO · aspetta te», creato, giri, costo', all(t in agent_card.inner_text() for t in
                  ['Sofia', 'SEO e GEO · aspetta te', 'Creato', 'Giri', 'Costo', '0,25 $'])
                  and agent_card.locator('.avatar .status-dot').count() == 1)
            last = page.get_by_test_id('last-diary')
            check('«Diario dell\'ultimo giro» come linea del tempo', "Diario dell'ultimo giro" in page.get_by_test_id('diary-box').inner_text()
                  and last.locator('li').count() >= 2 and last.locator('li .voce-dot').count() == last.locator('li').count()
                  and last.locator('[data-current=true]').count() == 0)
            pbox, dbox = page.get_by_test_id('proposal').bounding_box(), page.get_by_test_id('diary-box').bounding_box()
            check('a 1280 documenti e diario affiancati', dbox['x'] >= pbox['x'] + pbox['width'] and dbox['y'] < pbox['y'] + pbox['height'])
            contrast(page, 'dettaglio da confermare')
            page.screenshot(path=str(OUT / 'detail-1280.png'))
        except Exception as error:
            broken('dettaglio su due colonne', error)
        boxes.nth(1).uncheck()
        check('togliendo una spunta «Conferma e scrivi 1 documento» e «1 su 2 scelti · Seleziona tutti»',
              page.get_by_test_id('task-confirm').inner_text() == 'Conferma e scrivi 1 documento'
              and page.get_by_test_id('doc-count').inner_text() == '1 su 2 scelti'
              and page.get_by_test_id('toggle-all').inner_text() == 'Seleziona tutti')
        poke(page)
        page.wait_for_timeout(8000)
        check('dopo 8 s ancora sul dettaglio', page.url == detail_url and detail.count() == 1)
        check('dopo 8 s casella ancora tolta', not detail.locator('input[type=checkbox]').nth(1).is_checked())

        confirm = page.get_by_test_id('task-confirm')
        page.get_by_test_id('toggle-all').click()
        check('«Seleziona tutti» spunta tutto', boxes.nth(0).is_checked() and boxes.nth(1).is_checked()
              and confirm.inner_text() == 'Conferma e scrivi 2 documenti')
        page.get_by_test_id('toggle-all').click()
        check('«Deseleziona tutti»: zero caselle, conferma disattivata', confirm.is_disabled()
              and not boxes.nth(0).is_checked() and not boxes.nth(1).is_checked())
        detail.locator('input[type=checkbox]').nth(0).check()
        confirm.click()
        phase(page, 'Fatto')
        check('arriva in Fatto', True)
        page.get_by_test_id('task-cost').wait_for(timeout=3000)
        check('il costo dei due giri', '0,50' in page.get_by_test_id('task-cost').inner_text())
        page.get_by_role('button', name='01-indicizzazione.md').click()
        page.get_by_test_id('viewer').wait_for(timeout=3000)
        check('il md si apre', page.get_by_test_id('viewer').locator('h2', has_text='Cosa fare').count() == 1)
        check('solo il documento spuntato', page.get_by_test_id('deliverable').count() == 1)
        try:
            archived = api_get(page, '/api/orgs/qrevely/documenti')['documenti']
            links = page.get_by_test_id('delivered').get_by_test_id('deliverable-link')
            check('«Documenti consegnati»: il documento sta nell\'archivio e ha il suo link alla pagina Documenti',
                  len(archived) == 1 and archived[0]['autore'] == 'Sofia' and archived[0]['autoreTipo'] == 'dipendente'
                  and archived[0]['file'] == '01-indicizzazione.md' and archived[0]['cartellaId'] is None
                  and links.count() == 1 and links.get_attribute('href') == f"/o/qrevely/documenti/{archived[0]['id']}"
                  and page.get_by_test_id('delivered-empty').count() == 0)
        except Exception as error:
            broken('«Documenti consegnati» con l\'archivio', error)
        contrast(page, 'task fatto col documento aperto')
        page.screenshot(path=str(OUT / 'detail-fatto-1280.png'), full_page=True)
        # Due giri: l'ultimo nel diario, il primo sotto «Giri precedenti (1)».
        try:
            past = page.get_by_test_id('past-runs')
            runs = page.get_by_test_id('run')
            check('«Giri precedenti (1)», chiuso', past.locator('summary').first.inner_text() == 'Giri precedenti (1)'
                  and runs.count() == 1 and not runs.is_visible())
            check('scheda agente: 2 giri', page.get_by_test_id('task-runs').inner_text() == '2')
            past.locator('summary').first.click()
            check('si apre: il giro di analisi, il suo diario chiuso', runs.is_visible() and 'Analisi' in runs.locator('summary').inner_text()
                  and not runs.get_by_test_id('run-diary').is_visible())
            runs.locator('summary').click()
            check('il diario del giro si apre', runs.get_by_test_id('run-diary').is_visible()
                  and all(t in runs.get_by_test_id('run-diary').inner_text() for t in ['Legge la sitemap', 'Giro finito · 0,25 $']))
            runs.locator('summary').click()
            check('e si richiude', not runs.get_by_test_id('run-diary').is_visible())
        except Exception as error:
            broken('giri precedenti', error)
        page.reload()
        detail.wait_for(timeout=5000)
        check('ricaricare mostra il dettaglio', page.get_by_test_id('task-title').inner_text() == 'Analisi SEO e GEO di qrevely.com')
        page.go_back()
        page.get_by_test_id('column-fatto').wait_for(timeout=5000)
        check('il tasto indietro torna alla bacheca', page.url == f'{URL}/o/qrevely/tasks' and detail.count() == 0)
        check('scheda con 1 md', '· 1 md' in card(page, 'Analisi SEO').inner_text())

        # senza agente, poi assegnato dal dettaglio
        create(page, 'Controllo sitemap')
        open_task(page, 'Controllo sitemap')
        page.get_by_test_id('request-box').get_by_test_id('task-agente').select_option('Sofia')
        save = page.get_by_test_id('request-save')
        check('il pulsante dice a chi lo assegna', save.inner_text() == 'Salva e assegna a Sofia')
        save.click()
        phase(page, 'Da confermare', 8000)
        check('assegnato dopo parte', True)
        # Chiedi modifiche
        page.get_by_role('button', name='Chiedi modifiche').click()
        page.get_by_test_id('notes-field').fill('Aggiungi anche le immagini')
        poke(page)
        page.wait_for_timeout(4000)
        check('note non perse con aggiornamento', page.get_by_test_id('notes-field').input_value() == 'Aggiungi anche le immagini')
        page.get_by_role('button', name='Invia le modifiche').click()
        # Le note inviate: il campo si chiude, il giro riparte e torna da confermare.
        page.get_by_test_id('notes-field').wait_for(state='hidden', timeout=8000)
        page.get_by_test_id('task-confirm').wait_for(timeout=8000)
        check('torna in Da confermare', page.get_by_test_id('task-phase').inner_text() == 'Da confermare')
        note = db("SELECT note FROM tasks WHERE id LIKE '%sitemap%'")
        check('note salvate nel task', note == [('Aggiungi anche le immagini',)])
        to_board(page)

        # un @ nella descrizione non assegna
        create(page, 'fai qualcosa', descrizione='@Sofia guarda qui')
        check('un @ nella descrizione non assegna', 'Nessun agente' in card(page, 'fai qualcosa').inner_text())

        # testo ostile, nel titolo e nella descrizione
        payload = '<img src=x onerror="window.__x=1">'
        create(page, f'@Sofia {payload}', descrizione=payload)
        column(page, 'Da confermare', 2).wait_for(timeout=15000)
        db("UPDATE tasks SET trovato = ? WHERE richiesta LIKE '%onerror%'", payload)
        open_task(page, 'onerror')
        page.wait_for_timeout(500)
        inner = page.get_by_test_id('task-detail').inner_text()
        check('testo ostile visibile come testo', inner.count('onerror') >= 2)
        check('nessuna esecuzione', page.evaluate('window.__x') is None)
        check('nessun elemento img', page.locator('img').count() == 0)
        # Un riassunto di 3000 caratteri: tagliato, con «Mostra tutto». Un
        # errore nel diario: il punto rosso.
        try:
            db("UPDATE tasks SET trovato = ? WHERE richiesta LIKE '%onerror%'", 'Lungo ' * 500)
            db("""INSERT INTO activity (runId, orgId, taskId, agente, at, kind, text)
                  SELECT runId, orgId, taskId, agente, at + 1, 'error', 'Errore in Bash' FROM activity
                  WHERE taskId = (SELECT id FROM tasks WHERE richiesta LIKE '%onerror%') ORDER BY at LIMIT 1""")
            page.reload()
            found_box = page.get_by_test_id('found')
            found_box.wait_for(timeout=5000)
            more = page.get_by_test_id('found-more')
            check('un riassunto di 3000 caratteri mostra «Mostra tutto»', more.inner_text() == 'Mostra tutto'
                  and len(found_box.inner_text()) < 700)
            more.click()
            check('«Mostra tutto» apre il testo intero', len(found_box.inner_text()) >= 3000 and more.inner_text() == 'Mostra meno')
            db("UPDATE tasks SET trovato = ? WHERE richiesta LIKE '%onerror%'",
               '## Misura di partenza\n\n**0,1 clic** al giorno.\n\n- uno\n- due\n\n| a | b |\n|---|---|\n| 1 | 2 |')
            page.reload()
            found_box.wait_for(timeout=5000)
            check('«Cosa ha trovato» in markdown: titolo, grassetto, elenco e tabella',
                  found_box.locator('.md h2', has_text='Misura di partenza').count() == 1
                  and found_box.locator('.md strong', has_text='0,1 clic').count() == 1
                  and found_box.locator('.md li').count() == 2 and found_box.locator('.md table').count() == 1
                  and '##' not in found_box.inner_text())
            err_dot = page.locator('[data-testid=last-diary] li.voce-error .voce-dot')
            step_dot = page.locator('[data-testid=last-diary] li.voce-tool .voce-dot').first
            check('diario: punto rosso per l\'errore, grigio per il passo', err_dot.count() == 1
                  and err_dot.evaluate('e => getComputedStyle(e).backgroundColor') == 'rgb(220, 38, 38)'
                  and step_dot.evaluate('e => getComputedStyle(e).backgroundColor') == 'rgb(203, 213, 225)')
        except Exception as error:
            broken('riassunto lungo e punto rosso', error)
        # Dieci documenti proposti: se ne vedono 3 e «… altri 7»; aperti tutti,
        # togliere la spunta a uno di quelli che erano nascosti conta.
        try:
            ten = [{'file': f'{i:02d}-documento.md', 'titolo': f'Documento {i}', 'scelto': True} for i in range(1, 11)]
            db("UPDATE tasks SET documenti = ? WHERE richiesta LIKE '%onerror%'", json.dumps(ten))
            page.reload()
            confirm_btn = page.get_by_test_id('task-confirm')
            confirm_btn.wait_for(timeout=5000)
            more = page.get_by_test_id('docs-more')
            check('10 documenti: se ne vedono 3, «… altri 7», «Conferma e scrivi 10 documenti»',
                  page.get_by_test_id('doc-row').count() == 3 and more.inner_text() == '… altri 7'
                  and confirm_btn.inner_text() == 'Conferma e scrivi 10 documenti')
            more.click()
            rows = page.get_by_test_id('doc-row')
            check('«… altri 7» li mostra tutti e sparisce', rows.count() == 10 and more.count() == 0)
            rows.filter(has_text='08-documento.md').locator('input[type=checkbox]').uncheck()
            check('togliendo la spunta a un documento che era nascosto: «Conferma e scrivi 9 documenti», «9 su 10 scelti»',
                  confirm_btn.inner_text() == 'Conferma e scrivi 9 documenti'
                  and page.get_by_test_id('doc-count').inner_text() == '9 su 10 scelti'
                  and page.get_by_test_id('toggle-all').inner_text() == 'Seleziona tutti')
        except Exception as error:
            broken('dieci documenti proposti', error)
        to_board(page)

        # Due task da confermare: la striscia «Aspetta te», le schede arancio.
        try:
            inbox = page.get_by_test_id('inbox')
            check('striscia «Aspetta te» con 2 task da confermare', appears(inbox)
                  and '2 task aspettano te' in inbox.inner_text() and 'Sofia ha proposto i documenti' in inbox.inner_text())
            first = page.locator('[data-testid=column-da-confermare] [data-testid=task-link]').first.get_attribute('href')
            check('«Vedi» porta al primo da confermare', page.get_by_test_id('inbox-open').inner_text() == 'Vedi'
                  and page.get_by_test_id('inbox-open').get_attribute('href') == first)
            waiting = card(page, 'Controllo sitemap')
            check('scheda da confermare: «2 documenti proposti», Sofia e il costo', all(t in waiting.inner_text() for t in ['2 documenti proposti', 'Sofia', '0,50 $']))
            border = waiting.evaluate('e => getComputedStyle(e).borderTopColor')
            check('scheda da confermare: bordo arancio', border == 'rgb(253, 186, 116)')
            contrast(page, 'bacheca con «Aspetta te»')
        except Exception as error:
            broken('striscia «Aspetta te»', error)

        # La finestra del nuovo task: contatore del titolo, «Assegna a»,
        # anteprima del markdown; nel dettaglio la descrizione formattata.
        try:
            to_board(page)
            page.get_by_test_id('new-task').click()
            dialog = page.get_by_test_id('new-dialog')
            dialog.get_by_test_id('task-titolo').fill('Markdown')
            check('il titolo conta i caratteri', '8/80' in dialog.inner_text())
            check('il titolo non va oltre 80 caratteri', dialog.get_by_test_id('task-titolo').get_attribute('maxlength') == '80')
            dialog.locator('[data-testid=task-agente] option[value="Sofia"]').wait_for(state='attached', timeout=5000)
            options = dialog.get_by_test_id('task-agente').locator('option').all_inner_texts()
            check('«Assegna a»: Nessuno e gli agenti col ruolo', options[0] == 'Nessuno: resta in Da fare' and 'Sofia · SEO e GEO' in options)
            md = '## Contesto\n\n- **uno**\n- [ ] da fare\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[sito](https://qrevely.com)'
            dialog.get_by_test_id('task-descrizione').fill(md)
            dialog.get_by_test_id('task-anteprima').click()
            preview = dialog.get_by_test_id('task-preview')
            check('anteprima: titolo, grassetto, casella e tabella', preview.locator('h2').inner_text() == 'Contesto'
                  and preview.locator('strong').inner_text() == 'uno'
                  and preview.locator('input[type=checkbox]').count() == 1 and preview.locator('table td').count() == 2)
            page.screenshot(path=str(OUT / 'new-task-preview-1280.png'))
            dialog.get_by_test_id('task-scrivi').click()
            page.screenshot(path=str(OUT / 'new-task-1280.png'))
            check('tornando a Scrivi il testo c\'è ancora', dialog.get_by_test_id('task-descrizione').input_value() == md)
            dialog.locator('button[type=submit]').click()
            dialog.wait_for(state='hidden', timeout=5000)
            open_task(page, 'Markdown')
            box = page.get_by_test_id('request-box')
            check('dettaglio senza agente: i campi da modificare', box.get_by_test_id('task-titolo').input_value() == 'Markdown')
            box.get_by_test_id('task-anteprima').click()
            link = box.get_by_test_id('task-preview').locator('a')
            check('i link si aprono in un\'altra scheda', link.get_attribute('target') == '_blank'
                  and 'noopener' in (link.get_attribute('rel') or ''))
            contrast(page, 'dettaglio con i campi del task')
            page.screenshot(path=str(OUT / 'detail-campi-1280.png'), full_page=True)
            to_board(page)
        except Exception as error:
            broken('finestra del nuovo task con il markdown', error)

        # La ricerca: titolo e richiesta, senza maiuscole né accenti.
        try:
            create(page, 'Citabilità delle pagine')
            citab = card(page, 'Citabilità delle pagine')
            citab.wait_for(timeout=5000)
            check('scheda senza agente: «Nessun agente»', 'Nessun agente' in citab.inner_text())
            search = page.get_by_test_id('task-search')
            found = lambda: page.get_by_test_id('task-card').all_inner_texts()
            search.fill('citabilità')
            page.wait_for_timeout(200)
            check('«citabilità» trova «Citabilità delle pagine»', len(found()) == 1 and 'Citabilità delle pagine' in found()[0])
            search.fill('CITABILITA')
            page.wait_for_timeout(200)
            check('anche senza accento e in maiuscolo', len(found()) == 1 and 'Citabilità delle pagine' in found()[0])
            search.fill('zzz nessuno')
            page.wait_for_timeout(200)
            check('nessun risultato: le colonne lo dicono', len(found()) == 0
                  and page.get_by_test_id('column-empty').all_inner_texts() == ['Nessun task trovato'] * 5)
            search.fill('')
            page.wait_for_timeout(200)
            check('svuotata la ricerca tornano tutti', len(found()) >= 5)
        except Exception as error:
            broken('ricerca', error)

        # Esc torna alla bacheca
        open_task(page, 'Controllo sitemap')
        page.keyboard.press('Escape')
        page.wait_for_timeout(300)
        check('Esc torna alla bacheca', page.get_by_test_id('task-detail').count() == 0 and page.url == f'{URL}/o/qrevely/tasks')
        poke(page)
        page.wait_for_timeout(3500)
        check('non si riapre da solo', page.get_by_test_id('task-detail').count() == 0)

        # Un task in corso: la scheda, la pagina Agents, il dettaglio con la
        # riga «Adesso», l'agente con il diario che si allunga da solo.
        try:
            # Due agenti liberi per l'ordine della squadra: prima chi lavora o
            # aspetta te, poi i liberi per nome, i disattivati in fondo.
            for nome in ['Bruno', 'Anna']:
                status = page.evaluate("""async nome => (await fetch('/api/orgs/qrevely/agents', {method: 'POST',
                    headers: {'Content-Type': 'application/json'}, body: JSON.stringify({nome, ruolo: 'Prove',
                    istruzioni: 'Sei ' + nome + '.', plugins: ['claude-seo'], skill: ['claude-seo:seo-audit']})})).status""", nome)
                assert status == 201, status
            check('squadra: Sofia che aspetta te prima di Anna e Bruno liberi, loro per nome', squad_is(page, ['Sofia', 'Anna', 'Bruno']))
            create(page, '@Sofia lentamente controlla i titoli')
            running = page.locator('[data-testid=column-in-lavorazione] [data-testid=task-card]', has_text='lentamente')
            running.get_by_text('Sofia · analisi').wait_for(timeout=5000)
            agent = running.get_by_test_id('card-agent-link')
            check('scheda in corso: avatar, «Sofia · analisi», minuti, link agente', running.locator('.avatar').count() == 1
                  and ' min' in running.inner_text() and agent.get_attribute('href') == '/o/qrevely/agents/Sofia')
            check('scheda in corso: «Legge la sitemap» e i passi', appears(running.get_by_test_id('card-now').filter(has_text='Legge la sitemap'))
                  and re.search(r'\d+ pass[oi]', running.inner_text()) is not None)
            check('squadra: Sofia «Al lavoro · …» durante il giro', appears(squad_row(page, 'Sofia').get_by_text('Al lavoro · ')))
            check('squadra: Sofia al lavoro sopra Anna e Bruno liberi', squad_is(page, ['Sofia', 'Anna', 'Bruno']))
            contrast(page, 'bacheca con un task in corso')
            page.get_by_test_id('nav-agents').click()
            row = page.get_by_test_id('agent-row').filter(has_text='Sofia')
            row.get_by_text('Al lavoro').wait_for(timeout=5000)
            check('Agents: Sofia al lavoro e su quale task', 'Al lavoro da ' in row.inner_text() and 'lentamente' in row.inner_text())
            check('Agents: schede con avatar e pallino, ruolo e speso del mese', row.locator('.avatar .status-dot').count() == 1
                  and 'SEO e GEO' in row.inner_text()
                  and row.get_by_test_id('agent-spent').count() == 1
                  and 'Speso questo mese' in row.inner_text()
                  and re.fullmatch(r'\d+,\d\d \$', row.get_by_test_id('agent-spent').inner_text()) is not None)
            check('Dipendenti: titolo, schede «Elenco · Organigramma» con Elenco attivo',
                  page.get_by_test_id('agents-page').locator('h1').inner_text() == 'Dipendenti'
                  and tabs_state(page) == (['Elenco', 'Organigramma'], ['Elenco']))
            check('Dipendenti: pulsante «Nuovo dipendente» con l\'icona', page.get_by_test_id('new-agent').inner_text() == 'Nuovo dipendente'
                  and page.get_by_test_id('new-agent').locator('svg').count() == 1)
            contrast(page, 'Agents')
            page.screenshot(path=str(OUT / 'agents-1280.png'))
            row.get_by_test_id('agent-task-link').click()
            page.get_by_test_id('task-detail').wait_for(timeout=5000)
            now = page.get_by_test_id('task-now')
            now.wait_for(timeout=5000)
            check('riga Adesso con l\'ultima voce del diario', now.inner_text().startswith('Adesso: ') and 'Legge la sitemap' in now.inner_text())
            current_line = page.locator('[data-testid=last-diary] li[data-current=true]')
            check('giro in corso: l\'ultima riga del diario è quella attuale, verde con l\'alone', appears(current_line)
                  and current_line.count() == 1
                  and current_line.evaluate('e => !e.nextElementSibling')
                  and 'Legge la sitemap' in current_line.inner_text()
                  and current_line.locator('.voce-dot').evaluate('e => getComputedStyle(e).backgroundColor') == 'rgb(22, 163, 74)'
                  and current_line.locator('.voce-dot').evaluate('e => getComputedStyle(e).boxShadow') != 'none')
            contrast(page, 'task in corso')
            page.screenshot(path=str(OUT / 'detail-running-1280.png'), full_page=True)
            page.evaluate('window.__stessa = 1')
            page.get_by_test_id('task-agent-link').click()
            diary = page.get_by_test_id('agent-diary')
            diary.get_by_text('Legge la sitemap').wait_for(timeout=5000)
            check("dal dettaglio del task all'agente", page.url == f'{URL}/o/qrevely/agents/Sofia')
            check('il diario senza ricaricare', page.evaluate('window.__stessa') == 1)
            current = page.get_by_test_id('agent-current')
            check('dettaglio agente: al lavoro sul task, da quanto, con i passi', page.get_by_test_id('agent-status').inner_text() == 'Al lavoro'
                  and page.get_by_test_id('agent-since').inner_text().endswith(' min')
                  and current.get_by_role('link').inner_text() == 'lentamente controlla i titoli'
                  and 'Cosa sta facendo · lentamente controlla i titoli' in current.inner_text().replace('\n', ' ')
                  and re.fullmatch(r'[1-9]\d*', page.get_by_test_id('agent-steps').inner_text()) is not None)
            check('«dal vivo» durante il giro', appears(page.get_by_test_id('agent-live'), 1000)
                  and page.get_by_test_id('agent-live').inner_text() == 'dal vivo')
            agent_line = page.locator('[data-testid=agent-diary] li[data-current=true]')
            check('agente al lavoro: l\'ultima riga del diario è quella attuale, verde', appears(agent_line, 3000)
                  and agent_line.count() == 1 and agent_line.evaluate('e => !e.nextElementSibling')
                  and agent_line.locator('.voce-dot').evaluate('e => getComputedStyle(e).backgroundColor') == 'rgb(22, 163, 74)')
            stats = page.get_by_test_id('agent-stat')
            check('quattro numeri: Stato, Da, Passi, Speso questo mese',
                  stats.locator('.stat-label').all_inner_texts() == ['Stato', 'Da', 'Passi', 'Speso questo mese']
                  and stats.count() == 4)
            check('stato «Al lavoro» in verde', page.get_by_test_id('agent-status').evaluate('e => getComputedStyle(e).color') == 'rgb(21, 128, 61)')
            crumb = page.get_by_test_id('crumb')
            check('briciole «Dipendenti › Sofia», Dipendenti porta alla lista e resta acceso nella sidebar',
                  crumb.inner_text().replace('\n', ' ').split() == 'Dipendenti › Sofia'.split()
                  and crumb.get_by_role('link', name='Dipendenti').get_attribute('href') == '/o/qrevely/agents'
                  and 'active' in page.get_by_test_id('nav-agents').get_attribute('class'))
            head = page.get_by_test_id('agent-head')
            check('intestazione: avatar grande con lo stato, Sofia, «SEO e GEO · plugin claude-seo · 5 skill»',
                  head.locator('.avatar .status-dot').count() == 1
                  and head.locator('.avatar').evaluate('e => e.getBoundingClientRect().width') == 44
                  and head.locator('h1').inner_text() == 'Sofia'
                  and page.get_by_test_id('agent-sub').inner_text() == 'SEO e GEO · plugin claude-seo · 5 skill')
            check('intestazione: «Modifica» e «Disattiva», niente «Elimina»', page.get_by_test_id('edit-agent').inner_text() == 'Modifica'
                  and page.get_by_test_id('agent-toggle').inner_text() == 'Disattiva'
                  and page.get_by_test_id('delete-agent').count() == 0)
            tasks_box = page.get_by_test_id('agent-tasks')
            check('«Task di Sofia» con il chip della fase', 'Task di Sofia' in tasks_box.inner_text()
                  and tasks_box.get_by_test_id('agent-task').filter(has_text='lentamente').count() == 1
                  and tasks_box.get_by_test_id('agent-task-phase').filter(has_text='In lavorazione').count() == 1)
            lbox, tbox = current.bounding_box(), tasks_box.bounding_box()
            check('a 1280 diario e task affiancati', tbox['x'] >= lbox['x'] + lbox['width'] and tbox['y'] < lbox['y'] + lbox['height'])
            contrast(page, 'agente al lavoro')
            page.screenshot(path=str(OUT / 'agent-1280.png'))
            diary.get_by_text('Giro finito · 0,25 $').wait_for(timeout=20000)
            check('il diario si allunga da solo', page.evaluate('window.__stessa') == 1)
            page.get_by_test_id('agent-status').filter(has_text='Aspetta te').wait_for(timeout=5000)
            check('a giro finito Sofia aspetta te', True)
            check('a giro finito niente «dal vivo» e nessuna riga attuale', page.get_by_test_id('agent-live').count() == 0
                  and page.locator('[data-testid=agent-diary] [data-current=true]').count() == 0
                  and 'Giro finito · 0,25 $' in diary.inner_text())
            spent = api_get(page, '/api/orgs/qrevely/agents/Sofia')['spesoMese']
            check('«Speso questo mese» di Sofia come il server, in it-IT',
                  page.get_by_test_id('agent-spent').inner_text() == f'{spent:.2f}'.replace('.', ',') + ' $' and spent >= 0.25)
            # Disattiva e Riattiva: solo `attivo` cambia.
            toggle = page.get_by_test_id('agent-toggle')
            toggle.click()
            page.get_by_test_id('agent-status').filter(has_text='Disattivato').wait_for(timeout=5000)
            off = api_get(page, '/api/orgs/qrevely/agents/Sofia')
            check('«Disattiva»: stato «Disattivato», il pulsante dice «Riattiva»', toggle.inner_text() == 'Riattiva'
                  and off['attivo'] is False and off['skill'] == sofia['skill'] and off['ruolo'] == 'SEO e GEO')
            check('squadra: Sofia «Disattivato»', appears(squad_row(page, 'Sofia').get_by_text('Disattivato', exact=True)))
            check('squadra: Sofia disattivata va in fondo, dopo Anna e Bruno', squad_is(page, ['Anna', 'Bruno', 'Sofia']))
            toggle.click()
            page.get_by_test_id('agent-status').filter(has_text='Aspetta te').wait_for(timeout=5000)
            check('«Riattiva»: di nuovo «Aspetta te» e «Disattiva»', toggle.inner_text() == 'Disattiva'
                  and api_get(page, '/api/orgs/qrevely/agents/Sofia')['attivo'] is True)
            check('squadra: Sofia «Aspetta te» a giro finito', appears(squad_row(page, 'Sofia').get_by_text('Aspetta te', exact=True)))
            check('il diario non mostra mai il segreto', 'segreto' not in diary.inner_text() and 'segreto' not in page.content())
            page.get_by_test_id('agent-task').filter(has_text='lentamente').click()
            phase(page, 'Da confermare', 5000)
            check('a giro finito la riga Adesso sparisce', page.get_by_test_id('task-now').count() == 0)
            check('il costo del giro', page.get_by_test_id('task-cost').inner_text() == '0,25 $')
            last = page.get_by_test_id('last-diary')
            check('un giro solo: il suo diario è l\'ultimo, nessun giro precedente, nessuna riga attuale',
                  all(t in last.inner_text() for t in ['Legge la sitemap', 'Giro finito · 0,25 $'])
                  and page.get_by_test_id('past-runs').count() == 0 and last.locator('[data-current=true]').count() == 0)
            check('nemmeno lì il segreto', 'segreto' not in page.content())
            page.get_by_test_id('nav-agents').click()
            page.get_by_test_id('agent-row').filter(has_text='Sofia').get_by_text('Aspetta te').wait_for(timeout=5000)
            check('Agents: Sofia aspetta te', True)
        except Exception as error:
            broken('pagina Agents e diario', error)

        # Organizzazioni, permessi e agenti dall'app. Nessun permesso si salva
        # senza il riepilogo «Cosa cambia» e la conferma.
        try:
            page.goto(f'{URL}/o/qrevely/tasks')
            page.get_by_test_id('column-da-fare').wait_for(timeout=10000)
            org_menu(page, '+ Nuova organizzazione')
            page.get_by_test_id('org-form').wait_for(timeout=5000)
            check('menu: + Nuova organizzazione apre il modulo', page.url == f'{URL}/orgs/new')
            page.get_by_test_id('org-name-field').fill('Prova')
            add_row(page, 'domains', 'prova.it')
            check('nessun campo plugin nella nuova organizzazione', page.get_by_test_id('plugin-select').count() == 0
                  and 'plugin' not in page.get_by_test_id('org-form').inner_text().lower())
            check('nuova organizzazione: le sezioni Nome e Siti ammessi, la riga sugli accessi degli agenti e «Crea organizzazione»',
                  section_titles(page.get_by_test_id('org-form')) == ['Nome', 'Siti ammessi']
                  and 'nei permessi del suo' in page.get_by_test_id('org-accessi-hint').inner_text()
                  and page.get_by_test_id('org-save').inner_text() == 'Crea organizzazione'
                  and row_values(page, 'domains') == ['prova.it'])
            contrast(page, 'nuova organizzazione')
            page.get_by_test_id('org-save').click()
            summary = page.get_by_test_id('permissions-diff')
            summary.wait_for(timeout=5000)
            added = summary.get_by_test_id('diff-added').inner_text()
            early = any(o['id'] == 'prova' for o in api_get(page, '/api/orgs'))
            check('nuova organizzazione: riepilogo di ciò che riceve, non ancora creata',
                  'prova.it' in added
                  and 'Plugin' not in summary.inner_text() and not early)
            summary.get_by_role('button', name='Conferma').click()
            page.wait_for_url(f'{URL}/o/prova/tasks', timeout=10000)
            column(page, 'Da fare', 0).wait_for(timeout=10000)
            check('creata Prova: la sidebar passa a Prova con la bacheca vuota',
                  page.get_by_test_id('org-switcher').inner_text().startswith('Prova')
                  and heads(page) == ['Backlog · 0', 'Da fare · 0', 'In lavorazione · 0', 'Da confermare · 0', 'Fatto · 0'])
            page.get_by_test_id('org-switcher').click()
            menu = page.get_by_test_id('org-menu')
            check('nel menu di Prova c\'è QRevely', menu.get_by_role('menuitem', name='QRevely').count() == 1)

            # Un dominio in più: il riepilogo, la conferma, e ricaricando c'è.
            menu.get_by_role('menuitem', name='Impostazioni').click()
            page.wait_for_url(f'{URL}/o/prova/settings', timeout=5000)
            page.get_by_test_id('list-domains').locator('.path-input').first.wait_for(timeout=5000)
            check('impostazioni: i permessi di Prova', row_values(page, 'domains') == ['prova.it']
                  and page.get_by_test_id('plugin-select').count() == 0
                  and 'plugin' not in api_get(page, '/api/orgs/prova'))
            org_form = page.get_by_test_id('org-form')
            check('impostazioni: «Impostazioni», schede Generali · Azienda · Persone · AI collegate, due sezioni, niente cartelle né credenziali né plugin',
                  page.locator('h1').inner_text() == 'Impostazioni'
                  and tabs_state(page) == (['Generali', 'Azienda', 'Persone', 'AI collegate'], ['Generali'])
                  and section_titles(org_form) == ['Nome', 'Siti ammessi']
                  and page.get_by_test_id('list-read').count() == 0
                  and page.get_by_test_id('list-credentials').count() == 0
                  and 'plugin' not in org_form.inner_text().lower())
            bar, unsaved = page.get_by_test_id('save-bar'), page.get_by_test_id('save-count')
            check('barra ferma in fondo: «Nessuna modifica», «Rivedi e salva» spento',
                  bar.evaluate('e => getComputedStyle(e).position') == 'sticky'
                  and unsaved.inner_text() == 'Nessuna modifica'
                  and page.get_by_test_id('org-save').inner_text() == 'Rivedi e salva'
                  and page.get_by_test_id('org-save').is_disabled())
            add_row(page, 'domains', 'esempio.it')
            check('siti: «+ Aggiungi sito» apre una riga in fondo, la barra dice «1 modifica non salvata»',
                  row_values(page, 'domains') == ['prova.it', 'esempio.it']
                  and unsaved.inner_text() == '1 modifica non salvata')
            rows_x = page.get_by_test_id('list-domains').get_by_test_id('path-row').evaluate_all(
                'els => els.map(e => e.getBoundingClientRect()).map(r => [Math.round(r.x), Math.round(r.y), Math.round(r.height)])')
            check('i siti ammessi uno sotto l\'altro, a lista',
                  len(rows_x) == 2 and rows_x[0][0] == rows_x[1][0] and rows_x[1][1] >= rows_x[0][1] + rows_x[0][2])
            contrast(page, 'impostazioni con una modifica')
            page.get_by_test_id('list-domains').get_by_role('button', name='Togli esempio.it', exact=True).click()
            check('la ✕ toglie la riga, la barra torna a «Nessuna modifica»',
                  row_values(page, 'domains') == ['prova.it'] and unsaved.inner_text() == 'Nessuna modifica')
            page.get_by_test_id('list-domains-add').click()
            check('una riga vuota non conta come modifica',
                  row_values(page, 'domains') == ['prova.it', ''] and unsaved.inner_text() == 'Nessuna modifica')
            page.get_by_test_id('list-domains').locator('.path-input').last.fill('uno.it')
            add_row(page, 'domains', 'https://due.it/')
            check('uno.it e un indirizzo incollato (https://due.it/): «2 modifiche non salvate»',
                  row_values(page, 'domains') == ['prova.it', 'uno.it', 'https://due.it/'] and unsaved.inner_text() == '2 modifiche non salvate')
            page.get_by_test_id('save-reset').click()
            check('«Annulla» ripristina i valori salvati e azzera la barra', row_values(page, 'domains') == ['prova.it']
                  and unsaved.inner_text() == 'Nessuna modifica')
            add_row(page, 'domains', 'esempio.it')
            page.get_by_test_id('org-save').click()
            summary.wait_for(timeout=5000)
            check('«Rivedi e salva» apre «Cosa cambia» e il server non cambia', api_get(page, '/api/orgs/prova')['domains'] == ['prova.it'])
            summary.get_by_role('button', name='Annulla').click()
            summary.wait_for(state='hidden', timeout=5000)
            check('Annulla nel riepilogo: niente salvato, la modifica resta nel modulo',
                  api_get(page, '/api/orgs/prova')['domains'] == ['prova.it']
                  and row_values(page, 'domains') == ['prova.it', 'esempio.it'] and unsaved.inner_text() == '1 modifica non salvata')
            page.get_by_test_id('org-name-field').press('Enter')
            summary.wait_for(timeout=5000)
            check('Invio nel nome apre il riepilogo, non salva', api_get(page, '/api/orgs/prova')['domains'] == ['prova.it'])
            page.screenshot(path=str(OUT / 'diff-1280.png'))
            contrast(page, 'riepilogo «Cosa cambia»', '[data-testid=permissions-diff]')
            check('riepilogo: esempio.it sotto Aggiunti, niente di tolto',
                  'esempio.it' in summary.get_by_test_id('diff-added').inner_text()
                  and 'esempio.it' not in summary.get_by_test_id('diff-removed').inner_text()
                  and api_get(page, '/api/orgs/prova')['domains'] == ['prova.it'])
            summary.get_by_role('button', name='Conferma').click()
            summary.wait_for(state='hidden', timeout=5000)
            page.get_by_test_id('settings-saved').wait_for(timeout=5000)
            check('dopo Conferma «Salvato.» e la barra torna a «Nessuna modifica»', unsaved.inner_text() == 'Nessuna modifica')
            page.reload()
            page.get_by_test_id('list-domains').locator('.path-input').first.wait_for(timeout=5000)
            check('dopo Conferma, ricaricando esempio.it c\'è', row_values(page, 'domains') == ['prova.it', 'esempio.it'])

            page.screenshot(path=str(OUT / 'settings-1280.png'), full_page=True)

            # Un agente nuovo: i plugin installati, le skill di quelli scelti.
            page.get_by_test_id('nav-agents').click()
            page.get_by_test_id('new-agent').click()
            form = page.get_by_test_id('agent-form')
            form.wait_for(timeout=5000)
            check('«Nuovo dipendente» apre la sua pagina: «Dipendenti › Nuovo dipendente», le sezioni in ordine, niente Elimina',
                  page.url == f'{URL}/o/prova/new-agent' and crumb_text(page) == 'Dipendenti › Nuovo dipendente'
                  and section_titles(form) == ['Nome', 'Ruolo', 'AI', 'Modello', 'Plugin', 'Skill', 'Risponde a', 'Permessi', 'Istruzioni']
                  and page.get_by_test_id('delete-agent').count() == 0)
            plugin_boxes = form.locator('input[name=plugin]')
            plugin_boxes.first.wait_for(timeout=5000)
            check('il modulo offre i plugin installati, nessuno scelto',
                  plugin_boxes.evaluate_all('els => els.map(e => e.value)') == ['claude-seo', 'plugin-finto']
                  and form.locator('input[name=skill]').count() == 0)
            skill_values = lambda: form.locator('input[name=skill]').evaluate_all('els => els.map(e => e.value)')
            form.locator('input[name=plugin][value=claude-seo]').check()
            form.locator('input[name=plugin][value=plugin-finto]').check()
            check('due plugin: due gruppi di skill, col nome del plugin',
                  form.get_by_test_id('skill-group').count() == 2
                  and skill_values() == [f'claude-seo:{s}' for s in PLUGINS['claude-seo']] + ['plugin-finto:bozze', 'plugin-finto:revisione']
                  and form.get_by_test_id('skill-group-name').all_inner_texts() == ['claude-seo', 'plugin-finto'])
            check('il campo dei plugin dice i due scelti', page.get_by_test_id('plugin-picker').inner_text().startswith('claude-seo, plugin-finto'))
            form.locator('input[name=skill][value="claude-seo:seo-geo"]').check()
            geo_tag = form.get_by_test_id('skill-tag').filter(has_text='seo-geo')
            page.wait_for_timeout(300)  # la transizione del colore, 160 ms
            check('una skill spuntata è un\'etichetta verde acqua chiaro con la spunta',
                  geo_tag.evaluate('e => getComputedStyle(e).backgroundColor') == 'rgb(240, 253, 250)'
                  and geo_tag.locator('svg').count() == 1
                  and form.get_by_test_id('skill-tag').filter(has_text='seo-audit').locator('svg').count() == 0)
            contrast(page, 'nuovo agente con due plugin')
            form.locator('input[name=plugin][value=claude-seo]').uncheck()
            check('togliendo un plugin se ne vanno le sue skill',
                  skill_values() == ['plugin-finto:bozze', 'plugin-finto:revisione'])
            page.get_by_test_id('agent-nome').fill('Marco')
            page.get_by_test_id('agent-ruolo').fill('Bozze')
            page.get_by_test_id('agent-istruzioni').fill('Sei Marco, scrivi bozze.')
            form.get_by_label('bozze', exact=True).check()
            modelli = page.get_by_test_id('agent-modello')
            modelli.locator('option[value="claude-haiku-5-5"]').wait_for(state='attached', timeout=5000)
            check('«Modello»: predefinito e i quattro modelli', modelli.locator('option').all_inner_texts()
                  == ['Predefinito di Claude Code', 'Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5', 'Fable 5.1'])
            modelli.select_option('claude-haiku-5-5')
            page.screenshot(path=str(OUT / 'agent-form-1280.png'))
            with page.expect_request(lambda r: r.method == 'POST' and r.url.endswith('/api/orgs/prova/agents')) as posted:
                form.get_by_role('button', name='Salva dipendente').click()
            form.wait_for(state='hidden', timeout=5000)
            body = posted.value.post_data_json
            check('il salvataggio manda i plugin e le skill come plugin:skill',
                  body['plugins'] == ['plugin-finto'] and body['skill'] == ['plugin-finto:bozze'] and body['nome'] == 'Marco')
            marco = page.get_by_test_id('agent-row').filter(has_text='Marco')
            marco.get_by_text('Libero').wait_for(timeout=5000)
            saved = api_get(page, '/api/orgs/prova/agents/Marco')
            check('Marco compare in Agents «Libero»', saved['skill'] == ['plugin-finto:bozze']
                  and saved['plugins'] == ['plugin-finto'] and saved['ruolo'] == 'Bozze')
            to_board(page)
            create(page, '@Marco prova')
            column(page, 'Da confermare', 1).wait_for(timeout=15000)
            check('@Marco prova parte e arriva in Da confermare', True)
            check('il modello scelto è salvato', saved.get('modello') == 'claude-haiku-5-5')
            calls = list((DATI / 'orgs/prova/tasks').glob('*/work/fake-call.json'))
            args = json.loads(calls[0].read_text())['args'] if calls else []
            check('il giro di Marco parte con --model claude-haiku-5-5',
                  '--model' in args and args[args.index('--model') + 1] == 'claude-haiku-5-5')
            page.get_by_test_id('nav-agents').click()
            marco_spent = page.get_by_test_id('agent-row').filter(has_text='Marco').get_by_test_id('agent-spent')
            check('Agents: dopo un giro del finto Marco ha speso «0,25 $»', appears(marco_spent.filter(has_text='0,25 $')))

            # Elimina chiede conferma; con un giro in corso il server dice di no.
            # Non è più nell'intestazione: sta in fondo al modulo di modifica.
            to_board(page)
            create(page, '@Marco lentamente seconda prova')
            create(page, '@Marco terza prova')
            page.get_by_test_id('nav-agents').click()
            page.get_by_test_id('agent-row').filter(has_text='Marco').get_by_test_id('agent-link').click()
            page.get_by_test_id('agent-detail').get_by_test_id('agent-status').filter(has_text='Al lavoro').wait_for(timeout=10000)
            page.get_by_test_id('agent-task').filter(has_text='terza').wait_for(timeout=5000)
            marco_tasks = dict(page.get_by_test_id('agent-tasks').locator('li').evaluate_all("""els => els.map(li => [
                li.querySelector('[data-testid=agent-task]').textContent, li.querySelector('[data-testid=agent-task-phase]').textContent])"""))
            check('«Task di Marco»: In lavorazione, In coda (aspetta il turno), Da confermare',
                  marco_tasks == {'prova': 'Da confermare', 'lentamente seconda prova': 'In lavorazione', 'terza prova': 'In coda'})
            if marco_tasks.get('terza prova') != 'In coda': print(marco_tasks)
            check('«Task di Marco» come nella bozza: prima quello in lavorazione, poi da confermare, poi in coda',
                  list(marco_tasks) == ['lentamente seconda prova', 'prova', 'terza prova'])
            check('dettaglio di Marco: «Speso questo mese» 0,25 $ durante il secondo giro, e il suo modello', page.get_by_test_id('agent-spent').inner_text() == '0,25 $'
                  and page.get_by_test_id('agent-sub').inner_text() == 'Bozze · plugin plugin-finto · 1 skill · Haiku 5.5')
            page.get_by_test_id('edit-agent').click()
            form.wait_for(timeout=5000)
            delete_section = page.get_by_test_id('delete-section')
            check('«Modifica» apre la pagina del modulo: «Dipendenti › Marco › Modifica», «Elimina dipendente» in una sezione a parte',
                  page.url == f'{URL}/o/prova/agents/Marco/edit' and crumb_text(page) == 'Dipendenti › Marco › Modifica'
                  and delete_section.get_by_test_id('delete-agent').inner_text() == 'Elimina dipendente'
                  and form.get_by_test_id('delete-agent').count() == 0)
            # Una modifica non salvata: la conferma lo dice e il 409 non la perde.
            page.get_by_test_id('agent-ruolo').fill('Bozze e appunti')
            page.get_by_test_id('delete-agent').click()
            ask = page.get_by_test_id('delete-dialog')
            ask.wait_for(timeout=3000)
            check('con modifiche non salvate la conferma di Elimina lo dice', 'modifiche non salvate' in ask.inner_text())
            ask.get_by_role('button', name='Elimina').click()
            page.get_by_test_id('agent-error').wait_for(timeout=5000)
            check('Elimina chiede conferma e mostra il 409 (un task in coda)',
                  "L'agente ha task in corso o in coda" in page.get_by_test_id('agent-error').inner_text()
                  and form.count() == 1 and api_get(page, '/api/orgs/prova/agents/Marco')['nome'] == 'Marco')
            check('dopo il 409 la modifica non salvata resta nel modulo', page.get_by_test_id('agent-ruolo').input_value() == 'Bozze e appunti')
            form.get_by_role('button', name='Annulla').click()
            page.get_by_test_id('agent-detail').wait_for(timeout=5000)
            check('«Annulla» torna all\'agente senza salvare', api_get(page, '/api/orgs/prova/agents/Marco')['ruolo'] == 'Bozze')

            # Il plugin di Marco non è più installato: il modulo lo dice, e
            # salvare solo il ruolo non manda plugin né skill.
            page.route('**/api/plugins', lambda route: route.fulfill(json=[{'id': 'claude-seo', 'skills': PLUGINS['claude-seo']}]))
            page.get_by_test_id('edit-agent').click()
            form.wait_for(timeout=5000)
            missing = form.get_by_test_id('plugin-missing')
            bozze_label = form.locator('input[name=skill][value="plugin-finto:bozze"]').evaluate('e => e.labels[0].textContent')
            check('plugin non installato: «Plugin non installato», e le sue skill lo dicono',
                  appears(missing) and missing.first.inner_text() == 'Plugin non installato'
                  and 'plugin non installato' in bozze_label and 'non più nel plugin' not in form.inner_text())
            page.get_by_test_id('agent-ruolo').fill('Bozze e appunti')
            with page.expect_request(lambda r: r.method == 'PUT' and r.url.endswith('/api/orgs/prova/agents/Marco')) as put:
                form.get_by_role('button', name='Salva dipendente').click()
            form.wait_for(state='hidden', timeout=5000)
            body = put.value.post_data_json
            saved = api_get(page, '/api/orgs/prova/agents/Marco')
            check('col plugin non installato si salva il ruolo: plugin e skill non si mandano',
                  'plugins' not in body and 'skill' not in body
                  and saved['ruolo'] == 'Bozze e appunti' and saved['plugins'] == ['plugin-finto'])
            page.unroute('**/api/plugins')

            # Modifica: nome bloccato, istruzioni salvate, Attivo tolto.
            page.get_by_test_id('edit-agent').click()
            form.wait_for(timeout=5000)
            check('in modifica il nome è bloccato e le istruzioni ci sono',
                  page.get_by_test_id('agent-nome').is_disabled()
                  and page.get_by_test_id('agent-istruzioni').input_value() == 'Sei Marco, scrivi bozze.'
                  and form.locator('input[name=plugin][value=plugin-finto]').is_checked()
                  and not form.locator('input[name=plugin][value=claude-seo]').is_checked()
                  and form.get_by_label('bozze', exact=True).is_checked())
            page.get_by_test_id('agent-attivo').uncheck()
            form.get_by_role('button', name='Salva dipendente').click()
            form.wait_for(state='hidden', timeout=5000)
            page.get_by_test_id('agent-status').filter(has_text='Disattivato').wait_for(timeout=5000)
            check('Marco disattivato: «Disattivato»', api_get(page, '/api/orgs/prova/agents/Marco')['attivo'] is False)
            check('squadra di Prova: Marco «Disattivato»', appears(squad_row(page, 'Marco').get_by_text('Disattivato', exact=True)))

            org_menu(page, 'QRevely')
            card(page, 'Analisi SEO').wait_for(timeout=10000)
            check('tornare a QRevely mostra il task di Sofia', page.url == f'{URL}/o/qrevely/tasks'
                  and page.get_by_test_id('org-switcher').inner_text().startswith('QRevely'))
        except Exception as error:
            broken('organizzazioni, permessi e agenti', error)

        # I sette siti di QRevely: tutti, uno sotto l'altro. Uno si toglie;
        # maiuscole e doppioni contano come quello che il server salva.
        try:
            page.goto(f'{URL}/o/qrevely/settings')
            domains_box = page.get_by_test_id('list-domains')
            domains_box.locator('.path-input').first.wait_for(timeout=10000)
            unsaved = page.get_by_test_id('save-count')
            check('7 siti: si vedono tutti, nessun «+3»', row_values(page, 'domains') == ORG['domains']
                  and domains_box.get_by_test_id('tag-more').count() == 0)
            domains_box.get_by_role('button', name='Togli pagespeedonline.googleapis.com', exact=True).click()
            check('un sito si toglie: «1 modifica non salvata»',
                  row_values(page, 'domains') == ORG['domains'][:6] and unsaved.inner_text() == '1 modifica non salvata')
            add_row(page, 'domains', 'Esempio.IT')
            check('«Esempio.IT» conta come «esempio.it», come lo salva il server: «2 modifiche non salvate»',
                  row_values(page, 'domains') == ORG['domains'][:6] + ['Esempio.IT'] and unsaved.inner_text() == '2 modifiche non salvate')
            add_row(page, 'domains', 'WWW.QRevely.com')
            check('un doppione in maiuscolo non conta come modifica',
                  row_values(page, 'domains') == ORG['domains'][:6] + ['Esempio.IT', 'WWW.QRevely.com']
                  and unsaved.inner_text() == '2 modifiche non salvate')
            page.get_by_test_id('org-save').click()
            summary = page.get_by_test_id('permissions-diff')
            summary.wait_for(timeout=5000)
            check('«Cosa cambia» dice le stesse 2 modifiche: esempio.it aggiunto, pagespeedonline tolto',
                  summary.get_by_test_id('diff-added').locator('li').all_inner_texts() == ['esempio.it']
                  and summary.get_by_test_id('diff-removed').locator('li').all_inner_texts() == ['pagespeedonline.googleapis.com'])
            summary.get_by_role('button', name='Annulla').click()
            summary.wait_for(state='hidden', timeout=5000)
            page.get_by_test_id('save-reset').click()
            check('annullato: niente salvato', api_get(page, '/api/orgs/qrevely')['domains'] == ORG['domains']
                  and unsaved.inner_text() == 'Nessuna modifica')
        except Exception as error:
            broken('siti nascosti, maiuscole e doppioni', error)

        # Il modulo di Sofia aperto dal suo indirizzo, e ricaricato.
        try:
            page.goto(f'{URL}/o/qrevely/agents/Sofia/edit')
            for when in ['aperto dal suo indirizzo', 'dopo un ricaricamento']:
                form = page.get_by_test_id('agent-form')
                form.get_by_test_id('skill-tag').first.wait_for(timeout=10000)
                check(f'modulo di Sofia {when}: «Dipendenti › Sofia › Modifica», nome bloccato, claude-seo e le sue skill',
                      crumb_text(page) == 'Dipendenti › Sofia › Modifica'
                      and page.get_by_test_id('agent-nome').input_value() == 'Sofia' and page.get_by_test_id('agent-nome').is_disabled()
                      and form.locator('input[name=plugin][value=claude-seo]').is_checked()
                      and form.get_by_label('seo-geo', exact=True).is_checked()
                      and page.get_by_test_id('delete-agent').count() == 1)
                if when == 'aperto dal suo indirizzo':
                    contrast(page, 'modulo di Sofia')
                    page.reload()
        except Exception as error:
            broken('modulo di Sofia dal suo indirizzo', error)
        page.goto(f'{URL}/o/qrevely/tasks')
        page.get_by_test_id('column-da-fare').wait_for(timeout=10000)

        # Backlog: un task nuovo resta fermo; trascinato in Da fare parte; uno
        # senza agente torna nel Backlog col pulsante; un task si elimina.
        try:
            page.goto(f'{URL}/o/qrevely/tasks')
            page.get_by_test_id('column-backlog').wait_for(timeout=10000)
            fase = lambda titolo: db("SELECT fase FROM tasks WHERE titolo = ?", titolo)
            create(page, '@Sofia Idea nel backlog', backlog=True)
            idea = page.locator('[data-testid=column-backlog] [data-testid=task-card]').filter(has_text='Idea nel backlog')
            idea.wait_for(timeout=5000)
            page.wait_for_timeout(1500)
            check('un task nuovo nasce nel Backlog e Sofia non ci lavora', fase('Idea nel backlog') == [('backlog',)])
            check('la scheda del Backlog si trascina e ha «Sposta in Da fare»', idea.get_attribute('draggable') == 'true'
                  and idea.get_by_test_id('card-move').inner_text() == 'Sposta in Da fare')
            idea.drag_to(page.get_by_test_id('column-da-fare'))
            partito = False
            for _ in range(40):
                if fase('Idea nel backlog') and fase('Idea nel backlog')[0][0] != 'backlog':
                    partito = True
                    break
                page.wait_for_timeout(250)
            check('trascinata in Da fare, Sofia la prende', partito)
            create(page, 'Senza agente', backlog=True)
            libera = page.locator('[data-testid=column-backlog] [data-testid=task-card]').filter(has_text='Senza agente')
            libera.get_by_test_id('card-move').click()
            in_da_fare = page.locator('[data-testid=column-da-fare] [data-testid=task-card]').filter(has_text='Senza agente')
            in_da_fare.wait_for(timeout=5000)
            check('senza agente resta in Da fare, con «Rimetti nel Backlog»', fase('Senza agente') == [('da-fare',)]
                  and in_da_fare.get_by_test_id('card-move').inner_text() == 'Rimetti nel Backlog')
            in_da_fare.get_by_test_id('card-move').click()
            libera.wait_for(timeout=5000)
            check('rimessa nel Backlog', fase('Senza agente') == [('backlog',)])
            open_task(page, 'Senza agente')
            check('nel Backlog il dettaglio ha i campi e «Sposta in Da fare»',
                  page.get_by_test_id('request-box').get_by_test_id('task-titolo').count() == 1
                  and page.get_by_test_id('task-move').inner_text() == 'Sposta in Da fare')
            page.get_by_test_id('delete-task-open').click()
            page.get_by_test_id('delete-task-confirm').click()
            page.get_by_test_id('column-backlog').wait_for(timeout=5000)
            check('eliminato: torna alla bacheca e il task non c\'è più', fase('Senza agente') == []
                  and page.url == f'{URL}/o/qrevely/tasks')
            page.screenshot(path=str(OUT / 'backlog-1280.png'))
        except Exception as error:
            broken('backlog, trascinamento ed eliminazione', error)

        # Ferma ed Elimina su un task al lavoro: il giro lento si chiude, il task
        # resta con l'errore e Riprova; Elimina mentre lavora lo ferma e lo toglie.
        try:
            stato = lambda titolo: db("SELECT fase, errore FROM tasks WHERE titolo = ?", titolo)
            to_board(page)
            create(page, '@Sofia Fermami lentamente')
            open_task(page, 'Fermami lentamente')
            page.get_by_test_id('task-now').wait_for(timeout=10000)
            page.get_by_test_id('stop-task').click()
            check('Ferma chiede conferma su un giro partito', page.get_by_test_id('stop-task-confirm').is_visible())
            page.get_by_test_id('stop-task-confirm').click()
            page.get_by_text('Fermato da te').first.wait_for(timeout=10000)
            check('fermato: errore «Fermato da te», con Riprova ed Elimina',
                  stato('Fermami lentamente') == [('in-lavorazione', 'Fermato da te')]
                  and page.get_by_test_id('stop-task').count() == 0
                  and page.get_by_test_id('delete-task-open').count() == 1)
            page.screenshot(path=str(OUT / 'fermato-1280.png'))
            page.get_by_test_id('delete-task-open').click()
            page.get_by_test_id('delete-task-confirm').click()
            page.get_by_test_id('column-backlog').wait_for(timeout=5000)

            create(page, '@Sofia Eliminami lentamente')
            open_task(page, 'Eliminami lentamente')
            page.get_by_test_id('task-now').wait_for(timeout=10000)
            page.get_by_test_id('delete-task-open').click()
            check('Elimina su un task al lavoro avvisa che il giro si ferma',
                  'Il giro in corso si ferma prima.' in page.get_by_test_id('delete-task').inner_text())
            page.get_by_test_id('delete-task-confirm').click()
            page.get_by_test_id('column-backlog').wait_for(timeout=15000)
            check('eliminato mentre lavorava: il task non c\'è più', stato('Eliminami lentamente') == [])
        except Exception as error:
            broken('Ferma ed Elimina su un task al lavoro', error)

        # Dashboard: dalla sidebar, i numeri che salgono fino al valore vero,
        # le due scene 3D, la lettura del giorno sotto il mouse.
        try:
            page.get_by_test_id('nav-dashboard').click()
            dash = page.get_by_test_id('dashboard')
            dash.wait_for(timeout=5000)
            check('«Dashboard» in cima alla sidebar', page.locator('.nav a').first.get_attribute('data-testid') == 'nav-dashboard')
            tasks_now = api_get(page, '/api/orgs/qrevely/tasks')
            numbers = api_get(page, '/api/orgs/qrevely/dashboard')
            waiting_n = sum(1 for t in tasks_now if t['fase'] == 'da-confermare')
            done_n = sum(1 for t in tasks_now if t['fase'] == 'fatto')
            check('«Aspettano te» conta i task da confermare',
                  dash.get_by_test_id('kpi-waiting-value').get_attribute('data-value') == str(waiting_n))
            check('«Fatti» conta i task fatti', dash.get_by_test_id('kpi-done-value').get_attribute('data-value') == str(done_n))
            check('lo speso del mese viene dai giri', numbers['mese']['costo'] > 0
                  and dash.get_by_test_id('kpi-spent-value').get_attribute('data-value').endswith(' $'))
            page.wait_for_timeout(1300)
            shown = dash.get_by_test_id('kpi-waiting-value').locator('[aria-hidden=true]').inner_text()
            check('il numero finisce sul valore vero', shown == str(waiting_n))
            check('scena dei task: cinque solidi', dash.get_by_test_id('dash-pipeline').locator('.cube').count() == 5)
            days = dash.get_by_test_id('dash-day')
            check('scena della spesa: 14 solidi, oggi l\'ultimo', days.count() == 14 and 'cube-today' in days.nth(13).get_attribute('class'))
            check('un solido cresce secondo il valore', days.nth(13).evaluate('el => el.getBoundingClientRect().height') > 4)
            check('la lettura parte da oggi', ' giri' in dash.get_by_test_id('dash-readout').inner_text()
                  or ' giro' in dash.get_by_test_id('dash-readout').inner_text())
            page.screenshot(path=str(OUT / 'dashboard-1280.png'), full_page=True)
            days.nth(0).hover(force=True)
            page.wait_for_timeout(200)
            first_day = numbers['giorni'][0]
            check('il mouse su un giorno ne mostra la spesa', dash.get_by_test_id('dash-readout').inner_text().endswith('0 giri')
                  if first_day['giri'] == 0 else True)
            check('la squadra c\'è, con Sofia', 'Sofia' in dash.get_by_test_id('dash-squad').inner_text())
            contrast(page, 'dashboard')
            page.set_viewport_size({'width': 390, 'height': 800})
            page.wait_for_timeout(400)
            check('dashboard a 390 senza scorrimento orizzontale',
                  page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'))
            page.screenshot(path=str(OUT / 'dashboard-390.png'), full_page=True)
            page.set_viewport_size({'width': 1280, 'height': 800})
        except Exception as error:
            broken('dashboard', error)

        # Azienda: missione e obiettivi (con le nuove scelte), la pausa e la
        # ripresa. Alla fine si toglie tutto quello che si è creato. Gli
        # obiettivi con i punti della situazione e l'organigramma sono più
        # sotto, dopo che gli agenti della prova ci sono tutti.
        def azienda_call(method, url, body=None):
            return page.evaluate("""async ([method, url, body]) => {
                const r = await fetch(url, {method, headers: {'Content-Type': 'application/json'},
                    ...(body === null ? {} : {body: JSON.stringify(body)})});
                return {status: r.status, body: await r.json().catch(() => null)};
            }""", [method, url, body])

        def azienda_cleanup():
            for (task_id,) in db("SELECT id FROM tasks WHERE tipo = 'punto' OR puntoId IS NOT NULL"):
                azienda_call('DELETE', f'/api/orgs/qrevely/tasks/{task_id}')
            db("DELETE FROM punti")
            azienda_call('POST', '/api/orgs/qrevely/pausa', {'pausa': False})
            azienda_call('PUT', '/api/orgs/qrevely/azienda', {'missione': '', 'obiettivi': []})
            azienda_call('PUT', '/api/orgs/qrevely/agents/Bruno', {'attivo': True})

        try:
            page.set_viewport_size({'width': 1280, 'height': 800})
            open_tab(page, 'nav-settings', 'azienda')
            az = page.get_by_test_id('azienda')
            az.wait_for(timeout=5000)
            page.get_by_test_id('azienda-form').wait_for(timeout=5000)
            check('«Azienda» è una scheda di Impostazioni, che resta accesa nella sidebar',
                  page.locator('.nav a').evaluate_all('els => els.map(e => e.dataset.testid)')
                  == ['nav-dashboard', 'nav-tasks', 'nav-ufficio', 'nav-cervello', 'nav-agents', 'nav-documenti', 'nav-pubblicazioni', 'nav-settings']
                  and page.url == f'{URL}/o/qrevely/azienda' and az.locator('h1').inner_text() == 'Impostazioni'
                  and tabs_state(page) == (['Generali', 'Azienda', 'Persone', 'AI collegate'], ['Azienda'])
                  and 'active' in page.get_by_test_id('nav-settings').get_attribute('class'))
            check('senza missione né obiettivi: nessun obiettivo e «Nessuna modifica»',
                  page.get_by_test_id('obiettivi-vuoto').count() == 1 and page.get_by_test_id('azienda-salva').is_disabled()
                  and page.get_by_test_id('save-count').inner_text() == 'Nessuna modifica'
                  and page.get_by_test_id('obiettivi-view').count() == 0)

            # Missione con l'anteprima, due obiettivi (uno raggiunto).
            page.get_by_test_id('missione').fill('## Cosa facciamo\n\nQRevely fa **codici QR** per le attività.')
            page.get_by_test_id('missione-anteprima').click()
            check('la missione ha l\'anteprima in markdown',
                  page.get_by_test_id('missione-preview').locator('h2').inner_text() == 'Cosa facciamo'
                  and page.get_by_test_id('missione-preview').locator('strong').inner_text() == 'codici QR')
            page.get_by_test_id('missione-scrivi').click()
            page.get_by_test_id('obiettivo-aggiungi').click()
            page.get_by_test_id('obiettivo-aggiungi').click()
            goals = page.get_by_test_id('obiettivo')
            check('«Aggiungi un obiettivo» apre due schede', goals.count() == 2)
            check('un obiettivo nuovo: per tutti, attivo, senza responsabile, punto solo a mano e giorno spento',
                  goals.nth(0).get_by_test_id('obiettivo-per-chi-tutti').get_attribute('aria-pressed') == 'true'
                  and goals.nth(0).get_by_test_id('obiettivo-stato-attivo').is_checked()
                  and goals.nth(0).get_by_test_id('obiettivo-responsabile').input_value() == ''
                  and goals.nth(0).get_by_test_id('obiettivo-cadenza').input_value() == 'manuale'
                  and goals.nth(0).get_by_test_id('obiettivo-cadenza').is_disabled()
                  and goals.nth(0).get_by_test_id('obiettivo-giorno').is_disabled()
                  and goals.nth(0).get_by_test_id('obiettivo-traguardo').input_value() == '')
            goals.nth(0).get_by_test_id('obiettivo-titolo').fill('Cento clienti entro dicembre')
            goals.nth(0).get_by_test_id('obiettivo-scadenza').fill('2026-12-31')
            goals.nth(1).get_by_test_id('obiettivo-titolo').fill('Sito online')
            goals.nth(1).get_by_test_id('obiettivo-descrizione').fill('Il sito pubblico di qrevely.com.')
            goals.nth(1).get_by_test_id('obiettivo-stato-raggiunto').check()
            check('«Modifiche non salvate» e «Raggiunto» sul secondo',
                  page.get_by_test_id('save-count').inner_text() == 'Modifiche non salvate'
                  and goals.nth(1).get_by_test_id('obiettivo-stato-raggiunto').is_checked()
                  and not goals.nth(1).get_by_test_id('obiettivo-stato-attivo').is_checked()
                  and 'obj-done' in goals.nth(1).get_attribute('class'))
            contrast(page, 'Azienda con missione e obiettivi')
            page.get_by_test_id('azienda-salva').click()
            page.get_by_test_id('azienda-salvata').wait_for(timeout=5000)
            saved = api_get(page, '/api/orgs/qrevely/azienda')
            check('missione e obiettivi salvati, con gli id del server',
                  saved['missione'].startswith('## Cosa facciamo') and [o['titolo'] for o in saved['obiettivi']] == ['Cento clienti entro dicembre', 'Sito online']
                  and [o['stato'] for o in saved['obiettivi']] == ['attivo', 'raggiunto'] and saved['obiettivi'][0]['scadenza'] == '2026-12-31'
                  and all(o['id'].startswith('ob-') for o in saved['obiettivi']))
            check('gli obiettivi senza traguardo né responsabile: nessuna misura, nessun punto, per tutti',
                  all(o['traguardo'] is None and o['responsabile'] == '' and o['destinatari'] == [] and o['cadenza'] == 'manuale'
                      and o['ultimo'] is None and o['punti'] == [] and o['prossimo'] == '' for o in saved['obiettivi']))
            check('dopo il salvataggio non resta nulla da salvare', page.get_by_test_id('azienda-salva').is_disabled()
                  and page.get_by_test_id('save-count').inner_text() == 'Nessuna modifica')
            page.reload()
            page.get_by_test_id('azienda-form').wait_for(timeout=5000)
            goals = page.get_by_test_id('obiettivo')
            check('ricaricando, la pagina riparte dal salvato',
                  page.get_by_test_id('missione').input_value().startswith('## Cosa facciamo') and goals.count() == 2
                  and goals.nth(1).get_by_test_id('obiettivo-stato-raggiunto').is_checked()
                  and goals.nth(0).get_by_test_id('obiettivo-stato-attivo').is_checked())
            # Sotto il modulo, gli obiettivi da leggere: la scheda, senza misura.
            cards = page.get_by_test_id('obiettivo-card')
            cards.first.wait_for(timeout=5000)
            check('sotto il modulo gli obiettivi da leggere: due schede, «Raggiunto» sulla seconda, ancora da misurare',
                  page.get_by_test_id('obiettivi-view').count() == 1 and cards.count() == 2
                  and cards.nth(1).locator('.chip-ok', has_text='Raggiunto').count() == 1
                  and 'non ancora misurato' in cards.first.get_by_test_id('obiettivo-valore').inner_text()
                  and cards.first.get_by_test_id('obiettivo-barra').count() == 0
                  and 'Nessun responsabile' in cards.first.get_by_test_id('obiettivo-chi').inner_text()
                  and cards.first.get_by_test_id('fai-il-punto').count() == 1)
            check('«Fai il punto ora» senza responsabile dà l\'errore del server',
                  (cards.first.get_by_test_id('fai-il-punto').click() or True)
                  and appears(cards.first.get_by_test_id('fai-il-punto-errore'))
                  and 'responsabile' in cards.first.get_by_test_id('fai-il-punto-errore').inner_text())

            # Bruno disattivato: resta «Disattivato» nella squadra durante la pausa.
            check('Bruno disattivato', azienda_call('PUT', '/api/orgs/qrevely/agents/Bruno', {'attivo': False})['status'] == 200)
            page.screenshot(path=str(OUT / 'azienda-1280.png'), full_page=True)

            # Pausa: dalla pagina Azienda, con un pulsante e la conferma.
            check('pausa: «Al lavoro» e il pulsante «Ferma l\'azienda», nessun interruttore',
                  page.get_by_test_id('pausa-stato').inner_text() == 'Al lavoro'
                  and page.get_by_test_id('pausa-ferma').inner_text() == 'Ferma l\'azienda'
                  and page.get_by_test_id('pausa-switch').count() == 0 and page.get_by_role('switch').count() == 0)
            page.get_by_test_id('pausa-ferma').click()
            appears(page.get_by_test_id('pausa-conferma'))
            check('«Ferma l\'azienda» chiede conferma e non ferma ancora nulla',
                  'interrompono' in page.get_by_test_id('pausa-conferma-box').inner_text()
                  and page.get_by_test_id('pausa-ferma').count() == 0
                  and api_get(page, '/api/orgs/qrevely/azienda')['pausa'] is False)
            page.get_by_test_id('pausa-annulla').click()
            appears(page.get_by_test_id('pausa-ferma'))
            check('Annulla: l\'azienda resta al lavoro', api_get(page, '/api/orgs/qrevely/azienda')['pausa'] is False
                  and page.get_by_test_id('pausa-conferma').count() == 0)
            page.get_by_test_id('pausa-ferma').click()
            page.get_by_test_id('pausa-conferma').click()
            appears(page.get_by_test_id('sidebar-pausa'))
            check('pausa: «In pausa» nella sidebar sotto l\'organizzazione',
                  page.get_by_test_id('sidebar-pausa').inner_text() == 'In pausa'
                  and api_get(page, '/api/orgs/qrevely/azienda')['pausa'] is True)
            check('pausa: lo stato dice «In pausa», con i due modi di riprendere e niente «Ferma»',
                  page.get_by_test_id('pausa-ferma').count() == 0
                  and page.get_by_test_id('pausa-stato').inner_text() == 'In pausa'
                  and page.get_by_test_id('pausa-rilancia').inner_text() == 'Riprendi e rilancia i fermati'
                  and page.get_by_test_id('pausa-riprendi').inner_text() == 'Riprendi')
            check('pausa: nella squadra gli agenti attivi sono «In pausa», Bruno resta «Disattivato»',
                  appears(squad_row(page, 'Anna').get_by_text('In pausa', exact=True)) and appears(squad_row(page, 'Sofia').get_by_text('In pausa', exact=True))
                  and squad_row(page, 'Bruno').get_by_text('Disattivato', exact=True).count() == 1)
            contrast(page, 'Azienda in pausa')
            page.get_by_test_id('nav-dashboard').click()
            dash = page.get_by_test_id('dashboard')
            dash.wait_for(timeout=5000)
            appears(dash.get_by_test_id('dash-in-pausa'))
            check('pausa: la Dashboard dice «In pausa» e i suoi agenti pure',
                  dash.get_by_test_id('dash-in-pausa').inner_text() == 'In pausa' and dash.get_by_test_id('dash-live').count() == 0
                  and dash.get_by_test_id('dash-squad').get_by_test_id('agent-status').filter(has_text='In pausa').count() == 2
                  and dash.get_by_test_id('kpi-working').inner_text().endswith('azienda in pausa'))
            check('Dashboard: la missione e gli obiettivi attivi, nessun punto ancora',
                  dash.get_by_test_id('dash-mission').locator('h2').inner_text() == 'Cosa facciamo'
                  and dash.get_by_test_id('dash-goals').locator('li').count() == 1 and 'Cento clienti' in dash.get_by_test_id('dash-goals').inner_text()
                  and 'Sito online' not in dash.get_by_test_id('dash-goals').inner_text()
                  and dash.get_by_test_id('dash-punto').count() == 0)
            page.wait_for_timeout(1300)  # l'entrata della pagina e i numeri che salgono
            contrast(page, 'Dashboard con l\'azienda in pausa')
            page.screenshot(path=str(OUT / 'dashboard-pausa-1280.png'), full_page=True)
            # La Dashboard non ferma né riprende: «In pausa» porta a Impostazioni › Azienda.
            check('Dashboard: niente «Ferma l\'azienda» né «Riprendi»', dash.get_by_test_id('dash-pausa').count() == 0
                  and dash.get_by_role('button', name='Riprendi').count() == 0)
            dash.get_by_test_id('dash-in-pausa').click()
            page.get_by_test_id('pausa-box').wait_for(timeout=5000)
            check('«In pausa» nella Dashboard porta alla Pausa in Impostazioni › Azienda',
                  page.url == f'{URL}/o/qrevely/azienda' and tabs_state(page)[1] == ['Azienda'])
            appears(page.get_by_test_id('pausa-rilancia'))
            page.get_by_test_id('pausa-rilancia').click()
            for _ in range(25):
                if page.get_by_test_id('sidebar-pausa').count() == 0:
                    break
                page.wait_for_timeout(200)
            check('«Riprendi e rilancia i fermati»: tutto torna come prima',
                  page.get_by_test_id('sidebar-pausa').count() == 0 and page.get_by_test_id('pausa-riprendi').count() == 0
                  and page.get_by_test_id('pausa-stato').inner_text() == 'Al lavoro'
                  and page.get_by_test_id('pausa-ferma').count() == 1
                  and appears(squad_row(page, 'Anna').get_by_text('Libero', exact=True)))

            # Il telefono.
            page.set_viewport_size({'width': 390, 'height': 800})
            page.wait_for_timeout(400)
            check('Azienda a 390 senza scorrimento orizzontale',
                  page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'))
            small = page.evaluate(AZIENDA_SMALL)
            check('a 390 pulsanti, campi, scelte e link dell\'Azienda alti almeno 44 px', not small)
            if small: print(small[:8])
            page.screenshot(path=str(OUT / 'azienda-390.png'), full_page=True)
            page.set_viewport_size({'width': 1280, 'height': 800})
        except Exception as error:
            broken('azienda: missione, obiettivi e pausa', error)
        try:
            azienda_cleanup()
        except Exception as error:
            broken('azienda: pulizia', error)
        page.goto(f'{URL}/o/qrevely/tasks')
        page.get_by_test_id('column-da-fare').wait_for(timeout=10000)

        # L'ufficio in 3D: un nome per agente sopra il canvas, il canvas
        # disegnato, Anna che lavora a un giro lento con il fumetto del diario,
        # il clic sul personaggio che apre la sua pagina, il telefono.
        office_task = None
        try:
            seen = len(errors)
            page.set_viewport_size({'width': 1280, 'height': 800})
            check('«Ufficio» nella sidebar, dopo Dashboard e Tasks, con l\'icona',
                  page.locator('.nav a').evaluate_all('els => els.map(e => e.dataset.testid)')[:3] == ['nav-dashboard', 'nav-tasks', 'nav-ufficio']
                  and page.get_by_test_id('nav-ufficio').inner_text() == 'Ufficio'
                  and page.get_by_test_id('nav-ufficio').locator('svg').count() == 1)
            page.get_by_test_id('nav-ufficio').click()
            office = page.get_by_test_id('office')
            office.wait_for(timeout=10000)
            for _ in range(50):
                if office.get_attribute('data-webgl') != 'attesa' and office.get_attribute('data-agenti'):
                    break
                page.wait_for_timeout(100)
            names = sorted(a['nome'] for a in api_get(page, '/api/orgs/qrevely/agents'))
            check('Ufficio: la pagina, la voce attiva e un agente per nome nel contenitore',
                  page.url == f'{URL}/o/qrevely/ufficio' and 'active' in page.get_by_test_id('nav-ufficio').get_attribute('class')
                  and sorted(office.get_attribute('data-agenti').split(',')) == names)
            labels = page.get_by_test_id('office-label')
            check('Ufficio: un nome sopra il canvas per ogni agente',
                  labels.count() == len(names) and sorted(labels.evaluate_all('els => els.map(e => e.dataset.agente)')) == names)
            canvas = page.locator('.office-canvas')
            box = canvas.bounding_box() if canvas.count() == 1 else None
            check('Ufficio: WebGL acceso, un canvas grande', office.get_attribute('data-webgl') == 'si'
                  and box is not None and box['width'] > 500 and box['height'] > 400)
            page.wait_for_timeout(1500)  # la scena si assesta
            shot = base64.b64encode(canvas.screenshot()).decode()
            colours = page.evaluate("""async png => {
                const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
                const image = await createImageBitmap(new Blob([bytes], {type: 'image/png'}));
                const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d');
                ctx.drawImage(image, 0, 0);
                const data = ctx.getImageData(0, 0, image.width, image.height).data;
                const seen = new Set();
                for (let i = 0; i < data.length; i += 4 * 53) seen.add((data[i] >> 4) << 8 | (data[i + 1] >> 4) << 4 | (data[i + 2] >> 4));
                return seen.size;
            }""", shot)
            check('Ufficio: il canvas è disegnato (molti colori, non un fondo pieno)', colours > 30)

            # Un giro lento di Anna: al lavoro nei dati della pagina, il fumetto con il diario.
            made = page.evaluate("""async () => (await fetch('/api/orgs/qrevely/tasks', {method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({titolo: 'lentamente prova dell\\'ufficio', agente: 'Anna'})})).json()""")
            office_task = made['id']
            for _ in range(80):
                if 'Anna:al-lavoro' in office.get_attribute('data-stati').split(','):
                    break
                page.wait_for_timeout(100)
            check('Ufficio: con il giro lento Anna è al lavoro', 'Anna:al-lavoro' in office.get_attribute('data-stati').split(','))
            anna = page.locator('[data-testid=office-label][data-agente=Anna]')
            bubble = anna.get_by_test_id('office-bubble')
            check('Ufficio: sopra Anna il fumetto con l\'ultima riga del diario',
                  appears(bubble.filter(has_text='Legge la sitemap'), 8000))
            row = page.get_by_test_id('office-row').filter(has_text='Anna')
            check('Ufficio: nell\'elenco Anna «Al lavoro» sul task, col link alla sua pagina',
                  'Al lavoro su «lentamente prova dell\'ufficio»' in row.inner_text()
                  and row.get_attribute('href') == '/o/qrevely/agents/Anna')
            libreria = page.get_by_test_id('office-row-cervello')
            check('Ufficio: in fondo all\'elenco il Cervello, ancora senza note, col link alla pagina',
                  appears(libreria) and 'Nessuna nota' in libreria.inner_text()
                  and libreria.get_attribute('href') == '/o/qrevely/cervello'
                  and office.get_attribute('data-note') == '0'
                  and page.get_by_test_id('office-cervello').count() == 1)
            contrast(page, 'Ufficio con un giro in corso')
            page.wait_for_timeout(1500)
            page.screenshot(path=str(OUT / 'ufficio-1280.png'))

            # Un clic sul personaggio (sotto il suo nome, sulla testa) apre la sua pagina.
            name = anna.locator('.office-name').bounding_box()
            page.mouse.click(name['x'] + name['width'] / 2, name['y'] + name['height'] + 14)
            page.get_by_test_id('agent-detail').wait_for(timeout=5000)
            check('Ufficio: il clic su Anna apre la sua pagina', page.url == f'{URL}/o/qrevely/agents/Anna')
            page.go_back()
            office.wait_for(timeout=10000)

            page.set_viewport_size({'width': 390, 'height': 800})
            page.wait_for_timeout(1500)
            check('Ufficio a 390: senza scorrimento orizzontale, canvas a tutta larghezza, l\'elenco sotto',
                  page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')
                  and canvas.bounding_box()['width'] >= 340
                  and page.locator('.office-list').bounding_box()['y'] > canvas.bounding_box()['y'] + canvas.bounding_box()['height']
                  and labels.count() == len(names))
            inside = page.evaluate("""() => {
                const c = document.querySelector('.office-canvas').getBoundingClientRect();
                return [...document.querySelectorAll('[data-testid=office-label]')].every(e => {
                    const r = e.getBoundingClientRect();
                    return r.top >= c.top - 1 && r.left >= c.left - 1 && r.right <= c.right + 1;
                });
            }""")
            check('Ufficio a 390: i nomi restano dentro il canvas', inside)
            page.screenshot(path=str(OUT / 'ufficio-390.png'), full_page=True)
            page.set_viewport_size({'width': 1280, 'height': 800})
            real = [e for e in errors[seen:] if 'favicon' not in e]
            check('Ufficio: nessun errore in console (CSP compresa)', not real)
            if real: print(real[:5])
        except Exception as error:
            broken('ufficio in 3D', error)
        try:
            # Il giro di Anna finisce (10 s), poi il task si toglie.
            if office_task:
                for _ in range(100):
                    if api_get(page, '/api/orgs/qrevely/agents/Anna')['stato'] != 'al-lavoro':
                        break
                    page.wait_for_timeout(200)
                check('ufficio: il task della prova si toglie', azienda_call('DELETE', f'/api/orgs/qrevely/tasks/{office_task}')['status'] == 200)
        except Exception as error:
            broken('ufficio: pulizia', error)
        page.goto(f'{URL}/o/qrevely/tasks')
        page.get_by_test_id('column-da-fare').wait_for(timeout=10000)

        # telefono
        create(page, 'Titolo' + 'x' * 74)
        card(page, 'Titolo' + 'x' * 74).wait_for(timeout=5000)
        page.set_viewport_size({'width': 390, 'height': 800})
        page.wait_for_timeout(300)
        check('390 senza scorrimento orizzontale, anche con un titolo di 80 caratteri',
              page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')
              and page.evaluate('document.documentElement.scrollWidth') <= 390)
        small = page.evaluate("""() => [...document.querySelectorAll(
            '[data-testid=task-search], [data-testid=new-task], [data-testid=inbox-open], [data-testid=card-agent-link], [data-testid=task-card]')]
            .filter(e => e.getBoundingClientRect().height < 44).map(e => e.dataset.testid)""")
        check('a 390 ricerca, pulsanti, «Vedi» e link delle schede alti almeno 44 px', not small)
        if small: print(small[:5])
        page.screenshot(path=str(OUT / 'board-390.png'), full_page=True)
        side = page.get_by_test_id('sidebar')
        hidden = not side.is_visible() or side.bounding_box()['x'] + side.bounding_box()['width'] <= 0
        page.get_by_test_id('menu-button').click()
        page.wait_for_timeout(400)
        box = side.bounding_box()
        check('a 390 la sidebar è un menu a scomparsa', hidden and side.is_visible() and box['x'] >= 0 and box['x'] + box['width'] <= 390)
        heights = page.evaluate("""() => [...document.querySelectorAll(
            '[data-testid=sidebar] nav a, [data-testid=squad-row], [data-testid=org-switcher], [data-testid=menu-button]')]
            .map(e => e.getBoundingClientRect().height)""")
        check('a 390 voci, squadra e pulsante del menu alti almeno 44 px', len(heights) >= 5 and min(heights) >= 44)
        contrast(page, 'a 390 bacheca col menu aperto')
        page.screenshot(path=str(OUT / 'menu-390.png'))
        page.get_by_test_id('nav-tasks').click()
        page.wait_for_timeout(400)
        open_task(page, 'Controllo sitemap')
        page.wait_for_timeout(300)
        box = page.get_by_test_id('task-detail').bounding_box()
        check('dettaglio dentro lo schermo a 390', box['x'] >= 0 and box['x'] + box['width'] <= 390
              and page.evaluate('document.documentElement.scrollWidth') <= 390)
        try:
            pbox, dbox = page.get_by_test_id('proposal').bounding_box(), page.get_by_test_id('diary-box').bounding_box()
            check('a 390 prima i documenti, poi il diario', dbox['y'] >= pbox['y'] + pbox['height'])
            small = page.evaluate("""() => [...document.querySelectorAll(
                '[data-testid=task-confirm], [data-testid=toggle-all], [data-testid=doc-row], [data-testid=task-agent-link], [data-testid=crumb] a')]
                .filter(e => e.getBoundingClientRect().height < 44).map(e => e.dataset.testid || e.textContent)""")
            check('a 390 conferma, «Deseleziona tutti», documenti e link alti almeno 44 px', not small)
            if small: print(small[:5])
        except Exception as error:
            broken('dettaglio a 390', error)
        page.screenshot(path=str(OUT / 'detail-390.png'), full_page=True)
        try:
            page.goto(f'{URL}/o/prova/settings')
            page.get_by_test_id('list-domains').locator('.path-input').first.wait_for(timeout=10000)
            check('impostazioni dentro lo schermo a 390', page.evaluate('document.documentElement.scrollWidth') <= 390)
            small = page.evaluate("""() => [...document.querySelectorAll(
                '[data-testid=save-bar] button, [data-testid=path-row] button, [data-testid=list-domains-add], [data-testid=org-name-field]')]
                .filter(e => e.getBoundingClientRect().height < 44).map(e => e.dataset.testid || e.getAttribute('aria-label') || e.textContent)""")
            check('a 390 campi, ✕, «+ Aggiungi» e pulsanti della barra alti almeno 44 px', not small)
            if small: print(small[:5])
            box = page.get_by_test_id('delete-org')
            box.scroll_into_view_if_needed()
            check('il proprietario vede «Elimina organizzazione» a 390, col pulsante spento finché il nome non è scritto',
                  box.is_visible() and 'Elimina organizzazione' in box.inner_text() and 'Scrivi «Prova» per confermare' in box.inner_text()
                  and page.get_by_test_id('delete-org-submit').is_disabled())
            phone_ok(page, '«Elimina organizzazione»', '[data-testid=delete-org]')
            contrast(page, '«Elimina organizzazione» a 390', '[data-testid=delete-org]')
            page.screenshot(path=str(OUT / 'settings-390.png'), full_page=True)
        except Exception as error:
            broken('impostazioni a 390', error)
        try:
            # Le credenziali di QRevely, passate a Sofia all'avvio, sono percorsi
            # lunghi: a 390 vanno a capo e si leggono intere, senza scorrere né
            # dentro il campo né di lato.
            page.goto(f'{URL}/o/qrevely/agents/Sofia')
            page.get_by_test_id('edit-agent').click()
            creds = page.get_by_test_id('perm-credenziali').locator('.path-input')
            creds.first.wait_for(timeout=10000)
            page.wait_for_timeout(300)
            fits = creds.evaluate_all("""els => els.map(e => [e.value, e.scrollWidth <= e.clientWidth,
                e.scrollHeight <= e.clientHeight + 1, e.getBoundingClientRect().height])""")
            check('a 390 i percorsi lunghi delle credenziali vanno a capo e si leggono interi',
                  [f[0] for f in fits] == ORG['credentials'] and all(f[1] and f[2] for f in fits)
                  and any(f[3] > 30 for f in fits) and page.evaluate('document.documentElement.scrollWidth') <= 390)
            if not all(f[1] and f[2] for f in fits): print(fits)
        except Exception as error:
            broken('percorsi lunghi a 390', error)
        try:
            # Un plugin con 25 skill dai nomi lunghi: se ne vedono 5 e «+20»,
            # aperte tutte vanno a capo senza scorrere di lato.
            many = [f'skill-con-un-nome-piuttosto-lungo-{i:02d}' for i in range(1, 26)]
            page.route('**/api/plugins', lambda route: route.fulfill(json=[{'id': 'tante-skill', 'skills': many}]))
            page.goto(f'{URL}/o/qrevely/new-agent')
            form = page.get_by_test_id('agent-form')
            form.locator('input[name=plugin][value=tante-skill]').check()
            more = form.get_by_test_id('skill-more')
            check('25 skill: se ne vedono 5 e «+20»', form.locator('input[name=skill]').count() == 5 and more.inner_text() == '+20')
            more.click()
            check('a 390 un elenco di 25 skill non scorre di lato', form.locator('input[name=skill]').count() == 25
                  and page.evaluate('document.documentElement.scrollWidth') <= 390)
            small = page.evaluate("""() => [...document.querySelectorAll(
                '[data-testid=agent-form] button, [data-testid=skill-tag], [data-testid=plugin-option], [data-testid=agent-nome], [data-testid=agent-ruolo], [data-testid=agent-attivo-box], [data-testid=crumb] a')]
                .filter(e => e.getBoundingClientRect().height < 44).map(e => e.dataset.testid || e.textContent)""")
            check('a 390 skill, plugin, campi e pulsanti del modulo agente alti almeno 44 px', not small)
            if small: print(small[:5])
            page.screenshot(path=str(OUT / 'agent-form-390.png'), full_page=True)
            page.unroute('**/api/plugins')
        except Exception as error:
            broken('modulo agente a 390', error)
        try:
            page.goto(f'{URL}/o/qrevely/agents')
            page.get_by_test_id('agent-row').first.wait_for(timeout=10000)
            check('Agents dentro lo schermo a 390', page.evaluate('document.documentElement.scrollWidth') <= 390)
            small = page.evaluate("""() => [...document.querySelectorAll(
                '[data-testid=agent-link], [data-testid=agent-task-link], [data-testid=new-agent], [data-testid=page-tabs] a')]
                .filter(e => e.getBoundingClientRect().height < 44).map(e => e.dataset.testid)""")
            check('a 390 nomi, task, schede e «Nuovo dipendente» alti almeno 44 px', not small)
            if small: print(small[:5])
            page.screenshot(path=str(OUT / 'agents-390.png'), full_page=True)
            page.get_by_test_id('agent-row').filter(has_text='Sofia').get_by_test_id('agent-link').click()
            page.get_by_test_id('agent-detail').wait_for(timeout=5000)
            page.wait_for_timeout(300)
            check('dettaglio agente dentro lo schermo a 390', page.evaluate('document.documentElement.scrollWidth') <= 390)
            boxes = page.get_by_test_id('agent-stat').evaluate_all('els => els.map(e => e.getBoundingClientRect()).map(r => [Math.round(r.x), Math.round(r.y)])')
            check('a 390 i quattro numeri su due righe', len(boxes) == 4 and boxes[0][1] == boxes[1][1] and boxes[2][1] > boxes[0][1])
            cbox, tbox = page.get_by_test_id('agent-current').bounding_box(), page.get_by_test_id('agent-tasks').bounding_box()
            check('a 390 prima cosa sta facendo, poi i task', tbox['y'] >= cbox['y'] + cbox['height'])
            small = page.evaluate("""() => [...document.querySelectorAll(
                '[data-testid=edit-agent], [data-testid=agent-toggle], [data-testid=agent-task], [data-testid=crumb] a, [data-testid=agent-current] h2 a')]
                .filter(e => e.getBoundingClientRect().height < 44).map(e => e.dataset.testid || e.textContent)""")
            check('a 390 Modifica, Disattiva, task, titolo del lavoro e briciole alti almeno 44 px', not small)
            if small: print(small[:5])
            page.screenshot(path=str(OUT / 'agent-390.png'), full_page=True)
        except Exception as error:
            broken('Agents a 390', error)
        # Le viste dei task: Bacheca, Elenco, Per dipendente, Calendario (il Gantt non c'è più).
        try:
            page.set_viewport_size({'width': 1280, 'height': 800})
            page.goto(f'{URL}/o/qrevely/tasks')
            page.get_by_test_id('column-da-fare').wait_for(timeout=10000)
            all_tasks = api_get(page, '/api/orgs/qrevely/tasks')
            check('Tasks: schede Bacheca · Elenco · Per dipendente · Calendario, Bacheca accesa',
                  tabs_state(page) == (['Bacheca', 'Elenco', 'Per dipendente', 'Calendario'], ['Bacheca']))
            check('la lista dei task porta i giri di ognuno',
                  all(isinstance(t.get('giri'), list) for t in all_tasks) and any(t['giri'] for t in all_tasks))
            # Dal più recente al più vecchio: conta l'ultimo giro o, senza giri, la nascita.
            def recent(t):
                born = page.evaluate('s => Date.parse(s) || 0', t['creato'])
                return max([born] + [g['a'] or g['da'] for g in t['giri']])
            for fase in ['da-fare', 'da-confermare']:
                expected = [t['titolo'] for t in sorted((t for t in all_tasks if t['fase'] == fase), key=recent, reverse=True)]
                shown_titles = page.get_by_test_id(f'column-{fase}').get_by_test_id('task-link').all_inner_texts()
                check(f'bacheca: in «{fase}» dal più recente al più vecchio', len(expected) > 1 and shown_titles == expected)
                if shown_titles != expected: print(shown_titles, expected)
            page.get_by_test_id('tab-elenco').click()
            page.get_by_test_id('task-list-view').wait_for(timeout=5000)
            rows = page.get_by_test_id('tv-row')
            check('Elenco: una riga per task, indirizzo ?vista=elenco, Tasks acceso nella sidebar',
                  rows.count() == len(all_tasks) and page.url.endswith('/o/qrevely/tasks?vista=elenco')
                  and tabs_state(page)[1] == ['Elenco'] and 'active' in page.get_by_test_id('nav-tasks').get_attribute('class'))
            page.get_by_test_id('tv-sort-titolo').click()
            titles = rows.locator('.tv-title a').all_inner_texts()
            page.get_by_test_id('tv-sort-titolo').click()
            check('Elenco: Titolo ordina dalla A e poi al contrario',
                  titles[0].lower() <= titles[-1].lower() and rows.locator('.tv-title a').all_inner_texts() == titles[::-1])
            page.get_by_test_id('task-search').fill(titles[0])
            check('Elenco: la ricerca vale anche qui', rows.count() >= 1 and rows.count() < len(all_tasks))
            page.get_by_test_id('task-search').fill('')
            page.reload()
            page.get_by_test_id('task-list-view').wait_for(timeout=5000)
            check('ricaricando si resta sull\'Elenco', tabs_state(page)[1] == ['Elenco'])
            contrast(page, 'Elenco dei task')
            page.screenshot(path=str(OUT / 'tasks-elenco-1280.png'), full_page=True)

            page.get_by_test_id('tab-dipendenti').click()
            people = page.get_by_test_id('task-people-view')
            people.wait_for(timeout=5000)
            names = page.get_by_test_id('tv-person').evaluate_all('els => els.map(e => e.dataset.nome)')
            squad_names = [a['nome'] for a in api_get(page, '/api/orgs/qrevely/agents')]
            counts = [int(c) for c in page.get_by_test_id('tv-count').all_inner_texts()]
            check('Per dipendente: ogni dipendente ha la sua riga, anche senza task',
                  set(squad_names) <= set(names))
            check('Per dipendente: i numeri per fase sommano tutti i task', sum(counts) == len(all_tasks))
            contrast(page, 'Task per dipendente')
            page.screenshot(path=str(OUT / 'tasks-dipendenti-1280.png'), full_page=True)

            page.get_by_test_id('tab-calendario').click()
            page.get_by_test_id('task-calendar-view').wait_for(timeout=5000)
            today_count = page.evaluate("""tasks => { const d = new Date(); const k = x => { const t = new Date(x); return t.getFullYear() + '-' + t.getMonth() + '-' + t.getDate(); };
                return tasks.filter(t => k(t.creato) === k(d)).length; }""", all_tasks)
            month = page.get_by_test_id('cal-month').inner_text()
            check('Calendario: il mese di oggi e, sotto, i task creati oggi',
                  page.get_by_test_id('cal-day-list').locator('li').count() == today_count and today_count > 0)
            page.get_by_test_id('cal-prev').click()
            changed = page.get_by_test_id('cal-month').inner_text() != month
            page.get_by_test_id('cal-today').click()
            check('Calendario: ‹ cambia mese, «Oggi» torna a questo', changed and page.get_by_test_id('cal-month').inner_text() == month)
            page.get_by_test_id('cal-mode-lavorati').click()
            check('Calendario: «Ultimo giro» acceso', page.get_by_test_id('cal-mode-lavorati').get_attribute('aria-pressed') == 'true')
            contrast(page, 'Calendario dei task')
            page.screenshot(path=str(OUT / 'tasks-calendario-1280.png'), full_page=True)

            # Sul telefono: nessuna vista fa scorrere la pagina di lato.
            page.set_viewport_size({'width': 390, 'height': 844})
            wide = []
            for vista in ['elenco', 'dipendenti', 'calendario']:
                page.goto(f'{URL}/o/qrevely/tasks?vista={vista}')
                page.get_by_test_id('page-tabs').wait_for(timeout=10000)
                page.wait_for_timeout(300)
                if page.evaluate('document.documentElement.scrollWidth > window.innerWidth'): wide.append(vista)
                page.screenshot(path=str(OUT / f'tasks-{vista}-390.png'), full_page=True)
            check('a 390 le viste dei task non scorrono di lato', not wide)
            if wide: print(wide)
            page.set_viewport_size({'width': 1280, 'height': 800})
        except Exception as error:
            broken('viste dei task', error)
        # Lo sviluppatore: un agente con «Sviluppo sul sito», il suo piano da
        # confermare, il ramo consegnato nel dettaglio. La 8093 è finta: start e
        # stop finiscono in sito-agente.log.
        try:
            page.set_viewport_size({'width': 1280, 'height': 800})
            seen = len(errors)
            page.goto(f'{URL}/o/qrevely/new-agent')
            form = page.get_by_test_id('agent-form')
            form.wait_for(timeout=10000)
            form.locator('input[name=plugin][value=plugin-finto]').check()
            page.get_by_test_id('agent-nome').fill('Dev')
            page.get_by_test_id('agent-ruolo').fill('Sviluppo del tema')
            page.get_by_test_id('agent-istruzioni').fill('Sei Dev, lavori sul tema del sito.')
            form.get_by_label('bozze', exact=True).check()
            form.get_by_test_id('agent-sviluppo').check()
            form.get_by_role('button', name='Salva dipendente').click()
            form.wait_for(state='hidden', timeout=5000)
            check('agente «Dev» con «Sviluppo sul sito» acceso', api_get(page, '/api/orgs/qrevely/agents/Dev')['sviluppo'] is True)
            to_board(page)
            create(page, '@Dev Ritocca lo stile del tema')
            open_task(page, 'Ritocca lo stile')
            dev_url = page.url
            phase(page, 'Da confermare', 30000)
            plan = page.get_by_test_id('dev-plan')
            plan.wait_for(timeout=5000)
            check('il task di Dev arriva in Da confermare col «Piano» in markdown',
                  plan.get_by_role('heading', name='Piano', exact=True).count() == 1
                  and plan.get_by_test_id('dev-plan-text').locator('h2', has_text='Cosa cambio').count() == 1
                  and plan.get_by_test_id('dev-plan-text').locator('code', has_text='style.css').count() == 1)
            check('«Dai il via» e «Chiedi modifiche», niente documenti da spuntare',
                  page.get_by_test_id('task-confirm').inner_text() == 'Dai il via'
                  and plan.get_by_role('button', name='Chiedi modifiche').count() == 1
                  and page.get_by_test_id('proposal').count() == 0 and page.get_by_test_id('found').count() == 0
                  and page.locator('input[type=checkbox]').count() == 0)
            contrast(page, 'piano dello sviluppatore')
            page.screenshot(path=str(OUT / 'detail-piano-1280.png'))
            page.get_by_test_id('task-confirm').click()
            phase(page, 'Fatto', 60000)
            result = page.get_by_test_id('dev-result')
            result.wait_for(timeout=5000)
            task_id = dev_url.rsplit('/', 1)[-1]
            check('il dettaglio mostra il ramo agenti/Dev/<id>',
                  page.get_by_test_id('dev-branch').inner_text() == f'agenti/Dev/{task_id}')
            diff = page.get_by_test_id('dev-diff').inner_text()
            check('il comando «git diff <base>..<ramo>» in monospazio',
                  re.fullmatch(rf'git diff [0-9a-f]{{40}}\.\.agenti/Dev/{re.escape(task_id)}', diff) is not None
                  and 'monospace' in page.get_by_test_id('dev-diff').evaluate('e => getComputedStyle(e).fontFamily'))
            check('un commit, quello dell\'agente', page.get_by_test_id('dev-commits').locator('li').count() == 1
                  and 'Ritocca lo stile del tema' in page.get_by_test_id('dev-commits').inner_text())
            files = page.get_by_test_id('dev-file')
            check('un file: style.css con +1', files.count() == 1 and 'style.css' in files.inner_text() and '+1' in files.inner_text())
            check('nessun riquadro di avvisi', page.get_by_test_id('dev-warnings').count() == 0)
            check('il riassunto in markdown', page.get_by_test_id('dev-summary').locator('h2', has_text='Cosa ho fatto').count() == 1)
            check('niente «Documenti consegnati» per lo sviluppatore', page.get_by_test_id('delivered').count() == 0)
            branches = subprocess.run(['git', 'branch', '--list', f'agenti/Dev/{task_id}'], cwd=ROOT, capture_output=True, text=True).stdout
            check('il ramo è nel repo vero', f'agenti/Dev/{task_id}' in branches)
            sito = (DATI / 'sito-agente.log').read_text().split()
            check('la 8093 finta è stata accesa e spenta', 'start' in sito and 'stop' in sito and sito.index('start') < len(sito) - 1 - sito[::-1].index('stop'))
            contrast(page, 'dettaglio dello sviluppatore')
            page.screenshot(path=str(OUT / 'detail-sviluppo-1280.png'), full_page=True)
            to_board(page)
            check('scheda con 1 file', '· 1 file' in card(page, 'Ritocca lo stile').inner_text())
            # Un commit in una cartella in scrittura con i comandi per applicare:
            # il secondo non è andato, l'uscita di ognuno si apre.
            applicato = [{'cartella': '.worktrees/website/website', 'ramo': 'website', 'base': 'a' * 40,
                          'commits': [{'sha': 'b' * 40, 'titolo': 'Ritocca lo stile del tema'}],
                          'file': [{'path': 'website/style.css', 'aggiunte': 1, 'tolte': 0}], 'avvisi': [],
                          'applicazione': {'ok': False, 'errore': 'Comando non riuscito: scripts/applica.sh --applica',
                                           'esiti': [{'comando': 'docker compose run --rm wpcli qrevely imposta-sito --applica',
                                                      'codice': 0, 'uscita': 'pagina «Chi siamo»\tfatto'},
                                                     {'comando': 'scripts/applica.sh --applica', 'codice': 1,
                                                      'uscita': 'cambiato         casi-uso/retail\n' * 3}]}}]
            db("UPDATE tasks SET cartelle = ? WHERE id = ?", json.dumps(applicato), task_id)
            page.goto(dev_url)
            page.get_by_test_id('dev-apply-error').wait_for(timeout=5000)
            steps = page.get_by_test_id('dev-apply-step')
            check('i comandi per applicare: l\'errore, un passo per comando, l\'uscita chiusa',
                  'Comando non riuscito: scripts/applica.sh --applica' in page.get_by_test_id('dev-apply-error').inner_text()
                  and steps.count() == 2 and 'riuscito' in steps.first.inner_text()
                  and 'uscito con 1' in steps.last.inner_text() and not steps.last.locator('pre').is_visible())
            steps.last.locator('summary').click()
            check('aperta, l\'uscita del comando in monospazio',
                  'casi-uso/retail' in steps.last.locator('pre').inner_text()
                  and 'monospace' in steps.last.locator('pre').evaluate('e => getComputedStyle(e).fontFamily'))
            contrast(page, 'dettaglio con i comandi per applicare')
            page.screenshot(path=str(OUT / 'detail-applica-1280.png'), full_page=True)
            page.set_viewport_size({'width': 390, 'height': 844})
            check('a 390 l\'uscita non allarga la pagina',
                  page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
            page.screenshot(path=str(OUT / 'detail-applica-390.png'), full_page=True)
            page.set_viewport_size({'width': 1280, 'height': 800})
            to_board(page)
            real = [e for e in errors[seen:] if 'favicon' not in e and '404' not in e and '409 (Conflict)' not in e]
            check('lo sviluppatore: nessun errore in console', not real)
            if real: print(real[:5])
        except Exception as error:
            broken('sviluppatore', error)
        # I permessi nel modulo dell'agente: un agente nuovo parte con tutto
        # spento; browser acceso con un sito si salva e torna
        # dall'API; un sito non valido mostra l'errore del server sopra il modulo.
        try:
            page.set_viewport_size({'width': 1280, 'height': 800})
            seen = len(errors)
            page.goto(f'{URL}/o/qrevely/new-agent')
            form = page.get_by_test_id('agent-form')
            form.get_by_test_id('perm-ricerca').wait_for(timeout=10000)
            flags = lambda: [form.get_by_test_id(t).is_checked() for t in ['perm-ricerca', 'perm-lettura', 'perm-browser']]
            check('agente nuovo: Ricerca, Lettura e Browser spenti, nessun dominio, nessun sito',
                  flags() == [False, False, False]
                  and path_values(form, 'perm-domini') == [] and path_values(form, 'perm-siti-locali') == []
                  and form.get_by_test_id('perm-browser-siti').count() == 0)
            top = form.get_by_test_id('agent-form-top').bounding_box()
            box = form.get_by_test_id('agent-attivo-box').bounding_box()
            nome = form.get_by_test_id('agent-nome').bounding_box()
            check('«Attivo» in alto a destra, sopra il nome, acceso',
                  form.get_by_test_id('agent-attivo').is_checked() and box['y'] + box['height'] <= nome['y']
                  and abs((box['x'] + box['width']) - (top['x'] + top['width'])) <= 2)
            permessi = form.get_by_test_id('agent-permessi')
            check('«Sviluppo sul sito» sta fra i permessi, spento',
                  permessi.get_by_test_id('agent-sviluppo').count() == 1 and not form.get_by_test_id('agent-sviluppo').is_checked())
            check('la delega non c\'è più: né nel modulo né fra i permessi',
                  form.get_by_test_id('perm-delega').count() == 0 and form.locator('input[name=delega]').count() == 0)
            form.locator('input[name=plugin][value=plugin-finto]').check()
            page.get_by_test_id('agent-nome').fill('Ada')
            page.get_by_test_id('agent-ruolo').fill('Ricerche')
            page.get_by_test_id('agent-istruzioni').fill('Sei Ada, fai ricerche.')
            form.get_by_label('bozze', exact=True).check()
            with page.expect_request(lambda r: r.method == 'POST' and r.url.endswith('/api/orgs/qrevely/agents')) as posted:
                form.get_by_role('button', name='Salva dipendente').click()
            form.wait_for(state='hidden', timeout=5000)
            off = {'ricerca': False, 'letturaWeb': False, 'domini': [], 'browser': {'attivo': False, 'siti': []},
                   'cartelle': [], 'sitiLocali': [], 'credenziali': [], 'pubblicazioni': False}
            check('Ada salvata senza toccare i permessi: la richiesta e l\'API li hanno tutti spenti',
                  posted.value.post_data_json['permessi'] == off and api_get(page, '/api/orgs/qrevely/agents/Ada')['permessi'] == off)
            page.goto(f'{URL}/o/qrevely/agents/Ada')
            page.get_by_test_id('agent-perms').wait_for(timeout=10000)
            check('pagina di Ada: «Nessun permesso in più»',
                  page.get_by_test_id('agent-perm').all_inner_texts() == ['Nessun permesso in più'])

            page.get_by_test_id('edit-agent').click()
            form.wait_for(timeout=5000)
            titles = section_titles(form)
            check('il modulo di modifica ha «AI» e «Modello» dopo il ruolo e «Permessi» prima di «Istruzioni»',
                  titles[titles.index('Ruolo') + 1:titles.index('Ruolo') + 3] == ['AI', 'Modello']
                  and titles[titles.index('Permessi') + 1] == 'Istruzioni')
            form.get_by_test_id('perm-ricerca').check()
            form.get_by_test_id('perm-browser').check()
            sites = form.get_by_test_id('perm-browser-siti')
            form.get_by_test_id('perm-browser-siti-add').click()
            sites.locator('.path-input').last.fill('Esempio.it')
            form.get_by_test_id('perm-domini-add').click()
            form.get_by_test_id('perm-domini').locator('.path-input').last.fill('https://api.esempio.it/')
            # Una cartella in lettura e una in scrittura col ramo, il sito locale.
            form.get_by_test_id('perm-cartelle-add').click()
            form.get_by_test_id('perm-cartella-percorso').last.fill('.worktrees/website/website')
            form.get_by_test_id('perm-cartella-permesso').last.select_option('scrittura')
            form.get_by_test_id('perm-cartella-ramo').last.fill('website')
            form.get_by_test_id('perm-cartella-applica').last.fill(
                'docker compose run --rm wpcli qrevely applica-contenuti --applica\n\n  scripts/applica.sh  ')
            form.get_by_test_id('perm-cartelle-add').click()
            form.get_by_test_id('perm-cartella-percorso').last.fill('website')
            form.get_by_test_id('perm-cartelle-add').click()
            # Due siti locali, con la porta o con l'indirizzo, e una riga vuota.
            for site in ['8090', 'localhost:8091', '']:
                form.get_by_test_id('perm-siti-locali-add').click()
                form.get_by_test_id('perm-siti-locali').locator('.path-input').last.fill(site)
            local = form.get_by_test_id('perm-siti-locali').get_by_test_id('path-row').evaluate_all(
                'els => els.map(e => e.getBoundingClientRect()).map(r => [Math.round(r.x), Math.round(r.y)])')
            check('i siti locali sono righe, una sotto l\'altra, come le cartelle',
                  len(local) == 3 and local[0][0] == local[1][0] and local[1][1] > local[0][1])
            check('le cartelle: il ramo solo in scrittura, una riga vuota in fondo',
                  form.get_by_test_id('perm-cartella').count() == 3 and form.get_by_test_id('perm-cartella-ramo').count() == 1)
            check('i comandi per applicare solo per la cartella in scrittura',
                  form.get_by_test_id('perm-cartella-applica').count() == 1)
            check('esempio.it è una riga del browser',
                  path_values(form, 'perm-browser-siti') == ['Esempio.it'])
            page.wait_for_timeout(300)  # la transizione del colore, 160 ms
            contrast(page, 'modulo di Ada con permessi accesi', '[data-testid=agent-form]')
            page.screenshot(path=str(OUT / 'agent-permessi-1280.png'), full_page=True)

            # Un sito che non è un dominio ammesso: l'errore del server, niente salvato.
            form.get_by_test_id('perm-browser-siti-add').click()
            sites.locator('.path-input').last.fill('localhost')
            form.get_by_role('button', name='Salva dipendente').click()
            errors_box = page.get_by_test_id('form-errors')
            errors_box.wait_for(timeout=5000)
            check('un sito non valido (localhost): l\'errore del server sopra il modulo e nulla di salvato',
                  'Sito non valido' in errors_box.inner_text() and 'localhost' in errors_box.inner_text()
                  and form.count() == 1 and api_get(page, '/api/orgs/qrevely/agents/Ada')['permessi'] == off)
            sites.get_by_role('button', name='Togli localhost').click()

            with page.expect_request(lambda r: r.method == 'PUT' and r.url.endswith('/api/orgs/qrevely/agents/Ada')) as put:
                form.get_by_role('button', name='Salva dipendente').click()
            form.wait_for(state='hidden', timeout=5000)
            body = put.value.post_data_json
            saved = api_get(page, '/api/orgs/qrevely/agents/Ada')['permessi']
            folders = [{'percorso': '.worktrees/website/website', 'permesso': 'scrittura', 'ramo': 'website',
                        'applica': ['docker compose run --rm wpcli qrevely applica-contenuti --applica',
                                    'scripts/applica.sh']},
                       {'percorso': 'website', 'permesso': 'lettura', 'ramo': ''}]
            check('browser con un sito, cartelle e sito locale: salvati e tornano dall\'API',
                  saved == {'ricerca': True, 'letturaWeb': False, 'domini': ['api.esempio.it'],
                            'browser': {'attivo': True, 'siti': ['esempio.it']},
                            'cartelle': folders, 'sitiLocali': [8090, 8091], 'credenziali': [], 'pubblicazioni': False})
            if saved.get('cartelle') != folders: print(saved)
            check('il salvataggio manda i permessi senza le righe vuote e non i plugin',
                  body['permessi'] == {**saved, 'sitiLocali': ['8090', 'localhost:8091']}
                  and 'plugins' not in body and 'skill' not in body)
            check('pagina di Ada: il riassunto dei permessi',
                  appears(page.get_by_test_id('agent-perm').filter(has_text='Browser: 1 sito'))
                  and page.get_by_test_id('agent-perm').all_inner_texts()
                  == ['Ricerca web', 'Shell: 1 dominio in più', 'Browser: 1 sito',
                      'Scrive .worktrees/website/website (ramo website), poi applica con 2 comandi', 'Legge website',
                      'Siti locali: localhost:8090, localhost:8091'])
            contrast(page, 'pagina di Ada con i permessi', '[data-testid=agent-detail]')

            # Riaperto, il modulo li mostra com\'erano; spegnere il browser tiene i siti.
            page.get_by_test_id('edit-agent').click()
            form.wait_for(timeout=5000)
            check('riaperto, il modulo ha i permessi salvati',
                  flags() == [True, False, True] and path_values(form, 'perm-browser-siti') == ['esempio.it']
                  and path_values(form, 'perm-domini') == ['api.esempio.it']
                  and path_values(form, 'perm-siti-locali') == ['localhost:8090', 'localhost:8091'])
            form.get_by_test_id('perm-browser').uncheck()
            check('spento il browser, il campo dei siti sparisce', form.get_by_test_id('perm-browser-siti').count() == 0)

            # Sul telefono: niente scorrimento in orizzontale, comandi alti 44 px.
            page.set_viewport_size({'width': 390, 'height': 844})
            page.wait_for_timeout(300)
            form.get_by_test_id('perm-browser').check()
            small = page.evaluate("""() => [...document.querySelectorAll('[data-testid=agent-permessi] .switch-chip, [data-testid=agent-permessi] .path-add, [data-testid=agent-permessi] .path-x, [data-testid=agent-permessi] select, [data-testid=agent-permessi] .access-branch')]
                .filter(e => e.getBoundingClientRect().height < 44).map(e => e.className + ' ' + e.textContent)""")
            check('a 390 il modulo dei permessi non scorre in orizzontale e i comandi sono alti almeno 44 px',
                  page.evaluate('document.documentElement.scrollWidth <= window.innerWidth') and not small)
            if small: print(small[:5])
            contrast(page, 'permessi a 390', '[data-testid=agent-form]')
            page.screenshot(path=str(OUT / 'agent-permessi-390.png'), full_page=True)
            form.get_by_role('button', name='Annulla').click()
            page.get_by_test_id('agent-perms').wait_for(timeout=5000)
            check('a 390 la pagina di Ada non scorre in orizzontale',
                  page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
            page.screenshot(path=str(OUT / 'agent-perms-390.png'), full_page=True)
            page.set_viewport_size({'width': 1280, 'height': 800})
            real = [e for e in errors[seen:] if 'favicon' not in e and '404' not in e and '409 (Conflict)' not in e and '400 (Bad Request)' not in e]
            check('permessi: nessun errore in console', not real)
            if real: print(real[:5])
        except Exception as error:
            broken('permessi dell\'agente', error)
        page.goto(f'{URL}/o/qrevely/tasks')
        page.get_by_test_id('column-da-fare').wait_for(timeout=10000)

        # L'organigramma: «Risponde a» nel modulo dell'agente (Leo risponde a
        # Sofia), l'interruttore «Può avviare senza approvazione» solo per chi ha
        # sottoposti, la pagina Organigramma, e poi gli obiettivi con il
        # traguardo, il responsabile e i punti della situazione.
        # Le voci di «Risponde a»: «La direzione» per prima, poi gli agenti in ordine di nome.
        def capi(form):
            voci = form.get_by_test_id('agente-risponde-a').locator('option').all_inner_texts()
            return [voci[0]] + sorted(voci[1:])

        def organigramma_cleanup():
            for name in ['Leo', 'Marco']:
                azienda_call('DELETE', f'/api/orgs/qrevely/agents/{name}')
            azienda_call('PUT', '/api/orgs/qrevely/agents/Sofia', {'avviaDaSe': False, 'rispondeA': ''})

        try:
            page.set_viewport_size({'width': 1280, 'height': 800})
            seen = len(errors)
            # Sofia non ha ancora sottoposti: niente interruttore, e non può rispondere a se stessa.
            page.goto(f'{URL}/o/qrevely/agents/Sofia/edit')
            form = page.get_by_test_id('agent-form')
            form.get_by_test_id('agente-risponde-a').wait_for(timeout=10000)
            appears(form.get_by_test_id('agente-risponde-a').locator('option').nth(1))
            check('Sofia senza sottoposti: «Risponde a» parte da «La direzione», senza di lei, e nessun interruttore',
                  form.get_by_test_id('agente-risponde-a').input_value() == ''
                  and capi(form) == ['La direzione', 'Ada', 'Anna', 'Bruno', 'Dev']
                  and form.get_by_test_id('agente-avvia-da-se').count() == 0)
            page.goto(f'{URL}/o/qrevely/new-agent')
            form.get_by_test_id('agente-risponde-a').wait_for(timeout=10000)
            appears(form.get_by_test_id('agente-risponde-a').locator('option').nth(1))
            check('agente nuovo: «Risponde a» offre la direzione e tutti gli agenti, nessun interruttore',
                  form.get_by_test_id('agente-risponde-a').input_value() == ''
                  and capi(form) == ['La direzione', 'Ada', 'Anna', 'Bruno', 'Dev', 'Sofia']
                  and form.get_by_test_id('agente-avvia-da-se').count() == 0)
            form.locator('input[name=plugin][value=plugin-finto]').check()
            page.get_by_test_id('agent-nome').fill('Leo')
            page.get_by_test_id('agent-ruolo').fill('Contenuti')
            page.get_by_test_id('agent-istruzioni').fill('Sei Leo, scrivi i contenuti.')
            form.get_by_label('bozze', exact=True).check()
            form.get_by_test_id('agente-risponde-a').select_option('Sofia')
            with page.expect_request(lambda r: r.method == 'POST' and r.url.endswith('/api/orgs/qrevely/agents')) as posted:
                form.get_by_role('button', name='Salva dipendente').click()
            form.wait_for(state='hidden', timeout=5000)
            check('Leo salvato con «Risponde a» Sofia',
                  posted.value.post_data_json['rispondeA'] == 'Sofia'
                  and api_get(page, '/api/orgs/qrevely/agents/Leo')['rispondeA'] == 'Sofia')
            # Marco, come Leo, dall'API: lo stesso corpo, un altro nome.
            made = azienda_call('POST', '/api/orgs/qrevely/agents',
                                {**posted.value.post_data_json, 'nome': 'Marco', 'ruolo': 'Social',
                                 'istruzioni': 'Sei Marco, curi i social.'})
            check('Marco salvato, risponde a Sofia', made['status'] == 201 and made['body']['rispondeA'] == 'Sofia')
            agent_sofia = api_get(page, '/api/orgs/qrevely/agents/Sofia')
            check('Sofia decide per Leo e Marco, e per l\'API non avvia da sé',
                  agent_sofia['decide'] is True and sorted(agent_sofia['sottoposti']) == ['Leo', 'Marco']
                  and agent_sofia['avviaDaSe'] is False)

            # La pagina di Leo e quella di Sofia dicono chi risponde a chi.
            page.goto(f'{URL}/o/qrevely/agents/Leo')
            page.get_by_test_id('agent-risponde-a').wait_for(timeout=10000)
            check('pagina di Leo: «Risponde a Sofia», senza «Decide per»',
                  page.get_by_test_id('agent-risponde-a').inner_text().startswith('Risponde a Sofia')
                  and page.get_by_test_id('agent-decide-per').count() == 0)
            page.goto(f'{URL}/o/qrevely/agents/Sofia')
            page.get_by_test_id('agent-risponde-a').wait_for(timeout=10000)
            check('pagina di Sofia: «Risponde a la direzione · Decide per: Leo, Marco»',
                  ' '.join(page.get_by_test_id('agent-risponde-a').inner_text().split())
                  == 'Risponde a la direzione · Decide per: Leo, Marco')

            # Il modulo di Sofia: ora l'interruttore c'è, e Leo e Marco non si possono scegliere come capo.
            page.get_by_test_id('edit-agent').click()
            form.wait_for(timeout=5000)
            form.get_by_test_id('agente-avvia-da-se').wait_for(timeout=5000)
            check('modulo di Sofia: l\'interruttore c\'è, spento; capo solo la direzione, Ada, Anna, Bruno, Dev',
                  not form.get_by_test_id('agente-avvia-da-se').is_checked()
                  and capi(form) == ['La direzione', 'Ada', 'Anna', 'Bruno', 'Dev'])
            # La barra «Salva» resta in basso: la casella si porta a metà pagina, non sotto di lei.
            form.get_by_test_id('agente-avvia-da-se').evaluate("e => e.scrollIntoView({block: 'center'})")
            form.get_by_test_id('agente-avvia-da-se').check(force=True)
            contrast(page, 'modulo di Sofia con l\'interruttore', '[data-testid=agent-form]')
            with page.expect_request(lambda r: r.method == 'PUT' and r.url.endswith('/api/orgs/qrevely/agents/Sofia')) as put:
                form.get_by_role('button', name='Salva dipendente').click()
            form.wait_for(state='hidden', timeout=5000)
            check('«Può avviare senza approvazione» salvato per Sofia',
                  put.value.post_data_json['avviaDaSe'] is True
                  and api_get(page, '/api/orgs/qrevely/agents/Sofia')['avviaDaSe'] is True)
            # Il modulo di Leo: «Risponde a» è Sofia, e nessun interruttore (non ha sottoposti).
            page.goto(f'{URL}/o/qrevely/agents/Leo/edit')
            form.get_by_test_id('agente-risponde-a').wait_for(timeout=10000)
            appears(form.get_by_test_id('agente-risponde-a').locator('option').nth(1))
            check('modulo di Leo: risponde a Sofia, senza di sé, e nessun interruttore',
                  form.get_by_test_id('agente-risponde-a').input_value() == 'Sofia'
                  and capi(form) == ['La direzione', 'Ada', 'Anna', 'Bruno', 'Dev', 'Marco', 'Sofia']
                  and form.get_by_test_id('agente-avvia-da-se').count() == 0)

            # La pagina Organigramma.
            page.goto(f'{URL}/o/qrevely/tasks')
            page.get_by_test_id('column-da-fare').wait_for(timeout=10000)
            open_tab(page, 'nav-agents', 'organigramma')
            org = page.get_by_test_id('organigramma')
            org.wait_for(timeout=5000)
            org.get_by_test_id('org-agente').first.wait_for(timeout=5000)
            check('«Organigramma» è una vista di Dipendenti: scheda attiva, Dipendenti acceso nella sidebar',
                  page.url == f'{URL}/o/qrevely/organigramma' and org.locator('h1').inner_text() == 'Dipendenti'
                  and tabs_state(page) == (['Elenco', 'Organigramma'], ['Organigramma'])
                  and 'active' in page.get_by_test_id('nav-agents').get_attribute('class'))
            names = org.get_by_test_id('org-agente').evaluate_all('els => els.map(e => e.dataset.nome)')
            check('la Direzione in cima e un riquadro per agente', org.get_by_test_id('org-direzione').count() == 1
                  and 'Direzione' in org.get_by_test_id('org-direzione').inner_text()
                  and sorted(names) == ['Ada', 'Anna', 'Bruno', 'Dev', 'Leo', 'Marco', 'Sofia'])
            if len(names) != 7: print(names)
            sofia = org.locator('[data-testid=org-agente][data-nome=Sofia]')
            check('Sofia «decide» (non «esegue») e sta sotto la Direzione',
                  sofia.get_by_test_id('org-ruolo-decide').inner_text() == 'decide'
                  and sofia.get_by_test_id('org-ruolo-esegue').count() == 0
                  and org.locator('li.org-top > ul > li > [data-nome=Sofia]').count() == 1)
            under = org.locator('li:has(> [data-nome=Sofia]) > ul > li > [data-testid=org-agente]').evaluate_all('els => els.map(e => e.dataset.nome)')
            check('Leo e Marco stanno sotto Sofia, e «esegue»', sorted(under) == ['Leo', 'Marco']
                  and org.locator('[data-nome=Leo] [data-testid=org-ruolo-esegue]').count() == 1
                  and org.locator('[data-nome=Marco] [data-testid=org-ruolo-esegue]').count() == 1
                  and org.locator('[data-nome=Leo] [data-testid=org-ruolo-decide]').count() == 0)
            check('Anna esegue, sotto la Direzione', org.locator('li.org-top > ul > li > [data-nome=Anna]').count() == 1
                  and org.locator('[data-nome=Anna] [data-testid=org-ruolo-esegue]').count() == 1)
            check('l\'interruttore acceso di Sofia si vede sul suo riquadro, non su quelli degli altri',
                  sofia.get_by_test_id('org-avvia-da-se').count() == 1
                  and org.get_by_test_id('org-avvia-da-se').count() == 1)
            check('nessun obiettivo ancora: nessuna riga «Responsabile di»', org.get_by_test_id('org-obiettivo').count() == 0)
            page.wait_for_timeout(300)
            contrast(page, 'Organigramma')
            page.screenshot(path=str(OUT / 'organigramma-1280.png'), full_page=True)
            org.locator('[data-nome=Leo]').click()
            page.get_by_test_id('agent-detail').wait_for(timeout=5000)
            check('un clic su Leo apre la sua pagina', page.url == f'{URL}/o/qrevely/agents/Leo'
                  and page.get_by_test_id('agent-detail').locator('h1').inner_text() == 'Leo')

            # Il telefono: la pagina non scorre di lato (l'albero sì, dentro il suo riquadro).
            page.set_viewport_size({'width': 390, 'height': 844})
            page.goto(f'{URL}/o/qrevely/organigramma')
            page.get_by_test_id('org-agente').first.wait_for(timeout=5000)
            phone_ok(page, 'Organigramma', '[data-testid=organigramma]')
            check('a 390 l\'albero scorre dentro il suo riquadro, non la pagina',
                  page.evaluate("""() => { const s = document.querySelector('.organigramma-scroll');
                      return s.scrollWidth >= s.clientWidth && document.documentElement.scrollWidth <= document.documentElement.clientWidth; }"""))
            contrast(page, 'Organigramma a 390')
            page.screenshot(path=str(OUT / 'organigramma-390.png'), full_page=True)
            page.set_viewport_size({'width': 1280, 'height': 800})

            # Pagina Azienda: un obiettivo con il traguardo 50, per Sofia, Leo e Marco,
            # responsabile Sofia, il punto ogni lunedì.
            open_tab(page, 'nav-settings', 'azienda')
            page.get_by_test_id('azienda-form').wait_for(timeout=5000)
            azienda_call('PUT', '/api/orgs/qrevely/azienda', {'missione': '', 'obiettivi': []})
            page.reload()
            page.get_by_test_id('azienda-form').wait_for(timeout=5000)
            page.get_by_test_id('obiettivo-aggiungi').click()
            goal = page.get_by_test_id('obiettivo').first
            check('«Per chi» ha «Tutti» e un pulsante per ogni agente attivo, «Tutti» scelto',
                  goal.get_by_test_id('obiettivo-per-chi-agente').all_inner_texts()
                  == ['Ada', 'Anna', 'Bruno', 'Dev', 'Leo', 'Marco', 'Sofia']
                  and goal.get_by_test_id('obiettivo-per-chi-tutti').get_attribute('aria-pressed') == 'true')
            goal.get_by_test_id('obiettivo-titolo').fill('Cinquanta clienti attivi')
            goal.get_by_test_id('obiettivo-traguardo').fill('50')
            goal.get_by_test_id('obiettivo-scadenza').fill('2027-03-31')
            for name in ['Sofia', 'Leo', 'Marco']:
                goal.get_by_test_id('obiettivo-per-chi-agente').filter(has_text=name).click()
            check('scelti Sofia, Leo e Marco: «Tutti» si spegne',
                  goal.get_by_test_id('obiettivo-per-chi-tutti').get_attribute('aria-pressed') == 'false'
                  and goal.get_by_test_id('obiettivo-per-chi-agente').evaluate_all('els => els.filter(e => e.getAttribute("aria-pressed") === "true").map(e => e.textContent)')
                  == ['Leo', 'Marco', 'Sofia'])
            check('il responsabile si sceglie fra chi è «per chi»; il punto resta a mano finché non c\'è',
                  goal.get_by_test_id('obiettivo-responsabile').locator('option').all_inner_texts() == ['Nessuno', 'Sofia', 'Leo', 'Marco']
                  and goal.get_by_test_id('obiettivo-cadenza').is_disabled())
            goal.get_by_test_id('obiettivo-responsabile').select_option('Sofia')
            check('col responsabile si può scegliere la cadenza', goal.get_by_test_id('obiettivo-cadenza').is_enabled()
                  and goal.get_by_test_id('obiettivo-giorno').is_disabled())
            goal.get_by_test_id('obiettivo-cadenza').select_option('settimanale')
            goal.get_by_test_id('obiettivo-giorno').select_option('lun')
            check('«Ogni settimana» accende il giorno, lunedì', goal.get_by_test_id('obiettivo-giorno').is_enabled()
                  and goal.get_by_test_id('obiettivo-giorno').input_value() == 'lun')
            contrast(page, 'Azienda con un obiettivo da compilare')
            page.get_by_test_id('azienda-salva').click()
            page.get_by_test_id('azienda-salvata').wait_for(timeout=5000)
            azienda = api_get(page, '/api/orgs/qrevely/azienda')
            ob = azienda['obiettivi'][0]
            check('obiettivo salvato: traguardo 50, per Sofia, Leo e Marco, responsabile Sofia, settimanale lunedì',
                  len(azienda['obiettivi']) == 1 and ob['titolo'] == 'Cinquanta clienti attivi' and ob['traguardo'] == 50
                  and sorted(ob['destinatari']) == ['Leo', 'Marco', 'Sofia'] and ob['responsabile'] == 'Sofia'
                  and ob['cadenza'] == 'settimanale' and ob['giorno'] == 'lun' and ob['stato'] == 'attivo')
            if ob['traguardo'] != 50: print(ob)
            page.reload()
            goal = page.get_by_test_id('obiettivo').first
            goal.get_by_test_id('obiettivo-titolo').wait_for(timeout=5000)
            check('riletto dopo il ricarico: gli stessi valori nel modulo',
                  goal.get_by_test_id('obiettivo-traguardo').input_value() == '50'
                  and goal.get_by_test_id('obiettivo-responsabile').input_value() == 'Sofia'
                  and goal.get_by_test_id('obiettivo-cadenza').input_value() == 'settimanale'
                  and goal.get_by_test_id('obiettivo-giorno').input_value() == 'lun'
                  and goal.get_by_test_id('obiettivo-stato-attivo').is_checked()
                  and goal.get_by_test_id('obiettivo-per-chi-agente').evaluate_all('els => els.filter(e => e.getAttribute("aria-pressed") === "true").map(e => e.textContent)')
                  == ['Leo', 'Marco', 'Sofia'])
            card_ob = page.get_by_test_id('obiettivo-card').first
            card_ob.wait_for(timeout=5000)
            chi = ' '.join(card_ob.get_by_test_id('obiettivo-chi').inner_text().split())
            check('la scheda da leggere: Sofia responsabile, per Sofia, Leo, Marco, il prossimo punto di lunedì, nessun avviso',
                  chi.startswith('Responsabile Sofia · per Sofia, Leo, Marco · prossimo punto lun')
                  and card_ob.get_by_test_id('obiettivo-avviso').count() == 0
                  and 'Traguardo 50' in card_ob.get_by_test_id('obiettivo-valore').inner_text()
                  and 'non ancora misurato' in card_ob.get_by_test_id('obiettivo-valore').inner_text())
            if not chi.startswith('Responsabile Sofia'): print(chi)

            # Un punto della situazione seminato come un'applicazione: valore 31, un resoconto
            # e un task proposto (Anna, nel Backlog).
            proposed = azienda_call('POST', '/api/orgs/qrevely/tasks', {'titolo': 'Scrivi ai clienti inattivi', 'agente': 'Anna', 'fase': 'backlog'})
            check('il task da proporre è nato', proposed['status'] == 201)
            task_id = proposed['body']['id']
            at = time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(time.time() - 86400))
            db("INSERT INTO punti (orgId, obiettivoId, at, agente, valore, resoconto, taskId, esito) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
               'qrevely', ob['id'], at, 'Sofia', 31, '## Dove siamo\n\nSiamo a **31** clienti su 50.', '', 'ok')
            (punto_id,) = db("SELECT id FROM punti WHERE obiettivoId = ?", ob['id'])[0]
            db("UPDATE tasks SET puntoId = ?, propostoDa = 'Sofia', creatoDa = 'Sofia' WHERE id = ?", punto_id, task_id)
            page.reload()
            card_ob = page.get_by_test_id('obiettivo-card').first
            card_ob.get_by_test_id('obiettivo-barra').wait_for(timeout=5000)
            bar = card_ob.get_by_test_id('obiettivo-barra')
            fill = bar.locator('i').evaluate('e => e.style.width')
            check('la barra dice 31 su 50: aria, valore e riempimento al 62%',
                  bar.get_attribute('aria-valuenow') == '31' and bar.get_attribute('aria-valuemax') == '50'
                  and card_ob.get_by_test_id('obiettivo-valore').inner_text().replace('\n', ' ').startswith('31 / 50')
                  and fill.startswith('62'))
            if not fill.startswith('62'): print(fill)
            resoconto = card_ob.get_by_test_id('punto-resoconto')
            check('il resoconto del punto è aperto, in markdown, con la misura e chi l\'ha fatto',
                  resoconto.count() == 1 and resoconto.first.get_attribute('open') is not None
                  and resoconto.first.locator('strong').inner_text() == '31'
                  and 'Sofia' in resoconto.first.locator('summary').inner_text()
                  and 'misurato 31' in resoconto.first.locator('summary').inner_text())
            proposto = card_ob.get_by_test_id('punto-proposto')
            check('il task proposto dal punto: titolo, agente, colonna, link',
                  proposto.count() == 1 and 'Scrivi ai clienti inattivi' in proposto.first.inner_text()
                  and 'Anna' in proposto.first.inner_text() and 'Backlog' in proposto.first.inner_text()
                  and proposto.first.locator('a').nth(1).get_attribute('href') == f'/o/qrevely/tasks/{task_id}')
            if proposto.count() != 1 or 'Backlog' not in proposto.first.inner_text():
                print(proposto.all_inner_texts(), proposto.first.locator('a').evaluate_all('els => els.map(e => e.getAttribute("href"))'))
            contrast(page, 'Azienda con un punto della situazione')
            page.screenshot(path=str(OUT / 'azienda-punto-1280.png'), full_page=True)
            proposto.first.locator('a').nth(1).click()
            page.get_by_test_id('task-detail').wait_for(timeout=5000)
            check('dal punto al task proposto: «Proposto da Sofia»',
                  page.url == f'{URL}/o/qrevely/tasks/{task_id}' and page.get_by_test_id('task-proposed-by').inner_text() == 'Proposto da Sofia')

            # La Dashboard: l'ultimo punto, con l'obiettivo e la misura.
            page.get_by_test_id('nav-dashboard').click()
            dash = page.get_by_test_id('dashboard')
            dash.get_by_test_id('dash-punto').wait_for(timeout=5000)
            check('Dashboard: l\'ultimo punto, con l\'obiettivo e «31 / 50»',
                  'Cinquanta clienti attivi' in dash.get_by_test_id('dash-punto').inner_text()
                  and '31 / 50' in dash.get_by_test_id('dash-punto').inner_text()
                  and 'Cinquanta clienti attivi' in dash.get_by_test_id('dash-goals').inner_text())
            page.wait_for_timeout(1300)
            contrast(page, 'Dashboard con un punto della situazione')

            # L'Organigramma con l'obiettivo: Sofia ne è responsabile, e si vede la misura.
            open_tab(page, 'nav-agents', 'organigramma')
            org = page.get_by_test_id('organigramma')
            org.get_by_test_id('org-agente').first.wait_for(timeout=5000)
            check('Organigramma: Sofia «Responsabile di» e la misura 31 / 50 con il prossimo punto',
                  org.locator('[data-nome=Sofia] [data-testid=org-obiettivo]').count() == 1
                  and 'Cinquanta clienti attivi' in org.locator('[data-nome=Sofia] [data-testid=org-obiettivo]').inner_text()
                  and '31 / 50' in org.locator('[data-nome=Sofia] [data-testid=org-obiettivo]').inner_text()
                  and 'prossimo punto' in org.locator('[data-nome=Sofia] [data-testid=org-obiettivo]').inner_text()
                  and org.locator('[data-nome=Leo] [data-testid=org-obiettivo]').count() == 0)
            contrast(page, 'Organigramma con un obiettivo')
            page.screenshot(path=str(OUT / 'organigramma-obiettivo-1280.png'), full_page=True)

            # «Fai il punto ora»: nasce il task «Punto: …» di Sofia, con l'etichetta «Punto» sulla bacheca.
            open_tab(page, 'nav-settings', 'azienda')
            card_ob = page.get_by_test_id('obiettivo-card').first
            card_ob.get_by_test_id('fai-il-punto').wait_for(timeout=5000)
            with page.expect_response(lambda r: r.url.endswith(f"/obiettivi/{ob['id']}/punto") and r.request.method == 'POST') as run:
                card_ob.get_by_test_id('fai-il-punto').click()
            check('«Fai il punto ora»: il server crea il task «Punto: Cinquanta clienti attivi» per Sofia',
                  run.value.status in (200, 201) and run.value.json()['titolo'] == 'Punto: Cinquanta clienti attivi'
                  and run.value.json()['tipo'] == 'punto' and run.value.json()['agente'] == 'Sofia')
            to_board(page)
            punto_card = page.get_by_test_id('task-card').filter(has_text='Punto: Cinquanta clienti attivi')
            punto_card.first.wait_for(timeout=10000)
            check('sulla bacheca la scheda del punto ha l\'etichetta «Punto»',
                  punto_card.count() == 1 and punto_card.first.get_by_test_id('card-punto').inner_text() == 'Punto')
            contrast(page, 'bacheca con il punto')
            # Il giro finto è istantaneo: si aspetta che il task sia chiuso.
            for _ in range(100):
                if db("SELECT fase FROM tasks WHERE tipo = 'punto'")[0][0] == 'fatto':
                    break
                page.wait_for_timeout(300)
            check('il giro del punto finisce: il task è in Fatto', db("SELECT fase FROM tasks WHERE tipo = 'punto'")[0][0] == 'fatto')
            open_task(page, 'Punto: Cinquanta clienti attivi')
            link = page.get_by_test_id('task-punto-link')
            check('nel task del punto: il link «Punto della situazione»', link.inner_text() == 'Punto della situazione')
            link.click()
            page.get_by_test_id('obiettivo-card').first.wait_for(timeout=5000)
            check('il link porta all\'obiettivo nella pagina Azienda',
                  page.url == f"{URL}/o/qrevely/azienda#obiettivo-{ob['id']}"
                  and page.locator(f"#obiettivo-{ob['id']}").count() == 1)
            page.reload()
            card_ob = page.get_by_test_id('obiettivo-card').first
            card_ob.get_by_test_id('punto-resoconto').first.wait_for(timeout=5000)
            check('dopo il punto del giro finto la misura resta 31 / 50 e i punti sono due',
                  card_ob.get_by_test_id('obiettivo-valore').inner_text().replace('\n', ' ').startswith('31 / 50')
                  and card_ob.get_by_test_id('punto-resoconto').count() == 2)

            # Il telefono: scheda dell'obiettivo con «Fai il punto ora» e modulo comodi.
            page.set_viewport_size({'width': 390, 'height': 800})
            page.wait_for_timeout(400)
            small = page.evaluate(AZIENDA_SMALL)
            check('a 390 l\'obiettivo con traguardo, responsabile e «Fai il punto ora»: comandi alti almeno 44 px',
                  not small and page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'))
            if small: print(small[:8])
            contrast(page, 'Azienda con un punto a 390')
            page.screenshot(path=str(OUT / 'azienda-punto-390.png'), full_page=True)
            page.set_viewport_size({'width': 1280, 'height': 800})
            real = [e for e in errors[seen:] if 'favicon' not in e and '404' not in e and '409 (Conflict)' not in e and '400 (Bad Request)' not in e]
            check('organigramma e obiettivi: nessun errore in console', not real)
            if real: print(real[:5])
        except Exception as error:
            broken('organigramma e obiettivi', error)
        try:
            azienda_cleanup()
            organigramma_cleanup()
        except Exception as error:
            broken('organigramma: pulizia', error)
        page.goto(f'{URL}/o/qrevely/tasks')
        page.get_by_test_id('column-da-fare').wait_for(timeout=10000)

        # Documenti: l'archivio. La voce nella sidebar, il documento consegnato
        # da Sofia, le cartelle, il caricamento, i filtri nell'indirizzo, la
        # modifica del markdown, lo spostamento, l'eliminazione di una cartella
        # e di un documento, il PDF e l'HTML, il telefono. Un PDF e un markdown
        # restano nell'archivio per la prova del lettore, più sotto.
        try:
            seen = len(errors)
            page.set_viewport_size({'width': 1280, 'height': 800})
            carte = OUT / 'documenti-prova'
            carte.mkdir()
            (carte / 'Piano editoriale.md').write_text('# Piano\n\nPrimo testo del piano.\n')
            (carte / 'brief.pdf').write_bytes(MINI_PDF)
            (carte / 'pagina.html').write_text('<script>window.__html = 1</script><p>ciao</p>\n')

            def doc_api(method, url, body=None):
                return page.evaluate("""async ([method, url, body]) => {
                    const r = await fetch(url, {method, headers: {'Content-Type': 'application/json'},
                        ...(body === null ? {} : {body: JSON.stringify(body)})});
                    return {status: r.status, body: await r.json().catch(() => null)};
                }""", [method, url, body])

            def archivio():
                return api_get(page, '/api/orgs/qrevely/documenti')

            def cartella_id(nome):
                return next(c['id'] for c in archivio()['cartelle'] if c['nome'] == nome)

            def carica(file, titolo='', cartella=None, tag=()):
                page.get_by_test_id('doc-carica').click()
                dialog = page.get_by_test_id('doc-upload')
                dialog.wait_for(timeout=5000)
                dialog.get_by_test_id('doc-upload-file').set_input_files(str(carte / file))
                if titolo:
                    dialog.get_by_test_id('doc-upload-titolo').fill(titolo)
                if cartella is not None:
                    dialog.get_by_test_id('doc-upload-cartella').select_option(str(cartella))
                for t in tag:
                    dialog.get_by_test_id('doc-upload-tag').locator('input').fill(t)
                    dialog.get_by_test_id('doc-upload-tag').locator('input').press('Enter')
                dialog.get_by_test_id('doc-upload-invia').click()
                dialog.wait_for(state='hidden', timeout=10000)

            page.get_by_test_id('nav-documenti').click()
            page.get_by_test_id('documenti-page').wait_for(timeout=10000)
            rows = page.get_by_test_id('doc-row')
            appears(rows.first)
            check('Documenti: la voce sta fra Dipendenti e Pubblicazioni, resta accesa, apre la pagina',
                  page.locator('.nav a').evaluate_all('els => els.map(e => e.dataset.testid)')
                  == ['nav-dashboard', 'nav-tasks', 'nav-ufficio', 'nav-cervello', 'nav-agents', 'nav-documenti', 'nav-pubblicazioni', 'nav-settings']
                  and page.url == f'{URL}/o/qrevely/documenti' and 'active' in page.get_by_test_id('nav-documenti').get_attribute('class')
                  and page.get_by_test_id('nav-documenti').inner_text() == 'Documenti'
                  and page.get_by_test_id('documenti-page').locator('h1').inner_text() == 'Documenti')
            check('Documenti: il documento consegnato da Sofia è nell\'elenco, con autore e titolo',
                  rows.count() == 1 and 'Sofia' in rows.first.inner_text() and 'Indicizzazione' in rows.first.get_by_test_id('doc-link').inner_text()
                  and page.get_by_test_id('doc-folder-tutti').get_by_test_id('doc-folder-count').inner_text() == '1')
            contrast(page, 'Documenti: elenco con un documento')

            # Cartelle: «Marketing», poi «Piani» dentro Marketing dal suo menu.
            page.get_by_test_id('doc-folder-new').click()
            page.get_by_test_id('doc-folder-name').fill('Marketing')
            page.get_by_test_id('doc-folder-save').click()
            marketing = page.get_by_test_id('doc-folder').filter(has_text='Marketing')
            check('cartella «Marketing» creata, nell\'albero', appears(marketing) and cartella_id('Marketing') > 0)
            mid = cartella_id('Marketing')
            page.locator(f'[data-testid=doc-folder-menu][data-id="{mid}"]').click()
            page.get_by_test_id('doc-folder-menu-list').wait_for(timeout=3000)
            contrast(page, 'Documenti: il menu della cartella', '[data-testid=doc-tree]')
            page.get_by_test_id('doc-folder-nuova').click()
            page.get_by_test_id('doc-folder-name').fill('Piani')
            page.get_by_test_id('doc-folder-save').click()
            appears(page.get_by_test_id('doc-folder').filter(has_text='Piani'))
            piani = next(c for c in archivio()['cartelle'] if c['nome'] == 'Piani')
            check('sottocartella «Piani» dentro Marketing, rientrata di un livello',
                  piani['padreId'] == mid
                  and page.locator(f'[data-testid=doc-folder][data-id="{piani["id"]}"]').locator('xpath=ancestor::li[1]').get_attribute('style').replace(' ', '') == '--depth:1;')
            pid = piani['id']

            # Carica un .md in Piani (la cartella aperta è quella di partenza), con il tag «seo».
            page.locator(f'[data-testid=doc-folder][data-id="{pid}"]').click()
            page.get_by_test_id('doc-carica').click()
            dialog = page.get_by_test_id('doc-upload')
            dialog.wait_for(timeout=5000)
            dialog.get_by_test_id('doc-upload-file').set_input_files(str(carte / 'Piano editoriale.md'))
            check('«Carica»: il titolo parte dal nome del file e la cartella è quella aperta',
                  dialog.get_by_test_id('doc-upload-titolo').input_value() == 'Piano editoriale'
                  and dialog.get_by_test_id('doc-upload-cartella').input_value() == str(pid))
            contrast(page, 'Documenti: finestra «Carica»', '[data-testid=doc-upload]')
            dialog.get_by_test_id('doc-upload-tag').locator('input').fill('seo')
            dialog.get_by_test_id('doc-upload-tag').locator('input').press('Enter')
            dialog.get_by_test_id('doc-upload-invia').click()
            dialog.wait_for(state='hidden', timeout=10000)
            appears(rows.first)
            piano = next(d for d in archivio()['documenti'] if d['titolo'] == 'Piano editoriale')
            check('il .md caricato: in Piani, tag «seo», autore Alessandro (persona), file ripulito',
                  piano['cartellaId'] == pid and piano['tag'] == ['seo'] and piano['autore'] == 'Alessandro'
                  and piano['autoreTipo'] == 'persona' and piano['formato'] == 'md' and piano['file'] == 'Piano editoriale.md')
            check('aperta Piani l\'elenco ha solo il documento di Piani', appears(rows.first) and rows.count() == 1
                  and rows.first.get_by_test_id('doc-link').inner_text() == 'Piano editoriale'
                  and 'Marketing / Piani' in rows.first.inner_text())
            counts = lambda: {t: page.get_by_test_id(t).get_by_test_id('doc-folder-count').inner_text() for t in ['doc-folder-tutti', 'doc-folder-senza']} | {
                n: page.get_by_test_id('doc-folder').filter(has_text=n).get_by_test_id('doc-folder-count').inner_text() for n in ['Marketing', 'Piani']}
            check('Marketing conta anche il documento di Piani (sottocartelle comprese)',
                  counts() == {'doc-folder-tutti': '2', 'doc-folder-senza': '1', 'Marketing': '1', 'Piani': '1'})
            page.locator(f'[data-testid=doc-folder][data-id="{mid}"]').click()
            check('aperta Marketing si vedono i documenti delle sottocartelle', appears(rows.first) and rows.count() == 1
                  and rows.first.get_by_test_id('doc-link').inner_text() == 'Piano editoriale')

            # Un PDF e un HTML in «Senza cartella», con i loro tag.
            page.get_by_test_id('doc-folder-senza').click()
            carica('brief.pdf', tag=['brief'])
            carica('pagina.html', titolo='Pagina di prova', tag=['web', 'brief'])
            tutti = archivio()['documenti']
            check('PDF e HTML caricati senza cartella, con i tag',
                  len(tutti) == 4 and {d['formato']: d['cartellaId'] for d in tutti if d['autore'] == 'Alessandro'} == {'md': pid, 'pdf': None, 'html': None}
                  and sorted(next(d for d in tutti if d['formato'] == 'html')['tag']) == ['brief', 'web'])

            # Filtri: autore, tag, ricerca. Tutti nell'indirizzo, che si ricarica uguale.
            page.get_by_test_id('doc-folder-tutti').click()
            appears(rows.first)
            appears(rows.nth(3))
            page.wait_for_timeout(300)
            titles = page.get_by_test_id('doc-link').all_inner_texts()
            check('«Tutti»: i quattro documenti, il più recente in cima', len(titles) == 4 and titles[0] == 'Pagina di prova')
            if len(titles) != 4 or titles[0] != 'Pagina di prova': print(titles)
            page.get_by_test_id('doc-autore').select_option('Sofia')
            check('filtro per autore: solo Sofia, nell\'indirizzo', vanishes(rows.nth(1)) and rows.count() == 1 and 'Sofia' in rows.first.inner_text()
                  and 'autore=Sofia' in page.url)
            page.get_by_test_id('doc-autore').select_option('')
            page.get_by_test_id('doc-tag-add').select_option('brief')
            check('filtro per tag «brief»: due documenti, il chip e l\'indirizzo', vanishes(rows.nth(2)) and rows.count() == 2
                  and page.get_by_test_id('doc-tag-chip').count() == 1 and 'tag=brief' in page.url)
            page.get_by_test_id('doc-tag-add').select_option('web')
            check('due tag: serve averli tutti', vanishes(rows.nth(1)) and rows.count() == 1
                  and rows.first.get_by_test_id('doc-link').inner_text() == 'Pagina di prova' and 'tag=brief,web' in page.url)
            page.get_by_test_id('doc-tag-remove').first.click()
            page.get_by_test_id('doc-tag-remove').first.click()
            check('tolti i chip: tornano i quattro documenti', appears(rows.nth(3)) and page.get_by_test_id('doc-tag-chip').count() == 0
                  and 'tag=' not in page.url)
            page.get_by_test_id('doc-search').fill('pìano')
            check('la ricerca ignora accenti e maiuscole, e sta nell\'indirizzo',
                  vanishes(rows.nth(1)) and rows.count() == 1 and rows.first.get_by_test_id('doc-link').inner_text() == 'Piano editoriale'
                  and 'q=p%C3%ACano' in page.url)
            page.get_by_test_id('doc-search').fill('zzz')
            check('una ricerca senza risultati: «Nessun documento trovato»',
                  appears(page.get_by_test_id('doc-empty')) and 'Nessun documento trovato' in page.get_by_test_id('doc-empty').inner_text())
            page.goto(f'{URL}/o/qrevely/documenti?cartella={mid}&autore=Alessandro&tag=seo&q=piano')
            page.get_by_test_id('documenti-page').wait_for(timeout=10000)
            appears(rows.first)
            check('ricaricando, l\'indirizzo conserva cartella, autore, tag e ricerca',
                  rows.count() == 1 and page.get_by_test_id('doc-autore').input_value() == 'Alessandro'
                  and page.get_by_test_id('doc-tag-chip').count() == 1 and page.get_by_test_id('doc-search').input_value() == 'piano'
                  and page.get_by_test_id('doc-folder').filter(has_text='Marketing').get_attribute('aria-current') == 'true')

            # Il markdown: anteprima, modifica, salva, l'anteprima ha il testo nuovo.
            rows.first.get_by_test_id('doc-link').click()
            page.get_by_test_id('doc-page').wait_for(timeout=10000)
            preview = page.get_by_test_id('doc-preview')
            appears(preview.locator('h1'))
            check('il documento md: anteprima in markdown, autore, cartella, tag',
                  preview.locator('h1').inner_text() == 'Piano' and 'Primo testo del piano.' in preview.inner_text()
                  and page.get_by_test_id('doc-meta-autore').inner_text().startswith('Alessandro')
                  and page.get_by_test_id('doc-meta-cartella').inner_text() == 'Marketing / Piani'
                  and 'seo' in page.get_by_test_id('doc-meta-tag').inner_text() and page.get_by_test_id('doc-task').count() == 0
                  and page.get_by_test_id('doc-scarica').get_attribute('href').endswith(f'/documenti/{piano["id"]}/file?scarica=1'))
            contrast(page, 'Documenti: pagina di un documento md')
            page.get_by_test_id('doc-modifica').click()
            editor = page.get_by_test_id('doc-editor')
            editor.wait_for(timeout=5000)
            check('«Modifica»: l\'editor markdown ha il testo del file', '# Piano' in editor.input_value())
            contrast(page, 'Documenti: l\'editor del markdown')
            editor.fill('# Piano\n\nSecondo testo, **riscritto** nella bacheca.\n')
            page.get_by_test_id('doc-salva').click()
            preview.wait_for(timeout=5000)
            check('salvato: l\'anteprima mostra il testo nuovo', appears(preview.locator('strong', has_text='riscritto'))
                  and 'Primo testo' not in preview.inner_text() and page.get_by_test_id('doc-editor-box').count() == 0)
            on_disk = next((DATI / 'orgs/qrevely/documenti' / str(piano['id'])).iterdir())
            check('il file sul disco è quello modificato, e l\'indice dei dipendenti elenca il documento',
                  'Secondo testo' in on_disk.read_text()
                  and 'Piano editoriale' in (DATI / 'orgs/qrevely/documenti/indice.md').read_text())

            # Sposta in «Senza cartella», poi elimina Marketing: Piani sale alla radice.
            page.get_by_test_id('doc-dettagli').click()
            page.get_by_test_id('doc-edit-cartella').select_option('')
            page.get_by_test_id('doc-dettagli-salva').click()
            check('spostato in «Senza cartella»', appears(page.get_by_test_id('doc-meta-cartella').filter(has_text='Senza cartella'))
                  and next(d for d in archivio()['documenti'] if d['id'] == piano['id'])['cartellaId'] is None)
            page.get_by_test_id('doc-back').click()
            page.get_by_test_id('documenti-page').wait_for(timeout=10000)
            page.locator(f'[data-testid=doc-folder-menu][data-id="{mid}"]').click()
            page.get_by_test_id('doc-folder-elimina').click()
            form = page.get_by_test_id('doc-folder-form')
            check('«Elimina» una cartella dice dove finisce il contenuto', appears(form) and 'Le sottocartelle salgono in cima' in form.inner_text())
            page.get_by_test_id('doc-folder-elimina-conferma').click()
            check('eliminata Marketing: Piani sale alla radice',
                  vanishes(page.get_by_test_id('doc-folder').filter(has_text='Marketing'))
                  and [(c['nome'], c['padreId']) for c in archivio()['cartelle']] == [('Piani', None)]
                  and page.locator(f'[data-testid=doc-folder][data-id="{pid}"]').locator('xpath=ancestor::li[1]').get_attribute('style').replace(' ', '') == '--depth:0;')

            # Il PDF: l'anteprima è un iframe, la risposta è un PDF; il link scarica.
            pdf = next(d for d in archivio()['documenti'] if d['formato'] == 'pdf')
            html_doc = next(d for d in archivio()['documenti'] if d['formato'] == 'html')
            file_url = f'/api/orgs/qrevely/documenti/{pdf["id"]}/file'
            page.goto(f'{URL}/o/qrevely/documenti')
            page.get_by_test_id('documenti-page').wait_for(timeout=10000)
            with page.expect_response(lambda r: r.url.startswith(URL + file_url)) as framed:
                page.get_by_test_id('doc-link').filter(has_text='brief').click()
            page.get_by_test_id('doc-preview').locator('iframe').wait_for(timeout=10000)
            page.wait_for_timeout(1500)
            head = page.evaluate("""async url => { const r = await fetch(url); return {status: r.status, type: r.headers.get('content-type'),
                csp: r.headers.get('content-security-policy'), nosniff: r.headers.get('x-content-type-options'),
                disposition: r.headers.get('content-disposition'), start: (await r.text()).slice(0, 5)}; }""", file_url)
            frames_errors = [e for e in errors[seen:] if 'frame' in e.lower() or 'content security policy' in e.lower() or 'refused' in e.lower()]
            check('PDF: l\'anteprima è un iframe e «Scarica il PDF» punta a ?scarica=1',
                  page.get_by_test_id('doc-preview').locator('iframe').count() == 1 and page.get_by_test_id('doc-preview-scarica').get_attribute('href').endswith(f'{file_url[len("/api/orgs/qrevely"):]}?scarica=1')
                  and page.get_by_test_id('doc-preview-scarica').get_attribute('download') is not None)
            check('PDF: la risposta dell\'iframe è 200 application/pdf, nosniff, senza «attachment»; nessun errore di frame o CSP in console',
                  framed.value.status == 200 and framed.value.headers['content-type'].startswith('application/pdf')
                  and head['status'] == 200 and head['type'].startswith('application/pdf') and head['nosniff'] == 'nosniff'
                  and not (head['disposition'] or '').startswith('attachment') and head['start'] == '%PDF-'
                  and "frame-ancestors 'self'" in (head['csp'] or '') and not frames_errors)
            if frames_errors: print(frames_errors[:3])
            pdf_frame = next((f for f in page.frames if f.url.startswith(URL + file_url)), None)
            print('info PDF: il visore di Chromium senza testa', 'ha un frame' if pdf_frame else 'non ha un frame: la risposta è la prova', flush=True)
            contrast(page, 'Documenti: pagina di un PDF')

            # L'HTML: nessuna anteprima, si scarica soltanto, niente «Modifica».
            page.goto(f'{URL}/o/qrevely/documenti/{html_doc["id"]}')
            page.get_by_test_id('doc-page').wait_for(timeout=10000)
            appears(page.get_by_test_id('doc-preview-scarica'))
            preview = page.get_by_test_id('doc-preview')
            html_file = page.evaluate("""async url => { const r = await fetch(url); return {status: r.status, type: r.headers.get('content-type'),
                nosniff: r.headers.get('x-content-type-options'), disposition: r.headers.get('content-disposition')}; }""",
                                      f'/api/orgs/qrevely/documenti/{html_doc["id"]}/file')
            check('un .html caricato: nessuna anteprima («Anteprima non disponibile»), solo il download, niente «Modifica»',
                  'Anteprima non disponibile' in preview.inner_text() and preview.locator('iframe, img, pre, script, object, embed').count() == 0
                  and page.get_by_test_id('doc-modifica').count() == 0 and page.get_by_test_id('doc-preview-scarica').get_attribute('href').endswith('?scarica=1')
                  and page.evaluate('window.__html') is None)
            check('un .html caricato: il file si serve come allegato, mai come pagina',
                  html_file['status'] == 200 and (html_file['disposition'] or '').startswith('attachment')
                  and not html_file['type'].startswith('text/html') and html_file['nosniff'] == 'nosniff')

            # Il telefono: la tendina al posto dell'albero, l'intestazione con la ricerca e «Carica»
            # senza scorrimento di lato, i comandi alti 44 px, il contrasto.
            page.set_viewport_size({'width': 390, 'height': 844})
            page.goto(f'{URL}/o/qrevely/documenti')
            page.get_by_test_id('documenti-page').wait_for(timeout=10000)
            appears(rows.first)
            page.wait_for_timeout(400)
            box = lambda t: page.get_by_test_id(t).bounding_box()
            options = page.get_by_test_id('doc-folder-select').locator('option').all_inner_texts()
            check('a 390: la tendina delle cartelle al posto dell\'albero, ognuna con il suo conteggio',
                  page.get_by_test_id('doc-tree').count() == 0 and page.get_by_test_id('doc-folder-select').is_visible()
                  and options == ['Tutti (4)', 'Senza cartella (4)', 'Piani (0)'])
            if options != ['Tutti (4)', 'Senza cartella (4)', 'Piani (0)']: print(options)
            check('a 390: la ricerca e «Carica» stanno nella pagina, senza scorrimento di lato',
                  box('doc-search-box')['x'] >= 0 and box('doc-search-box')['x'] + box('doc-search-box')['width'] <= 390
                  and box('doc-carica')['x'] >= 0 and box('doc-carica')['x'] + box('doc-carica')['width'] <= 390
                  and page.evaluate('document.documentElement.scrollWidth') <= 390)
            phone_ok(page, 'Documenti: elenco', '[data-testid=documenti-page]')
            contrast(page, 'Documenti: elenco a 390')
            page.get_by_test_id('doc-folder-select').select_option(str(pid))
            check('a 390 scegliere una cartella dalla tendina cambia l\'indirizzo e l\'elenco (Piani è vuota)',
                  appears(page.get_by_test_id('doc-empty')) and rows.count() == 0 and f'cartella={pid}' in page.url
                  and 'Nessun documento in questa cartella' in page.get_by_test_id('doc-empty').inner_text())
            page.get_by_test_id('doc-folder-select').select_option('tutti')
            page.get_by_test_id('doc-carica').click()
            appears(page.get_by_test_id('doc-upload'))
            phone_ok(page, 'Documenti: finestra «Carica»', '[data-testid=doc-upload]')
            contrast(page, 'Documenti: finestra «Carica» a 390', '[data-testid=doc-upload]')
            page.get_by_test_id('doc-upload-annulla').click()
            page.goto(f'{URL}/o/qrevely/documenti/{piano["id"]}')
            page.get_by_test_id('doc-page').wait_for(timeout=10000)
            appears(page.get_by_test_id('doc-preview').locator('strong'))
            phone_ok(page, 'Documenti: pagina di un documento', '[data-testid=doc-page]')
            contrast(page, 'Documenti: pagina di un documento a 390')
            page.screenshot(path=str(OUT / 'documento-390.png'), full_page=True)

            # Fra 720 e 767 px: i contrasti dell'elenco e della pagina del documento.
            page.set_viewport_size({'width': 740, 'height': 900})
            page.goto(f'{URL}/o/qrevely/documenti')
            page.get_by_test_id('documenti-page').wait_for(timeout=10000)
            appears(rows.first)
            page.wait_for_timeout(400)
            contrast(page, 'Documenti: elenco a 740')
            check('a 740: niente scorrimento di lato della pagina', page.evaluate('document.documentElement.scrollWidth') <= 740)
            page.goto(f'{URL}/o/qrevely/documenti/{piano["id"]}')
            page.get_by_test_id('doc-page').wait_for(timeout=10000)
            appears(page.get_by_test_id('doc-preview').locator('strong'))
            contrast(page, 'Documenti: pagina di un documento a 740')
            page.set_viewport_size({'width': 1280, 'height': 800})

            # Elimina l'HTML, con la conferma; poi il documento di Sofia, e il task
            # che l'aveva importato dice che nell'archivio non c'è più niente.
            page.goto(f'{URL}/o/qrevely/documenti/{html_doc["id"]}')
            page.get_by_test_id('doc-page').wait_for(timeout=10000)
            page.get_by_test_id('doc-elimina').click()
            box_del = page.get_by_test_id('doc-elimina-box')
            check('«Elimina» chiede la conferma, e il documento è ancora lì', appears(box_del)
                  and any(d['id'] == html_doc['id'] for d in archivio()['documenti']))
            contrast(page, 'Documenti: la conferma di «Elimina»')
            page.get_by_test_id('doc-elimina-conferma').click()
            page.get_by_test_id('documenti-page').wait_for(timeout=10000)
            check('eliminato: si torna all\'elenco, il documento e il suo file non ci sono più',
                  all(d['id'] != html_doc['id'] for d in archivio()['documenti']) and not (DATI / f'orgs/qrevely/documenti/{html_doc["id"]}').exists()
                  and page.url.startswith(f'{URL}/o/qrevely/documenti'))
            sofia_doc = next(d for d in archivio()['documenti'] if d['autore'] == 'Sofia')
            check('il documento di Sofia ricorda il task da cui viene (titolo copiato)',
                  sofia_doc['taskId'] and sofia_doc['taskTitolo'] == 'Analisi SEO e GEO di qrevely.com')
            gone = doc_api('DELETE', f'/api/orgs/qrevely/documenti/{sofia_doc["id"]}')
            page.goto(detail_url)
            page.get_by_test_id('task-detail').wait_for(timeout=10000)
            empty = page.get_by_test_id('delivered-empty')
            check('un task già importato senza documenti nell\'archivio: «Nessun documento nell\'archivio per questo task.»',
                  gone['status'] == 200 and appears(empty) and 'Nessun documento nell\'archivio' in empty.inner_text()
                  and page.get_by_test_id('deliverable-link').count() == 0)
            real = [e for e in errors[seen:] if 'favicon' not in e and '404' not in e and '409 (Conflict)' not in e and '400 (Bad Request)' not in e]
            check('Documenti: nessun errore in console', not real)
            if real: print(real[:5])

            # L'archivio che non risponde: il task lo dice, non «Nessun documento».
            # Il 503 voluto non è un errore della prova: si toglie dalla console.
            before = len(errors)
            fail_archive = lambda route: route.fulfill(status=503, json={'error': 'giù'})
            page.route('**/api/orgs/qrevely/documenti?taskId=*', fail_archive)
            page.goto(detail_url)
            page.get_by_test_id('task-detail').wait_for(timeout=10000)
            unread = page.get_by_test_id('delivered-error')
            check('l\'archivio che non si legge: «Non riesco a leggere l\'archivio», non «Nessun documento»',
                  appears(unread) and 'Non riesco a leggere l\'archivio' in unread.inner_text()
                  and page.get_by_test_id('delivered-empty').count() == 0)
            page.unroute('**/api/orgs/qrevely/documenti?taskId=*', fail_archive)
            del errors[before:]
        except Exception as error:
            broken('documenti', error)
        page.set_viewport_size({'width': 1280, 'height': 800})
        page.goto(f'{URL}/o/qrevely/tasks')
        page.get_by_test_id('column-da-fare').wait_for(timeout=10000)

        # =====================================================================
        # Cervello: le note dell'azienda. La voce nella sidebar; un giro del
        # dipendente finto che lascia work/cervello.json e le note «da rivedere»
        # che ne nascono (anche una proposta di aggiornamento, una in contrasto,
        # un segreto scartato); il prompt leggero del giro; conferma, scarta,
        # correggi; il confronto e «Applica»; la nota nuova di una persona; fissa
        # e togli con i due limiti; i [[collegamenti]] e «citata da»; la mappa;
        # la ricerca senza accenti; il telefono e il contrasto. Il lettore, più
        # sotto, con gli altri lettori («Cervello del lettore»).
        # =====================================================================
        CV = {}

        def cv_call(pg, method, url, body=None):
            """L'API del cervello (`url` dopo `cervello/`): stato e corpo."""
            return pg.evaluate("""async ([method, url, body]) => {
                const r = await fetch('/api/orgs/qrevely/cervello/' + url, {method, headers: {'Content-Type': 'application/json'},
                    ...(body === null ? {} : {body: JSON.stringify(body)})});
                return {status: r.status, body: await r.json().catch(() => null)};
            }""", [method, url, body])

        def cv_notes(stato=''):
            return cv_call(page, 'GET', 'note' + (f'?stato={stato}' if stato else ''))['body']['note']

        def cv_find(titolo, stato=None):
            return [n for n in cv_notes(stato or '') if n['titolo'] == titolo and (stato is None or n['stato'] == stato)]

        def cv_row(pg, titolo, stato=None):
            # Per titolo preciso (non nel testo di un'altra nota: «Uscite di dicembre» compare anche nell'anteprima di una proposta).
            rows = pg.get_by_test_id('cervello-nota-riga').filter(has=pg.locator('.cv-note-title', has_text=re.compile('^' + re.escape(titolo) + '$')))
            return rows.and_(pg.locator(f'[data-stato={stato}]')) if stato else rows

        def cv_go(pg, query='', id=None):
            pg.goto(f'{URL}/o/qrevely/cervello' + (f'/{id}' if id else '') + query)
            # La pagina di una nota è in «Caricamento» finché non c'è il titolo.
            pg.get_by_test_id('nota-titolo' if id else 'cervello-page').wait_for(timeout=10000)

        try:
            seen = len(errors)
            page.set_viewport_size({'width': 1280, 'height': 800})
            # Cinque note di partenza, scritte dalla persona (nascono confermate): due
            # con un [[collegamento]] (uno a una nota che non c'è), una con le città
            # accentate, una fissata nel prompt.
            page.goto(f'{URL}/o/qrevely/tasks')
            page.get_by_test_id('column-da-fare').wait_for(timeout=10000)
            semi = [
                ('Parola chiave dell\'articolo 8', 'Blog', 'decisione', 'La parola chiave è «qr code dinamico gratis». Vedi [[Calendario del blog]].', False),
                ('Calendario del blog', 'Blog', 'riferimento', 'Uscite di dicembre e gennaio. Vedi [[Tono del marchio]] e [[Nota che non esiste]].', False),
                ('Tono del marchio', 'Marchio', 'fatto', 'Voce calda e diretta, mai tecnica.', False),
                ('Città servite', 'SEO', 'fatto', 'Elenco delle città dove il servizio è attivo.', False),
                ('Regola del marchio', 'Marchio', 'fatto', 'Scrivi sempre QRevely con la Q maiuscola.', True)]
            for titolo, argomento, tipo, testo, fissata in semi:
                r = cv_call(page, 'POST', 'note', {'titolo': titolo, 'argomento': argomento, 'tipo': tipo, 'testo': testo, 'fissata': fissata})
                CV[titolo] = r['body']['id']
                assert r['status'] == 201 and r['body']['stato'] == 'confermata', r
            check('Cervello: una nota di una persona nasce confermata, con la persona come fonte',
                  cv_call(page, 'GET', f"note/{CV['Tono del marchio']}")['body']['fonte']['nome'] == 'Alessandro'
                  and cv_call(page, 'GET', f"note/{CV['Tono del marchio']}")['body']['stato'] == 'confermata')

            # La voce nella sidebar, fra Ufficio e Dipendenti; la pagina vuota di «Da rivedere».
            page.get_by_test_id('nav-cervello').click()
            page.get_by_test_id('cervello-page').wait_for(timeout=10000)
            check('Cervello: la voce sta fra Ufficio e Dipendenti, resta accesa, apre la pagina',
                  page.locator('.nav a').evaluate_all('els => els.map(e => e.dataset.testid)')[2:5] == ['nav-ufficio', 'nav-cervello', 'nav-agents']
                  and page.url == f'{URL}/o/qrevely/cervello' and 'active' in page.get_by_test_id('nav-cervello').get_attribute('class')
                  and page.get_by_test_id('nav-cervello').inner_text() == 'Cervello'
                  and page.get_by_test_id('cervello-page').locator('h1').inner_text() == 'Cervello')
            check('Cervello: tre schede, Argomenti accesa, e «Nuova nota» per il proprietario',
                  tabs_state(page) == (['Argomenti', 'Da rivedere', 'Mappa'], ['Argomenti']) and page.get_by_test_id('cervello-nuova').count() == 1)
            page.get_by_test_id('tab-da-rivedere').click()
            check('Cervello: ancora niente da rivedere', appears(page.get_by_test_id('cervello-vuoto')) and 'Niente da rivedere' in page.get_by_test_id('cervello-vuoto').inner_text())

            # Il giro del dipendente finto (da un'altra scheda, mentre questa guarda la coda):
            # sei note valide, di cui una proposta su una confermata, una in contrasto, e una
            # con la forma di una chiave, che non entra.
            note_giro = [
                {'titolo': 'Uscite di dicembre', 'argomento': 'Blog', 'tipo': 'fatto', 'testo': 'Tre uscite: il 3, il 10 e il 17 dicembre.'},
                {'titolo': 'Tono del marchio', 'argomento': 'Marchio', 'tipo': 'fatto', 'testo': 'Voce calda e diretta, mai tecnica, con frasi corte.'},
                {'titolo': 'Calendario del blog', 'argomento': 'Blog', 'tipo': 'riferimento', 'testo': 'Uscite di dicembre: una a settimana.'},
                {'titolo': 'Parola chiave alternativa', 'argomento': 'Blog', 'tipo': 'decisione',
                 'testo': 'Per l\'articolo 8 conviene «qr code gratis».', 'contrasta': 'Parola chiave dell\'articolo 8'},
                {'titolo': 'Prezzo del piano Pro', 'argomento': 'Prodotto', 'tipo': 'fatto', 'testo': 'Il piano Pro costa 9 euro al mese.'},
                {'titolo': 'Colori del logo', 'argomento': 'Marchio', 'tipo': 'fatto', 'testo': 'Il logo è blu e bianco.'},
                {'titolo': 'Chiave di prova', 'argomento': 'Generale', 'tipo': 'fatto', 'testo': 'api_key: sk-' + 'a' * 30}]
            (DATI / 'fake-cervello.json').write_text(json.dumps(note_giro))
            other = ctx.new_page()
            try:
                other.goto(f'{URL}/o/qrevely/tasks')
                other.get_by_test_id('column-da-fare').wait_for(timeout=10000)
                create(other, '@Sofia Giro del cervello')
                phase_ok = True
                try:
                    open_task(other, 'Giro del cervello')
                    phase(other, 'Da confermare', 40000)
                except Exception:
                    phase_ok = False
            finally:
                (DATI / 'fake-cervello.json').unlink(missing_ok=True)
            tab = page.get_by_test_id('tab-da-rivedere')
            check('Cervello: dopo il giro la scheda dice «Da rivedere (6)» da sola, senza ricaricare, e la coda ha sei note',
                  phase_ok and appears(tab.filter(has_text='Da rivedere (6)'), 20000)
                  and page.get_by_test_id('cervello-nota-riga').count() == 6)
            giro = {n['titolo']: n for n in cv_notes('da-rivedere')}
            check('Cervello: le note del giro sono «da rivedere», con Sofia e il task come fonte; il segreto non è entrato',
                  len(giro) == 6 and 'Chiave di prova' not in giro and not cv_find('Chiave di prova')
                  and all(n['stato'] == 'da-rivedere' and n['fonte']['tipo'] == 'dipendente' and n['fonte']['nome'] == 'Sofia'
                          and n['fonte']['taskTitolo'] == 'Giro del cervello' for n in giro.values()))
            check('Cervello: la stessa nota di una confermata è una proposta di aggiornamento; la confermata non cambia',
                  giro['Tono del marchio']['sostituisce'] == CV['Tono del marchio'] and giro['Calendario del blog']['sostituisce'] == CV['Calendario del blog']
                  and cv_call(page, 'GET', f"note/{CV['Tono del marchio']}")['body']['testo'] == 'Voce calda e diretta, mai tecnica.'
                  and giro['Uscite di dicembre']['sostituisce'] is None)
            check('Cervello: «contrasta» lascia il rimando alla nota confermata',
                  giro['Parola chiave alternativa']['contrasto'] == CV['Parola chiave dell\'articolo 8'])
            CV.update({'proposta tono': giro['Tono del marchio']['id'], 'proposta calendario': giro['Calendario del blog']['id'],
                       'alternativa': giro['Parola chiave alternativa']['id'], 'logo': giro['Colori del logo']['id']})

            # Il prompt di quel giro: la mappa corta e lo strumento al posto dell'elenco dei task e dell'indice.
            try:
                chiamate = [json.loads(f.read_text()) for f in DATI.glob('orgs/qrevely/tasks/*/work/fake-call.json')]
                chiamata = next(c for c in chiamate if any('Giro del cervello' in a for a in c['args']))
                insieme = '\n'.join(chiamata['args'])
                check('Cervello: il giro riceve lo strumento (server MCP «cervello», tre strumenti) e la mappa con le note fissate',
                      {'mcp__cervello__cerca', 'mcp__cervello__leggi', 'mcp__cervello__argomenti'} <= set(re.findall(r'mcp__cervello__\w+', insieme))
                      and 'mcp-cervello.mjs' in insieme and '# Il cervello dell\'azienda' in insieme
                      and '- Blog: 2 confermate, 0 da rivedere' in insieme and 'Scrivi sempre QRevely con la Q maiuscola.' in insieme)
                check('Cervello: il prompt non ha più l\'elenco dei task aperti né l\'invito a leggere indice.md, ma dice come trovarli con lo strumento',
                      'Task aperti nella bacheca' not in insieme and 'indice.md' not in insieme
                      and '`cerca` con tipo task' in insieme)
            except Exception as error:
                broken('Cervello: il prompt del giro', error)
            # Il task finto si elimina: la fonte delle note dice «eliminato». Prima, il diario del giro.
            try:
                diary = other.get_by_test_id('task-detail').inner_text()
                check('Cervello: il diario del giro dice «Nel cervello 6 note da rivedere» e il segreto scartato',
                      'Nel cervello 6 note da rivedere' in diary and 'sembra contenere un segreto' in diary)
                other.get_by_test_id('delete-task-open').click()
                other.get_by_test_id('delete-task-confirm').click()
                other.get_by_test_id('column-da-fare').wait_for(timeout=10000)
            finally:
                other.close()

            # La coda: i tre elementi diversi (in contrasto in cima, proposte, note).
            queue = page.get_by_test_id('cervello-da-rivedere')
            rows = page.get_by_test_id('cervello-nota-riga')
            first = rows.first
            check('Cervello: la coda mette per prima la nota in contrasto, con «In contrasto con» la confermata',
                  first.get_attribute('data-contrasto') == '1' and 'Parola chiave alternativa' in first.inner_text()
                  and 'In contrasto con «Parola chiave dell\'articolo 8»' in ' '.join(first.inner_text().split()))
            prop = rows.filter(has_text='Proposta di aggiornamento di «Tono del marchio»')
            check('Cervello: una proposta di aggiornamento ha «Confronta e applica», non «Conferma»',
                  prop.count() == 1 and prop.get_by_test_id('nota-confronta').count() == 1 and prop.get_by_test_id('nota-conferma').count() == 0)
            check('Cervello: ogni riga dice chi l\'ha scritta, in quale task, e ha Correggi e Scarta',
                  all('Sofia' in rows.nth(i).inner_text() and 'Giro del cervello' in rows.nth(i).inner_text() for i in range(6))
                  and rows.get_by_test_id('nota-scarta').count() == 6 and rows.get_by_test_id('nota-modifica').count() == 6)
            contrast(page, 'Cervello: la coda «Da rivedere» (sei note)')
            page.screenshot(path=str(OUT / 'cervello-coda.png'), full_page=True)

            # Conferma, Scarta, Correggi: la riga se ne va e il numero della scheda scende.
            riga = cv_row(page, 'Uscite di dicembre')
            riga.get_by_test_id('nota-conferma').click()
            check('Cervello: «Conferma» toglie la nota dalla coda («Da rivedere (5)») e la nota diventa confermata',
                  vanishes(riga) and appears(tab.filter(has_text='Da rivedere (5)')) and cv_find('Uscite di dicembre', 'confermata')[0]['modificatoDa'] == 'Alessandro')
            riga = cv_row(page, 'Prezzo del piano Pro')
            riga.get_by_test_id('nota-scarta').click()
            check('Cervello: «Scarta» toglie la nota dalla coda («Da rivedere (4)») e la nota è scartata',
                  vanishes(riga) and appears(tab.filter(has_text='Da rivedere (4)')) and len(cv_find('Prezzo del piano Pro', 'scartata')) == 1)
            riga = cv_row(page, 'Colori del logo')
            riga.get_by_test_id('nota-modifica').click()
            form = riga.get_by_test_id('nota-editor')
            check('Cervello: «Correggi» apre il modulo con titolo, argomento, tipo e testo della nota',
                  appears(form) and form.get_by_test_id('nota-editor-titolo').input_value() == 'Colori del logo'
                  and form.get_by_test_id('nota-editor-testo').input_value() == 'Il logo è blu e bianco.'
                  and 'Conferma con le correzioni' in form.get_by_test_id('nota-editor-salva').inner_text())
            form.get_by_test_id('nota-editor-titolo').fill('Colori del logo QRevely')
            form.get_by_test_id('nota-editor-testo').fill('Il logo è blu e bianco, su fondo chiaro.')
            form.get_by_test_id('nota-editor-salva').click()
            corretta = cv_find('Colori del logo QRevely', 'confermata')
            check('Cervello: «Conferma con le correzioni» salva titolo e testo e conferma («Da rivedere (3)»)',
                  vanishes(riga) and appears(tab.filter(has_text='Da rivedere (3)')) and len(corretta) == 1
                  and cv_call(page, 'GET', f"note/{corretta[0]['id']}")['body']['testo'] == 'Il logo è blu e bianco, su fondo chiaro.')

            # La proposta: il confronto con la nota di adesso, poi «Applica».
            prop = rows.filter(has_text='Proposta di aggiornamento di «Tono del marchio»')
            prop.get_by_test_id('nota-confronta').click()
            page.get_by_test_id('nota-confronto').wait_for(timeout=10000)
            check('Cervello: la pagina della proposta mette «Adesso» e «Con la proposta» una accanto all\'altra, con «Applica» e senza «Conferma»',
                  page.url == f"{URL}/o/qrevely/cervello/{CV['proposta tono']}"
                  and 'Voce calda e diretta, mai tecnica.' in page.get_by_test_id('nota-confronto-adesso').inner_text()
                  and 'mai tecnica, con frasi corte.' in page.get_by_test_id('nota-confronto-proposta').inner_text()
                  and 'Proposta di aggiornamento' in page.get_by_test_id('nota-stato').inner_text()
                  and page.get_by_test_id('nota-applica').count() == 1 and page.get_by_test_id('nota-conferma').count() == 0)
            contrast(page, 'Cervello: la proposta col confronto')
            page.screenshot(path=str(OUT / 'cervello-confronto.png'), full_page=True)
            page.get_by_test_id('nota-applica').click()
            page.get_by_test_id('nota-testo').wait_for(timeout=10000)
            tono = cv_call(page, 'GET', f"note/{CV['Tono del marchio']}")['body']
            check('Cervello: «Applica» porta alla nota confermata col testo nuovo; la proposta non c\'è più',
                  page.url == f"{URL}/o/qrevely/cervello/{CV['Tono del marchio']}" and 'con frasi corte' in page.get_by_test_id('nota-testo').inner_text()
                  and tono['stato'] == 'confermata' and tono['testo'].endswith('con frasi corte.') and tono['modificatoDa'] == 'Alessandro'
                  and len(cv_find('Tono del marchio')) == 1 and cv_call(page, 'GET', f"note/{CV['proposta tono']}")['status'] == 404)

            # I [[collegamenti]] e «Citata da».
            cv_go(page, id=CV['Parola chiave dell\'articolo 8'])
            link = page.get_by_test_id('nota-testo').get_by_test_id('nota-collegamento')
            check('Cervello: un [[collegamento]] nel testo è un link alla nota collegata',
                  link.count() == 1 and link.inner_text() == 'Calendario del blog'
                  and link.get_attribute('href') == f"/o/qrevely/cervello/{CV['Calendario del blog']}")
            contrast(page, 'Cervello: la nota con un collegamento')
            link.click()
            page.get_by_test_id('nota-titolo').filter(has_text='Calendario del blog').wait_for(timeout=10000)
            citata = page.get_by_test_id('nota-citata-da')
            check('Cervello: il link porta alla nota collegata, e lì «Citata da» ha la nota di prima',
                  appears(citata) and 'Parola chiave dell\'articolo 8' in citata.inner_text()
                  and citata.get_by_role('link').count() >= 1)
            testo = page.get_by_test_id('nota-testo')
            check('Cervello: un [[titolo]] senza nota resta testo sottolineato, non un link, e il vero collegamento va a «Tono del marchio»',
                  testo.get_by_test_id('nota-collegamento-mancante').count() == 1
                  and 'Nota che non esiste' in testo.get_by_test_id('nota-collegamento-mancante').inner_text()
                  and testo.get_by_test_id('nota-collegamento').get_attribute('href') == f"/o/qrevely/cervello/{CV['Tono del marchio']}")
            cv_go(page, id=CV['alternativa'])
            check('Cervello: la pagina di una nota in contrasto lo dice, e la fonte è Sofia con il task («eliminato»: il task non c\'è più)',
                  'Parola chiave dell\'articolo 8' in page.get_by_test_id('nota-contrasto').inner_text()
                  and 'Sofia' in page.get_by_test_id('nota-fonte').inner_text() and 'dipendente' in page.get_by_test_id('nota-fonte').inner_text()
                  and 'Giro del cervello' in page.get_by_test_id('nota-task').inner_text() and 'eliminato' in page.get_by_test_id('nota-task').inner_text()
                  and 'Da rivedere' in page.get_by_test_id('nota-stato').inner_text())

            # Gli argomenti: i conteggi dell'API, le note di uno, i pallini pieni e vuoti.
            cv_go(page)
            appears(page.get_by_test_id('cervello-argomento').first)
            api_arg = {a['argomento']: a for a in cv_call(page, 'GET', '')['body']['argomenti']}
            ui_arg = page.get_by_test_id('cervello-argomento').evaluate_all(
                "els => Object.fromEntries(els.map(e => [e.dataset.nome, e.querySelector('.cv-topic-count').firstChild.textContent]))")
            check('Cervello: gli argomenti sono Blog, Marchio e SEO (Prodotto non c\'è più: la sua unica nota è scartata), ognuno col numero di note dell\'API',
                  sorted(ui_arg) == ['Blog', 'Marchio', 'SEO'] and sorted(api_arg) == sorted(ui_arg)
                  and all(int(ui_arg[n]) == a['confermate'] + a['daRivedere'] for n, a in api_arg.items()))
            check('Cervello: «Blog» ha un contatore arancio delle note da rivedere',
                  page.get_by_test_id('cervello-argomento').filter(has=page.locator('.cv-topic-review')).evaluate_all("els => els.map(e => e.dataset.nome)").count('Blog') == 1)
            contrast(page, 'Cervello: l\'elenco degli argomenti', '[data-testid=cervello-page]')
            page.get_by_test_id('cervello-argomento').filter(has_text='Blog').click()
            page.wait_for_url('**argomento=Blog')
            appears(page.get_by_test_id('cervello-nota-riga').nth(4))
            vanishes(page.get_by_test_id('cervello-nota-riga').nth(5), 1500)
            titoli_blog = page.get_by_test_id('cervello-nota-riga').locator('.cv-note-title').all_inner_texts()
            check('Cervello: scelto «Blog», l\'indirizzo porta l\'argomento e l\'elenco ha solo le sue note',
                  'argomento=Blog' in page.url and sorted(titoli_blog) == sorted(
                      [n['titolo'] for n in cv_notes() if n['argomento'] == 'Blog' and n['stato'] != 'scartata'])
                  and 'Uscite di dicembre' in titoli_blog)
            check('Cervello: pallino pieno (confermata) e vuoto (da rivedere) e «proposta di aggiornamento · Sofia» in elenco',
                  cv_row(page, 'Uscite di dicembre').get_attribute('data-stato') == 'confermata'
                  and cv_row(page, 'Parola chiave alternativa').get_attribute('data-stato') == 'da-rivedere'
                  and 'da rivedere · Sofia' in cv_row(page, 'Parola chiave alternativa').inner_text()
                  and 'proposta di aggiornamento · Sofia' in cv_row(page, 'Calendario del blog', 'da-rivedere').inner_text()
                  and cv_row(page, 'Parola chiave alternativa').locator('.cv-dot-vuoto').count() == 1
                  and cv_row(page, 'Uscite di dicembre').locator('.cv-dot-vuoto').count() == 0)
            contrast(page, 'Cervello: le note di un argomento', '[data-testid=cervello-page]')
            page.get_by_test_id('cervello-argomenti-tutte').click()
            check('Cervello: «nel prompt» sta sulla nota fissata, e solo su quella',
                  appears(cv_row(page, 'Regola del marchio')) and 'nel prompt' in cv_row(page, 'Regola del marchio').inner_text()
                  and page.get_by_test_id('cervello-nota-riga').filter(has_text='nel prompt').count() == 1)

            # La ricerca: senza maiuscole e accenti, nell'indirizzo.
            cerca = page.get_by_test_id('cervello-cerca')
            cerca.fill('citta')
            check('Cervello: cercando «citta» (senza accento) trova «Città servite» e basta, e l\'indirizzo porta la ricerca',
                  vanishes(page.get_by_test_id('cervello-nota-riga').filter(has_text='Tono del marchio'), 8000)
                  and page.get_by_test_id('cervello-nota-riga').count() == 1 and 'Città servite' in page.get_by_test_id('cervello-nota-riga').inner_text()
                  and 'q=citta' in page.url)
            cerca.fill('PAROLA CHIAVE')
            check('Cervello: la ricerca non guarda le maiuscole («PAROLA CHIAVE» trova le due note sulla parola chiave)',
                  appears(cv_row(page, 'Parola chiave dell\'articolo 8'), 8000) and vanishes(cv_row(page, 'Città servite'), 8000)
                  and page.get_by_test_id('cervello-nota-riga').count() == 2)
            cerca.fill('zzzz')
            check('Cervello: una ricerca senza risultati dice «Nessuna nota trovata»',
                  appears(page.get_by_test_id('cervello-vuoto'), 8000) and 'Nessuna nota trovata' in page.get_by_test_id('cervello-vuoto').inner_text())
            cerca.fill('')

            # La nuova nota: da una persona, confermata; il titolo doppio è un errore del modulo.
            page.get_by_test_id('cervello-argomento').filter(has_text='SEO').click()
            page.get_by_test_id('cervello-nuova').click()
            box = page.get_by_test_id('cervello-nuova-box')
            check('Cervello: «Nuova nota» apre il modulo con l\'argomento aperto («SEO»)',
                  appears(box) and box.get_by_test_id('cervello-nuova-form-argomento').input_value() == 'SEO')
            contrast(page, 'Cervello: la finestra «Nuova nota»', '[data-testid=cervello-nuova-box]')
            box.get_by_test_id('cervello-nuova-form-titolo').fill('Dominio del sito')
            box.get_by_test_id('cervello-nuova-form-tipo').select_option('riferimento')
            box.get_by_test_id('cervello-nuova-form-testo').fill('Il sito è qrevely.com. Vedi [[Città servite]].')
            box.get_by_test_id('cervello-nuova-form-salva').click()
            page.get_by_test_id('nota-page').wait_for(timeout=10000)
            nuova = cv_find('Dominio del sito', 'confermata')
            CV['nuova'] = nuova[0]['id'] if nuova else 0
            check('Cervello: la nota nuova nasce confermata, con Alessandro come fonte (persona), e porta alla sua pagina',
                  len(nuova) == 1 and page.url == f"{URL}/o/qrevely/cervello/{CV['nuova']}" and page.get_by_test_id('nota-stato').inner_text() == 'Confermata'
                  and 'Alessandro' in page.get_by_test_id('nota-fonte').inner_text() and 'persona' in page.get_by_test_id('nota-fonte').inner_text()
                  and page.get_by_test_id('nota-tipo').inner_text() == 'Riferimento'
                  and page.get_by_test_id('nota-testo').get_by_test_id('nota-collegamento').get_attribute('href') == f"/o/qrevely/cervello/{CV['Città servite']}")
            page.get_by_test_id('nota-back').click()
            page.get_by_test_id('cervello-nuova').click()
            box = page.get_by_test_id('cervello-nuova-box')
            box.get_by_test_id('cervello-nuova-form-titolo').fill('dominio DEL sito')
            box.get_by_test_id('cervello-nuova-form-argomento').fill('seo')
            box.get_by_test_id('cervello-nuova-form-testo').fill('Un doppione.')
            box.get_by_test_id('cervello-nuova-form-salva').click()
            err = box.get_by_test_id('cervello-nuova-form-errore')
            check('Cervello: lo stesso titolo nello stesso argomento (anche con altre maiuscole) è un errore nel modulo, e la nota non nasce',
                  appears(err) and 'Esiste già una nota con questo titolo' in err.inner_text() and len(cv_find('dominio DEL sito')) == 0
                  and box.is_visible())
            box.get_by_test_id('cervello-nuova-form-annulla').click()
            check('Cervello: «Annulla» chiude la finestra', vanishes(box) or not box.is_visible())

            # Fissa e togli, con i due limiti (al più 8 note, 6.000 caratteri in tutto).
            for n in cv_notes('confermata'):
                if n['fissata']:
                    cv_call(page, 'PATCH', f"note/{n['id']}", {'fissata': False})
            lunghe = []
            for i in (1, 2):
                r = cv_call(page, 'POST', 'note', {'titolo': f'Nota lunga {i}', 'argomento': 'Prova', 'tipo': 'riferimento', 'testo': ('Parola. ' * 500)[:3500]})
                lunghe.append(r['body']['id'])
            ok1 = cv_call(page, 'PATCH', f'note/{lunghe[0]}', {'fissata': True})
            no2 = cv_call(page, 'PATCH', f'note/{lunghe[1]}', {'fissata': True})
            check('Cervello: i testi fissati arrivano a 6.000 caratteri: la seconda nota da 3.500 è rifiutata (400) con la ragione',
                  ok1['status'] == 200 and no2['status'] == 400 and 'superano 6.000 caratteri' in no2['body']['error'])
            for i in lunghe:
                cv_call(page, 'DELETE', f'note/{i}')
            fissate = []
            for i in range(1, 9):
                r = cv_call(page, 'POST', 'note', {'titolo': f'Fissata {i}', 'argomento': 'Prova', 'tipo': 'fatto', 'testo': f'Regola {i}.', 'fissata': True})
                fissate.append(r['body']['id'])
                assert r['status'] == 201, r
            cv_go(page, id=CV['nuova'])
            fissa = page.get_by_test_id('nota-fissa')
            check('Cervello: una nota confermata non fissata ha «Fissa nel prompt»',
                  fissa.get_attribute('data-fissata') == '0' and 'Fissa nel prompt' in fissa.inner_text()
                  and page.get_by_test_id('nota-conferma').count() == 0)
            fissa.click()
            errore = page.get_by_test_id('nota-errore')
            check('Cervello: la nona nota fissata è rifiutata con «Al più 8 note fissate»',
                  appears(errore) and 'Al più 8 note fissate' in errore.inner_text() and fissa.get_attribute('data-fissata') == '0')
            cv_go(page, id=fissate[0])
            fissa = page.get_by_test_id('nota-fissa')
            check('Cervello: una nota fissata ha «Togli dal prompt» e il segno «Nel prompt»',
                  fissa.get_attribute('data-fissata') == '1' and 'Togli dal prompt' in fissa.inner_text()
                  and 'Nel prompt' in page.get_by_test_id('nota-titolo').locator('xpath=..').inner_text())
            fissa.click()
            check('Cervello: «Togli dal prompt» la toglie',
                  appears(page.locator('[data-testid=nota-fissa][data-fissata="0"]')) and 'Fissa nel prompt' in page.get_by_test_id('nota-fissa').inner_text()
                  and cv_call(page, 'GET', f'note/{fissate[0]}')['body']['fissata'] is False)
            cv_go(page, id=CV['nuova'])
            page.get_by_test_id('nota-fissa').click()
            check('Cervello: tolta una, la nona entra: «Fissa nel prompt» diventa «Togli dal prompt»',
                  appears(page.locator('[data-testid=nota-fissa][data-fissata="1"]')) and cv_call(page, 'GET', f"note/{CV['nuova']}")['body']['fissata'] is True)
            # Fine della prova sui limiti: nessuna nota resta fissata, le note di prova se ne vanno.
            for i in fissate:
                cv_call(page, 'DELETE', f'note/{i}')
            cv_call(page, 'PATCH', f"note/{CV['nuova']}", {'fissata': False})

            # La mappa.
            cv_go(page, '?vista=mappa')
            mappa_api = cv_call(page, 'GET', 'mappa')['body']
            nodi = page.get_by_test_id('cervello-nodo')
            appears(nodi.first, 10000)
            page.wait_for_timeout(2500)
            check('Cervello: la mappa ha un nodo per ogni nota viva (confermate e da rivedere, non le scartate né le proposte) e il suo nome',
                  appears(page.get_by_test_id('cervello-mappa')) and nodi.count() == len(mappa_api['nodi']) and len(mappa_api['nodi']) >= 8
                  and all(CV[t] in [n['id'] for n in mappa_api['nodi']] for t in ['Parola chiave dell\'articolo 8', 'Calendario del blog', 'Tono del marchio'])
                  and not any(n['titolo'] == 'Prezzo del piano Pro' for n in mappa_api['nodi']))
            check('Cervello: la mappa disegna un arco per ogni collegamento dei [[titoli]] e un nodo vuoto per ogni nota da rivedere',
                  len(mappa_api['archi']) >= 3 and page.locator('[data-testid=cervello-mappa-svg] .cv-edge').count() == len(mappa_api['archi'])
                  and page.locator('[data-testid=cervello-nodo].cv-node-vuoto').count() == len([n for n in mappa_api['nodi'] if n['stato'] == 'da-rivedere']) >= 1)
            check('Cervello: ogni nodo si legge da solo (nome accessibile) e porta a una nota',
                  all(nodi.nth(i).get_attribute('aria-label') for i in range(nodi.count()))
                  and all((nodi.nth(i).get_attribute('href') or nodi.nth(i).get_attribute('xlink:href') or '').startswith('/o/qrevely/cervello/') for i in range(nodi.count())))
            contrast(page, 'Cervello: la mappa', '[data-testid=cervello-mappa]')
            page.screenshot(path=str(OUT / 'cervello-mappa.png'), full_page=True)
            nodo = page.locator(f"[data-testid=cervello-nodo][data-id='{CV['Tono del marchio']}']")
            # Il clic sul punto (il cerchio): il rettangolo del nodo comprende anche il titolo, e il suo centro è vuoto.
            nodo.locator('circle').click()
            check('Cervello: un clic su un nodo apre la nota', page.wait_for_url(f"**/cervello/{CV['Tono del marchio']}") is None
                  and appears(page.get_by_test_id('nota-testo')))
            cv_go(page, '?vista=mappa')
            appears(page.get_by_test_id('cervello-nodo').first, 10000)
            page.get_by_test_id('cervello-cerca').fill('citta')
            page.wait_for_timeout(1500)
            trovate = len(cv_call(page, 'GET', 'note?q=citta')['body']['note'])
            check('Cervello: una ricerca sulla mappa lascia accese le note trovate («Città servite» e chi la cita) e spegne le altre, senza toglierle',
                  page.get_by_test_id('cervello-nodo').count() == len(mappa_api['nodi']) and trovate == 2
                  and page.locator('[data-testid=cervello-nodo].cv-node-trovata').count() == trovate
                  and page.locator('[data-testid=cervello-nodo].cv-spento').count() == len(mappa_api['nodi']) - trovate
                  and f'Trovate: {trovate}' in page.get_by_test_id('cervello-mappa').inner_text())
            page.get_by_test_id('cervello-cerca').fill('')

            # Il telefono: l'elenco al posto della mappa, niente scorrimento, comandi da 44 px, contrasto.
            page.set_viewport_size({'width': 390, 'height': 800})
            cv_go(page, '?vista=mappa')
            appears(page.get_by_test_id('cervello-nota-riga').first, 10000)
            check('Cervello a 390: la mappa lascia il posto all\'elenco di tutte le note vive',
                  page.get_by_test_id('cervello-mappa').count() == 0 and page.get_by_test_id('cervello-nodo').count() == 0
                  and page.get_by_test_id('cervello-nota-riga').count() >= len(mappa_api['nodi']))
            phone_ok(page, 'Cervello: la scheda Mappa (l\'elenco)')
            contrast(page, 'Cervello a 390: la scheda Mappa (l\'elenco)', '[data-testid=cervello-page]')
            cv_go(page)
            appears(page.get_by_test_id('cervello-nota-riga').first, 10000)
            phone_ok(page, 'Cervello: gli argomenti')
            contrast(page, 'Cervello a 390: gli argomenti', '[data-testid=cervello-page]')
            page.screenshot(path=str(OUT / 'cervello-390.png'), full_page=True)
            cv_go(page, '?vista=da-rivedere')
            appears(page.get_by_test_id('cervello-nota-riga').first, 10000)
            phone_ok(page, 'Cervello: la coda «Da rivedere»')
            contrast(page, 'Cervello a 390: la coda «Da rivedere»', '[data-testid=cervello-page]')
            cv_go(page, id=CV['Calendario del blog'])
            check('Cervello a 390: la nota ha il suo [[collegamento]] e «Citata da»', appears(page.get_by_test_id('nota-collegamento').first)
                  and appears(page.get_by_test_id('nota-citata-da')))
            phone_ok(page, 'Cervello: una nota con [[collegamenti]] (quelli dentro il testo sono link in una frase)')
            contrast(page, 'Cervello a 390: una nota', '[data-testid=nota-page]')
            cv_go(page, id=CV['proposta calendario'])
            appears(page.get_by_test_id('nota-confronto'))
            phone_ok(page, 'Cervello: una proposta col confronto')
            contrast(page, 'Cervello a 390: una proposta col confronto', '[data-testid=nota-page]')
            page.screenshot(path=str(OUT / 'cervello-confronto-390.png'), full_page=True)
            cv_go(page)
            page.get_by_test_id('cervello-nuova').click()
            appears(page.get_by_test_id('cervello-nuova-box'))
            phone_ok(page, 'Cervello: la finestra «Nuova nota»', '[data-testid=cervello-nuova-box]')
            contrast(page, 'Cervello a 390: la finestra «Nuova nota»', '[data-testid=cervello-nuova-box]')
            page.get_by_test_id('cervello-nuova-form-annulla').click()
            page.set_viewport_size({'width': 1280, 'height': 800})

            real = [e for e in errors[seen:] if 'favicon' not in e and '404' not in e and '409 (Conflict)' not in e and '400 (Bad Request)' not in e]
            check('Cervello: nessun errore in console', not real)
            if real: print(real[:5])
        except Exception as error:
            broken('Cervello', error)
        page.set_viewport_size({'width': 1280, 'height': 800})
        page.goto(f'{URL}/o/qrevely/tasks')
        page.get_by_test_id('column-da-fare').wait_for(timeout=10000)

        # La libreria del Cervello nell'ufficio, ora che ci sono note (anche da
        # rivedere): il conto nell'elenco e nell'etichetta, il clic sulla
        # libreria che apre la coda «Da rivedere».
        try:
            seen = len(errors)
            argomenti = api_get(page, '/api/orgs/qrevely/cervello')['argomenti']
            note = sum(a['confermate'] + a['daRivedere'] for a in argomenti)
            rivedere = sum(a['daRivedere'] for a in argomenti)
            page.goto(f'{URL}/o/qrevely/ufficio')
            office = page.get_by_test_id('office')
            office.wait_for(timeout=10000)
            for _ in range(50):
                if office.get_attribute('data-webgl') == 'si' and office.get_attribute('data-note'):
                    break
                page.wait_for_timeout(100)
            libreria = page.get_by_test_id('office-row-cervello')
            check('Ufficio: il Cervello nell\'elenco con le note e quelle da rivedere, il link alla coda',
                  note > 0 and rivedere > 0 and office.get_attribute('data-note') == str(note)
                  and f'{note} note · {rivedere} da rivedere' in libreria.inner_text()
                  and libreria.get_attribute('href') == '/o/qrevely/cervello?vista=da-rivedere')
            etichetta = page.get_by_test_id('office-cervello')
            check('Ufficio: sopra la libreria «Cervello» e il fumetto con le note da rivedere',
                  appears(etichetta) and 'Cervello' in etichetta.locator('.office-name').inner_text()
                  and f'{rivedere} da rivedere' in etichetta.locator('.office-bubble').inner_text())
            page.wait_for_timeout(1500)  # la scena si assesta
            page.screenshot(path=str(OUT / 'ufficio-cervello-1280.png'))
            nome = etichetta.locator('.office-name').bounding_box()
            page.mouse.click(nome['x'] + nome['width'] / 2, nome['y'] + nome['height'] + 22)
            page.get_by_test_id('cervello-page').wait_for(timeout=5000)
            check('Ufficio: il clic sulla libreria apre il Cervello sulle note da rivedere',
                  page.url == f'{URL}/o/qrevely/cervello?vista=da-rivedere')
            real = [e for e in errors[seen:] if 'favicon' not in e]
            check('Ufficio con la libreria: nessun errore in console', not real)
            if real: print(real[:5])
        except Exception as error:
            broken('ufficio: la libreria del Cervello', error)
        page.goto(f'{URL}/o/qrevely/tasks')
        page.get_by_test_id('column-da-fare').wait_for(timeout=10000)

        # Le attese dei task: una data, un altro task, una condizione. Il Backlog
        # in «Pronti» e «In attesa», «È pronto», la conferma prima di avviare un
        # task che aspetta, le attese dal dettaglio e dal «Nuovo task», la
        # seconda riga della striscia, la colonna dell'Elenco, il telefono.
        # I task con attese che manca restano nel Backlog per la prova del
        # lettore, più sotto (ATTESE_LETTORE).
        ATTESE_LETTORE = {}
        try:
            MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic']
            futuro = datetime.date.today() + datetime.timedelta(days=30)
            futuro_iso, futuro_breve = futuro.isoformat(), f'dal {futuro.day} {MESI[futuro.month - 1]}'
            lunga = ('dopo che il legale ha approvato il testo definitivo del contratto e che il cliente ha firmato '
                     'tutte le pagine, compreso l\'allegato tecnico con le condizioni di consegna')
            def send(method, url, body):
                return page.evaluate("""async ([m, u, b]) => { const r = await fetch(u, {method: m,
                    headers: {'Content-Type': 'application/json'}, body: JSON.stringify(b)});
                    let j = null; try { j = await r.json(); } catch {} return [r.status, j]; }""", [method, url, body])
            def task_api(titolo):
                return next(t for t in api_get(page, '/api/orgs/qrevely/tasks') if t['titolo'] == titolo)
            page.set_viewport_size({'width': 1280, 'height': 800})
            to_board(page)
            create(page, '@Sofia Rilascio Alfa')
            alfa = None
            for _ in range(50):
                alfa = next((t for t in api_get(page, '/api/orgs/qrevely/tasks') if t['titolo'] == 'Rilascio Alfa'), None)
                if alfa: break
                page.wait_for_timeout(100)
            made = [send('POST', '/api/orgs/qrevely/tasks', {'titolo': titolo, 'fase': 'backlog', 'attese': attese})[0] for titolo, attese in [
                ('Data lontana Gamma', [{'tipo': 'data', 'data': futuro_iso}]),
                ('Condizione Delta', [{'tipo': 'condizione', 'testo': 'dopo il via libera del legale'}]),
                ('Condizione lunga Epsilon', [{'tipo': 'condizione', 'testo': lunga[:300]}, {'tipo': 'data', 'data': futuro_iso},
                                              {'tipo': 'task', 'taskId': alfa['id']}]),
                ('Uscita Beta', [{'tipo': 'task', 'taskId': alfa['id']}])]]
            made.append(send('POST', '/api/orgs/qrevely/tasks', {'titolo': 'Senza attese Zeta', 'fase': 'backlog'})[0])
            check('i task con attese si creano da POST (201)', made == [201] * 5 and alfa is not None)
            to_board(page)
            page.reload()
            page.get_by_test_id('column-da-fare').wait_for(timeout=10000)
            appears(card(page, 'Uscita Beta'))

            gamma = page.get_by_test_id('backlog-in-attesa').get_by_test_id('task-card').filter(has_text='Data lontana Gamma')
            check('il task con una data futura sta in «In attesa», con «dal …» e senza «Pronto»',
                  gamma.count() == 1 and gamma.get_by_test_id('card-attesa').locator('.attesa-line-text').inner_text().strip() == futuro_breve
                  and gamma.get_by_test_id('card-pronto').count() == 0
                  and page.get_by_test_id('backlog-pronti').filter(has_text='Data lontana Gamma').count() == 0)
            beta = page.get_by_test_id('backlog-in-attesa').get_by_test_id('task-card').filter(has_text='Uscita Beta')
            check('il task che aspetta un altro: «dopo «Rilascio Alfa»» in «In attesa»',
                  beta.count() == 1 and 'dopo «Rilascio Alfa»' in beta.get_by_test_id('card-attesa').inner_text())
            epsilon = page.get_by_test_id('backlog-in-attesa').get_by_test_id('task-card').filter(has_text='Condizione lunga Epsilon')
            check('tre attese: la più vincolante (la condizione) e «+2»',
                  epsilon.count() == 1 and epsilon.get_by_test_id('card-attesa').locator('.attesa-line-more').inner_text().strip() == '+2'
                  and 'dopo che il legale' in epsilon.get_by_test_id('card-attesa').inner_text())
            zeta = page.get_by_test_id('backlog-pronti').get_by_test_id('task-card').filter(has_text='Senza attese Zeta')
            check('un task senza attese sta in «Pronti», senza riga d\'attesa né chip «Pronto»',
                  zeta.count() == 1 and zeta.get_by_test_id('card-attesa').count() == 0 and zeta.get_by_test_id('card-pronto').count() == 0)
            check('nessun task pronto da avviare: nessuna seconda riga della striscia', page.get_by_test_id('inbox-pronti').count() == 0)
            contrast(page, 'bacheca con task in attesa')
            page.screenshot(path=str(OUT / 'attese-board-1280.png'), full_page=True)

            # L'Elenco: la colonna «Attesa» dopo «Fase», ordinabile.
            page.get_by_test_id('tab-elenco').click()
            page.get_by_test_id('task-list-view').wait_for(timeout=5000)
            heads_list = [h.strip() for h in page.locator('[data-testid=task-list-view] thead th').all_inner_texts()]
            row = lambda title: page.get_by_test_id('tv-row').filter(has_text=title)
            check('Elenco: colonna «Attesa» dopo «Fase»', 'Attesa' in heads_list and 'Fase' in heads_list
                  and heads_list.index('Attesa') == heads_list.index('Fase') + 1 and page.get_by_test_id('tv-sort-attesa').count() == 1)
            check('Elenco: la riga breve dell\'attesa (data, task, condizione) e «—» per chi non aspetta',
                  row('Data lontana Gamma').get_by_test_id('tv-attesa').locator('.attesa-line-text').inner_text().strip() == futuro_breve
                  and 'dopo «Rilascio Alfa»' in row('Uscita Beta').get_by_test_id('tv-attesa').inner_text()
                  and 'dopo il via libera del legale' in row('Condizione Delta').get_by_test_id('tv-attesa').inner_text()
                  and row('Senza attese Zeta').locator('td.tv-attesa').inner_text().strip() == '—')
            page.get_by_test_id('tv-sort-attesa').click()
            order = page.get_by_test_id('tv-row').locator('.tv-title a').all_inner_texts()
            pos = [order.index(t) for t in ['Condizione Delta', 'Uscita Beta', 'Data lontana Gamma', 'Senza attese Zeta']]
            check('Elenco: «Attesa» ordina (condizioni, task, date, vuoti) e si inverte',
                  pos == sorted(pos) or pos == sorted(pos, reverse=True))
            contrast(page, 'Elenco con la colonna Attesa')
            page.screenshot(path=str(OUT / 'attese-elenco-1280.png'), full_page=True)
            to_board(page)

            # «È pronto» su una condizione: il task passa in «Pronti» e nella seconda riga.
            open_task(page, 'Condizione Delta')
            box = page.get_by_test_id('attese-box')
            row0 = box.get_by_test_id('attesa-row')
            check('dettaglio: il riquadro «Attese», una condizione in attesa con «È pronto» e ✕',
                  appears(box) and row0.count() == 1 and row0.get_attribute('data-stato') == 'in-attesa'
                  and box.get_by_test_id('attesa-pronta').count() == 1 and box.get_by_test_id('attesa-togli').count() == 1
                  and box.get_by_test_id('attesa-aggiungi').count() == 1)
            contrast(page, 'dettaglio con attese')
            page.screenshot(path=str(OUT / 'attese-dettaglio-1280.png'), full_page=True)
            box.get_by_test_id('attesa-pronta').click()
            check('«È pronto»: la riga diventa soddisfatta, senza più «È pronto», con chi l\'ha segnata',
                  appears(box.locator('[data-testid=attesa-row][data-stato=soddisfatta]'))
                  and box.get_by_test_id('attesa-pronta').count() == 0 and 'Segnata pronta da Alessandro' in box.inner_text())
            delta = task_api('Condizione Delta')
            check('«È pronto»: il task è pronto, prontoDa valorizzato, la scrittura ricorda chi e quando',
                  delta['pronto'] is True and isinstance(delta['prontoDa'], int) and delta['prontoDa'] > 0
                  and delta['attese'][0]['fatta']['da'] == 'Alessandro')
            to_board(page)
            pronto = page.get_by_test_id('backlog-pronti').get_by_test_id('task-card').filter(has_text='Condizione Delta')
            check('dopo «È pronto» il task sta in «Pronti» col chip «Pronto» e senza riga d\'attesa',
                  appears(pronto) and pronto.get_by_test_id('card-pronto').count() == 1 and pronto.get_by_test_id('card-attesa').count() == 0)
            strip = page.get_by_test_id('inbox-pronti')
            check('la seconda riga: «1 task pronto da avviare · Condizione Delta», con «Vedi»',
                  appears(strip) and '1 task pronto da avviare' in strip.inner_text() and 'Condizione Delta' in strip.inner_text()
                  and page.get_by_test_id('inbox-pronti-open').get_attribute('href').endswith('/tasks/' + delta['id']))
            contrast(page, 'bacheca con la riga dei task pronti')
            page.screenshot(path=str(OUT / 'attese-pronti-1280.png'), full_page=True)

            # Un task che aspetta un altro diventa pronto quando quello va in Fatto.
            page.get_by_test_id('task-link').filter(has_text=re.compile('^Rilascio Alfa$')).click()
            page.get_by_test_id('task-detail').wait_for(timeout=5000)
            page.get_by_test_id('task-confirm').wait_for(timeout=20000)
            page.get_by_test_id('task-confirm').click()
            phase(page, 'Fatto', 60000)
            to_board(page)
            beta_ready = page.get_by_test_id('backlog-pronti').get_by_test_id('task-card').filter(has_text='Uscita Beta')
            check('quando «Rilascio Alfa» va in Fatto, «Uscita Beta» passa in «Pronti» col chip «Pronto»',
                  appears(beta_ready, 15000) and beta_ready.get_by_test_id('card-pronto').count() == 1)
            check('la seconda riga ora dice «2 task pronti da avviare»',
                  appears(page.get_by_test_id('inbox-pronti').filter(has_text='2 task pronti da avviare')))
            # Epsilon aspettava Alfa, la data e la condizione: ora manca poco meno.
            check('«Condizione lunga Epsilon» aspetta ancora (le altre due sono «+1»)',
                  epsilon.count() == 1 and epsilon.get_by_test_id('card-attesa').locator('.attesa-line-more').inner_text().strip() == '+1')

            # Aggiungere e togliere attese dal dettaglio (un task senza attese).
            open_task(page, 'Senza attese Zeta')
            box = page.get_by_test_id('attese-box')
            rows_n = lambda: box.get_by_test_id('attesa-row').count()
            check('un task senza attese: «Nessuna attesa: il task si può avviare quando vuoi.»',
                  appears(box.get_by_test_id('attese-empty')) and rows_n() == 0)
            box.get_by_test_id('attesa-tipo').select_option('condizione')
            box.get_by_test_id('attesa-testo').fill('dopo il collaudo')
            box.get_by_test_id('attesa-aggiungi').click()
            check('«Aggiungi attesa»: una condizione, si salva subito e il campo si vuota',
                  appears(box.locator('[data-testid=attesa-row][data-stato=in-attesa]')) and rows_n() == 1
                  and box.get_by_test_id('attese-empty').count() == 0
                  and [a['testo'] for a in task_api('Senza attese Zeta')['attese']] == ['dopo il collaudo']
                  and box.get_by_test_id('attesa-testo').input_value() == '')
            box.get_by_test_id('attesa-tipo').select_option('data')
            box.get_by_test_id('attesa-data').fill(futuro_iso)
            box.get_by_test_id('attesa-aggiungi').click()
            page.wait_for_function("() => document.querySelectorAll('[data-testid=attese-box] [data-testid=attesa-row]').length === 2")
            box.get_by_test_id('attesa-tipo').select_option('task')
            box.get_by_test_id('attesa-task').locator('option', has_text='Rilascio Alfa').wait_for(state='attached', timeout=5000)
            names = box.get_by_test_id('attesa-task').locator('option').all_inner_texts()
            check('la tendina dei task: titolo e fase, senza il task stesso',
                  'Rilascio Alfa (Fatto)' in names and 'Condizione Delta (Backlog)' in names and not any('Senza attese Zeta' in n for n in names))
            box.get_by_test_id('attesa-task').select_option(label='Rilascio Alfa (Fatto)')
            box.get_by_test_id('attesa-aggiungi').click()
            page.wait_for_function("() => document.querySelectorAll('[data-testid=attese-box] [data-testid=attesa-row]').length === 3")
            zeta_api = task_api('Senza attese Zeta')
            check('tre attese: condizione e data in attesa, il task già in Fatto soddisfatto, link al task',
                  [a['tipo'] for a in zeta_api['attese']] == ['condizione', 'data', 'task']
                  and [a['soddisfatta'] for a in zeta_api['attese']] == [False, False, True]
                  and box.locator('[data-testid=attesa-row][data-stato=soddisfatta]').count() == 1
                  and box.get_by_test_id('attesa-task-link').get_attribute('href').endswith('/tasks/' + alfa['id'])
                  and zeta_api['pronto'] is False)
            box.get_by_test_id('attesa-togli').first.click()
            page.wait_for_function("() => document.querySelectorAll('[data-testid=attese-box] [data-testid=attesa-row]').length === 2")
            check('✕ toglie l\'attesa e la toglie dal task', [a['tipo'] for a in task_api('Senza attese Zeta')['attese']] == ['data', 'task'])
            for _ in range(2):
                n = rows_n()
                box.get_by_test_id('attesa-togli').first.click()
                page.wait_for_function("n => document.querySelectorAll('[data-testid=attese-box] [data-testid=attesa-row]').length === n - 1", arg=n)
            check('tolte tutte: di nuovo «Nessuna attesa» e il task è pronto da sempre',
                  appears(box.get_by_test_id('attese-empty')) and task_api('Senza attese Zeta')['attese'] == [])
            to_board(page)

            # Spostare un task che aspetta chiede conferma.
            gamma = card(page, 'Data lontana Gamma')
            gamma.get_by_test_id('card-move').click()
            dialog = page.get_by_test_id('move-attese-confirm')
            told = dialog.inner_text() if appears(dialog) else ''
            check('«Sposta in Da fare» su un task che aspetta: la conferma, con le attese e «Avviarlo lo stesso?»',
                  dialog.is_visible() and 'Data lontana Gamma' in told and 'Questo task aspetta ancora' in told
                  and futuro_breve in told and 'Avviarlo lo stesso?' in told
                  and dialog.get_by_test_id('move-attese-ok').is_visible() and dialog.get_by_test_id('move-attese-annulla').is_visible())
            contrast(page, 'la conferma prima di avviare', '[data-testid=move-attese-confirm]')
            page.screenshot(path=str(OUT / 'attese-conferma-1280.png'))
            page.keyboard.press('Escape')
            check('Esc chiude la conferma e non sposta il task',
                  vanishes(dialog) and task_api('Data lontana Gamma')['fase'] == 'backlog'
                  and page.get_by_test_id('backlog-in-attesa').get_by_test_id('task-card').filter(has_text='Data lontana Gamma').count() == 1)
            gamma.get_by_test_id('card-move').click()
            dialog.get_by_test_id('move-attese-annulla').click()
            page.wait_for_timeout(500)
            check('«Annulla» lascia il task nel Backlog, in «In attesa»',
                  vanishes(dialog) and task_api('Data lontana Gamma')['fase'] == 'backlog'
                  and page.get_by_test_id('backlog-in-attesa').get_by_test_id('task-card').filter(has_text='Data lontana Gamma').count() == 1)
            pronto = card(page, 'Condizione Delta')
            pronto.get_by_test_id('card-move').click()
            page.wait_for_timeout(500)
            check('un task pronto si sposta senza conferma',
                  page.get_by_test_id('move-attese-confirm').count() == 0 and task_api('Condizione Delta')['fase'] == 'da-fare')
            gamma.get_by_test_id('card-move').click()
            dialog.get_by_test_id('move-attese-ok').click()
            page.wait_for_timeout(800)
            check('«Avvia lo stesso» sposta il task in Da fare',
                  vanishes(dialog) and task_api('Data lontana Gamma')['fase'] == 'da-fare'
                  and page.get_by_test_id('column-da-fare').get_by_test_id('task-card').filter(has_text='Data lontana Gamma').count() == 1)
            # Fuori dal Backlog la riga d'attesa e il chip non ci sono più.
            check('fuori dal Backlog né riga d\'attesa né chip «Pronto»',
                  card(page, 'Data lontana Gamma').get_by_test_id('card-attesa').count() == 0
                  and card(page, 'Data lontana Gamma').get_by_test_id('card-pronto').count() == 0)

            # «Nuovo task» con le attese: Invio nel campo le aggiunge, non crea il task.
            page.get_by_test_id('new-task').click()
            nuovo = page.get_by_test_id('new-dialog')
            nuovo.get_by_test_id('task-titolo').fill('Nuovo con attese Eta')
            fields = nuovo.get_by_test_id('attese-fields')
            check('«Nuovo task»: la sezione «Attese» con il suo modulo', appears(fields) and fields.get_by_test_id('attesa-aggiungi').is_visible())
            before = len(api_get(page, '/api/orgs/qrevely/tasks'))
            fields.get_by_test_id('attesa-data').fill(futuro_iso)
            fields.get_by_test_id('attesa-data').press('Enter')
            page.wait_for_timeout(500)
            check('Invio nel campo della data aggiunge l\'attesa e non crea il task',
                  nuovo.get_by_test_id('attesa-row').count() == 1 and nuovo.is_visible()
                  and len(api_get(page, '/api/orgs/qrevely/tasks')) == before)
            fields.get_by_test_id('attesa-tipo').select_option('condizione')
            fields.get_by_test_id('attesa-testo').fill('dopo la riunione di giovedì')
            fields.get_by_test_id('attesa-testo').press('Enter')
            page.wait_for_timeout(500)
            check('Invio nel campo del testo aggiunge la condizione e non crea il task',
                  nuovo.get_by_test_id('attesa-row').count() == 2 and nuovo.is_visible()
                  and len(api_get(page, '/api/orgs/qrevely/tasks')) == before
                  and fields.get_by_test_id('attesa-testo').input_value() == '')
            contrast(page, '«Nuovo task» con le attese', '[data-testid=new-dialog]')
            page.screenshot(path=str(OUT / 'attese-nuovo-1280.png'))
            nuovo.get_by_test_id('attesa-togli').first.click()
            check('✕ toglie l\'attesa dalla bozza', nuovo.get_by_test_id('attesa-row').count() == 1)
            nuovo.locator('button[type=submit]').click()
            nuovo.wait_for(state='hidden', timeout=5000)
            eta = page.get_by_test_id('backlog-in-attesa').get_by_test_id('task-card').filter(has_text='Nuovo con attese Eta')
            check('«Crea» manda le attese: il task nasce in «In attesa» con la sua condizione',
                  appears(eta) and 'dopo la riunione di giovedì' in eta.get_by_test_id('card-attesa').inner_text()
                  and [a['tipo'] for a in task_api('Nuovo con attese Eta')['attese']] == ['condizione'])
            epsilon_api = task_api('Condizione lunga Epsilon')
            ATTESE_LETTORE = {'task': epsilon_api['id'], 'attesa': epsilon_api['attese'][0]['id']}

            # Telefono (390 px): bacheca, dettaglio, conferma, Elenco e «Nuovo task».
            page.set_viewport_size({'width': 390, 'height': 844})
            page.goto(f'{URL}/o/qrevely/tasks')
            page.get_by_test_id('column-da-fare').wait_for(timeout=10000)
            page.wait_for_timeout(300)
            card_e = page.get_by_test_id('backlog-in-attesa').get_by_test_id('task-card').filter(has_text='Condizione lunga Epsilon')
            line = card_e.get_by_test_id('card-attesa')
            geo = page.evaluate("""([c, l]) => { const card = document.querySelector(c), line = card.querySelector(l);
                const text = line.querySelector('.attesa-line-text');
                return { wide: document.documentElement.scrollWidth > 390, inside: line.getBoundingClientRect().right <= card.getBoundingClientRect().right + 0.5,
                         cut: text.scrollWidth > text.clientWidth, ellipsis: getComputedStyle(text).textOverflow, shown: text.getBoundingClientRect().width }; }""",
                ['[data-testid=backlog-in-attesa] [data-testid=task-card]:has([data-testid=card-attesa] .attesa-line-more)', '[data-testid=card-attesa]'])
            check('a 390 la condizione lunga si accorcia con i puntini dentro la scheda, senza scorrimento di lato',
                  not geo['wide'] and geo['inside'] and geo['cut'] and geo['ellipsis'] == 'ellipsis')
            small = page.evaluate("""() => [...document.querySelectorAll('[data-testid=inbox-pronti-open], [data-testid=backlog-in-attesa] [data-testid=card-move], [data-testid=backlog-pronti] [data-testid=card-move]')]
                .filter(e => e.getBoundingClientRect().height < 44).map(e => e.dataset.testid)""")
            check('a 390 «Vedi» dei task pronti e «Sposta in Da fare» dei task in attesa: alti almeno 44 px, niente scorrimento di lato',
                  not small and not page.evaluate('document.documentElement.scrollWidth > 390'))
            if small: print(small[:5])
            contrast(page, 'bacheca con le attese a 390')
            page.screenshot(path=str(OUT / 'attese-board-390.png'), full_page=True)

            card_e.get_by_test_id('card-move').click()
            dialog = page.get_by_test_id('move-attese-confirm')
            appears(dialog)
            phone_ok(page, 'la conferma prima di avviare', '[data-testid=move-attese-confirm]')
            contrast(page, 'la conferma a 390', '[data-testid=move-attese-confirm]')
            page.screenshot(path=str(OUT / 'attese-conferma-390.png'))
            page.keyboard.press('Escape')
            check('a 390 Esc chiude la conferma e non sposta il task', vanishes(dialog) and task_api('Condizione lunga Epsilon')['fase'] == 'backlog')

            open_task(page, 'Condizione lunga Epsilon')
            box = page.get_by_test_id('attese-box')
            appears(box)
            phone_ok(page, 'dettaglio con le attese', '[data-testid=attese-box]')
            tall = page.evaluate("""() => [...document.querySelectorAll('[data-testid=attesa-pronta], [data-testid=attesa-togli], [data-testid=attesa-aggiungi], [data-testid=attesa-tipo], [data-testid=attesa-testo]')]
                .map(e => e.getBoundingClientRect().height)""")
            check('a 390 «È pronto», ✕, «Aggiungi attesa» e i campi: alti almeno 44 px', len(tall) >= 4 and min(tall) >= 44)
            check('a 390 il testo lungo del dettaglio va a capo dentro il riquadro, senza scorrimento di lato',
                  page.evaluate("() => { const b = document.querySelector('[data-testid=attese-box]').getBoundingClientRect(); return document.documentElement.scrollWidth <= 390 && b.right <= 390.5; }"))
            contrast(page, 'dettaglio con le attese a 390')
            page.screenshot(path=str(OUT / 'attese-dettaglio-390.png'), full_page=True)

            page.goto(f'{URL}/o/qrevely/tasks?vista=elenco')
            page.get_by_test_id('task-list-view').wait_for(timeout=10000)
            page.wait_for_timeout(300)
            sizes = page.evaluate("""() => { const b = document.querySelector('[data-testid=task-list-view]');
                return { page: document.documentElement.scrollWidth, boxScroll: b.scrollWidth, boxWidth: b.clientWidth, overflow: getComputedStyle(b).overflowX,
                         table: b.querySelector('table').getBoundingClientRect().width }; }""")
            ok_sizes = sizes['page'] <= 390 and sizes['boxScroll'] > sizes['boxWidth'] and sizes['overflow'] in ('auto', 'scroll') and sizes['table'] >= 880
            check('a 390 l\'Elenco scorre dentro il suo riquadro (tabella larga almeno 880 px), la pagina no', ok_sizes)
            if not ok_sizes:
                print(sizes, page.evaluate("""() => [...document.querySelectorAll('body *')].filter(e => !e.closest('.tv-table-box') && e.getBoundingClientRect().right > 391)
                    .slice(0, 8).map(e => e.tagName + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().right))"""))
            contrast(page, 'Elenco con la colonna Attesa a 390')
            page.screenshot(path=str(OUT / 'attese-elenco-390.png'), full_page=True)

            page.goto(f'{URL}/o/qrevely/tasks')
            page.get_by_test_id('column-da-fare').wait_for(timeout=10000)
            page.get_by_test_id('new-task').click()
            nuovo = page.get_by_test_id('new-dialog')
            appears(nuovo.get_by_test_id('attese-fields'))
            nuovo.get_by_test_id('attesa-data').fill(futuro_iso)
            nuovo.get_by_test_id('attesa-aggiungi').click()
            appears(nuovo.get_by_test_id('attesa-row'))
            small = page.evaluate("""() => [...document.querySelectorAll('[data-testid=new-dialog] [data-testid=attese-fields] :is(input, select, button, a)')]
                .filter(e => e.getBoundingClientRect().height < 44).map(e => e.dataset.testid)""")
            check('a 390 la sezione «Attese» del «Nuovo task»: campi e pulsanti alti almeno 44 px, niente scorrimento di lato',
                  not small and not page.evaluate('document.documentElement.scrollWidth > 390'))
            if small: print(small[:5])
            contrast(page, '«Nuovo task» con le attese a 390', '[data-testid=new-dialog]')
            page.screenshot(path=str(OUT / 'attese-nuovo-390.png'))
            page.keyboard.press('Escape')
        except Exception as error:
            broken('attese dei task', error)
        page.set_viewport_size({'width': 1280, 'height': 800})
        page.goto(f'{URL}/o/qrevely/tasks')
        page.get_by_test_id('column-da-fare').wait_for(timeout=10000)

        # Le AI collegate: Claude e GPT (Codex). La scheda «AI collegate» di
        # Impostazioni, «usabile» acceso e spento, il modulo del dipendente con
        # le due AI, un dipendente GPT creato dal modulo e il suo giro che passa
        # dal Codex finto, il recinto non verificato che ferma i giri, il comando
        # dell'accesso con un percorso con gli spazi, la verifica del recinto
        # del proprietario (con lo script finto) e i 390 px. Il Codex è
        # `codex-finto.sh` (che chiama test/fixtures/codex-finto.mjs) e un esito
        # finto del recinto in <dati>/fornitori: mai il Codex vero.
        ai_posted = {}

        def ai_call(method, url, body=None):
            return page.evaluate("""async ([method, url, body]) => {
                const r = await fetch(url, {method, headers: {'Content-Type': 'application/json'},
                    ...(body === null ? {} : {body: JSON.stringify(body)})});
                return {status: r.status, body: await r.json().catch(() => null)};
            }""", [method, url, body])

        def ai_scheda(id):
            return page.locator(f'[data-testid=ai-fornitore][data-id={id}]')

        def ai_page(wait_codex=True):
            """Apre «AI collegate» e aspetta le due schede (i programmi rispondono dopo un po')."""
            page.goto(f'{URL}/o/qrevely/ai')
            page.get_by_test_id('ai-fornitore').nth(1).wait_for(timeout=30000)
            if wait_codex:
                appears(ai_scheda('codex').get_by_test_id('ai-recinto'), 10000)

        def ai_form(url=f'{URL}/o/qrevely/new-agent'):
            """Il modulo del dipendente, con le AI già lette (l'opzione GPT arriva dopo)."""
            page.goto(url)
            form = page.get_by_test_id('agent-form')
            form.get_by_test_id('agent-fornitore').wait_for(timeout=10000)
            page.wait_for_timeout(1500)
            return form

        def ai_options(form):
            return form.get_by_test_id('agent-fornitore').locator('option').evaluate_all('els => els.map(e => e.value)')

        def ai_model_values(form):
            return form.get_by_test_id('agent-modello').locator('option').evaluate_all('els => els.map(e => e.value)')

        def ai_recinto_file():
            return json.loads(ESITO_CODEX.read_text())

        MESSAGGIO_RECINTO = 'Il recinto di Codex non è verificato per questa versione: rifai la verifica in Impostazioni → AI collegate'
        PERMESSI_OFF = {'ricerca': False, 'letturaWeb': False, 'domini': [], 'browser': {'attivo': False, 'siti': []},
                        'cartelle': [], 'sitiLocali': [], 'credenziali': [], 'pubblicazioni': False}
        errors_prima_ai = len(errors)

        # La scheda: i due programmi, i loro stati, la versione, l'accesso, i modelli, il percorso da leggere.
        try:
            page.set_viewport_size({'width': 1280, 'height': 800})
            open_tab(page, 'nav-settings', 'ai')
            page.get_by_test_id('ai-page').wait_for(timeout=10000)
            page.get_by_test_id('ai-fornitore').nth(1).wait_for(timeout=30000)
            appears(ai_scheda('codex').get_by_test_id('ai-recinto'), 10000)
            check('«AI collegate» è una scheda di Impostazioni, accesa insieme a Impostazioni nella sidebar',
                  page.url == f'{URL}/o/qrevely/ai' and page.locator('h1').inner_text() == 'Impostazioni'
                  and tabs_state(page) == (['Generali', 'Azienda', 'Persone', 'AI collegate'], ['AI collegate'])
                  and 'active' in page.get_by_test_id('nav-settings').get_attribute('class'))
            claude, codex = ai_scheda('claude'), ai_scheda('codex')
            check('«AI collegate»: due schede, Claude e GPT',
                  page.get_by_test_id('ai-fornitore').evaluate_all('els => els.map(e => e.dataset.id)') == ['claude', 'codex']
                  and claude.locator('h2').inner_text() == 'Claude' and codex.locator('h2').inner_text() == 'GPT')
            models = api_get(page, '/api/models')
            check('Claude: «Collegato», versione, accesso fatto, i suoi modelli, il percorso del programma',
                  claude.get_by_test_id('ai-stato').inner_text() == 'Collegato'
                  and claude.get_by_test_id('ai-versione').inner_text() == 'Claude Code 2.1.50'
                  and claude.get_by_test_id('ai-accesso').inner_text() == 'Fatto'
                  and claude.get_by_test_id('ai-modelli').inner_text() == ', '.join(m['label'] for m in models)
                  and claude.get_by_test_id('ai-programma').inner_text() == str(CLAUDE))
            check('GPT: «Collegato», Codex 0.170.0, accesso fatto, i modelli visibili del suo elenco, il percorso del programma',
                  codex.get_by_test_id('ai-stato').inner_text() == 'Collegato'
                  and codex.get_by_test_id('ai-versione').inner_text() == f'Codex {CODEX_VERSIONE}'
                  and codex.get_by_test_id('ai-accesso').inner_text() == 'Fatto'
                  and codex.get_by_test_id('ai-modelli').inner_text() == 'GPT-6.2-Sol, GPT-6-Luna'
                  and codex.get_by_test_id('ai-programma').inner_text() == str(CODEX))
            check('il percorso del programma si legge soltanto: nessun campo di testo, rimanda alle impostazioni dell\'app per Mac',
                  page.locator('[data-testid=ai-page] input:not([type=checkbox])').count() == 0
                  and 'CODEX_BIN' in codex.inner_text() and 'CLAUDE_BIN' in claude.inner_text())
            check('Claude è usabile, GPT spento di base: «Spenta per i dipendenti» con la spiegazione',
                  claude.get_by_test_id('ai-usabile').is_checked() and 'Usabile dai dipendenti' in claude.get_by_test_id('ai-usabile-box').inner_text()
                  and not codex.get_by_test_id('ai-usabile').is_checked()
                  and 'Spenta per i dipendenti' in codex.get_by_test_id('ai-usabile-box').inner_text()
                  and codex.get_by_test_id('ai-spenta').count() == 1 and claude.get_by_test_id('ai-spenta').count() == 0)
            recinto = codex.get_by_test_id('ai-recinto')
            check('GPT: il recinto è «Passata» per Codex 0.170.0, con i permessi spenti; Claude non ha il recinto',
                  recinto.get_attribute('data-esito') == 'ok' and recinto.get_by_test_id('ai-recinto-esito').inner_text() == 'Passata'
                  and 'Per Codex 0.170.0' in recinto.inner_text()
                  and recinto.get_by_test_id('ai-recinto-non-applicati').inner_text() == 'Con GPT restano spenti: Ricerca sul web, Lettura di pagine web.'
                  and claude.get_by_test_id('ai-recinto').count() == 0)
            check('il proprietario vede «Verifica il recinto», acceso',
                  recinto.get_by_test_id('ai-verifica-recinto').is_visible() and recinto.get_by_test_id('ai-verifica-recinto').is_enabled()
                  and recinto.get_by_test_id('ai-verifica-recinto').inner_text() == 'Verifica il recinto')
            api_ai = {f['id']: f for f in api_get(page, '/api/orgs/qrevely/fornitori')}
            check('l\'API delle AI: i due fornitori, il recinto solo per GPT, GPT spento',
                  list(api_ai) == ['claude', 'codex'] and api_ai['codex']['usabile'] is False and api_ai['claude']['usabile'] is True
                  and api_ai['codex']['recinto']['ok'] is True and api_ai['codex']['recinto']['permessiNonApplicati'] == ['ricerca', 'letturaWeb']
                  and 'recinto' not in api_ai['claude'] and api_ai['codex']['programma'] == str(CODEX))
            # «Verifica» rilegge i programmi, e basta: nessuna quota spesa.
            with page.expect_response(lambda r: r.url.endswith('/api/orgs/qrevely/fornitori') and r.request.method == 'GET') as reread:
                codex.get_by_test_id('ai-verifica').click()
            check('«Verifica» rilegge i programmi (200) e il pulsante torna com\'era',
                  reread.value.status == 200 and appears(codex.get_by_test_id('ai-verifica').filter(has_text=re.compile(r'^\s*Verifica\s*$')), 15000))
            contrast(page, '«AI collegate»', '[data-testid=ai-page]')
            page.screenshot(path=str(OUT / 'ai-collegate.png'), full_page=True)
        except Exception as error:
            broken('«AI collegate»: le due schede', error)

        # GPT spento: il modulo non lo offre e il server rifiuta un dipendente GPT.
        try:
            form = ai_form()
            check('GPT spento: il modulo offre solo Claude e nessun avviso',
                  ai_options(form) == ['claude'] and form.get_by_test_id('agent-fornitore-avviso').count() == 0)
            refused = ai_call('POST', '/api/orgs/qrevely/agents', {'nome': 'Gina', 'ruolo': 'x', 'istruzioni': 'y', 'fornitore': 'codex',
                                                                    'modello': 'gpt-6-luna', 'permessi': PERMESSI_OFF})
            check('GPT spento: creare un dipendente GPT dall\'API è rifiutato (400) con il messaggio',
                  refused['status'] == 400 and 'GPT non è attivo per questa organizzazione: attivalo in Impostazioni → AI collegate' in refused['body']['error'])
        except Exception as error:
            broken('GPT spento: il modulo', error)

        # «Usabile» acceso da «AI collegate»: il server lo ricorda e il modulo offre GPT.
        try:
            ai_page()
            codex = ai_scheda('codex')
            codex.get_by_test_id('ai-usabile').evaluate("e => e.scrollIntoView({block: 'center'})")
            with page.expect_response(lambda r: r.url.endswith('/fornitori/codex') and r.request.method == 'PUT') as put:
                codex.get_by_test_id('ai-usabile').check(force=True)
            check('«Usabile» acceso per GPT: PUT {usabile: true} (200), «Usabile dai dipendenti», senza «Spenta»',
                  put.value.status == 200 and put.value.request.post_data_json == {'usabile': True}
                  and appears(codex.get_by_test_id('ai-usabile-box').filter(has_text='Usabile dai dipendenti'))
                  and codex.get_by_test_id('ai-spenta').count() == 0)
            page.wait_for_timeout(1500)
            ai_page()
            check('GPT usabile: lo ricorda il server e la pagina ricaricata',
                  ai_scheda('codex').get_by_test_id('ai-usabile').is_checked()
                  and {f['id']: f['usabile'] for f in api_get(page, '/api/orgs/qrevely/fornitori')} == {'claude': True, 'codex': True})
        except Exception as error:
            broken('«Usabile» acceso per GPT', error)

        # Il modulo con le due AI: Claude → GPT → Claude ritrova i campi e non manda campi in più.
        try:
            form = ai_form()
            form.get_by_test_id('agent-fornitore').locator('option[value=codex]').wait_for(state='attached', timeout=15000)
            check('GPT acceso: il modulo offre Claude e GPT, parte da Claude, senza avviso',
                  ai_options(form) == ['claude', 'codex'] and form.get_by_test_id('agent-fornitore').input_value() == 'claude'
                  and form.get_by_test_id('agent-fornitore').locator('option').all_inner_texts() == ['Claude', 'GPT']
                  and form.get_by_test_id('agent-fornitore-avviso').count() == 0)
            form.get_by_test_id('agent-nome').fill('Teo')
            form.get_by_test_id('agent-ruolo').fill('Prove')
            form.get_by_test_id('agent-istruzioni').fill('Sei Teo, fai prove.')
            form.locator('input[name=plugin][value=plugin-finto]').check()
            form.get_by_label('bozze', exact=True).check()
            form.get_by_test_id('perm-ricerca').check(force=True)
            claude_models = ai_model_values(form)
            form.get_by_test_id('agent-modello').select_option(claude_models[1])
            form.get_by_test_id('agent-fornitore').select_option('codex')
            permessi = form.get_by_test_id('agent-permessi')
            check('passando a GPT: niente plugin né skill (al loro posto la spiegazione), lo sviluppo e Ricerca/Lettura spenti e disabilitati con la nota',
                  form.get_by_test_id('agent-plugins').count() == 0 and form.get_by_test_id('agent-skills').count() == 0
                  and 'Con GPT plugin e skill di Claude non si usano' in form.get_by_test_id('agent-plugins-gpt').inner_text()
                  and form.get_by_test_id('agent-sviluppo').is_disabled() and not form.get_by_test_id('agent-sviluppo').is_checked()
                  and 'Lo sviluppo per ora è solo con Claude' in permessi.inner_text()
                  and all(form.get_by_test_id(t).is_disabled() and not form.get_by_test_id(t).is_checked() for t in ['perm-ricerca', 'perm-lettura'])
                  and form.get_by_test_id('perm-browser').is_enabled()
                  and permessi.inner_text().count('Non disponibile con GPT') == 2)
            check('passando a GPT: il modello riparte da «Scegli un modello» con l\'elenco di GPT e «Altro…»; il modello di Claude non c\'è più',
                  ai_model_values(form) == ['', 'gpt-6.2-sol', 'gpt-6-luna', '__altro__'] and form.get_by_test_id('agent-modello').input_value() == ''
                  and form.get_by_test_id('agent-modello').locator('option').all_inner_texts()[:3] == ['Scegli un modello', 'GPT-6.2-Sol', 'GPT-6-Luna'])
            form.get_by_test_id('agent-fornitore').select_option('claude')
            check('tornando a Claude: plugin, skill e Ricerca come prima, il modello da scegliere di nuovo',
                  form.locator('input[name=plugin][value=plugin-finto]').is_checked() and form.get_by_label('bozze', exact=True).is_checked()
                  and form.get_by_test_id('perm-ricerca').is_enabled() and form.get_by_test_id('perm-ricerca').is_checked()
                  and form.get_by_test_id('agent-sviluppo').is_enabled()
                  and form.get_by_test_id('agent-modello').input_value() == '' and ai_model_values(form) == claude_models)
            with page.expect_request(lambda r: r.method == 'POST' and r.url.endswith('/api/orgs/qrevely/agents')) as posted:
                form.get_by_role('button', name='Salva dipendente').click()
            form.wait_for(state='hidden', timeout=5000)
            body = posted.value.post_data_json
            check('Claude → GPT → Claude: la richiesta è quella di un dipendente Claude, senza campi di GPT in più',
                  sorted(body) == sorted(['nome', 'ruolo', 'istruzioni', 'fornitore', 'plugins', 'skill', 'modello', 'sviluppo',
                                          'rispondeA', 'avviaDaSe', 'permessi', 'attivo'])
                  and body['fornitore'] == 'claude' and body['plugins'] == ['plugin-finto'] and len(body['skill']) == 1
                  and body['modello'] == '' and body['sviluppo'] is False and body['permessi']['ricerca'] is True)
            teo = api_get(page, '/api/orgs/qrevely/agents/Teo')
            check('Teo salvato come dipendente Claude, con il suo plugin e la ricerca accesa',
                  teo['fornitore'] == 'claude' and teo['plugins'] == ['plugin-finto'] and teo['permessi']['ricerca'] is True and teo['modello'] == '')
            ai_call('DELETE', '/api/orgs/qrevely/agents/Teo')
        except Exception as error:
            broken('il modulo: Claude → GPT → Claude', error)

        # Un dipendente GPT dal modulo: il modello obbligatorio, «Altro…» controllato dal server, poi dall'elenco.
        try:
            form = ai_form()
            form.get_by_test_id('agent-fornitore').locator('option[value=codex]').wait_for(state='attached', timeout=15000)
            form.get_by_test_id('agent-nome').fill('Gina')
            form.get_by_test_id('agent-ruolo').fill('Ricerche con GPT')
            form.get_by_test_id('agent-istruzioni').fill('Sei Gina, fai ricerche.')
            form.get_by_test_id('agent-fornitore').select_option('codex')
            form.get_by_role('button', name='Salva dipendente').click()
            errors_box = page.get_by_test_id('form-errors')
            errors_box.wait_for(timeout=5000)
            check('GPT senza un modello: il server chiede «Scegli il modello per GPT» e il modulo resta', 'Scegli il modello per GPT' in errors_box.inner_text()
                  and form.is_visible())
            form.get_by_test_id('agent-modello').select_option(label='Altro…')
            form.get_by_test_id('agent-modello-altro').fill('-m')
            form.get_by_role('button', name='Salva dipendente').click()
            page.get_by_test_id('form-errors').filter(has_text='Modello non valido').wait_for(timeout=5000)
            check('«Altro…» con «-m»: «Modello non valido» (non diventa un\'opzione di codex) e il modulo resta', form.is_visible())
            form.get_by_test_id('agent-modello').select_option('gpt-6-luna')
            check('scelto il modello dall\'elenco, il campo «Altro…» sparisce', form.get_by_test_id('agent-modello-altro').count() == 0
                  and form.get_by_test_id('agent-modello').input_value() == 'gpt-6-luna')
            check('nessun avviso per GPT: il recinto è passato', form.get_by_test_id('agent-fornitore-avviso').count() == 0)
            page.set_viewport_size({'width': 390, 'height': 800})
            phone_ok(page, 'modulo di un dipendente GPT', '[data-testid=agent-form]')
            contrast(page, 'modulo di un dipendente GPT a 390', '[data-testid=agent-form]')
            page.screenshot(path=str(OUT / 'gpt-modulo-390.png'), full_page=True)
            page.set_viewport_size({'width': 1280, 'height': 800})
            with page.expect_request(lambda r: r.method == 'POST' and r.url.endswith('/api/orgs/qrevely/agents')) as posted:
                form.get_by_role('button', name='Salva dipendente').click()
            form.wait_for(state='hidden', timeout=5000)
            body = posted.value.post_data_json
            ai_posted['gina'] = body
            check('Gina: la richiesta ha fornitore codex, il modello, nessun plugin né skill, niente sviluppo, ricerca e lettura spente',
                  body['fornitore'] == 'codex' and body['modello'] == 'gpt-6-luna' and body['plugins'] == [] and body['skill'] == []
                  and body['sviluppo'] is False and body['permessi'] == PERMESSI_OFF)
            gina = api_get(page, '/api/orgs/qrevely/agents/Gina')
            check('Gina salvata come dipendente GPT: modello, nessun plugin, permessi spenti',
                  gina['fornitore'] == 'codex' and gina['modello'] == 'gpt-6-luna' and gina['plugins'] == [] and gina['sviluppo'] is False
                  and gina['permessi'] == PERMESSI_OFF)
        except Exception as error:
            broken('un dipendente GPT dal modulo', error)

        # La pagina di Gina e quella di Sofia: l'AI, il sottotitolo di sempre per Claude.
        try:
            page.goto(f'{URL}/o/qrevely/agents/Gina')
            page.get_by_test_id('agent-ai').wait_for(timeout=10000)
            appears(page.get_by_test_id('agent-ai').filter(has_text=re.compile('GPT-6-Luna')), 10000)
            check('pagina di Gina: «AI: GPT · GPT-6-Luna», il sottotitolo è solo il ruolo, nessun avviso',
                  page.get_by_test_id('agent-ai').inner_text() == 'AI: GPT · GPT-6-Luna' and page.get_by_test_id('agent-ai').get_attribute('data-fornitore') == 'codex'
                  and page.get_by_test_id('agent-sub').inner_text() == 'Ricerche con GPT' and page.get_by_test_id('agent-ai-avviso').count() == 0)
            page.goto(f'{URL}/o/qrevely/agents/Sofia')
            page.get_by_test_id('agent-ai').wait_for(timeout=10000)
            check('pagina di Sofia: «AI: Claude · …», il sottotitolo di prima',
                  page.get_by_test_id('agent-ai').inner_text().startswith('AI: Claude · ') and page.get_by_test_id('agent-ai').get_attribute('data-fornitore') == 'claude'
                  and page.get_by_test_id('agent-sub').inner_text().startswith('SEO e GEO'))
        except Exception as error:
            broken('la pagina di un dipendente GPT', error)

        # La modifica di Gina: Claude e di nuovo GPT ridanno il suo modello, e la richiesta non porta plugin, skill né permessi.
        try:
            form = ai_form(f'{URL}/o/qrevely/agents/Gina/edit')
            check('modifica di Gina: AI «GPT» e il suo modello',
                  form.get_by_test_id('agent-fornitore').input_value() == 'codex' and form.get_by_test_id('agent-modello').input_value() == 'gpt-6-luna'
                  and form.get_by_test_id('agent-nome').is_disabled())
            form.get_by_test_id('agent-fornitore').select_option('claude')
            check('provando Claude: il modello riparte dal predefinito e i plugin tornano da scegliere',
                  form.get_by_test_id('agent-modello').input_value() == '' and form.get_by_test_id('agent-plugins').count() == 1)
            form.get_by_test_id('agent-fornitore').select_option('codex')
            check('tornando a GPT: il suo modello di prima', form.get_by_test_id('agent-modello').input_value() == 'gpt-6-luna')
            form.get_by_test_id('agent-ruolo').fill('Ricerche e sintesi con GPT')
            with page.expect_request(lambda r: r.method == 'PUT' and r.url.endswith('/api/orgs/qrevely/agents/Gina')) as put:
                form.get_by_role('button', name='Salva dipendente').click()
            form.wait_for(state='hidden', timeout=5000)
            body = put.value.post_data_json
            check('modifica di Gina: la richiesta ha fornitore e modello, e né plugin, né skill, né permessi',
                  body['fornitore'] == 'codex' and body['modello'] == 'gpt-6-luna' and body['sviluppo'] is False
                  and 'plugins' not in body and 'skill' not in body and 'permessi' not in body
                  and api_get(page, '/api/orgs/qrevely/agents/Gina')['ruolo'] == 'Ricerche e sintesi con GPT')
        except Exception as error:
            broken('la modifica di un dipendente GPT', error)

        # Il giro di Gina passa dal Codex finto e scrive il diario; nessun costo.
        try:
            to_board(page)
            create(page, '@Gina Cerca le novità')
            open_task(page, 'Cerca le novità')
            phase(page, 'Da confermare', 40000)
            task_ai = db("SELECT id, sessioneFornitore, errore FROM tasks WHERE titolo = ?", 'Cerca le novità')[0]
            call = json.loads((DATI / 'orgs/qrevely/tasks' / task_ai[0] / 'work/codex-call.json').read_text())
            check('il giro di Gina è passato dal Codex finto: profilo ai-company, senza la configurazione dell\'utente, con il modello e la casa Codex di ai-company',
                  '--ignore-user-config' in call['args'] and '--json' in call['args'] and call['args'][call['args'].index('-m') + 1] == 'gpt-6-luna'
                  and call['codexHome'] == str(DATI / 'fornitori/codex') and call['cwd'].endswith('/work'))
            check('il giro di Gina: la sessione del task è di Codex, nessun errore', task_ai[1] == 'codex' and not task_ai[2])
            last = page.get_by_test_id('last-diary')
            appears(last.get_by_text('Giro finito'), 10000)
            check('il diario del giro GPT: il comando del Codex finto («Esegue un comando») e «Giro finito»',
                  'Esegue un comando' in last.inner_text() and 'Giro finito' in last.inner_text())
            check('la proposta di Gina arriva da proposal.json: «Cose trovate da GPT.» e il suo documento', 'Cose trovate da GPT.' in page.get_by_test_id('task-detail').inner_text()
                  and '01-gpt.md' in page.get_by_test_id('task-detail').inner_text())
            check('giro GPT senza costo: «Costo —» nel task, nessun importo', page.get_by_test_id('task-cost').count() == 0
                  and 'Costo —' in ' '.join(page.locator('.kv').first.inner_text().split()))
            runs_box = page.get_by_test_id('task-runs')
            check('un giro GPT: nel dettaglio del task un giro e «costo —», senza «$»', runs_box.inner_text() == '1')
            page.screenshot(path=str(OUT / 'gpt-giro-1280.png'), full_page=True)
            to_board(page)
            scheda_gina = card(page, 'Cerca le novità')
            appears(scheda_gina, 10000)
            check('la scheda del task GPT in Da confermare: nessun costo né «NaN»',
                  'NaN' not in scheda_gina.inner_text() and 'null' not in scheda_gina.inner_text() and '0,00' not in scheda_gina.inner_text())
            page.goto(f'{URL}/o/qrevely/agents')
            page.get_by_test_id('agent-link').first.wait_for(timeout=10000)
            gina_card = page.get_by_test_id('agent-row').filter(has_text='Gina')
            check('l\'elenco dei dipendenti: la scheda di Gina con l\'AI e senza «NaN»', appears(gina_card)
                  and 'NaN' not in gina_card.inner_text() and 'undefined' not in gina_card.inner_text())
        except Exception as error:
            broken('il giro di un dipendente GPT', error)

        # Il Codex cambia versione: il recinto «Da rifare», l'avviso e i giri GPT che si fermano; Claude no.
        try:
            (DATI / 'fake-codex-versione').write_text('0.171.0')
            ai_page()
            recinto = ai_scheda('codex').get_by_test_id('ai-recinto')
            check('Codex aggiornato a 0.171.0: «Da rifare», con il motivo, e la versione nuova nella scheda',
                  ai_scheda('codex').get_by_test_id('ai-versione').inner_text() == 'Codex 0.171.0'
                  and recinto.get_by_test_id('ai-recinto-esito').inner_text() == 'Da rifare'
                  and 'Verifica fatta per Codex 0.170.0, installato 0.171.0' in recinto.inner_text()
                  and 'non partono' in recinto.inner_text())
            form = ai_form()
            avviso = form.get_by_test_id('agent-fornitore-avviso')
            form.get_by_test_id('agent-fornitore').select_option('codex')
            check('nel modulo, scegliendo GPT: l\'avviso del recinto non verificato', appears(avviso)
                  and 'Il recinto di Codex non è verificato per questa versione' in avviso.inner_text())
            page.goto(f'{URL}/o/qrevely/agents/Gina')
            page.get_by_test_id('agent-ai').wait_for(timeout=10000)
            check('nella pagina di Gina: l\'avviso «non partono» per chi amministra', appears(page.get_by_test_id('agent-ai-avviso'), 10000)
                  and 'Il recinto di Codex non è verificato per questa versione' in page.get_by_test_id('agent-ai-avviso').inner_text())
            to_board(page)
            create(page, '@Gina Giro fermo per la versione')
            open_task(page, 'Giro fermo per la versione')
            page.get_by_text(MESSAGGIO_RECINTO).first.wait_for(timeout=20000)
            stato = db("SELECT fase, errore FROM tasks WHERE titolo = ?", 'Giro fermo per la versione')
            check('versione diversa: il giro GPT si ferma col messaggio del recinto (nel task e nella pagina), non parte nessun Codex',
                  len(stato) == 1 and stato[0][1] == MESSAGGIO_RECINTO and not (DATI / 'orgs/qrevely/tasks' / db("SELECT id FROM tasks WHERE titolo = ?", 'Giro fermo per la versione')[0][0] / 'work/codex-call.json').exists())
            to_board(page)
            create(page, '@Sofia Un giro Claude con Codex cambiato')
            open_task(page, 'Un giro Claude con Codex cambiato')
            phase(page, 'Da confermare', 40000)
            check('con Codex aggiornato i giri Claude partono lo stesso', db("SELECT errore FROM tasks WHERE titolo = ?", 'Un giro Claude con Codex cambiato')[0][0] in (None, ''))
        except Exception as error:
            broken('Codex aggiornato: i giri GPT si fermano', error)
        finally:
            (DATI / 'fake-codex-versione').unlink(missing_ok=True)

        # Esito della verifica assente: «Nessuna verifica», e «Riprova» riparte quando c'è.
        try:
            ESITO_CODEX.rename(ESITO_CODEX.with_suffix('.assente'))
            ai_page()
            check('senza l\'esito della verifica: «Nessuna verifica», i dipendenti GPT non partono',
                  ai_scheda('codex').get_by_test_id('ai-recinto-esito').inner_text() == 'Nessuna verifica'
                  and ai_scheda('codex').get_by_test_id('ai-recinto').get_attribute('data-esito') == '')
            to_board(page)
            create(page, '@Gina Giro senza verifica')
            open_task(page, 'Giro senza verifica')
            page.get_by_text(MESSAGGIO_RECINTO).first.wait_for(timeout=20000)
            check('senza esito: il giro GPT si ferma col messaggio «rifai la verifica in Impostazioni → AI collegate»',
                  db("SELECT errore FROM tasks WHERE titolo = ?", 'Giro senza verifica')[0][0] == MESSAGGIO_RECINTO)
            ESITO_CODEX.with_suffix('.assente').rename(ESITO_CODEX)
            page.get_by_role('button', name='Riprova').click()
            phase(page, 'Da confermare', 40000)
            check('rifatta la verifica, «Riprova» fa partire il giro GPT e lo porta in Da confermare',
                  db("SELECT errore FROM tasks WHERE titolo = ?", 'Giro senza verifica')[0][0] in (None, ''))
        except Exception as error:
            broken('esito della verifica assente', error)
        finally:
            if not ESITO_CODEX.exists() and ESITO_CODEX.with_suffix('.assente').exists():
                ESITO_CODEX.with_suffix('.assente').rename(ESITO_CODEX)

        # «Usabile» spento con Gina già creata: il modulo non lo offre ai nuovi, a lei lo dice; il suo giro si ferma.
        try:
            ai_page()
            codex = ai_scheda('codex')
            codex.get_by_test_id('ai-usabile').evaluate("e => e.scrollIntoView({block: 'center'})")
            # Spegnere chiede prima: i dipendenti GPT si fermano.
            puts = []
            ascolta = lambda r: puts.append(r) if r.url.endswith('/fornitori/codex') and r.method == 'PUT' else None
            page.on('request', ascolta)
            codex.get_by_test_id('ai-usabile').click(force=True)
            domanda = codex.get_by_test_id('ai-spegni-domanda')
            check('spegnere GPT chiede prima: «I dipendenti che usano GPT si fermano. Spegnere?», l\'interruttore resta acceso',
                  appears(domanda) and 'I dipendenti che usano GPT si fermano. Spegnere?' in domanda.inner_text()
                  and codex.get_by_test_id('ai-usabile').is_checked())
            codex.get_by_test_id('ai-spegni-annulla').click()
            page.wait_for_timeout(500)
            page.remove_listener('request', ascolta)
            check('«Annulla»: niente PUT, GPT resta usabile (anche per il server)',
                  puts == [] and domanda.count() == 0 and codex.get_by_test_id('ai-usabile').is_checked()
                  and {f['id']: f['usabile'] for f in api_get(page, '/api/orgs/qrevely/fornitori')}['codex'] is True)
            codex.get_by_test_id('ai-usabile').click(force=True)
            with page.expect_response(lambda r: r.url.endswith('/fornitori/codex') and r.request.method == 'PUT') as put:
                codex.get_by_test_id('ai-spegni-conferma').click()
            check('«Usabile» spento per GPT dopo «Spegni»: PUT {usabile: false} (200) e «Spenta per i dipendenti»',
                  put.value.status == 200 and put.value.request.post_data_json == {'usabile': False}
                  and appears(codex.get_by_test_id('ai-usabile-box').filter(has_text='Spenta per i dipendenti')))
            page.wait_for_timeout(1500)
            form = ai_form()
            check('GPT spento: un dipendente nuovo non può sceglierlo', ai_options(form) == ['claude'])
            form = ai_form(f'{URL}/o/qrevely/agents/Gina/edit')
            avviso = form.get_by_test_id('agent-fornitore-avviso')
            check('la modifica di Gina offre ancora GPT (è la sua AI) e dice che l\'organizzazione l\'ha spento',
                  ai_options(form) == ['claude', 'codex'])
            check('l\'avviso nel modulo di Gina: «GPT non è attivo per questa organizzazione»', appears(avviso)
                  and 'GPT non è attivo per questa organizzazione' in avviso.inner_text() and 'Riattivalo in Impostazioni → AI collegate' in avviso.inner_text())
            page.goto(f'{URL}/o/qrevely/agents/Gina')
            page.get_by_test_id('agent-ai').wait_for(timeout=10000)
            check('nella pagina di Gina l\'avviso «agent-ai-avviso»', appears(page.get_by_test_id('agent-ai-avviso'), 10000)
                  and 'GPT non è attivo per questa organizzazione' in page.get_by_test_id('agent-ai-avviso').inner_text())
            to_board(page)
            create(page, '@Gina Giro con GPT spento')
            open_task(page, 'Giro con GPT spento')
            page.get_by_text('GPT non è attivo per questa organizzazione: riattivalo in Impostazioni → AI collegate o cambia AI al dipendente').first.wait_for(timeout=20000)
            check('GPT spento: il giro di Gina si ferma col messaggio dell\'organizzazione', 'riattivalo in Impostazioni' in db("SELECT errore FROM tasks WHERE titolo = ?", 'Giro con GPT spento')[0][0])
            # Riacceso, il suo giro riparte con «Riprova».
            ai_page()
            codex = ai_scheda('codex')
            codex.get_by_test_id('ai-usabile').evaluate("e => e.scrollIntoView({block: 'center'})")
            with page.expect_response(lambda r: r.url.endswith('/fornitori/codex') and r.request.method == 'PUT'):
                codex.get_by_test_id('ai-usabile').check(force=True)
            page.wait_for_timeout(1500)
        except Exception as error:
            broken('«Usabile» spento con un dipendente GPT', error)

        # Senza accesso a Codex: il comando da copiare, con un percorso con gli spazi e la casa Codex di ai-company.
        try:
            (DATI / 'fake-codex-senza-accesso').write_text('')
            ai_page()
            codex = ai_scheda('codex')
            comando = f"CODEX_HOME='{DATI / 'fornitori/codex'}' '{CODEX}' login"
            field = codex.get_by_test_id('ai-login-comando')
            appears(field, 10000)
            check('Codex senza accesso: «Installato ma senza accesso», «Manca», e il comando da lanciare nel Terminale',
                  codex.get_by_test_id('ai-stato').inner_text() == 'Installato ma senza accesso' and codex.get_by_test_id('ai-accesso').inner_text() == 'Manca'
                  and 'apri Terminale e lancia' in codex.get_by_test_id('ai-dettaglio').inner_text() and field.input_value() == comando)
            check('il comando ha il percorso con lo spazio fra apici e CODEX_HOME della casa Codex di ai-company',
                  ' ' in str(CODEX) and f"'{CODEX}'" in field.input_value() and field.input_value().startswith(f"CODEX_HOME='{DATI}/fornitori/codex' "))
            codex.get_by_test_id('ai-login-comando-copy').click()
            check('«Copia» diventa «Copiato» per il comando', appears(codex.get_by_test_id('ai-login-comando-copy').filter(has_text='Copiato')))
            done = subprocess.run(['/bin/zsh', '-c', field.input_value()], capture_output=True, text=True, timeout=20)
            login_file = DATI / 'fake-codex-login.txt'
            check('incollato in zsh il comando arriva al programma: `login` con CODEX_HOME della casa Codex, anche con lo spazio nel percorso',
                  done.returncode == 0 and login_file.exists() and login_file.read_text().strip() == f"{DATI / 'fornitori/codex'}|login")
            check('il pulsante «Verifica il recinto» non cambia con l\'accesso mancante (resta del proprietario, acceso)',
                  codex.get_by_test_id('ai-verifica-recinto').is_enabled())
            contrast(page, '«AI collegate» senza accesso', '[data-testid=ai-page]')
            page.set_viewport_size({'width': 390, 'height': 800})
            page.reload()
            ai_scheda('codex').get_by_test_id('ai-login-comando').wait_for(timeout=30000)
            phone_ok(page, '«AI collegate» senza accesso', '[data-testid=ai-page]')
            page.screenshot(path=str(OUT / 'ai-senza-accesso-390.png'), full_page=True)
            page.set_viewport_size({'width': 1280, 'height': 800})
        except Exception as error:
            broken('Codex senza accesso: il comando da copiare', error)
        finally:
            (DATI / 'fake-codex-senza-accesso').unlink(missing_ok=True)

        # I 390 px della pagina e della pagina di Gina.
        try:
            page.set_viewport_size({'width': 390, 'height': 800})
            ai_page()
            phone_ok(page, '«AI collegate»', '[data-testid=ai-page]')
            check('«AI collegate» a 390: le due schede una sotto l\'altra, a tutta larghezza',
                  (lambda a, b: a['y'] + a['height'] <= b['y'] and a['width'] > 300 and abs(a['width'] - b['width']) < 2)(
                      ai_scheda('claude').bounding_box(), ai_scheda('codex').bounding_box()))
            contrast(page, '«AI collegate» a 390', '[data-testid=ai-page]')
            page.screenshot(path=str(OUT / 'ai-collegate-390.png'), full_page=True)
            page.goto(f'{URL}/o/qrevely/agents/Gina')
            page.get_by_test_id('agent-ai').wait_for(timeout=10000)
            phone_ok(page, 'pagina di un dipendente GPT', 'main')
            contrast(page, 'pagina di un dipendente GPT a 390', 'main')
            page.set_viewport_size({'width': 1280, 'height': 800})
        except Exception as error:
            broken('i 390 px di «AI collegate»', error)
        finally:
            page.set_viewport_size({'width': 1280, 'height': 800})

        # Niente errori in console da qui (i 400 voluti sono filtrati).
        real = [e for e in errors[errors_prima_ai:] if 'favicon' not in e and '404' not in e and '409 (Conflict)' not in e and '400 (Bad Request)' not in e]
        check('«AI collegate» e i dipendenti GPT: nessun errore in console', not real)
        if real: print(real[:5])

        # --- Rinomina: il pulsante «Rinomina» sulla pagina del dipendente, il riquadro con
        # cosa cambia e cosa no, l'indirizzo nuovo, quello vecchio «non trovato», e alla
        # fine Sofia torna com'era così le sezioni dopo restano uguali. ---
        RINOMINA_NUOVO = 'Sofia-Nova'
        # Conta quante volte compare un `.state-error` (l'errore a pagina intera) da quando lo si installa.
        SPIA_ERRORE = """() => { window.__statoErrore = 0;
            const conta = () => { if (document.querySelector('.state-error')) window.__statoErrore++; };
            window.__spia = new MutationObserver(conta); window.__spia.observe(document.body, {childList: true, subtree: true, characterData: true}); }"""
        rinomina_task = None
        try:
            page.set_viewport_size({'width': 1280, 'height': 800})
            rinomina_task = (db("SELECT id FROM tasks WHERE agente = 'Sofia' ORDER BY rowid LIMIT 1") or [(None,)])[0][0]
            for _ in range(60):
                if api_get(page, '/api/orgs/qrevely/agents/Sofia')['stato'] != 'al-lavoro':
                    break
                page.wait_for_timeout(500)
            page.goto(f'{URL}/o/qrevely/agents/Sofia')
            page.get_by_test_id('agent-detail').wait_for(timeout=10000)
            button = page.get_by_test_id('agent-rinomina')
            check('«Rinomina»: il pulsante c\'è per l\'amministratore, accanto a «Modifica» e «Disattiva»',
                  button.inner_text() == 'Rinomina' and button.is_enabled()
                  and page.get_by_test_id('agent-head').get_by_test_id('agent-rinomina').count() == 1)
            check('«Rinomina»: il riquadro è chiuso finché non si preme', page.get_by_test_id('rinomina-dialog').count() == 0)
            contrast(page, '«Rinomina»: la pagina del dipendente', '[data-testid=agent-detail]')
            button.click()
            dialog = page.get_by_test_id('rinomina-dialog')
            field = page.get_by_test_id('rinomina-nome')
            check('«Rinomina»: il riquadro si apre, il campo parte con il nome di adesso ed ha il fuoco',
                  appears(dialog) and dialog.evaluate('e => e.open') and field.input_value() == 'Sofia'
                  and page.evaluate("document.activeElement?.dataset.testid") == 'rinomina-nome')
            told = dialog.inner_text()
            check('«Rinomina»: dice cosa cambia (task, diario, documenti, istruzioni, @) e cosa no (testo dei documenti, resoconti)',
                  'Rinominare Sofia?' in told and all(t in told for t in ['task', 'diario', 'documenti', 'istruzioni', '@'])
                  and 'Non cambia il testo dei documenti consegnati' in told and 'resoconti' in told and 'lavora' in told)
            check('«Rinomina»: nessun errore finché non si conferma', page.get_by_test_id('rinomina-errore').count() == 0)
            contrast(page, '«Rinomina»: il riquadro', '[data-testid=rinomina-dialog]')
            page.screenshot(path=str(OUT / 'rinomina-1280.png'))
            # Annulla e Esc chiudono senza chiamare il server.
            chiamate = []
            ascolta = lambda r: chiamate.append(r.url) if r.method == 'POST' and r.url.endswith('/rinomina') else None
            page.on('request', ascolta)
            dialog.get_by_role('button', name='Annulla').click()
            check('«Rinomina»: «Annulla» chiude il riquadro senza chiamare il server', vanishes(dialog) and not chiamate)
            button.click()
            appears(dialog)
            page.keyboard.press('Escape')
            check('«Rinomina»: Esc chiude il riquadro senza chiamare il server', vanishes(dialog) and not chiamate)
            page.remove_listener('request', ascolta)
            # Gli errori del server si leggono nel riquadro, che resta aperto con quel che si è scritto.
            button.click()
            appears(dialog)
            errore = page.get_by_test_id('rinomina-errore')
            def prova_nome(testo):
                field.fill(testo)
                page.get_by_test_id('rinomina-conferma').click()
                return appears(errore) and errore.inner_text()
            detto = prova_nome('anna')
            check('«Rinomina»: un nome già in uso mostra «Esiste già un agente con questo nome», il riquadro resta aperto con il testo scritto',
                  detto == 'Esiste già un agente con questo nome' and dialog.evaluate('e => e.open') and field.input_value() == 'anna')
            contrast(page, '«Rinomina»: l\'errore', '[data-testid=rinomina-dialog]')
            detto = prova_nome('Sofia')
            check('«Rinomina»: lo stesso nome dice «È già il suo nome»', detto == 'È già il suo nome')
            detto = prova_nome('Alessandro')
            check('«Rinomina»: «Alessandro» è riservato', detto == 'Il nome Alessandro è riservato')
            detto = prova_nome('Sofia Rossi')
            check('«Rinomina»: un nome con lo spazio è rifiutato dal server, con il suo messaggio', bool(detto) and detto not in ('È già il suo nome', 'Il nome Alessandro è riservato'))
            check('«Rinomina»: dopo gli errori Sofia è ancora Sofia', api_get(page, '/api/orgs/qrevely/agents/Sofia')['nome'] == 'Sofia'
                  and page.url == f'{URL}/o/qrevely/agents/Sofia' and page.get_by_test_id('agent-detail').locator('h1').inner_text() == 'Sofia')
            dialog.get_by_role('button', name='Annulla').click()
            vanishes(dialog)
            button.click()
            check('«Rinomina»: riaperto, il riquadro riparte pulito (nome di adesso, niente errore)',
                  appears(dialog) and field.input_value() == 'Sofia' and page.get_by_test_id('rinomina-errore').count() == 0)
            dialog.get_by_role('button', name='Annulla').click()
            vanishes(dialog)
            # Una rinomina fallita non nasconde un 404 vero: se il dipendente è stato eliminato da un altro,
            # il «non trovato» si vede subito (il blocco dei 404 dura solo per una rinomina riuscita).
            def non_trovato(route):
                if route.request.method == 'GET':
                    route.fulfill(status=404, content_type='application/json', body=json.dumps({'error': 'Agente non trovato'}))
                else:
                    route.continue_()
            button.click()
            appears(dialog)
            page.route('**/api/orgs/qrevely/agents/Sofia', non_trovato)
            detto = prova_nome('anna')
            check('«Rinomina»: dopo un rifiuto un 404 vero si vede subito, non resta nascosto',
                  detto == 'Esiste già un agente con questo nome' and appears(page.locator('.agent-page .state-error'), 5000)
                  and 'non trovato' in page.locator('.agent-page .state-error').inner_text().lower())
            page.unroute('**/api/orgs/qrevely/agents/Sofia', non_trovato)
            page.reload()
            page.get_by_test_id('agent-rinomina').wait_for(timeout=10000)
            # A 390 px il riquadro e il pulsante: niente scorrimento di lato, comandi da 44 px.
            page.set_viewport_size({'width': 390, 'height': 800})
            page.reload()
            page.get_by_test_id('agent-rinomina').wait_for(timeout=10000)
            phone_ok(page, '«Rinomina»: la pagina del dipendente', '[data-testid=agent-head]')
            contrast(page, '«Rinomina»: la pagina del dipendente a 390', '[data-testid=agent-detail]')
            page.get_by_test_id('agent-rinomina').click()
            appears(page.get_by_test_id('rinomina-dialog'))
            check('«Rinomina» a 390: il riquadro sta nello schermo, il campo è a 16 px',
                  page.evaluate("""() => { const r = document.querySelector('[data-testid=rinomina-dialog]').getBoundingClientRect();
                      return r.left >= 0 && r.right <= 390 && r.top >= 0 && r.bottom <= 800; }""")
                  and page.get_by_test_id('rinomina-nome').evaluate('e => getComputedStyle(e).fontSize') == '16px')
            phone_ok(page, '«Rinomina»: il riquadro', '[data-testid=rinomina-dialog]')
            contrast(page, '«Rinomina»: il riquadro a 390', '[data-testid=rinomina-dialog]')
            page.screenshot(path=str(OUT / 'rinomina-390.png'))
            page.get_by_test_id('rinomina-dialog').get_by_role('button', name='Annulla').click()
            page.set_viewport_size({'width': 1280, 'height': 800})
            page.reload()
            page.get_by_test_id('agent-rinomina').wait_for(timeout=10000)
            # La rinomina vera: si va all'indirizzo nuovo (replace), il nome nuovo è ovunque.
            storia = page.evaluate('history.length')
            page.evaluate(SPIA_ERRORE)
            # La risposta arriva con un ritardo: gli eventi della rinomina (nome vecchio, task, organizzazione)
            # fanno ricaricare la pagina col nome vecchio, già un 404, PRIMA del cambio di indirizzo.
            def ritarda(route):
                risposta = route.fetch()
                time.sleep(1.0)
                route.fulfill(response=risposta)
            page.route('**/api/orgs/qrevely/agents/Sofia/rinomina', ritarda)
            page.get_by_test_id('agent-rinomina').click()
            page.get_by_test_id('rinomina-nome').fill(f'  {RINOMINA_NUOVO}  ')
            with page.expect_request(lambda r: r.method == 'POST' and r.url.endswith('/api/orgs/qrevely/agents/Sofia/rinomina')) as posted:
                page.get_by_test_id('rinomina-conferma').click()
            check('«Rinomina»: il corpo è il nome nuovo, senza gli spazi attorno', posted.value.post_data_json == {'nuovo': RINOMINA_NUOVO})
            page.wait_for_url(f'{URL}/o/qrevely/agents/{RINOMINA_NUOVO}', timeout=10000)
            page.get_by_test_id('agent-detail').locator('h1').filter(has_text=RINOMINA_NUOVO).wait_for(timeout=10000)
            check('«Rinomina»: la pagina passa all\'indirizzo nuovo, con il riquadro chiuso, il titolo e le briciole nuovi',
                  page.get_by_test_id('rinomina-dialog').count() == 0 and page.get_by_test_id('agent-detail').locator('h1').inner_text() == RINOMINA_NUOVO
                  and crumb_text(page) == f'Dipendenti › {RINOMINA_NUOVO}')
            page.unroute('**/api/orgs/qrevely/agents/Sofia/rinomina')
            page.wait_for_timeout(2000)
            check('«Rinomina»: durante e dopo la rinomina l\'errore «non trovato» a pagina intera non compare mai',
                  page.evaluate('window.__statoErrore') == 0 and page.locator('.state-error').count() == 0)
            page.evaluate('window.__spia.disconnect()')
            check('«Rinomina»: l\'indirizzo vecchio è stato sostituito (replace), «indietro» non ci riporta', page.evaluate('history.length') == storia)
            sofia_nuova = api_get(page, f'/api/orgs/qrevely/agents/{RINOMINA_NUOVO}')
            check('«Rinomina»: il server ha Sofia sotto il nome nuovo, con il ruolo di prima', sofia_nuova['nome'] == RINOMINA_NUOVO and sofia_nuova['ruolo'] == 'SEO e GEO'
                  and 'error' not in sofia_nuova)
            check('«Rinomina»: i task di Sofia stanno sotto il nome nuovo',
                  rinomina_task is None or db("SELECT agente FROM tasks WHERE id = ?", rinomina_task) == [(RINOMINA_NUOVO,)])
            check('«Rinomina»: la barra della squadra ha il nome nuovo e non il vecchio',
                  appears(squad_row(page, RINOMINA_NUOVO)) and vanishes(page.get_by_test_id('squad').locator('.squad-name', has_text=re.compile('^Sofia$'))))
            check('«Rinomina»: «Task di Sofia-Nova» e il task è nell\'elenco', page.get_by_test_id('agent-tasks').get_by_role('heading').inner_text() == f'Task di {RINOMINA_NUOVO}'
                  and page.get_by_test_id('agent-task').count() >= 1)
            if rinomina_task:
                page.goto(f'{URL}/o/qrevely/tasks/{rinomina_task}')
                page.get_by_test_id('task-agent-link').wait_for(timeout=10000)
                check('«Rinomina»: il dettaglio del task nomina il dipendente col nome nuovo, e il link va al suo indirizzo nuovo',
                      page.get_by_test_id('task-agent-link').inner_text() == RINOMINA_NUOVO
                      and page.get_by_test_id('task-agent-link').get_attribute('href') == f'/o/qrevely/agents/{RINOMINA_NUOVO}')
            # L'indirizzo vecchio: il solito «non trovato», non una pagina rotta.
            page.goto(f'{URL}/o/qrevely/agents/Sofia')
            vecchio = page.locator('.agent-page .state-error')
            check('«Rinomina»: l\'indirizzo vecchio mostra l\'errore «non trovato» del server, senza la pagina del dipendente',
                  appears(vecchio, 10000) and page.get_by_test_id('agent-detail').count() == 0 and page.get_by_test_id('agent-rinomina').count() == 0
                  and 'non trovato' in vecchio.inner_text().lower() and crumb_text(page) == 'Dipendenti › Sofia')
            check('«Rinomina»: dall\'API il nome vecchio è 404',
                  page.evaluate("async () => (await fetch('/api/orgs/qrevely/agents/Sofia')).status") == 404)
            # E indietro: il nome vecchio torna com'era, le sezioni dopo non se ne accorgono.
            page.goto(f'{URL}/o/qrevely/agents/{RINOMINA_NUOVO}')
            page.get_by_test_id('agent-rinomina').wait_for(timeout=10000)
            page.get_by_test_id('agent-rinomina').click()
            check('«Rinomina» di ritorno: il campo parte col nome nuovo', page.get_by_test_id('rinomina-nome').input_value() == RINOMINA_NUOVO)
            page.get_by_test_id('rinomina-nome').fill('Sofia')
            page.evaluate(SPIA_ERRORE)
            page.get_by_test_id('rinomina-conferma').click()
            page.wait_for_url(f'{URL}/o/qrevely/agents/Sofia', timeout=10000)
            page.get_by_test_id('agent-detail').locator('h1').filter(has_text=re.compile('^Sofia$')).wait_for(timeout=10000)
            page.wait_for_timeout(2000)
            check('«Rinomina» di ritorno: nemmeno qui l\'errore a pagina intera compare',
                  page.evaluate('window.__statoErrore') == 0 and page.locator('.state-error').count() == 0)
            page.evaluate('window.__spia.disconnect()')
            check('«Rinomina» di ritorno: Sofia è di nuovo Sofia, in pagina, nel server, nel task e nella squadra',
                  api_get(page, '/api/orgs/qrevely/agents/Sofia')['nome'] == 'Sofia'
                  and (rinomina_task is None or db("SELECT agente FROM tasks WHERE id = ?", rinomina_task) == [('Sofia',)])
                  and appears(squad_row(page, 'Sofia')) and vanishes(page.get_by_test_id('squad').locator('.squad-name', has_text=RINOMINA_NUOVO))
                  and db("SELECT COUNT(*) FROM agents WHERE nome = ?", RINOMINA_NUOVO) == [(0,)])
            check('«Rinomina»: Sofia è «Sofia» e il suo ruolo non è cambiato', api_get(page, '/api/orgs/qrevely/agents/Sofia')['ruolo'] == 'SEO e GEO')
        except Exception as error:
            broken('«Rinomina» di un dipendente', error)
            # Qualunque cosa sia successa, Sofia deve tornare Sofia per le sezioni dopo.
            try:
                if api_get(page, f'/api/orgs/qrevely/agents/{RINOMINA_NUOVO}').get('nome') == RINOMINA_NUOVO:
                    page.evaluate("""async nuovo => fetch('/api/orgs/qrevely/agents/' + nuovo.vecchio + '/rinomina', {method: 'POST',
                        headers: {'Content-Type': 'application/json'}, body: JSON.stringify({nuovo: nuovo.nuovo})})""", {'vecchio': RINOMINA_NUOVO, 'nuovo': 'Sofia'})
            except Exception:
                pass
        finally:
            page.set_viewport_size({'width': 1280, 'height': 800})

        # =====================================================================
        # Pubblicazioni: le uscite social. La voce nella sidebar dopo Documenti;
        # l'interruttore «Pubblicazioni» acceso ad Alessia dal modulo; il suo
        # task consegna pubblicazioni.json con due uscite; il task di Maria, che
        # aspetta quello di Alessia, consegna grafiche.json con le due slide del
        # carosello, che vanno in Social/<campagna>; la scheda (copia negli
        # appunti, Consigliato e Variante, lo zip), «Segna pubblicato» e il
        # filtro, una uscita nuova senza data (elenco e «Da sistemare»),
        # «Chiedi la grafica», il telefono. Il lettore, più sotto, con gli altri
        # lettori (PUB_LETTORE). I file li lascia il claude finto, dalla
        # cartella dati (fake-pubblicazioni.json, fake-grafiche.json).
        # =====================================================================
        PUB_LETTORE = {}
        try:
            seen = len(errors)
            page.set_viewport_size({'width': 1280, 'height': 800})
            # «Copia testo» si legge dagli appunti: il contesto può leggerli.
            ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=URL)

            def pub_api(method, url, body=None):
                return page.evaluate("""async ([method, url, body]) => {
                    const r = await fetch(url, {method, headers: {'Content-Type': 'application/json'},
                        ...(body === null ? {} : {body: JSON.stringify(body)})});
                    return {status: r.status, body: await r.json().catch(() => null)};
                }""", [method, url, body])

            def pubblicazioni():
                return api_get(page, '/api/orgs/qrevely/pubblicazioni')

            # Aspetta che il task arrivi nella fase (dal database, come foto.py).
            def fase_di(task_id, fase, seconds=180):
                for _ in range(seconds * 4):
                    if db("SELECT fase FROM tasks WHERE id = ?", task_id) == [(fase,)]:
                        return
                    page.wait_for_timeout(250)
                raise AssertionError(f'{task_id} non arriva in {fase}: {db("SELECT fase, errore FROM tasks WHERE id = ?", task_id)}')

            # Il task da confermare, confermato dal suo dettaglio: la consegna lo porta in Fatto.
            def conferma(task_id):
                fase_di(task_id, 'da-confermare')
                page.goto(f'{URL}/o/qrevely/tasks/{task_id}')
                page.get_by_test_id('task-confirm').wait_for(timeout=20000)
                page.get_by_test_id('task-confirm').click()
                phase(page, 'Fatto', 180000)

            # Gli appunti dopo un clic su un pulsante «Copia»: si svuotano prima.
            def copiato(test_id, attesa):
                page.evaluate("navigator.clipboard.writeText('')")
                page.get_by_test_id(test_id).click()
                for _ in range(40):
                    letto = page.evaluate('navigator.clipboard.readText()')
                    if letto == attesa:
                        return True
                    page.wait_for_timeout(100)
                print('appunti:', repr(letto)[:120])
                return False

            def gruppo(cid):
                return page.locator(f'[data-testid=pub-campagna][data-id="{cid}"]')

            def righe(cid):
                return gruppo(cid).get_by_test_id('pub-row').evaluate_all('els => els.map(e => Number(e.dataset.id))')

            def conto(cid, testo):
                return appears(gruppo(cid).get_by_test_id('pub-campagna-conto').filter(has_text=re.compile(f'^{re.escape(testo)}$')), 10000)

            def elenco(query=''):
                page.goto(f'{URL}/o/qrevely/pubblicazioni{query}')
                page.get_by_test_id('pub-list').wait_for(timeout=10000)

            def scheda(uid, stato=None):
                page.goto(f'{URL}/o/qrevely/pubblicazioni/{uid}')
                page.locator('[data-testid=pub-scheda][data-stato]' if stato is None else f'[data-testid=pub-scheda][data-stato={stato}]').wait_for(timeout=10000)

            CAMPAGNA = 'Volantini QR'
            ARTICOLO = 'https://qrevely.com/qr-code-volantini/'
            TESTO = 'Hai messo lo stesso QR code su volantino, cartolina e brochure? Uno per stampato ti dice quale funziona.'
            VARIANTE = 'Un QR code per ogni stampato: così sai quale porta le visite.'
            oggi = datetime.date.today()
            giorno = lambda n: (oggi + datetime.timedelta(days=n)).isoformat()
            (DATI / 'fake-pubblicazioni.json').write_text(json.dumps([
                {'campagna': {'nome': CAMPAGNA, 'link': ARTICOLO}, 'canale': 'linkedin', 'account': 'Pagina QRevely',
                 'formato': 'carosello', 'data': giorno(3), 'ora': '10:30', 'testo': TESTO, 'variante': VARIANTE,
                 'avvertenze': ['Il link solo nel primo commento.'],
                 'primoCommento': f'L\'articolo completo: {ARTICOLO}?utm_source=linkedin',
                 'grafiche': [{'tipo': 'immagine', 'descrizione': 'Slide 1: il volantino con il QR, 1080×1350', 'alt': 'Un volantino con un QR code'},
                              {'tipo': 'immagine', 'descrizione': 'Slide 2: la cartolina con il QR, 1080×1350', 'alt': 'Una cartolina con un QR code'}]},
                {'campagna': {'nome': CAMPAGNA}, 'canale': 'instagram', 'account': 'qrevely', 'formato': 'post',
                 'data': giorno(4), 'ora': '18:00', 'testo': 'Tre stampati, tre QR code: quale porta più visite?', 'link': ARTICOLO,
                 'grafiche': [{'tipo': 'immagine', 'descrizione': 'I tre stampati affiancati, 1080×1080', 'alt': 'Volantino, cartolina e brochure'}]},
            ], ensure_ascii=False, indent=2))

            # La voce nella sidebar: dopo Documenti, accesa, apre l'elenco (vuoto).
            page.goto(f'{URL}/o/qrevely/tasks')
            page.get_by_test_id('column-da-fare').wait_for(timeout=10000)
            page.get_by_test_id('nav-pubblicazioni').click()
            page.get_by_test_id('pub-list').wait_for(timeout=10000)
            check('Pubblicazioni: la voce sta dopo Documenti, resta accesa e apre l\'elenco, vuoto',
                  page.locator('.nav a').evaluate_all('els => els.map(e => e.dataset.testid)')
                  == ['nav-dashboard', 'nav-tasks', 'nav-ufficio', 'nav-cervello', 'nav-agents', 'nav-documenti', 'nav-pubblicazioni', 'nav-settings']
                  and page.url == f'{URL}/o/qrevely/pubblicazioni' and 'active' in page.get_by_test_id('nav-pubblicazioni').get_attribute('class')
                  and page.get_by_test_id('nav-pubblicazioni').inner_text() == 'Pubblicazioni'
                  and page.get_by_test_id('nav-pubblicazioni').locator('svg').count() == 1
                  and appears(page.get_by_test_id('pub-vuoto')) and page.get_by_test_id('pub-nuova').count() == 1)

            # Alessia (i post) e Maria (le grafiche). L'interruttore di Alessia dal modulo.
            for nome, ruolo in [('Alessia', 'Social'), ('Maria', 'Grafica')]:
                made = pub_api('POST', '/api/orgs/qrevely/agents', {'nome': nome, 'ruolo': ruolo, 'istruzioni': f'Sei {nome}.',
                                                                        'plugins': ['plugin-finto'], 'skill': ['plugin-finto:bozze']})
                assert made['status'] == 201, made
            page.goto(f'{URL}/o/qrevely/agents/Alessia')
            page.get_by_test_id('edit-agent').click()
            form = page.get_by_test_id('agent-form')
            form.get_by_test_id('perm-pubblicazioni').wait_for(timeout=10000)
            check('il modulo di Alessia: l\'interruttore «Pubblicazioni» fra i permessi, spento',
                  form.get_by_test_id('agent-permessi').get_by_test_id('perm-pubblicazioni').count() == 1
                  and not form.get_by_test_id('perm-pubblicazioni').is_checked())
            form.get_by_test_id('perm-pubblicazioni').check()
            with page.expect_request(lambda r: r.method == 'PUT' and r.url.endswith('/api/orgs/qrevely/agents/Alessia')) as put:
                form.get_by_role('button', name='Salva dipendente').click()
            form.wait_for(state='hidden', timeout=10000)
            check('acceso dal modulo: la richiesta e l\'API lo hanno, la pagina di Alessia dice «Pubblicazioni»',
                  put.value.post_data_json['permessi']['pubblicazioni'] is True
                  and api_get(page, '/api/orgs/qrevely/agents/Alessia')['permessi']['pubblicazioni'] is True
                  and api_get(page, '/api/orgs/qrevely/agents/Maria')['permessi']['pubblicazioni'] is False
                  and appears(page.get_by_test_id('agent-perm').filter(has_text='Pubblicazioni')))

            # Il task di Alessia: analisi, conferma, consegna con pubblicazioni.json.
            made = pub_api('POST', '/api/orgs/qrevely/tasks', {'titolo': 'Post social dei volantini QR', 'agente': 'Alessia', 'fase': 'da-fare'})
            assert made['status'] == 201, made
            task_alessia = made['body']['id']
            conferma(task_alessia)
            tutte = pubblicazioni()
            campagna = next(c for c in tutte['campagne'] if c['nome'] == CAMPAGNA)
            cid = campagna['id']
            uscite = [u for u in tutte['uscite'] if u['taskId'] == task_alessia]
            u1, u2 = [u['id'] for u in uscite] if len(uscite) == 2 else (None, None)
            diario = ' '.join(t for (t,) in db("SELECT text FROM activity WHERE taskId = ?", task_alessia))
            check('la consegna di Alessia crea le due uscite (diario «Create 2 uscite»): sue, nella campagna nuova col link, senza grafiche',
                  len(uscite) == 2 and [u['canale'] for u in uscite] == ['linkedin', 'instagram']
                  and all(u['autore'] == 'Alessia' and u['autoreTipo'] == 'dipendente' and u['campagnaId'] == cid
                          and u['stato'] == 'manca-grafica' and u['mancaGrafica'] for u in uscite)
                  and campagna['link'] == ARTICOLO and campagna['cartellaId'] and 'Create 2 uscite' in diario)
            elenco()
            appears(gruppo(cid).get_by_test_id('pub-row').nth(1), 10000)
            stati = gruppo(cid).get_by_test_id('pub-stato').all_inner_texts()
            check('l\'elenco: la campagna con «0 di 2 pubblicate», il link all\'articolo e le due uscite «Manca la grafica»',
                  conto(cid, '0 di 2 pubblicate') and righe(cid) == [u1, u2] and stati == ['Manca la grafica', 'Manca la grafica']
                  and gruppo(cid).get_by_test_id('pub-campagna-articolo').get_attribute('href') == ARTICOLO
                  and gruppo(cid).locator('.pub-campagna-nome').inner_text() == CAMPAGNA)
            if stati != ['Manca la grafica', 'Manca la grafica']: print(stati)
            contrast(page, 'Pubblicazioni: elenco', '[data-testid=pub-list]')
            page.screenshot(path=str(OUT / 'pubblicazioni-1280.png'), full_page=True)

            # Il task di Maria aspetta quello di Alessia (già in Fatto) e consegna le due slide.
            (DATI / 'fake-grafiche').mkdir(exist_ok=True)
            slide = {'slide-1.png': mini_png((13, 148, 136)), 'slide-2.png': mini_png((234, 88, 12))}
            for nome, dati in slide.items():
                (DATI / 'fake-grafiche' / nome).write_bytes(dati)
            (DATI / 'fake-grafiche.json').write_text(json.dumps([{'uscita': u1, 'posizione': 1, 'file': 'slide-1.png'},
                                                                 {'uscita': u1, 'posizione': 2, 'file': 'slide-2.png'}]))
            made = pub_api('POST', '/api/orgs/qrevely/tasks', {'titolo': 'Grafiche del carosello dei volantini', 'agente': 'Maria',
                                                               'fase': 'da-fare', 'attese': [{'tipo': 'task', 'taskId': task_alessia}]})
            assert made['status'] == 201, made
            task_maria = made['body']['id']
            conferma(task_maria)
            prima = pub_api('GET', f'/api/orgs/qrevely/pubblicazioni/{u1}')['body']
            ids = [g['documento']['id'] if g['documento'] else None for g in prima['grafiche']]
            archivio = api_get(page, '/api/orgs/qrevely/documenti')
            social = next((c for c in archivio['cartelle'] if c['nome'] == 'Social' and c['padreId'] is None), {})
            cartella = next((c for c in archivio['cartelle'] if c['nome'] == CAMPAGNA and c['padreId'] == social.get('id')), {})
            slide_docs = [next((d for d in archivio['documenti'] if d['id'] == i), {}) for i in ids]
            titoli = [f'{CAMPAGNA} · LinkedIn Pagina QRevely · slide 1', f'{CAMPAGNA} · LinkedIn Pagina QRevely · slide 2']
            check('la consegna di Maria aggancia le due slide: l\'uscita è «Pronto», grafica di Maria',
                  prima['stato'] == 'pronto' and None not in ids and len(ids) == 2
                  and all(g['agganciataDa'] == 'Maria' and g['agganciataTipo'] == 'dipendente' for g in prima['grafiche']))
            check('le slide stanno in Social/Volantini QR, la cartella della campagna, con il titolo nuovo e i tag',
                  cartella.get('id') == campagna['cartellaId'] and [d.get('titolo') for d in slide_docs] == titoli
                  and all(d.get('cartellaId') == cartella.get('id') and d.get('autore') == 'Maria' and 'linkedin' in d.get('tag', []) for d in slide_docs))
            if [d.get('titolo') for d in slide_docs] != titoli: print([(d.get('titolo'), d.get('cartellaId'), d.get('tag')) for d in slide_docs], cartella)
            page.goto(f'{URL}/o/qrevely/documenti?cartella={cartella.get("id")}')
            page.get_by_test_id('documenti-page').wait_for(timeout=10000)
            appears(page.get_by_test_id('doc-row').nth(1))
            check('Documenti: la cartella Social / Volantini QR ha le due slide, con il titolo nuovo',
                  sorted(page.get_by_test_id('doc-link').all_inner_texts()) == titoli
                  and page.get_by_test_id('doc-folder').filter(has_text=CAMPAGNA).get_attribute('aria-current') == 'true')
            elenco()
            check('l\'elenco: l\'uscita con le slide è «Pronto», con la miniatura; l\'altra «Manca la grafica»',
                  appears(page.locator(f'[data-testid=pub-row][data-id="{u1}"][data-stato=pronto]'), 10000)
                  and page.locator(f'[data-testid=pub-row][data-id="{u1}"] [data-testid=pub-stato]').inner_text() == 'Pronto'
                  and page.locator(f'[data-testid=pub-row][data-id="{u1}"] img').count() == 1
                  and page.locator(f'[data-testid=pub-row][data-id="{u2}"]').get_attribute('data-stato') == 'manca-grafica')

            # La scheda: il testo negli appunti, Consigliato e Variante, le slide, lo zip.
            scheda(u1, 'pronto')
            check('la scheda del carosello: «Pronto», due slide nella striscia, la prima grande, il link nel primo commento',
                  page.get_by_test_id('pub-head').get_by_test_id('pub-stato').inner_text() == 'Pronto'
                  and page.get_by_test_id('pub-grafica').count() == 2 and page.get_by_test_id('pub-visore').locator('img').count() == 1
                  and page.get_by_test_id('pub-alt').inner_text() == 'Un volantino con un QR code'
                  and 'Il link solo nel primo commento.' in page.get_by_test_id('pub-avvertenze').inner_text()
                  and page.get_by_test_id('pub-copia-link-commento').count() == 1)
            check('«Copia testo» mette il testo negli appunti e dice «Copiato»',
                  copiato('pub-copia-testo', TESTO) and appears(page.locator('[data-testid=pub-copia-testo][data-copiato]')))
            corpo = page.get_by_test_id('pub-testo-corpo')
            page.get_by_test_id('pub-variante').click()
            check('la scheda «Variante» cambia il testo, e «Copia testo» copia la variante',
                  appears(corpo.filter(has_text=VARIANTE)) and page.get_by_test_id('pub-variante').get_attribute('aria-pressed') == 'true'
                  and copiato('pub-copia-testo', VARIANTE))
            page.get_by_test_id('pub-consigliato').click()
            check('«Consigliato» torna al testo', appears(corpo.filter(has_text=TESTO)) and corpo.inner_text().strip() == TESTO)
            page.get_by_test_id('pub-grafica').nth(1).click()
            check('la seconda slide nella striscia: grande, col suo testo alternativo',
                  appears(page.get_by_test_id('pub-alt').filter(has_text='Una cartolina con un QR code'))
                  and page.get_by_test_id('pub-grafica').nth(1).get_attribute('aria-pressed') == 'true')
            with page.expect_download(timeout=60000) as scaricato:
                page.get_by_test_id('pub-scarica-tutte').click()
            zip_path = OUT / 'grafiche.zip'
            scaricato.value.save_as(zip_path)
            with zipfile.ZipFile(zip_path) as archivio_zip:
                voci = archivio_zip.namelist()
                contenuti = [archivio_zip.read(n) for n in voci]
            check('«Scarica tutte» scarica uno zip con le due slide numerate, i file com\'erano',
                  scaricato.value.suggested_filename == f'{CAMPAGNA}-linkedin.zip' and len(voci) == 2
                  and voci[0].startswith('01-') and voci[1].startswith('02-')
                  and contenuti == [slide['slide-1.png'], slide['slide-2.png']])
            if len(voci) != 2: print(scaricato.value.suggested_filename, voci)
            contrast(page, 'Pubblicazioni: la scheda', '[data-testid=pub-scheda]')
            page.screenshot(path=str(OUT / 'uscita-1280.png'), full_page=True)

            # «Segna pubblicato» con il link: «1 di 2»; il filtro «Da fare» la toglie, «Tutte» la riporta.
            pubblicato = 'https://www.linkedin.com/posts/qrevely-volantini-qr'
            page.get_by_test_id('pub-link-pubblicato').fill(pubblicato)
            page.get_by_test_id('pub-segna').click()
            quando = page.get_by_test_id('pub-pubblicato-quando')
            check('«Segna pubblicato»: la scheda dice quando, chi e il link del post',
                  appears(quando) and 'segnato da Alessandro' in quando.inner_text()
                  and page.get_by_test_id('pub-pubblicato-link').get_attribute('href') == pubblicato
                  and page.get_by_test_id('pub-scheda').get_attribute('data-stato') == 'pubblicato'
                  and pub_api('GET', f'/api/orgs/qrevely/pubblicazioni/{u1}')['body']['linkPubblicato'] == pubblicato)
            page.get_by_test_id('pub-back').click()
            page.get_by_test_id('pub-list').wait_for(timeout=10000)
            check('la campagna dice «1 di 2 pubblicate»; con «Da fare» l\'uscita pubblicata non c\'è',
                  conto(cid, '1 di 2 pubblicate') and righe(cid) == [u2]
                  and page.get_by_test_id('pub-filtro-da-fare').get_attribute('aria-pressed') == 'true')
            page.get_by_test_id('pub-filtro-tutte').click()
            check('con «Tutte» torna, «Pubblicato», e il filtro sta nell\'indirizzo',
                  appears(page.locator(f'[data-testid=pub-row][data-id="{u1}"][data-stato=pubblicato]'))
                  and righe(cid) == [u1, u2] and 'filtro=tutte' in page.url)
            page.get_by_test_id('pub-filtro-da-fare').click()
            check('di nuovo «Da fare»: sparisce', vanishes(page.locator(f'[data-testid=pub-row][data-id="{u1}"]')) and righe(cid) == [u2])
            scheda(u1, 'pubblicato')
            page.get_by_test_id('pub-annulla').click()
            check('«Non ancora pubblicato» la riporta: di nuovo «Pronto», il campo del link e «Segna pubblicato»',
                  appears(page.locator('[data-testid=pub-scheda][data-stato=pronto]')) and appears(page.get_by_test_id('pub-segna'))
                  and pub_api('GET', f'/api/orgs/qrevely/pubblicazioni/{u1}')['body']['pubblicato'] is None)
            elenco()
            check('e la campagna torna a «0 di 2 pubblicate», con le due uscite', conto(cid, '0 di 2 pubblicate') and righe(cid) == [u1, u2])

            # Nuova uscita senza data: in fondo alla campagna e in «Da sistemare».
            page.get_by_test_id('pub-nuova').click()
            nuova_box = page.get_by_test_id('pub-nuova-box')
            nuova_box.wait_for(timeout=5000)
            nuova_box.get_by_test_id('pub-form-campagna').select_option(str(cid))
            nuova_box.get_by_test_id('pub-form-canale').select_option('facebook')
            nuova_box.get_by_test_id('pub-form-account').fill('Pagina QRevely')
            nuova_box.get_by_test_id('pub-form-testo').fill('Un post per Facebook, la data la decidiamo dopo.')
            contrast(page, 'Pubblicazioni: «Nuova uscita»', '[data-testid=pub-nuova-box]')
            nuova_box.get_by_test_id('pub-form-salva').click()
            page.wait_for_url(re.compile(rf'{re.escape(URL)}/o/qrevely/pubblicazioni/\d+$'), timeout=10000)
            u3 = int(page.url.rsplit('/', 1)[1])
            page.get_by_test_id('pub-head').wait_for(timeout=10000)
            nuova = pub_api('GET', f'/api/orgs/qrevely/pubblicazioni/{u3}')['body']
            check('«Nuova uscita» senza data: salvata nella campagna, la scheda dice «Senza data»',
                  nuova['campagnaId'] == cid and nuova['data'] is None and nuova['senzaData'] is True
                  and nuova['autore'] == 'Alessandro' and appears(page.get_by_test_id('pub-head').get_by_test_id('pub-senza-data')))
            elenco()
            appears(gruppo(cid).get_by_test_id('pub-row').nth(2))
            check('l\'elenco: l\'uscita senza data in fondo alla campagna, con «Senza data», e «0 di 3 pubblicate»',
                  righe(cid) == [u1, u2, u3] and conto(cid, '0 di 3 pubblicate')
                  and page.locator(f'[data-testid=pub-row][data-id="{u3}"] [data-testid=pub-row-quando]').inner_text() == 'Senza data')
            page.get_by_test_id('tab-calendario').click()
            page.get_by_test_id('pub-cal').wait_for(timeout=10000)
            sistemare = page.get_by_test_id('pub-da-sistemare')
            check('il calendario: l\'uscita senza data nel riquadro «Da sistemare», «1 senza data»',
                  page.url == f'{URL}/o/qrevely/pubblicazioni/calendario'
                  and appears(sistemare.locator(f'[data-testid=pub-sistemare-uscita][data-id="{u3}"]'))
                  and sistemare.get_by_test_id('pub-sistemare-uscita').count() == 1
                  and sistemare.get_by_test_id('pub-sistemare-senza-data').inner_text() == '1 senza data'
                  and sistemare.get_by_test_id('pub-sistemare-ritardo').count() == 0
                  and page.locator('.pub-cal-grid').count() == 1)
            # Le due uscite di Alessia nei loro giorni (la settimana giusta, con le frecce).
            for _ in range(2):
                if page.locator(f'[data-testid=pub-cal-day][data-day="{giorno(3)}"]').count():
                    break
                page.get_by_test_id('pub-cal-next').click()
            check('il calendario: le uscite di Alessia nei loro giorni',
                  appears(page.locator(f'[data-testid=pub-cal-day][data-day="{giorno(3)}"] [data-testid=pub-cal-uscita][data-id="{u1}"]'))
                  and (page.locator(f'[data-testid=pub-cal-day][data-day="{giorno(4)}"]').count() == 0
                       or page.locator(f'[data-testid=pub-cal-day][data-day="{giorno(4)}"] [data-testid=pub-cal-uscita][data-id="{u2}"]').count() == 1))
            contrast(page, 'Pubblicazioni: calendario', '[data-testid=pub-cal]')
            page.screenshot(path=str(OUT / 'calendario-1280.png'), full_page=True)

            # «Chiedi la grafica» sul posto vuoto: un task nel Backlog per Maria, con il link alla scheda.
            scheda(u2, 'manca-grafica')
            page.get_by_test_id('pub-chiedi-grafica').click()
            chiedi = page.get_by_test_id('pub-chiedi-box')
            check('«Chiedi la grafica»: di partenza Maria, che ha fatto le altre grafiche della campagna',
                  appears(chiedi) and chiedi.get_by_test_id('pub-chiedi-agente').input_value() == 'Maria'
                  and 'I tre stampati affiancati' in page.get_by_test_id('pub-grafica-descrizione').inner_text())
            page.get_by_test_id('pub-chiedi-conferma').click()
            chiesta = page.get_by_test_id('pub-chiesta')
            appears(chiesta)
            task_link = chiesta.locator('a').get_attribute('href') or ''
            chiesto = next((t for t in api_get(page, '/api/orgs/qrevely/tasks') if task_link.endswith('/tasks/' + t['id'])), {})
            check('«Chiedi»: «Chiesta a Maria … (nel Backlog)», e il task è nel Backlog per Maria con il link alla scheda',
                  'Chiesta a Maria' in chiesta.inner_text() and '(nel Backlog)' in chiesta.inner_text()
                  and chiesto.get('fase') == 'backlog' and chiesto.get('agente') == 'Maria'
                  and chiesto.get('titolo', '').startswith(f'Grafica per {CAMPAGNA}')
                  and f'/o/qrevely/pubblicazioni/{u2}' in (chiesto.get('richiesta') or ''))
            if chiesto.get('fase') != 'backlog' or f'/o/qrevely/pubblicazioni/{u2}' not in (chiesto.get('richiesta') or ''): print(chiesto)
            chiesta.locator('a').click()
            page.get_by_test_id('task-detail').wait_for(timeout=10000)
            check('il link porta al task chiesto', page.get_by_test_id('task-title').inner_text().startswith(f'Grafica per {CAMPAGNA}'))

            # Il telefono: elenco, calendario (un elenco per giorno) e scheda senza scorrimento di lato.
            page.set_viewport_size({'width': 390, 'height': 844})
            elenco()
            appears(gruppo(cid).get_by_test_id('pub-row').nth(2))
            phone_ok(page, 'Pubblicazioni: elenco', '[data-testid=pub-list]')
            contrast(page, 'Pubblicazioni: elenco a 390', '[data-testid=pub-list]')
            page.screenshot(path=str(OUT / 'pubblicazioni-390.png'), full_page=True)
            page.goto(f'{URL}/o/qrevely/pubblicazioni/calendario')
            page.get_by_test_id('pub-cal').wait_for(timeout=10000)
            appears(page.locator('.pub-cal-list'))
            check('a 390 il calendario è un elenco per giorno, non la griglia',
                  page.locator('.pub-cal-list').count() == 1 and page.locator('.pub-cal-grid').count() == 0
                  and page.locator('.pub-cal-list [data-testid=pub-cal-day]').count() == 7)
            phone_ok(page, 'Pubblicazioni: calendario', '[data-testid=pub-cal]')
            contrast(page, 'Pubblicazioni: calendario a 390', '[data-testid=pub-cal]')
            page.screenshot(path=str(OUT / 'calendario-390.png'), full_page=True)
            scheda(u1, 'pronto')
            appears(page.get_by_test_id('pub-visore').locator('img'))
            phone_ok(page, 'Pubblicazioni: scheda', '[data-testid=pub-scheda]')
            contrast(page, 'Pubblicazioni: scheda a 390', '[data-testid=pub-scheda]')
            page.screenshot(path=str(OUT / 'uscita-390.png'), full_page=True)
            page.set_viewport_size({'width': 1280, 'height': 800})

            real = [e for e in errors[seen:] if 'favicon' not in e and '404' not in e and '409 (Conflict)' not in e and '400 (Bad Request)' not in e]
            check('Pubblicazioni: nessun errore in console', not real)
            if real: print(real[:5])
            PUB_LETTORE.update({'campagna': cid, 'carosello': u1, 'vuota': u2})
        except Exception as error:
            broken('pubblicazioni', error)
        finally:
            for nome in ['fake-pubblicazioni.json', 'fake-grafiche.json']:
                (DATI / nome).unlink(missing_ok=True)
            ctx.clear_permissions()
            page.set_viewport_size({'width': 1280, 'height': 800})
        page.goto(f'{URL}/o/qrevely/tasks')
        page.get_by_test_id('column-da-fare').wait_for(timeout=10000)

        # Accesso: un invito da lettore da Persone, accettato in un secondo
        # browser; il lettore vede la bacheca senza comandi; Account; «Esci» porta
        # ad «Accedi» e l'accesso riporta dov'era; il ruolo cambia e la persona si
        # toglie; il link del proprietario non vale più.
        LIA = {'nome': 'Lia', 'email': 'lia@prova.invalid', 'password': 'la password di Lia'}
        guest = None
        try:
            page.set_viewport_size({'width': 1280, 'height': 800})
            open_tab(page, 'nav-settings', 'persone')
            page.get_by_test_id('people-page').wait_for(timeout=10000)
            rows = page.get_by_test_id('person-row')
            appears(rows.first)
            check('Persone: il proprietario per primo, senza ruolo da cambiare né «Togli»',
                  rows.count() == 1 and 'Alessandro' in rows.first.inner_text() and 'Proprietario' in rows.first.inner_text()
                  and rows.first.get_by_test_id('person-role').count() == 0 and rows.first.get_by_test_id('person-remove').count() == 0)
            check('Persone: ancora nessun invito aperto', page.get_by_test_id('invite-row').count() == 0)
            page.get_by_test_id('invite-email-field').fill(LIA['email'])
            page.get_by_test_id('invite-role').select_option('lettore')
            page.get_by_test_id('invite-create').click()
            field = page.get_by_test_id('invite-link')
            field.wait_for(timeout=5000)
            invite = field.input_value()
            check("l'invito dà il link da copiare", re.fullmatch(rf'{re.escape(URL)}/invito/[A-Za-z0-9_-]{{43}}', invite) is not None)
            page.get_by_test_id('invite-copy').click()
            check('«Copia» diventa «Copiato»', appears(page.get_by_test_id('invite-copy').filter(has_text='Copiato')))
            # Gli appunti che non si possono usare: niente «Copiato», il link
            # resta selezionato da copiare a mano.
            page.evaluate("""() => {
                window.__copia = [navigator.clipboard.writeText, document.execCommand];
                navigator.clipboard.writeText = () => Promise.reject(new Error('negato'));
                document.execCommand = () => false;
            }""")
            page.get_by_test_id('invite-copy').click()
            check('copia non riuscita: resta «Copia» e il link è selezionato',
                  appears(page.get_by_test_id('invite-copy').filter(has_text=re.compile(r'^\s*Copia\s*$')))
                  and page.evaluate("""() => {
                      const f = document.querySelector('[data-testid=invite-link]');
                      return document.activeElement === f && f.selectionStart === 0 && f.selectionEnd === f.value.length;
                  }"""))
            page.evaluate("""() => {
                [navigator.clipboard.writeText, document.execCommand] = window.__copia;
            }""")
            # Il link per un account nuovo aperto da chi è già dentro: avvisa che
            # accettando si entra con l'altro account.
            other = ctx.new_page()
            other.goto(invite)
            other.get_by_test_id('invite-page').wait_for(timeout=10000)
            switch = other.get_by_test_id('invite-switch')
            check("invito per un account nuovo aperto dal proprietario: «Sei dentro come Alessandro»",
                  appears(switch) and f"Sei dentro come Alessandro: salvando, entri come {LIA['email']}" in switch.inner_text()
                  and other.get_by_test_id('invite-nome').is_visible())
            other.close()
            opened = page.get_by_test_id('invite-row')
            check("l'invito aperto in elenco con email, ruolo e «Annulla»", appears(opened.first) and opened.count() == 1
                  and LIA['email'] in opened.first.inner_text() and 'Lettore' in opened.first.inner_text()
                  and opened.first.get_by_test_id('invite-cancel').is_visible())
            contrast(page, 'Persone con un invito')
            page.screenshot(path=str(OUT / 'persone.png'), full_page=True)

            # Un secondo browser, senza sessione, apre il link.
            guest = b.new_context(viewport={'width': 390, 'height': 800})
            guest.set_default_timeout(20000)
            gpage = guest.new_page()
            gerrors = []
            gpage.on('pageerror', lambda e: gerrors.append(str(e)))
            gpage.goto(invite)
            gpage.get_by_test_id('invite-page').wait_for(timeout=10000)
            told = gpage.get_by_test_id('invite-page').inner_text()
            check("l'invito dice organizzazione, email e ruolo", all(t in told for t in ['QRevely', LIA['email'], 'lettore']))
            phone_ok(gpage, "«Accetta l'invito»")
            contrast(gpage, "«Accetta l'invito» a 390")
            gpage.screenshot(path=str(OUT / 'invito-390.png'), full_page=True)
            gpage.get_by_test_id('invite-nome').fill(LIA['nome'])
            gpage.get_by_test_id('invite-password').fill(LIA['password'])
            gpage.get_by_test_id('invite-submit').click()
            gpage.get_by_test_id('column-da-fare').wait_for(timeout=15000)
            check("invito accettato nel secondo browser: la bacheca di QRevely", gpage.url == f'{URL}/o/qrevely/tasks')
            gpage.get_by_test_id('task-card').first.wait_for(timeout=5000)
            check('il lettore vede i task, ma non «Nuovo task»', gpage.get_by_test_id('task-card').count() > 0 and gpage.get_by_test_id('new-task').count() == 0)
            check('il lettore: nessun pulsante sulle schede, nessun trascinamento, nessun «aspettano te»',
                  gpage.get_by_test_id('card-move').count() == 0 and gpage.locator('[data-testid=task-card][draggable=true]').count() == 0
                  and gpage.get_by_test_id('inbox').count() == 0)
            contrast(gpage, 'bacheca del lettore a 390')
            gpage.get_by_test_id('task-link').first.click()
            gpage.get_by_test_id('task-detail').wait_for(timeout=5000)
            commands = ['task-move', 'task-confirm', 'delete-task-open', 'stop-task', 'request-save', 'notes-field', 'task-titolo', 'toggle-all']
            check('il lettore: il dettaglio del task senza comandi', gpage.locator(', '.join(f'[data-testid={t}]' for t in commands)).count() == 0)
            # Le attese per il lettore: le legge, senza «È pronto», ✕, «Aggiungi attesa», senza la striscia dei pronti.
            if ATTESE_LETTORE:
                check('il lettore: nessuna seconda riga «pronti da avviare» sulla bacheca', gpage.get_by_test_id('inbox-pronti').count() == 0)
                rpage = guest.new_page()
                rpage.goto(f"{URL}/o/qrevely/tasks/{ATTESE_LETTORE['task']}")
                rpage.get_by_test_id('task-detail').wait_for(timeout=10000)
                appears(rpage.get_by_test_id('attese-box'))
                check('il lettore: le attese si leggono, senza «È pronto», ✕ né «Aggiungi attesa»',
                      rpage.get_by_test_id('attese-box').is_visible() and rpage.get_by_test_id('attesa-row').count() >= 2
                      and all(rpage.get_by_test_id(t).count() == 0 for t in ['attesa-pronta', 'attesa-togli', 'attesa-aggiungi', 'attesa-tipo']))
                contrast(rpage, 'dettaglio con le attese del lettore a 390')
                refused = rpage.evaluate("""async ([id, att]) => (await fetch(`/api/orgs/qrevely/tasks/${id}/attese/${att}/pronta`,
                    {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'})).status""", [ATTESE_LETTORE['task'], ATTESE_LETTORE['attesa']])
                check('il lettore: «È pronto» dall\'API è rifiutato (403)', refused == 403)
                rpage.close()
            gpage.go_back()
            gpage.get_by_test_id('column-da-fare').wait_for(timeout=5000)
            gpage.goto(f'{URL}/o/qrevely/azienda')
            gpage.get_by_test_id('azienda').wait_for(timeout=10000)
            appears(gpage.get_by_test_id('azienda-view'))
            check('il lettore: la pagina Azienda si legge, senza pausa, modulo né «Fai il punto ora»',
                  gpage.get_by_test_id('azienda-view').count() == 1 and gpage.get_by_test_id('pausa-box').count() == 1
                  and gpage.get_by_test_id('pausa-ferma').count() == 0 and gpage.get_by_test_id('azienda-form').count() == 0
                  and gpage.get_by_test_id('fai-il-punto').count() == 0)
            gpage.go_back()
            gpage.get_by_test_id('column-da-fare').wait_for(timeout=5000)
            # Il lettore e i Documenti: li legge e li scarica, senza Carica, cartelle né modifiche.
            gpage.goto(f'{URL}/o/qrevely/documenti')
            gpage.get_by_test_id('documenti-page').wait_for(timeout=10000)
            appears(gpage.get_by_test_id('doc-row').first)
            check('il lettore vede i Documenti, ma non «Carica», «+ Cartella» né i menu delle cartelle',
                  gpage.get_by_test_id('doc-row').count() >= 2 and gpage.get_by_test_id('doc-carica').count() == 0
                  and gpage.get_by_test_id('doc-folder-new').count() == 0 and gpage.get_by_test_id('doc-folder-menu').count() == 0)
            contrast(gpage, 'Documenti del lettore a 390')
            gpage.get_by_test_id('doc-link').first.click()
            gpage.get_by_test_id('doc-page').wait_for(timeout=10000)
            appears(gpage.get_by_test_id('doc-scarica'))
            check('il lettore: la pagina del documento ha «Scarica», senza Modifica, Sostituisci, Elimina né «Titolo, cartella e tag»',
                  gpage.get_by_test_id('doc-scarica').count() == 1
                  and all(gpage.get_by_test_id(t).count() == 0 for t in ['doc-modifica', 'doc-sostituisci', 'doc-elimina', 'doc-dettagli']))
            some = gpage.evaluate("""async () => { const docs = (await (await fetch('/api/orgs/qrevely/documenti')).json()).documenti;
                const r = await fetch('/api/orgs/qrevely/documenti/' + docs[0].id, {method: 'DELETE'});
                const g = await fetch('/api/orgs/qrevely/documenti/' + docs[0].id + '/file'); return [r.status, g.status]; }""")
            check('il lettore: eliminare un documento dall\'API è vietato (403), leggerne il file no (200)', some == [403, 200])
            # Il lettore e le Pubblicazioni: legge, copia e scarica; niente Nuova uscita, menu
            # delle campagne, Modifica, Elimina, Segna pubblicato né Chiedi la grafica.
            if PUB_LETTORE:
                try:
                    gpage.goto(f'{URL}/o/qrevely/pubblicazioni')
                    gpage.get_by_test_id('pub-list').wait_for(timeout=10000)
                    appears(gpage.get_by_test_id('pub-row').nth(2))
                    check('il lettore vede le Pubblicazioni, senza «Nuova uscita» né il menu delle campagne',
                          gpage.get_by_test_id('nav-pubblicazioni').count() == 1 and gpage.get_by_test_id('pub-row').count() >= 3
                          and gpage.get_by_test_id('pub-nuova').count() == 0 and gpage.get_by_test_id('pub-campagna-menu').count() == 0)
                    phone_ok(gpage, 'Pubblicazioni del lettore: elenco', '[data-testid=pub-list]')
                    comandi = ['pub-modifica', 'pub-elimina', 'pub-segna', 'pub-link-pubblicato', 'pub-annulla', 'pub-chiedi-grafica']
                    for uid, cosa in [(PUB_LETTORE['carosello'], 'il carosello'), (PUB_LETTORE['vuota'], 'il posto vuoto')]:
                        gpage.goto(f'{URL}/o/qrevely/pubblicazioni/{uid}')
                        gpage.get_by_test_id('pub-head').wait_for(timeout=10000)
                        appears(gpage.get_by_test_id('pub-copia-testo'))
                        check(f'il lettore: la scheda ({cosa}) si legge, si copia e si scarica, senza Modifica, Elimina, Segna pubblicato né Chiedi la grafica',
                              gpage.get_by_test_id('pub-copia-testo').count() == 1 and gpage.get_by_test_id('pub-pubblicato').inner_text().strip() == 'Non ancora pubblicato'
                              and all(gpage.get_by_test_id(t).count() == 0 for t in comandi)
                              and (uid != PUB_LETTORE['carosello'] or gpage.get_by_test_id('pub-scarica-tutte').count() == 1))
                    phone_ok(gpage, 'Pubblicazioni del lettore: scheda', '[data-testid=pub-scheda]')
                    contrast(gpage, 'Pubblicazioni del lettore a 390', '[data-testid=pub-scheda]')
                    vietato = gpage.evaluate("""async ([u, c]) => {
                        const json = {'Content-Type': 'application/json'};
                        const s = async (m, url, b) => (await fetch('/api/orgs/qrevely/' + url, {method: m, headers: json, body: b && JSON.stringify(b)})).status;
                        return [await s('POST', `pubblicazioni/${u}/pubblicato`, {}), await s('PATCH', `pubblicazioni/${u}`, {testo: 'del lettore'}),
                                await s('DELETE', `pubblicazioni/${u}`), await s('POST', 'pubblicazioni', {campagnaId: c, canale: 'linkedin', account: 'x', formato: 'post'}),
                                await s('POST', `pubblicazioni/${u}/chiedi-grafica`, {agente: 'Maria'}), await s('GET', `pubblicazioni/${u}`),
                                (await fetch(`/api/orgs/qrevely/pubblicazioni/${u}/grafiche.zip`)).status]; }""",
                                            [PUB_LETTORE['carosello'], PUB_LETTORE['campagna']])
                    check('il lettore: segnare, cambiare, eliminare, creare e chiedere dall\'API è vietato (403); leggere e scaricare lo zip no (200)',
                          vietato == [403, 403, 403, 403, 403, 200, 200])
                    if vietato != [403, 403, 403, 403, 403, 200, 200]: print(vietato)
                except Exception as error:
                    broken('Pubblicazioni del lettore', error)
            # Cervello del lettore: legge tutto (argomenti, coda con la proposta, mappa che a 390 è l'elenco,
            # una nota, un confronto), senza nessuna azione; l'API dice di no (403) e leggere sì (200).
            try:
                azioni = ['cervello-nuova', 'nota-conferma', 'nota-scarta', 'nota-modifica', 'nota-fissa', 'nota-applica', 'nota-confronta', 'nota-azioni']
                def azioni_n():
                    return gpage.locator(', '.join(f'[data-testid={t}]' for t in azioni)).count()
                gpage.goto(f'{URL}/o/qrevely/cervello')
                gpage.get_by_test_id('cervello-page').wait_for(timeout=10000)
                appears(gpage.get_by_test_id('cervello-nota-riga').first)
                check('il lettore vede il Cervello (voce, argomenti, note) senza «Nuova nota» né altre azioni',
                      gpage.get_by_test_id('nav-cervello').count() == 1 and gpage.get_by_test_id('cervello-nota-riga').count() >= 8
                      and gpage.get_by_test_id('cervello-argomento').count() == 3 and azioni_n() == 0)
                phone_ok(gpage, 'Cervello del lettore: gli argomenti')
                contrast(gpage, 'Cervello del lettore a 390: gli argomenti', '[data-testid=cervello-page]')
                da_rivedere = len(cv_call(gpage, 'GET', 'note?stato=da-rivedere')['body']['note'])
                gpage.goto(f'{URL}/o/qrevely/cervello?vista=da-rivedere')
                gpage.get_by_test_id('cervello-da-rivedere').wait_for(timeout=10000)
                appears(gpage.get_by_test_id('cervello-nota-riga').first)
                check('il lettore: la coda «Da rivedere» si legge (note e proposta), senza Conferma, Correggi, Scarta né «Confronta e applica»',
                      da_rivedere == 2 and gpage.get_by_test_id('cervello-nota-riga').count() == da_rivedere and azioni_n() == 0
                      and 'Proposta di aggiornamento' in gpage.get_by_test_id('cervello-da-rivedere').inner_text())
                contrast(gpage, 'Cervello del lettore a 390: la coda', '[data-testid=cervello-page]')
                gpage.goto(f'{URL}/o/qrevely/cervello?vista=mappa')
                appears(gpage.get_by_test_id('cervello-nota-riga').first)
                check('il lettore a 390: la scheda Mappa è l\'elenco, senza azioni',
                      gpage.get_by_test_id('cervello-mappa').count() == 0 and gpage.get_by_test_id('cervello-nota-riga').count() >= 8 and azioni_n() == 0)
                gpage.goto(f"{URL}/o/qrevely/cervello/{CV['Tono del marchio']}")
                gpage.get_by_test_id('nota-testo').wait_for(timeout=10000)
                check('il lettore: la nota si legge (testo, fonte, «Citata da»), senza Modifica, Conferma, Fissa né Scarta',
                      'frasi corte' in gpage.get_by_test_id('nota-testo').inner_text() and gpage.get_by_test_id('nota-fonte').count() == 1
                      and appears(gpage.get_by_test_id('nota-citata-da')) and azioni_n() == 0)
                phone_ok(gpage, 'Cervello del lettore: una nota')
                contrast(gpage, 'Cervello del lettore a 390: una nota', '[data-testid=nota-page]')
                gpage.goto(f"{URL}/o/qrevely/cervello/{CV['proposta calendario']}")
                gpage.get_by_test_id('nota-confronto').wait_for(timeout=10000)
                check('il lettore: la proposta col confronto si legge, senza «Applica»',
                      'Uscite di dicembre: una a settimana.' in gpage.get_by_test_id('nota-confronto-proposta').inner_text() and azioni_n() == 0)
                contrast(gpage, 'Cervello del lettore a 390: il confronto', '[data-testid=nota-page]')
                api = [cv_call(gpage, 'POST', 'note', {'titolo': 'Del lettore', 'testo': 'x'})['status'],
                       cv_call(gpage, 'PATCH', f"note/{CV['Tono del marchio']}", {'stato': 'scartata'})['status'],
                       cv_call(gpage, 'POST', f"note/{CV['proposta calendario']}/applica")['status'],
                       cv_call(gpage, 'DELETE', f"note/{CV['Tono del marchio']}")['status'],
                       cv_call(gpage, 'GET', f"note/{CV['Tono del marchio']}")['status'],
                       cv_call(gpage, 'GET', 'mappa')['status']]
                check('il lettore: creare, cambiare, applicare ed eliminare una nota dall\'API è vietato (403), leggere no (200)',
                      api == [403, 403, 403, 403, 200, 200] and cv_call(page, 'GET', f"note/{CV['proposta calendario']}")['status'] == 200
                      and len(cv_find('Del lettore')) == 0 and cv_call(page, 'GET', f"note/{CV['Tono del marchio']}")['body']['stato'] == 'confermata')
            except Exception as error:
                broken('Cervello del lettore', error)
            # Il lettore e «AI collegate»: nessuna scheda, l'indirizzo chiuso, l'API che dice di no.
            gpage.goto(f'{URL}/o/qrevely/azienda')
            gpage.get_by_test_id('azienda').wait_for(timeout=10000)
            check('il lettore: nelle Impostazioni (l\'Azienda) nessuna scheda «AI collegate»', gpage.get_by_test_id('tab-ai').count() == 0
                  and gpage.get_by_test_id('page-tabs').count() == 0)
            gpage.goto(f'{URL}/o/qrevely/ai')
            check('il lettore: l\'indirizzo di «AI collegate» è chiuso, senza le schede delle AI',
                  appears(gpage.get_by_test_id('no-permission'), 10000) and gpage.get_by_test_id('ai-fornitore').count() == 0)
            refused = gpage.evaluate("""async () => {
                const json = {'Content-Type': 'application/json'};
                return [(await fetch('/api/orgs/qrevely/fornitori')).status,
                    (await fetch('/api/orgs/qrevely/fornitori/codex', {method: 'PUT', headers: json, body: '{"usabile": true}'})).status,
                    (await fetch('/api/fornitori/codex/verifica-recinto', {method: 'POST', headers: json, body: '{}'})).status];
            }""")
            check('il lettore: leggere le AI, cambiarle e lanciare la verifica dall\'API è vietato (403)', refused == [403, 403, 403])
            # Il lettore e «Rinomina»: la pagina del dipendente senza il pulsante, l'API che dice di no.
            gpage.goto(f'{URL}/o/qrevely/agents/Sofia')
            gpage.get_by_test_id('agent-detail').wait_for(timeout=10000)
            refused = gpage.evaluate("""async () => (await fetch('/api/orgs/qrevely/agents/Sofia/rinomina', {method: 'POST',
                headers: {'Content-Type': 'application/json'}, body: '{"nuovo": "Sofia-Lettore"}'})).status""")
            check('il lettore: la pagina del dipendente senza «Rinomina», «Modifica» né «Disattiva»; rinominare dall\'API è vietato (403) e Sofia resta Sofia',
                  gpage.get_by_test_id('agent-rinomina').count() == 0 and gpage.get_by_test_id('edit-agent').count() == 0
                  and gpage.get_by_test_id('agent-toggle').count() == 0 and refused == 403
                  and api_get(page, '/api/orgs/qrevely/agents/Sofia')['nome'] == 'Sofia')
            gpage.goto(f'{URL}/o/qrevely/tasks')
            gpage.get_by_test_id('column-da-fare').wait_for(timeout=10000)
            gpage.screenshot(path=str(OUT / 'lettore-390.png'), full_page=True)
            gpage.get_by_test_id('menu-button').click()
            gpage.wait_for_timeout(400)
            side = gpage.get_by_test_id('sidebar')
            check('il lettore nella sidebar: Lia, «Lettore», Impostazioni porta solo all\'Azienda',
                  gpage.get_by_test_id('me-name').inner_text() == 'Lia' and gpage.get_by_test_id('me-role').inner_text() == 'Lettore'
                  and side.get_by_test_id('nav-persone').count() == 0
                  and side.get_by_test_id('nav-settings').get_attribute('href') == '/o/qrevely/azienda')
            heights = gpage.evaluate("""() => [...document.querySelectorAll('[data-testid=me-box] a, [data-testid=me-box] button')].map(e => e.getBoundingClientRect().height)""")
            check('a 390 Account ed Esci alti almeno 44 px', len(heights) == 2 and min(heights) >= 44)
            contrast(gpage, 'a 390 sidebar del lettore')
            gpage.get_by_test_id('nav-account').click()
            gpage.get_by_test_id('account-page').wait_for(timeout=10000)
            check('Account: nome ed email di Lia', gpage.get_by_test_id('account-nome').input_value() == 'Lia'
                  and LIA['email'] in gpage.get_by_test_id('account-page').inner_text())
            phone_ok(gpage, 'Account')
            contrast(gpage, 'Account a 390')
            gpage.screenshot(path=str(OUT / 'account-390.png'), full_page=True)
            gpage.get_by_test_id('account-nome').fill('Lia Rossi')
            gpage.get_by_test_id('account-nome-save').click()
            check('Account: il nome nuovo arriva nella sidebar', appears(gpage.get_by_test_id('account-saved'))
                  and gpage.get_by_test_id('me-name').text_content() == 'Lia Rossi')
            gpage.get_by_test_id('menu-button').click()
            gpage.wait_for_timeout(400)
            gpage.get_by_test_id('logout').click()
            gpage.get_by_test_id('login-page').wait_for(timeout=10000)
            check('«Esci» porta ad «Accedi»', gpage.url == f'{URL}/entra')
            gpage.goto(f'{URL}/o/qrevely/agents')
            gpage.get_by_test_id('login-page').wait_for(timeout=10000)
            check('dopo «Esci» la sessione non vale più', gpage.url == f'{URL}/entra?dopo=%2Fo%2Fqrevely%2Fagents')
            gpage.get_by_test_id('login-email').fill(LIA['email'])
            gpage.get_by_test_id('login-password').fill(LIA['password'])
            gpage.get_by_test_id('login-submit').click()
            gpage.get_by_test_id('agents-page').wait_for(timeout=10000)
            check('accedendo si torna dov\'eri, senza «Nuovo dipendente»', gpage.url == f'{URL}/o/qrevely/agents' and gpage.get_by_test_id('new-agent').count() == 0)
            # Un «dopo» che porterebbe fuori dalla bacheca (tab che il parser
            # degli URL toglie, doppia barra, «..» che lascia «//») vale «/»:
            # si resta qui, senza errori.
            for dopo in ['/%09/evil.com', '//evil.com', '/..//evil.com', '/%2e%2e//evil.com']:
                seen_errors = len(gerrors)
                gpage.goto(f'{URL}/entra?dopo={dopo}')
                gpage.wait_for_url(re.compile(re.escape(URL) + r'/o/qrevely/'), timeout=10000)
                gpage.get_by_test_id('column-da-fare').wait_for(timeout=10000)
                check(f'«dopo={dopo}» porta alla bacheca, non fuori', gpage.url == f'{URL}/o/qrevely/tasks'
                      and len(gerrors) == seen_errors and gpage.get_by_test_id('login-error').count() == 0)

            # Il proprietario la fa membro: ricaricata la bacheca, Lia può creare task.
            page.reload()
            page.get_by_test_id('people-page').wait_for(timeout=10000)
            lia = page.get_by_test_id('person-row').filter(has_text='Lia Rossi')
            lia.wait_for(timeout=5000)
            check('Persone: Lia da lettore, e l\'invito usato non c\'è più', lia.get_by_test_id('person-role').input_value() == 'lettore'
                  and page.get_by_test_id('invite-row').count() == 0)
            page.set_viewport_size({'width': 390, 'height': 800})
            phone_ok(page, 'Persone', 'main')
            contrast(page, 'Persone a 390')
            page.screenshot(path=str(OUT / 'persone-390.png'), full_page=True)
            page.set_viewport_size({'width': 1280, 'height': 800})
            with page.expect_response(lambda r: '/persone/' in r.url and r.request.method == 'PUT'):
                lia.get_by_test_id('person-role').select_option('membro')
            gpage.goto(f'{URL}/o/qrevely/tasks')
            check('da membro Lia vede «Nuovo task» e i pulsanti sulle schede', appears(gpage.get_by_test_id('new-task'))
                  and appears(gpage.get_by_test_id('card-move').first))
            gpage.goto(f'{URL}/o/qrevely/ai')
            check('da membro Lia non ha «AI collegate»: l\'indirizzo è chiuso e nelle Impostazioni non c\'è la scheda',
                  appears(gpage.get_by_test_id('no-permission'), 10000) and gpage.get_by_test_id('ai-fornitore').count() == 0
                  and gpage.get_by_test_id('tab-ai').count() == 0)
            gpage.goto(f'{URL}/o/qrevely/tasks')
            gpage.get_by_test_id('column-da-fare').wait_for(timeout=10000)
            # Da amministratrice vede le Impostazioni, ma eliminare è solo del proprietario.
            with page.expect_response(lambda r: '/persone/' in r.url and r.request.method == 'PUT'):
                lia.get_by_test_id('person-role').select_option('amministratore')
            gpage.goto(f'{URL}/o/qrevely/settings')
            gpage.get_by_test_id('org-form').wait_for(timeout=10000)
            gpage.wait_for_timeout(500)
            check('da amministratrice a 390 Lia ha le Impostazioni ma non «Elimina organizzazione»',
                  gpage.get_by_test_id('delete-org').count() == 0 and gpage.get_by_test_id('org-save').is_visible())
            # Da amministratrice vede «AI collegate» e può spegnere un'AI, ma la verifica del recinto è del proprietario.
            gpage.goto(f'{URL}/o/qrevely/ai')
            gpage.get_by_test_id('ai-fornitore').nth(1).wait_for(timeout=30000)
            appears(gpage.get_by_test_id('ai-recinto'), 10000)
            check('da amministratrice Lia vede «AI collegate» (la scheda, le due AI, «Usabile») ma non «Verifica il recinto»',
                  gpage.get_by_test_id('tab-ai').count() == 1 and gpage.get_by_test_id('ai-fornitore').count() == 2
                  and gpage.get_by_test_id('ai-usabile').count() == 2 and gpage.get_by_test_id('ai-verifica-recinto').count() == 0
                  and gpage.get_by_test_id('ai-recinto-esito').inner_text() == 'Passata')
            phone_ok(gpage, '«AI collegate» di un\'amministratrice', '[data-testid=ai-page]')
            contrast(gpage, '«AI collegate» di un\'amministratrice a 390', '[data-testid=ai-page]')
            check('da amministratrice Lia può leggere le AI (200), ma la verifica del recinto è del proprietario (403)',
                  gpage.evaluate("""async () => [(await fetch('/api/orgs/qrevely/fornitori')).status,
                      (await fetch('/api/fornitori/codex/verifica-recinto', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'})).status]""") == [200, 403])
            gpage.goto(f'{URL}/o/qrevely/tasks')
            gpage.get_by_test_id('task-link').first.wait_for(timeout=10000)

            # Il link per la password di Lia, aperto da chi è dentro come
            # Alessandro: niente «esci prima», solo la password nuova.
            lia.get_by_test_id('person-password').click()
            pw_field = page.get_by_test_id('password-link')
            pw_field.wait_for(timeout=5000)
            pw_link = pw_field.input_value()
            check('il proprietario ha il link per la password di Lia', re.fullmatch(rf'{re.escape(URL)}/invito/[A-Za-z0-9_-]{{43}}', pw_link) is not None)
            page.goto(pw_link)
            page.get_by_test_id('invite-page').wait_for(timeout=10000)
            check('il link della password con un altro account: la password nuova, senza «esci prima»',
                  appears(page.get_by_test_id('invite-password')) and page.get_by_test_id('invite-other').count() == 0
                  and page.get_by_test_id('invite-switch').is_visible() and 'Scegli una password nuova' in page.get_by_test_id('invite-page').inner_text())
            page.goto(f'{URL}/o/qrevely/persone')
            page.get_by_test_id('people-page').wait_for(timeout=10000)
            lia = page.get_by_test_id('person-row').filter(has_text='Lia Rossi')
            lia.wait_for(timeout=5000)

            lia.get_by_test_id('person-remove').click()
            lia.get_by_test_id('person-remove-confirm').click()
            check('«Togli» la toglie da Persone', vanishes(page.get_by_test_id('person-row').filter(has_text='Lia Rossi')))
            # Senza ricaricare: la prima lettura rifiutata (403) rilegge i ruoli,
            # e la pagina di QRevely se ne va.
            gpage.get_by_test_id('task-link').first.click()
            check('tolta, dalla pagina aperta Lia finisce fuori da QRevely',
                  appears(gpage.get_by_test_id('no-orgs'), 10000) and gpage.get_by_test_id('task-detail').count() == 0)
            gpage.reload()
            check('tolta, Lia non vede più QRevely', appears(gpage.get_by_test_id('no-orgs'), 10000) and gpage.get_by_test_id('column-da-fare').count() == 0)

            page.goto(owner_link)
            check('il link del proprietario non vale più: «Accedi»', appears(page.get_by_test_id('setup-done'), 10000)
                  and page.get_by_test_id('setup-nome').count() == 0)
        except Exception as error:
            broken('accesso: Persone, invito, lettore, Account, Esci', error)
        finally:
            if guest:
                guest.close()
        # Il proprietario elimina Prova a 390: riscrive il nome, torna alla
        # bacheca di QRevely, la cartella è nel cestino e Prova non c'è più.
        try:
            page.set_viewport_size({'width': 390, 'height': 800})
            page.goto(f'{URL}/o/prova/settings')
            name_field = page.get_by_test_id('delete-org-name')
            name_field.wait_for(timeout=10000)
            name_field.fill('prova')
            check('«Elimina organizzazione»: con il nome sbagliato il pulsante resta spento', page.get_by_test_id('delete-org-submit').is_disabled())
            name_field.fill('Prova')
            with page.expect_response(lambda r: r.url.endswith('/api/orgs/prova') and r.request.method == 'DELETE') as deleted:
                page.get_by_test_id('delete-org-submit').click()
            page.wait_for_url(f'{URL}/o/qrevely/tasks', timeout=10000)
            page.get_by_test_id('column-da-fare').wait_for(timeout=10000)
            trashed = sorted(d.name for d in (DATI / 'cestino').iterdir()) if (DATI / 'cestino').exists() else []
            check('eliminata Prova: 200, si torna alla bacheca di QRevely, la cartella è nel cestino',
                  deleted.value.status == 200 and len(trashed) == 1 and re.fullmatch(r'prova-\d{4}-\d{2}-\d{2}-\d{6}', trashed[0]) is not None
                  and not (DATI / 'orgs/prova').exists() and (DATI / 'cestino' / trashed[0] / 'org.sqlite').exists())
            check('eliminata Prova: non è più fra le organizzazioni né nel menu',
                  [o['id'] for o in api_get(page, '/api/orgs')] == ['qrevely']
                  and page.evaluate("async () => (await fetch('/api/orgs/prova/tasks')).status") == 404)
        except Exception as error:
            broken('eliminare Prova a 390', error)
        page.set_viewport_size({'width': 1280, 'height': 800})
        page.goto(f'{URL}/o/qrevely/tasks')
        page.get_by_test_id('column-da-fare').wait_for(timeout=10000)

        # Il 409 è quello voluto di «Elimina» con un giro in corso, il 400 il sito
        # non valido dei permessi: Chromium scrive in console ogni risposta di errore.
        real = [e for e in errors if 'favicon' not in e and '404' not in e and '409 (Conflict)' not in e and '400 (Bad Request)' not in e]
        check('nessun errore in console', not real)
        if real: print(real[:5])

        # La verifica del recinto di Codex, dal proprietario: la domanda sulla
        # quota, «Annulla», «Procedi», «in corso» e l'esito che arriva dal
        # server senza ricaricare. Lo script vero fa giri veri con la quota
        # ChatGPT: qui parte uno finto (verifica-finta.mjs) dal «node» finto
        # che il server usa per AI_COMPANY_NODE, e quel node lo lascia passare
        # tutto il resto. Il server si riavvia con quella variabile.
        try:
            stop_server()
            env['AI_COMPANY_NODE'] = str(NODO_FINTO / 'bin/node')
            server = start_server()
            wait_server()
            page.set_viewport_size({'width': 1280, 'height': 800})
            ai_page()
            codex = ai_scheda('codex')
            started = []
            page.on('request', lambda r: started.append(r.url) if r.method == 'POST' and r.url.endswith('/verifica-recinto') else None)
            prima = ai_recinto_file()['data']
            button = codex.get_by_test_id('ai-verifica-recinto')
            button.click()
            domanda = codex.get_by_test_id('ai-verifica-recinto-domanda')
            domanda.wait_for(timeout=5000)
            check('«Verifica il recinto» chiede conferma: la quota dell\'abbonamento ChatGPT, circa 20 giri brevi, qualche minuto',
                  all(t in domanda.inner_text() for t in ['quota', 'ChatGPT', '20 giri', 'qualche minuto', 'Procedere?'])
                  and domanda.get_by_role('button', name='Procedi').is_visible() and domanda.get_by_role('button', name='Annulla').is_visible()
                  and started == [])
            contrast(page, 'la domanda della verifica del recinto', '[data-testid=ai-page]')
            domanda.get_by_role('button', name='Annulla').click()
            check('«Annulla»: la domanda sparisce e non parte nessuna verifica',
                  vanishes(domanda) and started == [] and not ARGS_VERIFICA.exists() and button.is_enabled())
            button.click()
            page.evaluate('window.__stessa = 5')
            with page.expect_response(lambda r: r.url.endswith('/api/fornitori/codex/verifica-recinto') and r.request.method == 'POST') as avviata:
                codex.get_by_test_id('ai-verifica-recinto-conferma').click()
            check('«Procedi»: la verifica parte (202, avviata)', avviata.value.status == 202 and avviata.value.json() == {'avviata': True})
            check('«in corso»: il pulsante dice «Verifica in corso…» ed è spento, la scheda dice «Verifica in corso»',
                  appears(button.filter(has_text='Verifica in corso…'), 5000) and button.is_disabled()
                  and codex.get_by_test_id('ai-recinto-esito').inner_text() == 'Verifica in corso'
                  and api_get(page, '/api/orgs/qrevely/fornitori')[1]['recinto']['inCorso'] is True)
            second = ai_call('POST', '/api/fornitori/codex/verifica-recinto', {})
            check('una seconda verifica mentre la prima gira: 409 «C\'è già una verifica del recinto in corso»',
                  second['status'] == 409 and 'già una verifica del recinto in corso' in second['body']['error'])
            check('a verifica finita la pagina si rilegge da sola (evento del server, senza ricaricare): «Passata» e il pulsante di nuovo acceso',
                  appears(codex.get_by_test_id('ai-recinto-esito').filter(has_text='Passata'), 30000)
                  and appears(button.filter(has_text='Verifica il recinto'), 5000) and button.is_enabled()
                  and page.evaluate('window.__stessa') == 5)
            nuova = ai_recinto_file()
            api_codex = api_get(page, '/api/orgs/qrevely/fornitori')[1]['recinto']
            check('l\'esito nuovo: «passata» per 0.170.0 con la data di adesso, ultima verifica «passata», nessun messaggio di errore',
                  nuova['esito'] == 'passata' and nuova['versione'] == CODEX_VERSIONE and nuova['data'] > prima
                  and api_codex['ok'] is True and api_codex['ultima']['esito'] == 'passata' and api_codex['inCorso'] is False
                  and codex.get_by_test_id('ai-recinto-ultima').count() == 0)
            fatto = json.loads(ARGS_VERIFICA.read_text())
            args = fatto['args']
            check('lo script parte con i giri veri, l\'esito e il registro nella cartella dati, mai con --riusa, col Codex trovato e senza le variabili del server',
                  fatto['script'] == 'verifica-recinto-codex.mjs' and '--giri-veri' in args and '--riusa' not in args
                  and args[args.index('--scrivi-esito') + 1] == str(DATI)
                  and args[args.index('--registro') + 1] == str(DATI / 'fornitori/codex-giri-veri.json')
                  and fatto['codexBin'] == str(CODEX)
                  and not any(k in fatto['env'] for k in ['CODEX_HOME', 'CLAUDE_BIN', 'AI_COMPANY_NODE', 'AI_COMPANY_DATA']))
            page.screenshot(path=str(OUT / 'ai-verifica.png'), full_page=True)
            # Una verifica che non si conclude: l'esito di prima resta e la pagina dice perché.
            (DATI / 'fornitori/fake-verifica-modo').write_text('fallisce')
            button.click()
            codex.get_by_test_id('ai-verifica-recinto-conferma').click()
            ultima = codex.get_by_test_id('ai-recinto-ultima')
            check('una verifica non conclusa: «La verifica non si è conclusa (uscita 1)» con l\'ultima riga dello script, e l\'esito di prima resta «Passata»',
                  appears(ultima, 30000) and 'La verifica non si è conclusa (uscita 1)' in ultima.inner_text() and 'Accesso mancante' in ultima.inner_text()
                  and codex.get_by_test_id('ai-recinto-esito').inner_text() == 'Passata' and ai_recinto_file()['data'] == nuova['data'])
            contrast(page, '«AI collegate» con la verifica non conclusa', '[data-testid=ai-page]')
        except Exception as error:
            broken('la verifica del recinto del proprietario', error)
        finally:
            (DATI / 'fornitori/fake-verifica-modo').unlink(missing_ok=True)
            env.pop('AI_COMPANY_NODE', None)

        # Il server si riavvia con la pagina aperta. Mentre è giù, lo stream
        # degli eventi risponde 503: EventSource si chiude per sempre e l'app
        # deve riaprirlo da sola. Gli errori in console da qui sono attesi.
        try:
            page.set_viewport_size({'width': 1280, 'height': 800})
            to_board(page)
            page.evaluate('window.__stessa = 2')
            page.route('**/api/events', lambda route: route.fulfill(status=503, body=''))
            stop_server()
            page.wait_for_timeout(5000)
            server = start_server()
            wait_server()
            page.unroute('**/api/events')
            other = ctx.new_page()
            other.goto(f'{URL}/o/qrevely/tasks')
            other.get_by_test_id('column-da-fare').wait_for(timeout=10000)
            create(other, 'Creato dopo il riavvio')
            card(page, 'Creato dopo il riavvio').wait_for(timeout=20000)
            check('dopo il riavvio un task da un\'altra scheda compare senza ricaricare', page.evaluate('window.__stessa') == 2)
        except Exception as error:
            broken('riavvio con la pagina aperta', error)
        b.close()
finally:
    stop_server()
    log.close()

failed = [n for n, ok in results if not ok]
print(f'{len(results) - len(failed)}/{len(results)}', 'FAILED:' if failed else 'tutto ok', failed)
print('screenshot in', OUT)
sys.exit(1 if failed else 0)
