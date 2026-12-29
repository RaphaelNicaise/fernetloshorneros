'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import * as Dialog from '@radix-ui/react-dialog';
import { Menu, ShoppingBag, X } from 'lucide-react';
import { useAddToCart } from '@/components/age-gate';
import { useProducts } from '@/hooks/use-products';
import type { Product } from '@/lib/api';
import { useCart } from '@/lib/cart-context';
import { useContactModal } from '@/lib/contact-modal-context';
import { canBuy, findFernet, formatPrice, toCartItem } from '@/lib/product-utils';
import { useWaitlistModal } from '@/lib/waitlist-modal-context';

const LINKS = [
  { href: '/productos', label: 'Productos' },
  { href: '/#proceso', label: 'Proceso' },
  { href: '/#historia', label: 'Historia' },
];

interface NavigationProps {
  /** Productos que ya tiene la página. Si no se pasan, el navbar los pide solo. */
  products?: Product[] | null;
}

export function Navigation({ products: fromPage }: NavigationProps) {
  const pathname = usePathname();
  const { totalItems } = useCart();
  const { open: openWaitlist } = useWaitlistModal();
  const { open: openContact } = useContactModal();
  const addToCart = useAddToCart();
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const isHome = pathname === '/';
  const isCheckout = pathname.startsWith('/cart') || pathname.startsWith('/payment');

  const own = useProducts(null, fromPage !== undefined || isCheckout);
  const fernet = findFernet(fromPage !== undefined ? fromPage : own.products);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 40);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // El contador salta cuando cambia la cantidad, no al cargar la página
  const badgeRef = useRef<HTMLSpanElement>(null);
  const previousTotal = useRef(totalItems);
  useEffect(() => {
    if (previousTotal.current !== totalItems) {
      badgeRef.current?.animate(
        [{ transform: 'scale(1)' }, { transform: 'scale(1.4)' }, { transform: 'scale(1)' }],
        350
      );
    }
    previousTotal.current = totalItems;
  }, [totalItems]);

  // Arriba de la portada es transparente. En las demás páginas siempre es sólido.
  const solid = scrolled || !isHome;
  // Al bajar, los links dejan lugar al fernet con su precio y el botón
  const showProduct = scrolled && !isCheckout && !!fernet;
  const available = canBuy(fernet);

  const onAction = () => {
    setMenuOpen(false);
    if (available) addToCart(toCartItem(fernet), { goToCart: true });
    else openWaitlist();
  };

  const linkClass =
    'inline-flex min-h-11 items-center text-[15px] font-medium text-[#f5f0e6]/85 underline-offset-8 transition-colors hover:text-white hover:underline';
  const iconClass =
    'relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#f5f0e6] transition-colors hover:bg-white/10';
  const menuItemClass =
    'block py-1 text-left font-serif text-4xl transition-colors hover:text-[#c79256] md:text-6xl';

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 transition-[background-color,padding] duration-300 ${
        solid ? 'bg-[#0b0a07]/95 py-2' : 'bg-transparent py-3 md:py-5'
      }`}
    >
      <div className="relative flex items-center justify-between gap-2 px-4 md:grid md:grid-cols-[1fr_auto_1fr] md:px-[6vw]">
        <Link
          href="/"
          aria-label="Fernet Los Horneros, ir al inicio"
          className={`flex min-h-11 items-center gap-3 justify-self-start transition-opacity duration-300 ${
            showProduct ? 'max-md:invisible max-md:opacity-0' : ''
          }`}
        >
          <Image
            src="/logonuevo.webp"
            alt=""
            width={40}
            height={40}
            priority
            className="h-10 w-10 object-contain brightness-0 invert"
          />
          {/* La portada ya muestra el nombre: ahí arranca solo con el hornero */}
          <Image
            src="/logo-fernet.webp"
            alt=""
            width={160}
            height={39}
            priority
            className={`h-auto w-[140px] brightness-0 invert transition-opacity duration-300 md:w-[160px] ${
              solid ? 'opacity-100' : 'opacity-0'
            }`}
          />
        </Link>

        <nav
          aria-label="Principal"
          className={`hidden items-center gap-8 transition duration-300 md:flex ${
            showProduct ? 'invisible translate-y-2 opacity-0' : ''
          }`}
        >
          {LINKS.map(({ href, label }) => (
            <Link
              key={href}
              href={href}
              className={linkClass}
              aria-current={pathname === href ? 'page' : undefined}
            >
              {label}
            </Link>
          ))}
          <button type="button" onClick={openWaitlist} className={linkClass}>
            Lista de espera
          </button>
        </nav>

        {fernet && (
          <Link
            href="/productos"
            className={`absolute left-4 flex items-center gap-3 text-[#f5f0e6] transition duration-300 md:left-1/2 md:-translate-x-1/2 ${
              showProduct ? '' : 'invisible -translate-y-2 opacity-0'
            }`}
          >
            <span className="relative h-11 w-9 shrink-0 overflow-hidden rounded-sm max-[350px]:hidden">
              <Image
                src="/portada/botella.webp"
                alt=""
                fill
                sizes="64px"
                className="scale-150 object-cover"
              />
            </span>
            <span className="leading-tight whitespace-nowrap">
              <span className="block text-sm font-medium">Fernet 750 ml</span>
              <span className="block font-serif text-[15px]">{formatPrice(fernet.price)}</span>
            </span>
          </Link>
        )}

        <div className="ml-auto flex items-center justify-self-end md:gap-2">
          {showProduct && (
            <button
              type="button"
              onClick={onAction}
              className="anim-fade mr-1 min-h-11 rounded-full bg-[#c79256] px-4 text-sm font-semibold text-[#0b0a07] transition-colors hover:bg-[#d9a86f] md:px-6"
            >
              {available ? 'Comprar' : 'Avisame'}
            </button>
          )}
          <Link
            href="/cart"
            className={iconClass}
            aria-label={totalItems > 0 ? `Ver carrito, ${totalItems} en total` : 'Ver carrito'}
          >
            <ShoppingBag className="h-[22px] w-[22px]" strokeWidth={1.6} />
            {totalItems > 0 && (
              <span
                ref={badgeRef}
                className="absolute top-0.5 right-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#c79256] px-1 text-[11px] font-bold text-[#0b0a07]"
              >
                {totalItems}
              </span>
            )}
          </Link>

          <Dialog.Root open={menuOpen} onOpenChange={setMenuOpen}>
            <Dialog.Trigger
              className={`${iconClass} ${showProduct ? '' : 'md:hidden'}`}
              aria-label="Abrir menú"
            >
              <Menu className="h-6 w-6" strokeWidth={1.6} />
            </Dialog.Trigger>
            <Dialog.Portal>
              <Dialog.Content
                aria-describedby={undefined}
                className="anim-menu fixed inset-0 z-[90] grid overflow-y-auto bg-[#15100a] text-[#f5f0e6] focus:outline-none md:grid-cols-[1fr_42%]"
              >
                <Dialog.Title className="sr-only">Menú</Dialog.Title>
                <div className="pointer-events-none absolute inset-0 opacity-25 md:relative md:order-2 md:opacity-100">
                  <Image
                    src="/portada/botella-negro.webp"
                    alt=""
                    fill
                    sizes="(max-width: 768px) 100vw, 42vw"
                    className="object-cover"
                  />
                </div>
                <div className="relative flex flex-col justify-center gap-1 px-6 py-20 md:px-[6vw]">
                  <Link href="/" onClick={() => setMenuOpen(false)} className={menuItemClass}>
                    Inicio
                  </Link>
                  {LINKS.map(({ href, label }) => (
                    <Link
                      key={href}
                      href={href}
                      onClick={() => setMenuOpen(false)}
                      className={menuItemClass}
                    >
                      {label}
                    </Link>
                  ))}
                  <button
                    type="button"
                    className={menuItemClass}
                    onClick={() => {
                      setMenuOpen(false);
                      openWaitlist();
                    }}
                  >
                    Lista de espera
                  </button>
                  <button
                    type="button"
                    className={menuItemClass}
                    onClick={() => {
                      setMenuOpen(false);
                      openContact();
                    }}
                  >
                    Contacto
                  </button>
                  {!isCheckout && (
                    <button
                      type="button"
                      onClick={onAction}
                      className="mt-7 min-h-[54px] self-start rounded-full bg-[#c79256] px-7 font-semibold text-[#0b0a07] transition-colors hover:bg-[#d9a86f]"
                    >
                      {available ? (
                        <>
                          Comprar por{' '}
                          <span className="font-serif text-lg">{formatPrice(fernet.price)}</span>
                        </>
                      ) : (
                        'Avisame del próximo lote'
                      )}
                    </button>
                  )}
                </div>
                <Dialog.Close className="fixed top-3 right-4 inline-flex min-h-11 items-center gap-2 rounded-full bg-[#0b0a07] px-4 text-[15px] font-medium md:top-6 md:right-8">
                  <X className="h-5 w-5" strokeWidth={1.6} />
                  Cerrar
                </Dialog.Close>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </div>
      </div>
    </header>
  );
}
