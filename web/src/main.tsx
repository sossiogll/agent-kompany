import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";

// Inter servito dalla bacheca (la CSP non ammette altri domini): solo i
// caratteri latini, nei pesi che l'app usa.
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";

import App from "./App";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/ui.css";
import "./styles/shell.css";
import "./styles/pages.css";
import "./styles/board.css";
import "./styles/task.css";
import "./styles/agent.css";
import "./styles/form.css";
import "./styles/markdown.css";
import "./styles/dashboard.css";
import "./styles/azienda.css";
import "./styles/organigramma.css";
import "./styles/taskviews.css";
import "./styles/documenti.css";
import "./styles/cervello.css";
import "./styles/pubblicazioni.css";
import "./styles/accesso.css";
import "./styles/ai.css";

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<BrowserRouter>
			<App />
		</BrowserRouter>
	</StrictMode>
);
