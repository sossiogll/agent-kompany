/** How many characters a text has, of the most it may have. */
export default function Count({ value, max }: { value: string; max: number }) {
	return (
		<span className="hint tf-count" aria-live="polite">
			{value.length}/{max}
		</span>
	);
}
