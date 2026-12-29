import { fetchProducts, type Product } from '@/lib/api';

/**
 * Productos para el primer HTML. Si el backend no responde a tiempo devuelve null
 * y el navegador vuelve a intentarlo: la página nunca se queda esperando.
 */
export async function getInitialProducts(): Promise<Product[] | null> {
  try {
    return await fetchProducts({ signal: AbortSignal.timeout(2000) });
  } catch {
    return null;
  }
}
