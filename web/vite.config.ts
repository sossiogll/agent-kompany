import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In sviluppo (npm run dev) le chiamate /api vanno al programma acceso su 4700
// come se venissero dalla sua pagina: Host e Origin sono quelli che il server
// ammette, e i suoi controlli restano com'erano.
const API = "http://127.0.0.1:4700";

export default defineConfig({
	plugins: [react()],
	server: {
		// 127.0.0.1 e non localhost (che sul Mac diventa ::1): il cookie della
		// chiave è di 127.0.0.1 e il browser lo manda solo lì.
		host: "127.0.0.1",
		port: 5173,
		strictPort: true,
		proxy: {
			"/api": {
				target: API,
				changeOrigin: true,
				headers: { origin: API }
			}
		}
	}
});
