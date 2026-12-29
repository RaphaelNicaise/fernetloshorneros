import HomePageClient from '@/components/home-page-client';
import { getInitialProducts } from '@/lib/products-server';

// El precio y el stock tienen que ser los del momento
export const dynamic = 'force-dynamic';

export default async function HomePage() {
  return <HomePageClient initialProducts={await getInitialProducts()} />;
}
