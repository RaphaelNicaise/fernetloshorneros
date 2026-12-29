import { getImageSrc, type Product } from '@/lib/api';
import type { CartItem } from '@/lib/cart-context';

/** La cristalería no es alcohol. Todo lo demás se trata como bebida, así un nombre nuevo no saltea el +18. */
export const isGlassware = (name: string) => /^\s*(vaso|pinta|copa|posavasos)/i.test(name);

/** El fernet que se muestra en la portada y en el navbar. */
export const findFernet = (products: Product[] | null | undefined) =>
  products?.find((p) => !isGlassware(p.name));

export const canBuy = (p: Product | undefined): p is Product =>
  !!p && p.status === 'disponible' && (p.stock ?? 0) > 0;

export const formatPrice = (value: number) =>
  Number.isFinite(value)
    ? value.toLocaleString('es-AR', {
        style: 'currency',
        currency: 'ARS',
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      })
    : '-';

export const toCartItem = (
  p: Pick<Product, 'id' | 'name' | 'price' | 'image' | 'limite' | 'stock'>
): Omit<CartItem, 'quantity'> => ({
  id: p.id,
  name: p.name,
  price: Number.isFinite(p.price) ? p.price : 0,
  image: getImageSrc(p.image),
  limite: p.limite,
  stock: p.stock,
});
