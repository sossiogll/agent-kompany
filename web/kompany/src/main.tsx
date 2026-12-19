import { StrictMode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";

import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@shared/styles/tokens.css";
import "@shared/styles/base.css";
import "@shared/styles/ui.css";
import "@shared/styles/shell.css";
import "@shared/styles/pages.css";
import "@shared/styles/form.css";
import "@shared/styles/accesso.css";
import "@shared/styles/markdown.css";
import "@shared/styles/azienda.css";
import "@shared/styles/organigramma.css";

import App from "./App";
import { createQueryClient } from "./contract/queries";
import { signedOut } from "./session/session";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<QueryClientProvider client={createQueryClient(signedOut)}>
			<BrowserRouter>
				<App />
			</BrowserRouter>
		</QueryClientProvider>
	</StrictMode>
);
