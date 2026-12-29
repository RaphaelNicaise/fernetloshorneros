'use client';

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import * as Dialog from '@radix-ui/react-dialog';
import { useCart, type CartItem } from '@/lib/cart-context';
import { isGlassware } from '@/lib/product-utils';

type NewItem = Omit<CartItem, 'quantity'>;
type AddToCart = (item: NewItem, options?: { goToCart?: boolean }) => boolean;

const STORAGE_KEY = 'loshorneros_age_verified';
const AddToCartContext = createContext<AddToCart | null>(null);

/**
 * Pide confirmar la edad la primera vez que se agrega una bebida al carrito.
 * Al confirmar, agrega el producto y lleva al carrito.
 */
export function AgeGateProvider({ children }: { children: ReactNode }) {
  const { addItem } = useCart();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [rejected, setRejected] = useState(false);
  const pendingItem = useRef<NewItem | null>(null);
  // Respaldo por si el navegador bloquea localStorage
  const confirmed = useRef(false);

  const isVerified = () => {
    if (confirmed.current) return true;
    try {
      return localStorage.getItem(STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  };

  /** Devuelve true si el producto se agregó en el momento, false si falta confirmar la edad. */
  const addToCart = useCallback<AddToCart>(
    (item, options) => {
      if (!isGlassware(item.name) && !isVerified()) {
        pendingItem.current = item;
        setRejected(false);
        setOpen(true);
        return false;
      }
      addItem(item);
      if (options?.goToCart) router.push('/cart');
      return true;
    },
    [addItem, router]
  );

  const confirm = () => {
    confirmed.current = true;
    try {
      localStorage.setItem(STORAGE_KEY, 'true');
    } catch {
      // Sin localStorage vale solo para esta visita
    }
    if (pendingItem.current) addItem(pendingItem.current);
    pendingItem.current = null;
    setOpen(false);
    router.push('/cart');
  };

  return (
    <AddToCartContext.Provider value={addToCart}>
      {children}
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="anim-fade fixed inset-0 z-[120] bg-[#0b0a07]/85" />
          <Dialog.Content className="anim-rise fixed inset-x-4 top-1/2 z-[121] mx-auto max-w-md -translate-y-1/2 rounded-lg border border-[#c79256]/35 bg-[#15100a] px-6 py-9 text-center text-[#f5f0e6] shadow-2xl focus:outline-none sm:px-10">
            <Image
              src="/logonuevo.webp"
              alt=""
              width={56}
              height={56}
              className="mx-auto mb-5 brightness-0 invert"
            />
            <Dialog.Title className="font-serif text-2xl sm:text-3xl">
              {rejected ? 'No podés comprar alcohol' : '¿Tenés más de 18 años?'}
            </Dialog.Title>
            <Dialog.Description className="mt-3 text-base leading-relaxed text-[#f5f0e6]/80">
              {rejected
                ? 'La venta de bebidas alcohólicas a menores de 18 años está prohibida por la Ley 24.788.'
                : 'Para comprar fernet tenés que ser mayor de edad.'}
            </Dialog.Description>
            <div className="mt-7 flex flex-col gap-3">
              {rejected ? (
                <>
                  <Dialog.Close className="min-h-12 rounded-full bg-[#c79256] px-6 font-semibold text-[#0b0a07] transition-colors hover:bg-[#d9a86f]">
                    Volver a la tienda
                  </Dialog.Close>
                  <button
                    type="button"
                    onClick={() => setRejected(false)}
                    className="min-h-11 text-sm underline underline-offset-4"
                  >
                    Me equivoqué, soy mayor
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={confirm}
                    className="min-h-12 rounded-full bg-[#c79256] px-6 font-semibold text-[#0b0a07] transition-colors hover:bg-[#d9a86f]"
                  >
                    Sí, continuar al carrito
                  </button>
                  <button
                    type="button"
                    onClick={() => setRejected(true)}
                    className="min-h-11 rounded-full border border-[#f5f0e6]/30 px-6 font-medium transition-colors hover:border-[#f5f0e6]/70"
                  >
                    No, soy menor
                  </button>
                </>
              )}
            </div>
            {!rejected && (
              <p className="mt-6 text-xs text-[#f5f0e6]/65">
                Beber con moderación. Prohibida su venta a menores de 18 años. Ley 24.788.
              </p>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </AddToCartContext.Provider>
  );
}

export function useAddToCart() {
  const context = useContext(AddToCartContext);
  if (!context) throw new Error('useAddToCart must be used within AgeGateProvider');
  return context;
}
