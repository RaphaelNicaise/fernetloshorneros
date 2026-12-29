import ProductsPageClient from '@/components/products-page-client';
import { getInitialProducts } from '@/lib/products-server';

// El precio y el stock tienen que ser los del momento
export const dynamic = 'force-dynamic';

export default async function ProductsPage() {
  return <ProductsPageClient initialProducts={await getInitialProducts()} />;
}
