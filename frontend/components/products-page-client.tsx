"use client"

import { ProductCard } from "@/components/product-card"
import { Navigation } from "@/components/navigation"
import { Footer } from "@/components/footer"
import { ProductsUnavailable } from "@/components/products-unavailable"
import { useProducts } from "@/hooks/use-products"
import type { Product } from "@/lib/api"
import { useWaitlistModal } from "@/lib/waitlist-modal-context"
import { useContactModal } from "@/lib/contact-modal-context"

export default function ProductsPageClient({ initialProducts }: { initialProducts: Product[] | null }) {
  const { open: openWaitlist } = useWaitlistModal()
  const { open: openContact } = useContactModal()
  const { products, failed, retry } = useProducts(initialProducts)

  return (
    <div className="min-h-screen bg-white overflow-x-hidden flex flex-col">
      <Navigation products={products} />

      {/* Page Header */}
      <section className="bg-[#0b0a07] pb-16 pt-32 sm:pb-20 sm:pt-36">
        <div className="container mx-auto px-4">
          <h1 className="mb-4 text-balance font-serif text-5xl font-bold text-white">Nuestros Productos</h1>
          <p className="max-w-2xl text-xl text-white/68">
            Fernet artesanal de calidad premium y cristalería seleccionada para disfrutar cada momento.
          </p>
        </div>
      </section>

      {/* Products Grid */}
      <section className="py-12">
        <div className="container mx-auto px-4">
          <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-8 max-w-5xl mx-auto">
            {failed || products?.length === 0 ? (
              <ProductsUnavailable onRetry={retry} />
            ) : !products ? (
              <p className="col-span-full text-center text-muted-foreground">Cargando…</p>
            ) : (
              products.map((product) => <ProductCard key={product.id} product={product} />)
            )}
          </div>
        </div>
      </section>

      {/* Info Section */}
      <section className="bg-[#0b0a07] py-16">
        <div className="container mx-auto px-4">
          <div className="max-w-3xl mx-auto text-center">
            <h2 className="mb-4 font-serif text-3xl font-bold text-white">¿Tenés dudas?</h2>
            <p className="mb-6 leading-relaxed text-white/68">
              Nuestro fernet artesanal es perfecto para disfrutar solo con hielo o en tu cóctel favorito. La cristalería
              está diseñada específicamente para realzar la experiencia.
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
              <button
                type="button"
                onClick={openWaitlist}
                className="inline-flex items-center justify-center rounded-full bg-[#c79256] px-6 py-3 font-semibold text-[#0b0a07] transition-all duration-200 transform-gpu hover:bg-[#d9a86f] hover:shadow-md hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#aa825e]/40"
              >
                Sumate a la lista de espera
              </button>
              <button
                type="button"
                onClick={openContact}
                className="inline-flex items-center justify-center rounded-full border border-white/20 px-6 py-3 font-semibold text-white transition-all duration-200 transform-gpu hover:border-[#aa825e] hover:bg-[#aa825e] hover:text-white hover:shadow-md hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#aa825e]/40"
              >
                Escribinos
              </button>
            </div>
          </div>
        </div>
      </section>

      <Footer />
    </div>
  )
}
