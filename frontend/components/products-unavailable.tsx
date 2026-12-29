'use client';

import { useWaitlistModal } from '@/lib/waitlist-modal-context';

/** Aviso cuando no se pudieron traer los productos. Reemplaza a los productos de ejemplo. */
export function ProductsUnavailable({ onRetry }: { onRetry: () => void }) {
  const { open } = useWaitlistModal();

  return (
    <div className="col-span-full mx-auto max-w-lg text-center text-[#0b0a07]">
      <p className="text-lg font-semibold">No pudimos cargar los productos</p>
      <p className="mt-2 text-black/65">
        Probá de nuevo en un momento. Si querés, anotate y te avisamos del próximo lote.
      </p>
      <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
        <button
          type="button"
          onClick={onRetry}
          className="min-h-12 rounded-full bg-[#0b0a07] px-6 font-semibold whitespace-nowrap text-white transition-colors hover:bg-[#6b5743]"
        >
          Probar de nuevo
        </button>
        <button
          type="button"
          onClick={open}
          className="min-h-12 rounded-full border border-black/25 px-6 font-semibold whitespace-nowrap transition-colors hover:border-black"
        >
          Avisame del próximo lote
        </button>
      </div>
    </div>
  );
}
