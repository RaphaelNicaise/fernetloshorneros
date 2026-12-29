/** Corre en el <head>, antes de pintar: si ya se vio en esta visita, el corcho no llega a aparecer. */
export const DESCORCHE_SCRIPT = `try{if(sessionStorage.getItem('descorche')||matchMedia('(prefers-reduced-motion: reduce)').matches)document.documentElement.dataset.descorche='visto'}catch(e){}`;
