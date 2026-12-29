'use client';

import { useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { LazyMotion, domAnimation } from 'framer-motion';
import { Navigation } from '@/components/navigation';
import { Footer } from '@/components/footer';
import { useProducts } from '@/hooks/use-products';
import type { Product } from '@/lib/api';
import { useWaitlistModal } from '@/lib/waitlist-modal-context';

import { Descorche } from './home/Descorche';
import { HeroSection } from './home/HeroSection';
import { ProcessSection } from './home/ProcessSection';
import { StorySection } from './home/StorySection';
import { ProductsSection } from './home/ProductsSection';

interface HomePageClientProps {
  /** Productos que trajo el servidor, o null si el backend no respondió. */
  initialProducts: Product[] | null;
}

export default function HomePageClient({ initialProducts }: HomePageClientProps) {
  const { open: openWaitlistModal } = useWaitlistModal();
  const { products, failed, retry } = useProducts(initialProducts);

  const router = useRouter();
  const searchParams = useSearchParams();

  // Si alguien llega desde /lista-espera (o con ?waitlist=1), abrir modal automáticamente
  useEffect(() => {
    if (searchParams.get('waitlist') === '1') {
      openWaitlistModal();
      router.replace('/', { scroll: false });
    }
  }, [searchParams, openWaitlistModal, router]);

  return (
    <LazyMotion features={domAnimation}>
      <Descorche />
      <div className="relative min-h-screen overflow-x-hidden bg-[#0b0a07]">
        <div className="relative z-10">
          <Navigation products={products} />

          {/* 1. Hero Section */}
          <HeroSection products={products} onOpenWaitlist={openWaitlistModal} />

          {/* 2. Proceso Artesanal */}
          <ProcessSection />

          {/* 3. Historia & Esencia */}
          <StorySection />

          {/* 4. Catálogo de Productos */}
          <ProductsSection products={products} failed={failed} onRetry={retry} />

          <Footer />
        </div>
      </div>
    </LazyMotion>
  );
}
