'use client';

import { useRef, useState } from 'react';
import Image from 'next/image';
import { m, useReducedMotion, useScroll, useTransform } from 'framer-motion';
import { useAddToCart } from '@/components/age-gate';
import type { Product } from '@/lib/api';
import { canBuy, findFernet, formatPrice, toCartItem } from '@/lib/product-utils';

/** Fotos de la portada. Para la sesión nueva alcanza con cambiar esta lista. */
const SHOTS = [
  { src: '/portada/botella.webp', label: 'La botella entre piedra y madera', position: '50% 42%' },
  {
    src: '/portada/botella-negro.webp',
    label: 'La botella sobre fondo negro',
    position: '50% 48%',
  },
  { src: '/portada/corcho.webp', label: 'El corcho con el hornero', position: '50% 46%' },
  { src: '/portada/placa.webp', label: 'La placa del lote', position: '50% 50%' },
];

interface HeroSectionProps {
  products: Product[] | null;
  onOpenWaitlist: () => void;
}

export function HeroSection({ products, onOpenWaitlist }: HeroSectionProps) {
  const heroRef = useRef<HTMLElement>(null);
  const [shot, setShot] = useState(0);
  const addToCart = useAddToCart();
  const calm = useReducedMotion();
  const fernet = findFernet(products);

  const { scrollYProgress } = useScroll({ target: heroRef, offset: ['start start', 'end start'] });
  const photoScale = useTransform(scrollYProgress, [0, 1], [1, calm ? 1 : 1.14]);
  const contentOpacity = useTransform(scrollYProgress, [0, 0.6], [1, 0]);
  const contentY = useTransform(scrollYProgress, [0, 0.7], [0, calm ? 0 : -50]);

  return (
    <section
      id="inicio"
      ref={heroRef}
      className="relative h-svh min-h-[620px] overflow-hidden bg-[#0b0a07] text-[#f5f0e6]"
    >
      <m.div
        className="absolute inset-x-0 top-0 h-[74%] md:left-[26%] md:h-full"
        style={{ scale: photoScale }}
      >
        {SHOTS.map((s, i) => (
          <Image
            key={s.src}
            src={s.src}
            alt={i === shot ? s.label : ''}
            aria-hidden={i !== shot}
            fill
            priority={i === 0}
            sizes="(max-width: 768px) 100vw, 74vw"
            className={`object-cover transition-opacity duration-700 ${i === shot ? 'opacity-100' : 'opacity-0'}`}
            style={{ objectPosition: s.position }}
          />
        ))}
      </m.div>
      <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(0deg,rgba(11,10,7,0.97)_36%,rgba(11,10,7,0.1)_66%,rgba(11,10,7,0.55))] md:bg-[linear-gradient(90deg,#0b0a07_26%,rgba(11,10,7,0.4)_46%,transparent_66%),linear-gradient(180deg,rgba(11,10,7,0.6),transparent_24%,transparent_60%,rgba(11,10,7,0.75))]" />

      <m.div
        className="absolute inset-x-5 bottom-7 z-10 flex flex-col gap-5 md:inset-x-auto md:top-1/2 md:bottom-auto md:left-[6vw] md:w-[min(560px,42vw)] md:-translate-y-1/2 md:gap-7"
        style={{ opacity: contentOpacity }}
      >
        <m.div style={{ y: contentY }} className="flex flex-col items-start gap-5 md:gap-7">
          <h1 className="w-[min(290px,80vw)] md:w-[min(500px,40vw)]">
            <Image
              src="/logo-fernet.webp"
              alt="Fernet Los Horneros"
              width={988}
              height={241}
              priority
              sizes="(max-width: 768px) 290px, 500px"
              className="h-auto w-full brightness-0 invert"
            />
          </h1>
          <p className="max-w-[42ch] text-base leading-relaxed text-pretty text-[#f5f0e6]/85 md:text-lg">
            Fernet artesanal de la Región Pampeana. <br className="hidden md:block" />
            Botella de 750 ml.
          </p>
          <div className="flex w-full flex-col items-center gap-x-7 gap-y-2 md:w-auto md:flex-row md:flex-wrap">
            {canBuy(fernet) ? (
              <button
                type="button"
                onClick={() => addToCart(toCartItem(fernet), { goToCart: true })}
                className="min-h-[54px] w-full rounded-full bg-[#c79256] px-7 font-semibold text-[#0b0a07] transition-colors hover:bg-[#d9a86f] md:w-auto"
              >
                Comprar por <span className="font-serif text-lg">{formatPrice(fernet.price)}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenWaitlist}
                className="min-h-[54px] w-full rounded-full bg-[#c79256] px-7 font-semibold text-[#0b0a07] transition-colors hover:bg-[#d9a86f] md:w-auto"
              >
                Avisame del próximo lote
              </button>
            )}
            <a
              href="#productos"
              className="inline-flex min-h-11 items-center font-medium underline decoration-1 underline-offset-[6px] transition-colors hover:text-[#d9a86f]"
            >
              Conocer el fernet
            </a>
          </div>
        </m.div>
      </m.div>

      <div
        role="group"
        aria-label="Fotos de la botella"
        className="absolute top-24 right-3.5 z-10 flex flex-col gap-2 md:top-auto md:right-[6vw] md:bottom-11 md:flex-row md:gap-3"
      >
        {SHOTS.map((s, i) => (
          <button
            key={s.src}
            type="button"
            onClick={() => setShot(i)}
            aria-label={s.label}
            aria-pressed={i === shot}
            className={`relative h-[60px] w-12 overflow-hidden rounded transition-opacity focus-visible:ring-2 focus-visible:ring-[#c79256] focus-visible:outline-none md:h-[116px] md:w-[92px] ${
              i === shot
                ? 'opacity-100 outline-2 outline-offset-2 outline-[#f5f0e6]'
                : 'opacity-60 outline-1 outline-[#f5f0e6]/30 hover:opacity-100'
            }`}
          >
            <Image src={s.src} alt="" fill sizes="92px" className="object-cover" />
          </button>
        ))}
      </div>
    </section>
  );
}
