"use strict";

// Il preload della sola finestra «Impostazioni dell'app» (la finestra del server
// non ne ha). Espone quattro funzioni e nient'altro: ognuna è una richiesta al
// processo principale, che controlla da quale finestra arriva.

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("impostazioni", {
	leggi: () => ipcRenderer.invoke("impostazioni:leggi"),
	salva: parziali => ipcRenderer.invoke("impostazioni:salva", parziali),
	scegliCartella: () => ipcRenderer.invoke("impostazioni:scegliCartella"),
	riavvia: () => ipcRenderer.invoke("impostazioni:riavvia")
});
