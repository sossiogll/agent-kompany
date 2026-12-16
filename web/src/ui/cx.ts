/** Le classi vere, unite da uno spazio: `cx("btn", danger && "danger")`. */
export const cx = (...names: (string | false | null | undefined)[]) =>
	names.filter(Boolean).join(" ");
