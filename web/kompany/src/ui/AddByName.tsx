import { useState } from "react";
import { Plus } from "lucide-react";

import Button from "@shared/ui/Button";

/** Adds something new by its name. It lives inside larger forms, so Enter adds and does not send them. */
export default function AddByName({ label, onAdd }: { label: string; onAdd: (name: string) => void }) {
	const [name, setName] = useState("");
	const add = () => {
		if (!name.trim()) return;
		onAdd(name.trim());
		setName("");
	};
	return (
		<div className="k-inline k-edit">
			<input
				className="field"
				aria-label={label}
				placeholder={label}
				value={name}
				onChange={event => setName(event.target.value)}
				onKeyDown={event => {
					if (event.key !== "Enter") return;
					event.preventDefault();
					add();
				}}
			/>
			<Button variant="secondary" icon={Plus} disabled={!name.trim()} onClick={add}>
				Aggiungi
			</Button>
		</div>
	);
}
