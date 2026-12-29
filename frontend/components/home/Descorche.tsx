'use client';

import { useEffect, useState } from 'react';

const DURATION_MS = 2250;

/**
 * Entrada de la portada, una vez por visita: el corcho gira, salta y se abre la boca de la botella.
 * La animación es solo CSS y viene en el HTML, así que arranca sin esperar al JavaScript.
 */
export function Descorche() {
  const [finished, setFinished] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    const alreadySeen = root.dataset.descorche === 'visto';
    try {
      sessionStorage.setItem('descorche', '1');
    } catch {
      // Sin sessionStorage se repite en cada carga
    }
    const timer = setTimeout(
      () => {
        root.dataset.descorche = 'visto';
        setFinished(true);
      },
      alreadySeen ? 0 : DURATION_MS
    );
    return () => clearTimeout(timer);
  }, []);

  if (finished) return null;

  return (
    <div className="descorche" aria-hidden="true">
      <div className="descorche-telon" />
      <div className="descorche-corcho">
        <i>
          <span />
        </i>
      </div>
    </div>
  );
}
