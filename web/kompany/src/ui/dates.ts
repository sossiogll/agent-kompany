const DATE_TIME = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "short" });

/** A moment of the core, in the time of whoever reads it. */
export const formatMoment = (moment: string) => DATE_TIME.format(new Date(moment));
