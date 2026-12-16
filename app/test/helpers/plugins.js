"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/**
 * Una casa finta con i plugin installati come li lascia Claude Code: il
 * manifest, uno script, un sottoagente e le skill elencate. Mai la home vera.
 * `plugins` va dal nome del plugin alle sue skill.
 */
function fakePluginHome(prefix, plugins) {
	const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
	const installed = {};
	for (const [name, skills] of Object.entries(plugins)) {
		const dir = path.join(home, ".claude", "plugins", "cache", name);
		fs.mkdirSync(path.join(dir, ".claude-plugin"), { recursive: true });
		fs.writeFileSync(path.join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name }));
		fs.mkdirSync(path.join(dir, "scripts"));
		fs.writeFileSync(path.join(dir, "scripts", "a.py"), "print('a')\n");
		fs.mkdirSync(path.join(dir, "agents"));
		fs.writeFileSync(path.join(dir, "agents", "x.md"), "---\nname: x\n---\n");
		for (const skill of skills) {
			fs.mkdirSync(path.join(dir, "skills", skill), { recursive: true });
			fs.writeFileSync(
				path.join(dir, "skills", skill, "SKILL.md"),
				`---\nname: ${skill}\n---\n`
			);
		}
		installed[`${name}@finto`] = [{ installPath: dir }];
	}
	fs.writeFileSync(
		path.join(home, ".claude", "plugins", "installed_plugins.json"),
		JSON.stringify({ version: 2, plugins: installed })
	);
	return home;
}

const pluginDirOf = (home, name) => path.join(home, ".claude", "plugins", "cache", name);

/** Tutti i file e le cartelle sotto `dir`, relativi e in ordine. */
function listTree(dir) {
	return fs.readdirSync(dir, { recursive: true }).map(String).sort();
}

module.exports = { fakePluginHome, listTree, pluginDirOf };
