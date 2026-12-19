import { LogOut } from "lucide-react";

import Button from "@shared/ui/Button";
import Card from "@shared/ui/Card";
import Section from "@shared/ui/Section";

import Notice from "../shell/Notice";
import Page from "../shell/Page";
import FailureAlert from "../ui/FailureAlert";
import QueryView from "../ui/QueryView";
import { roleLabel } from "./roles";
import { useAccount, useSignOut } from "./session";

export default function AccountPage() {
	const account = useAccount();
	const signOut = useSignOut();
	return (
		<Page title="Account">
			<QueryView query={account}>
				{found =>
					found ? (
						<Card className="sections">
							<Section title="Nome">{found.name}</Section>
							<Section title="Email">{found.email}</Section>
							<Section title="Ruolo">{roleLabel(found.role)}</Section>
							<Section
								title="Sessioni"
								hint="Se hai perso un dispositivo, chiudi tutte le sessioni: dovrai accedere di nuovo anche qui."
							>
								<FailureAlert failure={signOut.error} />
								<div className="actions">
									<Button
										variant="secondary"
										icon={LogOut}
										disabled={signOut.isPending}
										onClick={() => signOut.mutate({ everywhere: false })}
									>
										Esci da qui
									</Button>
									<Button
										variant="danger"
										disabled={signOut.isPending}
										onClick={() => signOut.mutate({ everywhere: true })}
									>
										Chiudi tutte le sessioni
									</Button>
								</div>
							</Section>
						</Card>
					) : null
				}
			</QueryView>
			<Notice />
		</Page>
	);
}
