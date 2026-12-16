# Le foto delle pagine principali a 1280 e 390 px, con dati finti simili a
# quelli delle bozze approvate, e per ogni pagina un confronto: la sezione
# della bozza accanto alle due foto dell'app. Stessa impostazione di
# board_check.py (repo finto in una cartella temporanea, claude finto, il
# proprietario creato dal link del terminale), su un'altra porta.
# Uso: python3 app/test/browser/foto.py <cartella>   (fuori dal repo)
import base64, datetime, html, json, os, pathlib, shlex, sqlite3, sys

BOARD = pathlib.Path(__file__).resolve().with_name('board_check.py')
REPO = BOARD.parents[3]
BOZZE = REPO / 'docs/superpowers/specs/bozze/2026-11-11-ridisegno'

if len(sys.argv) != 2:
    raise SystemExit('uso: python3 foto.py <cartella>')
DEST = pathlib.Path(sys.argv[1]).expanduser().resolve()
if DEST == REPO or REPO in DEST.parents:
    raise SystemExit(f'la cartella delle foto deve stare fuori dal repo: {DEST}')
DEST.mkdir(parents=True, exist_ok=True)

# L'impostazione di board_check.py fino al segno, sulla porta 4702: crea il
# repo finto e accende il server.
os.environ['BOARD_CHECK_PORT'] = '4702'
SETUP_END = "# Fin qui l'impostazione"
exec(compile(BOARD.read_text().split(SETUP_END)[0], str(BOARD), 'exec'))

# Il giro «lentamente» dura 5 minuti, il tempo di fotografare il lavoro in
# corso, e dopo il primo passo del claude finto («Legge la sitemap») ne fa
# altri quattro, come il diario della bozza (dettagli-A.html §2).
STEPS = [json.dumps({'type': 'assistant', 'message': {'content': [{'type': 'tool_use', 'id': f'toolu_passo{i}', 'name': name, 'input': params}]}})
         for i, (name, params) in enumerate([('WebFetch', {'url': 'https://www.qrevely.com/prezzi/'}),
                                             ('Skill', {'skill': 'seo-technical'}),
                                             ('Bash', {'command': 'true', 'description': 'Scrive appunti/tecnico.md'}),
                                             ('Bash', {'command': 'true', 'description': 'Ispeziona gli URL su Search Console'})])]
CLAUDE.write_text(f"""#!/bin/sh
case "$*" in
*lentamente*)
  export FAKE_DELAY_MS=300000
  "{NODE / 'node'}" "{APP / 'test/fake-claude.mjs'}" "$@" | {{ IFS= read -r first; printf '%s\\n' "$first" {' '.join(shlex.quote(step) for step in STEPS)}; cat; }};;
*) exec "{NODE / 'node'}" "{APP / 'test/fake-claude.mjs'}" "$@";;
esac
""")

from playwright.sync_api import sync_playwright

# I dati delle bozze (dettagli-A.html §1).
FOUND = ("Sito sano nelle basi tecniche ma giovane. Search Console: 100 URL su 121 indicizzati… Non indicizzate 9 delle "
         "12 pagine /tipi-qr-code/*: è il problema principale. "
         + "Le pagine commerciali competono fra loro sulle stesse ricerche e la cache di Aruba tronca alcune pagine HTML. " * 6)
DOCS = [("01-landing-tipi-qr-code.md", "Pagine dei tipi di QR e dei casi d'uso non indicizzate"),
        ("02-pagine-html-troncate.md", "Pagine HTML troncate dalla cache di Aruba"),
        ("03-pagine-commerciali.md", "Pagine commerciali e una sola pagina per ricerca"),
        ("04-dati-strutturati.md", "Dati strutturati"), ("05-link-interni.md", "Link interni"),
        ("06-immagini.md", "Immagini"), ("07-velocita.md", "Velocità"), ("08-titoli.md", "Titoli e descrizioni"),
        ("09-visibilita-ai.md", "Visibilità nelle risposte AI"), ("10-sitemap.md", "Sitemap")]
# Il plugin di Sofia nel modulo, come nella bozza §4: 25 skill.
SEO = ['seo-audit', 'seo-geo', 'seo-technical', 'seo-backlinks', 'seo-schema', 'seo-content', 'seo-google'] \
      + [f'seo-extra-{i:02d}' for i in range(1, 19)]
MIN = 60000

# Le pagine: nome del file, sezione della bozza (file, selettore, indice) o
# None se la bozza non la mostra.
PAGES = [
    ('bacheca', 'Tasks', ('direzioni.html', '.dz.A', 0)),
    ('task-in-corso', 'Task in lavorazione', ('dettagli-A.html', '.dz', 0)),
    ('task-da-confermare', 'Task da confermare', ('dettagli-A.html', '.dz', 0)),
    ('agents', 'Dipendenti', None),
    ('agente', 'Agente al lavoro', ('dettagli-A.html', '.dz', 1)),
    ('impostazioni', 'Impostazioni, con 2 modifiche', ('dettagli-A.html', '.dz', 2)),
    ('modulo-agente', 'Modulo agente', ('dettagli-A.html', '.dz', 3)),
    ('documenti', 'Documenti', None),
    ('pubblicazioni', 'Pubblicazioni', None),
    ('calendario', 'Calendario delle uscite', None),
    ('uscita', 'Scheda di un\'uscita', None),
]

def db(sql, *args):
    con = sqlite3.connect(DB, timeout=5)
    try:
        with con:
            return con.execute(sql, args).fetchall()
    finally:
        con.close()

def task_id(title):
    return db("SELECT id FROM tasks WHERE titolo LIKE ?", title + '%')[0][0]

def diary(tid, entries):
    run_id = db("SELECT MAX(runId) FROM activity WHERE taskId = ?", tid)[0][0]
    for at, kind, text in entries:
        db("INSERT INTO activity (runId, orgId, taskId, agente, at, kind, text) VALUES (?, 'qrevely', ?, 'Sofia', ?, ?, ?)",
           run_id, tid, at, kind, text)

try:
    wait_server()
    link = setup_link()
    with sync_playwright() as p:
        b = p.chromium.launch()
        try:
            # Le sezioni delle bozze.
            mock = b.new_page(viewport={'width': 1280, 'height': 900})
            for name, _, where in PAGES:
                if where:
                    mock.goto((BOZZE / where[0]).as_uri())
                    mock.wait_for_timeout(400)
                    mock.locator(where[1]).nth(where[2]).screenshot(path=str(DEST / f'{name}-bozza.png'))
            mock.close()

            ctx = b.new_context(viewport={'width': 1280, 'height': 800})
            ctx.set_default_timeout(20000)
            page = ctx.new_page()
            create_owner(page, link)

            def call(method, url, body=None):
                return page.evaluate("""async ([method, url, body]) => (await fetch(url, {method,
                    headers: {'Content-Type': 'application/json'}, body: body && JSON.stringify(body)})).status""", [method, url, body])

            def create(text):
                # `@Nome titolo`: il task assegnato a Nome.
                agente, _, titolo = text.partition(' ') if text.startswith('@') else ('', '', text)
                body = {'titolo': titolo, 'agente': agente.removeprefix('@')}
                assert call('POST', '/api/orgs/qrevely/tasks', body) == 201, text

            def wait_phase(title, fase, seconds=20):
                for _ in range(seconds * 4):
                    rows = db("SELECT fase FROM tasks WHERE titolo LIKE ?", title + '%')
                    if rows and rows[0][0] == fase:
                        return
                    page.wait_for_timeout(250)
                raise SystemExit(f'{title}: non arriva in {fase}')

            # La pagina intera: lo schermo si allunga quanto la pagina, così la
            # sidebar e la barra ferma in fondo stanno dove le vede chi scorre
            # (con full_page la sidebar alta 100vh si fermerebbe a metà).
            def shoot(name, ready):
                for width, height in [(1280, 800), (390, 844)]:
                    page.set_viewport_size({'width': width, 'height': height})
                    page.wait_for_timeout(400)
                    ready()
                    tall = page.evaluate('document.documentElement.scrollHeight')
                    if tall > height:
                        page.set_viewport_size({'width': width, 'height': tall})
                        page.wait_for_timeout(300)
                    page.screenshot(path=str(DEST / f'{name}-{width}.png'))
                page.set_viewport_size({'width': 1280, 'height': 800})
                page.wait_for_timeout(300)
                print('foto', name, flush=True)

            # Marco, libero, con il plugin finto.
            assert call('POST', '/api/orgs/qrevely/agents', {'nome': 'Marco', 'ruolo': 'Bozze', 'istruzioni': 'Sei Marco.',
                                                             'plugins': ['plugin-finto'], 'skill': ['plugin-finto:bozze']}) == 201
            create('Rivedere la pagina prezzi')
            create('@Sofia Analisi SEO e GEO di qrevely.com')
            wait_phase('Analisi SEO', 'da-confermare')
            analisi = task_id('Analisi SEO')
            db("UPDATE tasks SET trovato = ?, documenti = ? WHERE id = ?", FOUND,
               json.dumps([{'file': f, 'titolo': t, 'scelto': True} for f, t in DOCS]), analisi)
            db("UPDATE runs SET costUsd = 1.54 WHERE taskId = ?", analisi)
            start = db("SELECT MIN(at) FROM activity WHERE taskId = ?", analisi)[0][0]
            diary(analisi, [(start + MIN, 'tool', 'Search Console: query degli ultimi 3 mesi'),
                            (start + 3 * MIN, 'tool', 'Avvia un sottoagente: audit tecnico'),
                            (start + 6 * MIN, 'error', 'Errore in Bash')])
            db("UPDATE activity SET at = ?, text = 'Giro finito · 1,54 $' WHERE taskId = ? AND text LIKE 'Giro finito%'", start + 18 * MIN, analisi)
            create('@Sofia Controlla i dati strutturati')
            wait_phase('Controlla i dati', 'da-confermare')
            dati = task_id('Controlla i dati')
            db("UPDATE tasks SET documenti = ? WHERE id = ?",
               json.dumps([{'file': f, 'titolo': t, 'scelto': True} for f, t in DOCS[3:6]]), dati)
            db("UPDATE runs SET costUsd = 0.62 WHERE taskId = ?", dati)

            # Il giro in corso, con i cinque passi della bozza a qualche minuto
            # l'uno dall'altro nel diario. Da quanto lavora e i passi della scheda
            # li conta il programma in memoria: quelli restano veri.
            create('@Sofia Audit delle pagine prodotto lentamente')
            wait_phase('Audit delle pagine', 'in-lavorazione')
            audit = task_id('Audit delle pagine')
            for _ in range(40):
                if db("SELECT COUNT(*) FROM activity WHERE taskId = ?", audit)[0][0] == 5:
                    break
                page.wait_for_timeout(250)
            db("UPDATE tasks SET titolo = 'Audit delle pagine prodotto' WHERE id = ?", audit)
            steps = db("SELECT rowid, at FROM activity WHERE taskId = ? ORDER BY at, rowid", audit)
            for (rowid, _), back in zip(steps, [6, 5, 4, 2, 0]):
                db("UPDATE activity SET at = ? WHERE rowid = ?", steps[-1][1] - back * MIN, rowid)

            def detail_ready():
                page.get_by_test_id('task-confirm').wait_for(timeout=10000)
            page.goto(f'{URL}/o/qrevely/tasks/{analisi}')
            detail_ready()
            shoot('task-da-confermare', detail_ready)

            # Impostazioni con 2 modifiche non salvate, come nella bozza: due siti
            # in più salvati prima e tolti nel modulo; i siti, uno sotto l'altro.
            org = json.loads(page.evaluate("async () => JSON.stringify(await (await fetch('/api/orgs/qrevely')).json())"))
            domains = ORG['domains']
            saved = domains[:2] + ['bing.com'] + [domains[2]] + ['duckduckgo.com'] + domains[4:] + [domains[3]]
            assert call('PUT', '/api/orgs/qrevely', {'name': org['name'], 'read': org['read'], 'domains': saved,
                                                     'credentials': org['credentials']}) == 200
            page.goto(f'{URL}/o/qrevely/settings')
            page.get_by_test_id('list-domains').locator('.path-input').first.wait_for(timeout=10000)
            for domain in ['bing.com', 'duckduckgo.com']:
                page.get_by_role('button', name=f'Togli {domain}', exact=True).click()
            page.mouse.click(5, 5)
            shoot('impostazioni', lambda: page.get_by_test_id('save-count').filter(has_text='2 modifiche').wait_for(timeout=5000))

            # Le foto del lavoro in corso dopo il primo minuto: «1 min», non «meno di 1 min».
            # Il «da quando» è quello del programma e la pagina lo legge con un
            # orologio a scatti di 30 s: si aspetta che sia passato un minuto e mezzo.
            for _ in range(36):
                since = page.evaluate("""async () => Date.now() - Date.parse(
                    (await (await fetch('/api/orgs/qrevely/agents/Sofia')).json()).lavoro.since)""")
                if since > 92000:
                    break
                page.wait_for_timeout(5000)
            def board_ready():
                page.locator('[data-testid=column-in-lavorazione] [data-testid=card-now]').wait_for(timeout=10000)
            page.goto(f'{URL}/o/qrevely/tasks')
            board_ready()
            shoot('bacheca', board_ready)

            def running_ready():
                page.locator('[data-testid=last-diary] [data-current=true]').wait_for(timeout=10000)
            page.goto(f'{URL}/o/qrevely/tasks/{audit}')
            running_ready()
            shoot('task-in-corso', running_ready)

            def agents_ready():
                page.get_by_test_id('agent-row').filter(has_text='Sofia').get_by_text('Al lavoro').wait_for(timeout=10000)
            page.goto(f'{URL}/o/qrevely/agents')
            agents_ready()
            shoot('agents', agents_ready)

            def agent_ready():
                page.locator('[data-testid=agent-diary] [data-current=true]').wait_for(timeout=10000)
            page.goto(f'{URL}/o/qrevely/agents/Sofia')
            agent_ready()
            shoot('agente', agent_ready)

            # Il modulo di Sofia con 25 skill, 3 scelte come nella bozza.
            page.route('**/api/plugins', lambda route: route.fulfill(json=[{'id': 'claude-seo', 'skills': SEO},
                                                                              {'id': 'plugin-finto', 'skills': ['bozze', 'revisione']}]))
            assert call('PUT', '/api/orgs/qrevely/agents/Sofia', {'skill': [f'claude-seo:{s}' for s in ['seo-audit', 'seo-geo', 'seo-technical']]}) == 200

            def form_ready():
                page.get_by_test_id('agent-form').locator('input[name=skill]').first.wait_for(timeout=10000)
            page.goto(f'{URL}/o/qrevely/agents/Sofia/edit')
            form_ready()
            shoot('modulo-agente', form_ready)
            page.unroute('**/api/plugins')

            # I Documenti: due cartelle (Piani dentro Marketing) e quattro documenti
            # caricati, fra cui un PDF, con autori e tag diversi.
            marketing = page.evaluate("""async () => (await (await fetch('/api/orgs/qrevely/cartelle', {method: 'POST',
                headers: {'Content-Type': 'application/json'}, body: JSON.stringify({nome: 'Marketing', padreId: null})})).json()).id""")
            piani = page.evaluate("""async padreId => (await (await fetch('/api/orgs/qrevely/cartelle', {method: 'POST',
                headers: {'Content-Type': 'application/json'}, body: JSON.stringify({nome: 'Piani', padreId})})).json()).id""", marketing)
            for titolo, nome, corpo, cartella, tag in [
                    ('Piano editoriale gen–mar 2027', 'piano-editoriale.md', '# Piano editoriale\n\nTre temi al mese, un articolo a settimana.\n', piani, 'seo,piano'),
                    ('Brief del cliente', 'brief-cliente.txt', 'Il cliente vuole più visite dalle ricerche locali.\n', '', 'brief'),
                    ('Parole chiave', 'parole-chiave.csv', 'parola,volume\nqr code,5400\nqr code gratis,2900\n', marketing, 'seo'),
                    ('Esportazione dei dati', 'dati.json', '{"visite": 1200}\n', '', 'analisi')]:
                status = page.evaluate("""async ([titolo, nome, corpo, cartella, tag]) => {
                    const form = new FormData();
                    form.append('titolo', titolo); form.append('cartellaId', String(cartella)); form.append('tag', tag);
                    form.append('file', new File([corpo], nome));
                    return (await fetch('/api/orgs/qrevely/documenti', {method: 'POST', body: form})).status; }""",
                                       [titolo, nome, corpo, cartella, tag])
                assert status == 201, (nome, status)

            def documenti_ready():
                page.get_by_test_id('doc-row').nth(3).wait_for(timeout=10000)
            page.goto(f'{URL}/o/qrevely/documenti')
            documenti_ready()
            shoot('documenti', documenti_ready)

            # Le Pubblicazioni, come nella bozza approvata: «QR volantini» con un post
            # LinkedIn pronto (la stessa immagine sul profilo), un carosello Instagram
            # con una slide che manca e un post Facebook senza data; «Menu QR per
            # ristoranti» tutta pubblicata, chiusa in fondo. Le immagini sono PNG di
            # un colore (mini_png di board_check.py) nella cartella della campagna.
            def pub_call(method, url, body=None):
                status, risposta = page.evaluate("""async ([method, url, body]) => { const r = await fetch(url, {method,
                    headers: {'Content-Type': 'application/json'}, body: body && JSON.stringify(body)});
                    return [r.status, await r.json().catch(() => null)]; }""", [method, url, body])
                assert status in (200, 201), (method, url, status, risposta)
                return risposta

            def png(titolo, rgb, cartella):
                return page.evaluate("""async ([titolo, b64, cartella]) => {
                    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
                    const form = new FormData();
                    form.append('titolo', titolo); form.append('cartellaId', String(cartella)); form.append('tag', '');
                    form.append('file', new File([bytes], 'grafica.png', {type: 'image/png'}));
                    return (await (await fetch('/api/orgs/qrevely/documenti', {method: 'POST', body: form})).json()).id; }""",
                                     [titolo, base64.b64encode(mini_png(rgb, 270, 338)).decode(), cartella])

            def aggancia(uscita, documenti):
                grafiche = [{**{k: g[k] for k in ['id', 'tipo', 'descrizione', 'alt', 'stessaDi']}, 'documentoId': g['documentoId']}
                            for g in uscita['grafiche']]
                for i, doc in documenti.items():
                    grafiche[i].update(documentoId=doc, stessaDi=None)
                return pub_call('PUT', f"/api/orgs/qrevely/pubblicazioni/{uscita['id']}/grafiche", {'grafiche': grafiche})

            oggi = datetime.date.today()
            giorno = lambda n: (oggi + datetime.timedelta(days=n)).isoformat()
            articolo = 'https://qrevely.com/qr-code-volantini-direct-mail-brochure/'
            li = pub_call('POST', '/api/orgs/qrevely/pubblicazioni', {
                'campagna': {'nome': 'QR volantini', 'link': articolo}, 'canale': 'linkedin', 'account': 'Pagina QRevely',
                'formato': 'post', 'data': giorno(1), 'ora': '10:30',
                'avvertenze': ["Non prima delle 9:00, quando l'articolo va online.", 'Il link solo nel primo commento.'],
                'testo': 'Hai messo lo stesso QR code su volantino, cartolina e brochure? Allora non sai quale dei tre ha '
                         'portato le visite.\n\nUn QR code per stampato, con il suo UTM: in un mese sai dove investire.',
                'variante': 'Tre stampati, un QR code solo: quale ha funzionato? Non lo saprai mai.',
                'primoCommento': f"L'articolo completo: {articolo}?utm_source=linkedin&utm_medium=social",
                'link': f'{articolo}?utm_source=linkedin&utm_medium=social',
                'grafiche': [{'tipo': 'immagine', 'descrizione': 'I tre stampati con tre etichette, 1080×1350',
                              'alt': 'Un volantino, una cartolina e una brochure, ognuno con il suo QR code'}]})
            cartella = li['campagna']['cartellaId']
            cid = li['campagnaId']
            li = aggancia(li, {0: png('QR volantini · LinkedIn Pagina QRevely · immagine', (13, 148, 136), cartella)})
            pub_call('POST', '/api/orgs/qrevely/pubblicazioni', {
                'campagnaId': cid, 'canale': 'linkedin', 'account': 'Profilo Bullet Group', 'formato': 'post',
                'data': giorno(1), 'ora': '12:30', 'testo': 'Il nostro articolo sui QR code negli stampati.',
                'grafiche': [{'stessaDi': li['grafiche'][0]['id']}]})
            ig = pub_call('POST', '/api/orgs/qrevely/pubblicazioni', {
                'campagnaId': cid, 'canale': 'instagram', 'account': 'qrevely', 'formato': 'carosello',
                'data': giorno(2), 'ora': '18:00', 'testo': 'Volantino, cartolina, brochure: tre QR code, tre risultati. Link in bio.',
                'link': f'{articolo}?utm_source=instagram', 'grafiche': [
                    {'tipo': 'immagine', 'descrizione': 'Slide 1: la domanda, 1080×1350', 'alt': 'Tre stampati con un QR code ciascuno'},
                    {'tipo': 'immagine', 'descrizione': 'Slide 2: il volantino, 1080×1350', 'alt': 'Un volantino con il QR code in basso'},
                    {'tipo': 'immagine', 'descrizione': 'Slide 3: i risultati del mese, con i numeri delle visite, 1080×1350', 'alt': ''}]})
            ig = aggancia(ig, {0: png('QR volantini · Instagram qrevely · slide 1', (234, 88, 12), cartella),
                               1: png('QR volantini · Instagram qrevely · slide 2', (37, 99, 235), cartella)})
            pub_call('POST', '/api/orgs/qrevely/pubblicazioni', {
                'campagnaId': cid, 'canale': 'facebook', 'account': 'Pagina QRevely', 'formato': 'post',
                'testo': 'Un QR code per ogni stampato: la data la fissiamo dopo l\'uscita dell\'articolo.'})
            menu = pub_call('POST', '/api/orgs/qrevely/pubblicazioni', {
                'campagna': {'nome': 'Menu QR per ristoranti'}, 'canale': 'linkedin', 'account': 'Pagina QRevely', 'formato': 'post',
                'data': giorno(-6), 'ora': '09:30', 'testo': 'Il menu con il QR code, senza app da scaricare.'})
            pub_call('POST', f"/api/orgs/qrevely/pubblicazioni/{menu['id']}/pubblicato", {'link': 'https://www.linkedin.com/posts/qrevely-menu'})

            def pubblicazioni_ready():
                page.get_by_test_id('pub-row').nth(3).wait_for(timeout=10000)
            page.goto(f'{URL}/o/qrevely/pubblicazioni')
            pubblicazioni_ready()
            shoot('pubblicazioni', pubblicazioni_ready)

            def calendario_ready():
                page.get_by_test_id('pub-sistemare-uscita').first.wait_for(timeout=10000)
            page.goto(f'{URL}/o/qrevely/pubblicazioni/calendario')
            calendario_ready()
            shoot('calendario', calendario_ready)

            def uscita_ready():
                page.get_by_test_id('pub-grafiche').locator('img').nth(1).wait_for(timeout=10000)
            page.goto(f"{URL}/o/qrevely/pubblicazioni/{ig['id']}")
            uscita_ready()
            shoot('uscita', uscita_ready)

            # Il confronto: la bozza, la foto a 1280 e quella a 390, una accanto all'altra.
            sheet = b.new_page(viewport={'width': 2480, 'height': 900})
            for name, label, where in PAGES:
                left = (f'<figure><figcaption>Bozza</figcaption><img src="{name}-bozza.png" width="1000"></figure>' if where else
                        '<figure class="none"><figcaption>Bozza</figcaption><p>La bozza non mostra questa pagina: '
                        'è ricavata dai token dello stile A.</p></figure>')
                (DEST / f'confronto-{name}.html').write_text(f"""<!doctype html><meta charset="utf-8">
<style>body{{margin:24px;font:15px -apple-system,system-ui,sans-serif;background:#e2e8f0;color:#0f172a}}
h1{{font-size:22px;margin:0 0 16px}} .row{{display:flex;gap:24px;align-items:flex-start}}
figure{{margin:0}} figcaption{{font-weight:600;margin-bottom:8px}} img{{display:block;box-shadow:0 1px 4px #0003;background:#fff}}
.none{{width:1000px}} .none p{{background:#fff;padding:24px;color:#475569}}</style>
<h1>{html.escape(label)}</h1><div class="row">{left}
<figure><figcaption>App a 1280 px</figcaption><img src="{name}-1280.png" width="1000"></figure>
<figure><figcaption>App a 390 px</figcaption><img src="{name}-390.png" width="390"></figure></div>""")
                sheet.goto((DEST / f'confronto-{name}.html').as_uri())
                sheet.wait_for_load_state('load')
                sheet.screenshot(path=str(DEST / f'confronto-{name}.png'), full_page=True)
                (DEST / f'confronto-{name}.html').unlink()
        finally:
            b.close()
finally:
    stop_server()
    log.close()
print('foto e confronti in', DEST)
