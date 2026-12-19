import { useEffect, useId, useRef, type ReactNode } from "react";

interface Props {
	title: string;
	/** Esc; while `busy` it does nothing. */
	onClose: () => void;
	busy?: boolean;
	children: ReactNode;
}

/** A box over the page that holds the focus until it is closed. */
export default function Dialog({ title, onClose, busy = false, children }: Props) {
	const box = useRef<HTMLDialogElement>(null);
	const titleId = useId();

	useEffect(() => {
		const dialog = box.current;
		if (dialog && !dialog.open) dialog.showModal();
		return () => dialog?.close();
	}, []);

	return (
		<dialog
			ref={box}
			className="dialog"
			aria-labelledby={titleId}
			onCancel={event => {
				event.preventDefault();
				if (!busy) onClose();
			}}
		>
			<div className="dialog-body">
				<h2 className="dialog-title" id={titleId}>
					{title}
				</h2>
				{children}
			</div>
		</dialog>
	);
}
