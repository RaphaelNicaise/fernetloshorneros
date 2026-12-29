'use client';

import { useCallback, useEffect, useState } from 'react';
import { fetchProducts, type Product } from '@/lib/api';

let pending: Promise<Product[]> | null = null;

/** Varias partes de la página piden lo mismo a la vez: comparten un solo pedido. */
function load() {
  pending ??= fetchProducts().finally(() => {
    pending = null;
  });
  return pending;
}

/**
 * @param initial productos que ya vinieron del servidor (null si no llegaron)
 * @param skip no pedir nada: los productos los maneja otro componente
 */
export function useProducts(initial?: Product[] | null, skip = false) {
  const [products, setProducts] = useState<Product[] | null>(initial ?? null);
  const [failed, setFailed] = useState(false);
  const shouldLoad = !skip && !initial;

  const request = useCallback(
    () =>
      load().then(
        (data) => {
          setProducts(data);
          setFailed(false);
        },
        () => setFailed(true)
      ),
    []
  );

  useEffect(() => {
    if (shouldLoad) void request();
  }, [shouldLoad, request]);

  const retry = useCallback(() => {
    setFailed(false);
    void request();
  }, [request]);

  return { products, loading: products === null && !failed, failed, retry };
}
