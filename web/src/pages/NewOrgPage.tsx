import { useNavigate } from "react-router";

import { api, useReloadOrgs, type OrgDetail } from "../api";
import PermissionsForm, { type OrgValue } from "../components/PermissionsForm";

const EMPTY: OrgValue = { name: "", read: [], domains: [], credentials: [] };

/**
 * Una nuova organizzazione. Non c'è niente con cui confrontarla: il riepilogo
 * mostra tutto ciò che riceverà come «Aggiunti», e si crea solo con «Conferma».
 * I controlli sui permessi li fa il server alla creazione.
 */
export default function NewOrgPage() {
	const navigate = useNavigate();
	const reloadOrgs = useReloadOrgs();

	return (
		<section className="page settings-page">
			<header className="page-head">
				<h1 className="page-title">Nuova organizzazione</h1>
			</header>
			<PermissionsForm
				initial={EMPTY}
				review={async ({ name, ...permissions }) => ({
					intro: name
						? `L'organizzazione «${name}» riceverà questi permessi.`
						: "La nuova organizzazione riceverà questi permessi.",
					aggiunti: permissions,
					tolti: { read: [], domains: [], credentials: [] }
				})}
				save={async value => {
					const org = await api<OrgDetail>("POST", "/api/orgs", value);
					await reloadOrgs();
					navigate(`/o/${encodeURIComponent(org.id)}/tasks`);
				}}
			/>
		</section>
	);
}
