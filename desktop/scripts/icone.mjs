// Disegna le icone di ai-company in SVG e le rende in PNG con Chrome.
// Si lancia da desktop/: node scripts/icone.mjs
// I PNG generati si committano; rilanciare lo script riscrive gli stessi file.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../../app/node_modules/playwright-core/index.mjs";

const qui = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(qui, "..");
const web = resolve(desktop, "../web/public");

// Colori dai token dell'app (stile A).
const PRIMARIO = "#0f766e";
const SFONDO = "#f7f8fa";

// Il segno: tre agenti in rete. Un nodo in alto (più grande) collegato
// a due nodi in basso, che a loro volta sono collegati fra loro. Le
// coordinate sono su una tavola 1024 × 1024 con il segno centrato in (512, 512).
const NODI = [
	{ x: 512, y: 340, r: 84 },
	{ x: 330, y: 650, r: 70 },
	{ x: 694, y: 650, r: 70 },
];
const SPESSORE = 38;

// Segno a colori: nodi pieni e linee dello stesso colore.
// `s` scala il segno attorno al centro.
function segno(colore, s) {
	const [a, b, c] = NODI;
	const linee = [
		[a, b],
		[a, c],
		[b, c],
	]
		.map(
			([p, q]) =>
				`<line x1="${p.x}" y1="${p.y}" x2="${q.x}" y2="${q.y}" />`,
		)
		.join("");
	const cerchi = NODI.map(
		(n) => `<circle cx="${n.x}" cy="${n.y}" r="${n.r}" fill="${colore}" stroke="none" />`,
	).join("");
	return `<g transform="translate(512 512) scale(${s}) translate(-512 -${centroVerticale()})" stroke="${colore}" stroke-width="${SPESSORE}" stroke-linecap="round" stroke-linejoin="round">${linee}${cerchi}</g>`;
}

// Il centro verticale dell'ingombro del segno, per centrarlo otticamente.
function centroVerticale() {
	const alto = NODI[0].y - NODI[0].r;
	const basso = NODI[1].y + NODI[1].r;
	return (alto + basso) / 2;
}

// Superellisse (la «squircle» delle icone macOS) come tracciato.
function squircle(x, y, lato, n = 5) {
	const r = lato / 2;
	const cx = x + r;
	const cy = y + r;
	const punti = [];
	const passi = 180;
	for (let i = 0; i < passi; i++) {
		const t = (i / passi) * Math.PI * 2;
		const c = Math.cos(t);
		const s = Math.sin(t);
		const px = cx + r * Math.sign(c) * Math.abs(c) ** (2 / n);
		const py = cy + r * Math.sign(s) * Math.abs(s) ** (2 / n);
		punti.push(`${px.toFixed(2)} ${py.toFixed(2)}`);
	}
	return `M${punti.join("L")}Z`;
}

// Icona del Mac (.dmg): squircle 824 su 1024, fondo primario, segno chiaro,
// con una leggera ombra come le icone di sistema.
const svgMac = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
	<defs>
		<filter id="ombra" x="-20%" y="-20%" width="140%" height="150%">
			<feDropShadow dx="0" dy="14" stdDeviation="16" flood-color="#0f172a" flood-opacity="0.28" />
		</filter>
	</defs>
	<path d="${squircle(100, 100, 824)}" fill="${PRIMARIO}" filter="url(#ombra)" />
	${segno(SFONDO, 1.12)}
</svg>`;

// Icona del telefono: quadrato a tutta tavola (iOS e Android arrotondano da
// soli). Il segno resta dentro l'80% centrale, quindi vale anche «maskable».
const svgTelefono = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
	<rect width="1024" height="1024" fill="${PRIMARIO}" />
	${segno(SFONDO, 1.22)}
</svg>`;

// Barra dei menu del Mac: stesso segno, solo alfa (nero su trasparente),
// ridisegnato su 16 px con nodi pieni e linee più spesse per restare leggibile.
const svgBarra = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">
	<g stroke="#000" stroke-linecap="round" fill="none">
		<line x1="8" y1="4" x2="3.2" y2="12" stroke-width="1.6" />
		<line x1="8" y1="4" x2="12.8" y2="12" stroke-width="1.6" />
		<line x1="3.2" y1="12" x2="12.8" y2="12" stroke-width="2" />
	</g>
	<circle cx="8" cy="4" r="2.5" fill="#000" />
	<circle cx="3.2" cy="12" r="2.1" fill="#000" />
	<circle cx="12.8" cy="12" r="2.1" fill="#000" />
</svg>`;

async function rendi(browser, svg, lato, scala, percorso) {
	const pagina = await browser.newPage({
		viewport: { width: lato, height: lato },
		deviceScaleFactor: scala,
	});
	await pagina.setContent(
		`<style>html,body{margin:0;background:transparent}svg{display:block;width:${lato}px;height:${lato}px}</style>${svg}`,
	);
	await pagina.screenshot({
		path: percorso,
		omitBackground: true,
		clip: { x: 0, y: 0, width: lato, height: lato },
	});
	await pagina.close();
	console.log("scritto", percorso);
}

await mkdir(resolve(desktop, "risorse"), { recursive: true });
await mkdir(resolve(web, "icone"), { recursive: true });

const browser = await chromium.launch({ channel: "chrome" });
try {
	await rendi(browser, svgMac, 1024, 1, resolve(desktop, "risorse/icona.png"));
	await rendi(browser, svgBarra, 16, 1, resolve(desktop, "risorse/barraTemplate.png"));
	await rendi(browser, svgBarra, 16, 2, resolve(desktop, "risorse/barraTemplate@2x.png"));
	await rendi(browser, svgTelefono, 192, 1, resolve(web, "icone/192.png"));
	await rendi(browser, svgTelefono, 512, 1, resolve(web, "icone/512.png"));
	await rendi(browser, svgTelefono, 180, 1, resolve(web, "icone/apple-180.png"));
} finally {
	await browser.close();
}
