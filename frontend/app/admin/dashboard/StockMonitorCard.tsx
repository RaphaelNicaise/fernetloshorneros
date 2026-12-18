'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import { API_BASE_URL } from '@/lib/api';
import { Layers, Package } from 'lucide-react';

type Product = {
  id: string;
  name: string;
  price: number;
  image?: string;
  stock: number;
  status: 'disponible' | 'proximamente' | 'agotado';
};

function getImageSrc(src?: string) {
  if (!src) return '';
  return src;
}

type StockLevel = 'agotado' | 'bajo' | 'disponible'

/** Stock bajo: queda un 20 % o menos de las unidades (disponible + reservado). */
const LOW_STOCK_RATIO = 0.2

function getStockLevel(disp: number, total: number): StockLevel {
  if (disp <= 0) return 'agotado'
  if (total > 0 && disp / total <= LOW_STOCK_RATIO) return 'bajo'
  return 'disponible'
}

const LEVEL_LABEL: Record<StockLevel, string> = {
  agotado: 'Agotado',
  bajo: 'Stock bajo',
  disponible: 'Disponible',
}

interface StockMonitorCardProps {
  refreshTrigger?: number;
}

export function StockMonitorCard({ refreshTrigger }: StockMonitorCardProps) {
  const [products, setProducts] = useState<Product[]>([]);
  const [reservedStock, setReservedStock] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const isFetchingRef = useRef(false);

  const loadStockData = useCallback(async () => {
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;
    try {
      const token = typeof window !== 'undefined' ? localStorage.getItem('admin_token') : null;
      const [resProd, resReserved] = await Promise.all([
        fetch(`${API_BASE_URL}/products`, { cache: 'no-store' }),
        fetch(`${API_BASE_URL}/products/reserved-stock`, {
          cache: 'no-store',
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        }).catch(() => null),
      ]);

      if (resProd.ok) {
        const prodData: Product[] = await resProd.json();
        setProducts(prodData);
      }

      if (resReserved && resReserved.ok) {
        const reservedData = await resReserved.json();
        setReservedStock(reservedData);
      } else {
        setReservedStock({});
      }
    } catch {
      // Ignorar errores transitorios
    } finally {
      isFetchingRef.current = false;
      setLoading(false);
    }
  }, []);

  // Manual refresh trigger from parent
  useEffect(() => {
    if (refreshTrigger !== undefined && refreshTrigger > 0) {
      loadStockData();
    }
  }, [refreshTrigger, loadStockData]);

  useEffect(() => {
    loadStockData();

    let interval = setInterval(loadStockData, 30000); // 30s para no sobrecargar el VPS

    const handleVisibilityChange = () => {
      if (document.hidden) {
        clearInterval(interval);
      } else {
        loadStockData();
        interval = setInterval(loadStockData, 30000);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [loadStockData]);

  return (
    <div className="flex min-w-0 flex-col rounded-2xl border border-white/8 bg-[#14120e] p-5 shadow-xl">
      {/* Header */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-white/6 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#AA6F3B]/15 text-[#AA6F3B]">
            <Layers className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-serif text-lg font-bold text-white">Control de Stock</h2>
            <p className="text-xs text-white/50">Físico, reservado y disponible</p>
          </div>
        </div>
        <div className="flex items-center gap-3.5 text-[11px] text-white/50">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-[#AA6F3B]" />
            Disponible
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-[#5A4632]" />
            Reservado
          </span>
          <span className="font-mono">
            {products.length} {products.length === 1 ? 'producto' : 'productos'}
          </span>
        </div>
      </div>

      {loading ? (
        <div className="flex h-44 flex-col items-center justify-center gap-2 text-white/40">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-[#AA6F3B] border-t-transparent" />
          <span className="text-xs">Cargando inventario...</span>
        </div>
      ) : products.length === 0 ? (
        <div className="flex h-36 flex-col items-center justify-center text-center text-white/40">
          <Package className="mb-1 h-6 w-6 text-white/20" />
          <p className="text-xs">No hay productos registrados</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {products.map((p) => {
            const res = reservedStock[p.id] || 0
            const disp = Math.max(0, p.stock)
            const total = disp + res
            const level = getStockLevel(disp, total)
            const dispPct = total > 0 ? (disp / total) * 100 : 0
            const resPct = total > 0 ? (res / total) * 100 : 0

            return (
              <div key={p.id} className="flex flex-col gap-3 rounded-xl border border-white/6 p-3.5">
                {/* Producto + estado */}
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {p.image ? (
                      <img
                        src={getImageSrc(p.image)}
                        alt=""
                        className="h-9 w-9 shrink-0 rounded-lg border border-white/10 object-cover"
                      />
                    ) : (
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/5 bg-white/5 text-white/30">
                        <Package className="h-4 w-4" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-white/95">{p.name}</p>
                      <p className="font-mono text-[10px] text-white/45">{p.id}</p>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 text-xs font-semibold ${
                      level === 'disponible' ? 'text-white/50' : 'text-[#C4874F]'
                    }`}
                  >
                    {LEVEL_LABEL[level]}
                  </span>
                </div>

                {/* Total / Reservado / Disponible */}
                <div className="grid grid-cols-3 gap-2 text-center">
                  {[
                    { label: 'Total', value: total, accent: false },
                    { label: 'Reservado', value: res, accent: false },
                    { label: 'Disponible', value: disp, accent: level !== 'disponible' },
                  ].map((m) => (
                    <div key={m.label} className="rounded-lg border border-white/6 p-1.5">
                      <span className="text-[10px] uppercase text-white/50">{m.label}</span>
                      <div
                        className={`font-mono text-sm font-semibold tabular-nums ${
                          m.accent ? 'text-[#C4874F]' : 'text-white'
                        }`}
                      >
                        {m.value}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Barra: llena = total, se vacía a medida que baja lo disponible */}
                <div className="flex flex-col gap-1.5">
                  <div
                    role="img"
                    aria-label={`Quedan ${disp} de ${total} unidades`}
                    className="flex h-2 overflow-hidden rounded-full bg-white/8"
                  >
                    <div
                      className="bg-[#AA6F3B] transition-[width] duration-500 motion-reduce:transition-none"
                      style={{ width: `${dispPct}%` }}
                    />
                    <div
                      className="bg-[#5A4632] transition-[width] duration-500 motion-reduce:transition-none"
                      style={{ width: `${resPct}%` }}
                    />
                  </div>
                  <div className="flex justify-between text-[11px] text-white/50">
                    <span>
                      Quedan{' '}
                      <b className={`font-mono ${disp === 0 ? 'text-[#C4874F]' : 'text-white'}`}>{disp}</b>
                      {total > 0 && (
                        <>
                          {' '}de <span className="font-mono">{total}</span>
                        </>
                      )}
                    </span>
                    <span className="font-mono">{Math.round(dispPct)} %</span>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
