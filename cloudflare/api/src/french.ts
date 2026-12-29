// Numbers in the texts people read. French digits come with very narrow
// spaces that many phones hardly show: ordinary no-break ones replace them.
const NBSP = "\u00a0";

/** 14200 → "14 200". */
export const count = (n: number) => n.toLocaleString("fr-FR").replace(/[\u202f\u00a0]/g, NBSP);

/** 4500 → "4 500 FCFA". */
export const fcfa = (n: number) => `${count(n)}${NBSP}FCFA`;
