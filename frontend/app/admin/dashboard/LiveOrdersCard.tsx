"use client"

import { useEffect, useState, useRef, useCallback } from "react"
import { useRouter } from "next/navigation"
import { API_BASE_URL } from "@/lib/api"
import Link from "next/link"
import { ShoppingBag, Radio, Tag } from "lucide-react"

type OrderStatus = 'pending' | 'paid' | 'failed' | 'cancelled'

type Order = {
  id: number
  total: number
  status: OrderStatus
  fecha: string
  external_reference?: string
  envio_status?: string | null
  nombre_cliente?: string | null
  email_cliente?: string | null
  ciudad?: string | null
  provincia?: string | null
  cupon_codigo?: string | null
  cupon_descuento?: number | null
  items_summary?: string | null
}

type EffectiveStatus = 'pendiente' | 'para_despachar' | 'enviado' | 'cancelado' | 'venta_local'

function getEffectiveStatus(order: Order): EffectiveStatus {
  if (
    order.envio_status === 'cancelled' ||
    order.status === 'cancelled' ||
    order.status === 'failed'
  ) {
    return 'cancelado'
  }
  if (order.status === 'paid') {
    if (order.envio_status === 'local') return 'venta_local'
    if (order.envio_status === 'shipped') return 'enviado'
    return 'para_despachar'
  }
  return 'pendiente'
}

const STATUS_LABELS: Record<EffectiveStatus, string> = {
  pendiente: 'Pendiente de Pago',
  para_despachar: 'Para Despachar',
  enviado: 'Enviado',
  cancelado: 'Cancelado',
  venta_local: 'Venta en Local',
}

/** Un solo acento (cobre) para lo que pide acción; el resto en escala de blancos. */
const STATUS_DOT: Record<EffectiveStatus, string> = {
  pendiente: 'border-white/50 bg-transparent',
  para_despachar: 'border-[#AA6F3B] bg-[#AA6F3B]',
  enviado: 'border-white/85 bg-white/85',
  cancelado: 'border-white/35 bg-transparent',
  venta_local: 'border-white/85 bg-white/85',
}

const STATUS_TEXT: Record<EffectiveStatus, string> = {
  pendiente: 'text-white/55 italic',
  para_despachar: 'text-[#C4874F] font-semibold',
  enviado: 'text-white/85',
  cancelado: 'text-white/40 line-through',
  venta_local: 'text-white/85',
}

function formatDate(isoString: string): string {
  try {
    const date = new Date(isoString)
    return new Intl.DateTimeFormat('es-AR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date)
  } catch {
    return isoString
  }
}

interface LiveOrdersCardProps {
  refreshTrigger?: number
}

export function LiveOrdersCard({ refreshTrigger }: LiveOrdersCardProps) {
  const router = useRouter()
  const [orders, setOrders] = useState<Order[]>([])
  const [loading, setLoading] = useState(true)
  const isFirstLoad = useRef(true)
  const isFetchingRef = useRef(false)

  const fetchOrders = useCallback(async () => {
    if (isFetchingRef.current) return
    isFetchingRef.current = true
    try {
      const token = typeof window !== 'undefined' ? localStorage.getItem('admin_token') : null
      const res = await fetch(`${API_BASE_URL}/orders?limit=20`, {
        cache: 'no-store',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      })
      if (res.ok) {
        const data: Order[] = await res.json()
        setOrders(data)
      }
    } catch {
      // Mantener los datos actuales en caso de error transitorio
    } finally {
      isFetchingRef.current = false
      if (isFirstLoad.current) {
        setLoading(false)
        isFirstLoad.current = false
      }
    }
  }, [])

  // Manual refresh trigger
  useEffect(() => {
    if (refreshTrigger !== undefined && refreshTrigger > 0) {
      fetchOrders()
    }
  }, [refreshTrigger, fetchOrders])

  useEffect(() => {
    fetchOrders()
    let interval = setInterval(fetchOrders, 12000)

    const handleVisibilityChange = () => {
      if (document.hidden) {
        clearInterval(interval)
      } else {
        fetchOrders()
        interval = setInterval(fetchOrders, 12000)
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [fetchOrders])

  const formatTotal = (n: number) =>
    Number(n).toLocaleString('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 })

  return (
    <div className="flex min-w-0 flex-col rounded-2xl border border-white/8 bg-[#14120e] p-5 shadow-xl">
      {/* Header */}
      <div className="mb-2 flex items-center justify-between border-b border-white/6 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#AA6F3B]/15 text-[#AA6F3B]">
            <ShoppingBag className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-serif text-lg font-bold text-white">Pedidos en Vivo</h2>
            <p className="text-xs text-white/50">Últimos 20 pedidos, se actualiza cada 12 s</p>
          </div>
        </div>

        <span className="flex items-center gap-1.5 text-xs text-white/50">
          <span className="h-1.5 w-1.5 rounded-full bg-[#AA6F3B] motion-safe:animate-pulse" />
          En vivo · <span className="font-mono">{orders.length}</span>
        </span>
      </div>

      {loading ? (
        <div className="flex h-60 flex-col items-center justify-center gap-3 text-white/40">
          <div className="h-7 w-7 animate-spin rounded-full border-2 border-[#AA6F3B] border-t-transparent" />
          <span className="text-xs">Cargando pedidos...</span>
        </div>
      ) : orders.length === 0 ? (
        <div className="flex h-60 flex-col items-center justify-center text-center text-white/40">
          <Radio className="mb-2 h-8 w-8 text-white/20" />
          <p className="text-sm">No hay pedidos registrados todavía</p>
        </div>
      ) : (
        <div className="max-h-[560px] overflow-auto custom-scrollbar">
          <table className="w-full min-w-[820px] border-separate border-spacing-0 text-[13px]">
            <thead className="sticky top-0 z-10 bg-[#14120e]">
              <tr className="text-left text-xs text-white/50">
                <th scope="col" className="border-b border-white/8 px-2.5 py-2.5 font-medium">Pedido</th>
                <th scope="col" className="border-b border-white/8 px-2.5 py-2.5 font-medium">Fecha</th>
                <th scope="col" className="border-b border-white/8 px-2.5 py-2.5 font-medium">Cliente</th>
                <th scope="col" className="border-b border-white/8 px-2.5 py-2.5 font-medium">Ubicación</th>
                <th scope="col" className="border-b border-white/8 px-2.5 py-2.5 font-medium">Productos</th>
                <th scope="col" className="border-b border-white/8 px-2.5 py-2.5 text-right font-medium">Total</th>
                <th scope="col" className="border-b border-white/8 px-2.5 py-2.5 font-medium">Estado</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => {
                const effStatus = getEffectiveStatus(order)
                const cancelled = effStatus === 'cancelado'
                const locationText = [order.ciudad?.trim(), order.provincia?.trim()].filter(Boolean).join(', ')
                const href = `/admin/pedidos?id=${order.id}`

                return (
                  <tr
                    key={order.id}
                    onClick={() => router.push(href)}
                    title="Hacé clic para ver el detalle en Pedidos"
                    className="group cursor-pointer transition-colors hover:bg-white/[0.03]"
                  >
                    <td className="border-b border-white/5 px-2.5 py-3 font-mono text-xs">
                      <Link
                        href={href}
                        onClick={(e) => e.stopPropagation()}
                        className="text-white/55 transition-colors group-hover:text-[#C4874F]"
                      >
                        #{order.id}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap border-b border-white/5 px-2.5 py-3 font-mono text-xs text-white/50">
                      {formatDate(order.fecha)}
                    </td>
                    <td
                      className={`max-w-[180px] truncate border-b border-white/5 px-2.5 py-3 font-semibold ${
                        cancelled ? 'text-white/40' : 'text-white'
                      }`}
                    >
                      {order.nombre_cliente?.trim() || 'Cliente no registrado'}
                    </td>
                    <td className="max-w-[200px] truncate border-b border-white/5 px-2.5 py-3 text-white/50">
                      {locationText || '—'}
                    </td>
                    <td className="border-b border-white/5 px-2.5 py-3 text-white/75">
                      <span className="block max-w-[260px] truncate">
                        {order.items_summary?.trim() || 'Sin detalle de productos'}
                      </span>
                      {order.cupon_codigo && (
                        <span className="mt-0.5 inline-flex items-center gap-1 font-mono text-[11px] text-[#C4874F]">
                          <Tag className="h-3 w-3" />
                          {order.cupon_codigo}
                          {order.cupon_descuento
                            ? ` (-$${Number(order.cupon_descuento).toLocaleString('es-AR')})`
                            : ''}
                        </span>
                      )}
                    </td>
                    <td
                      className={`whitespace-nowrap border-b border-white/5 px-2.5 py-3 text-right font-mono tabular-nums ${
                        cancelled ? 'text-white/40' : 'text-white'
                      }`}
                    >
                      {formatTotal(order.total)}
                    </td>
                    <td className="whitespace-nowrap border-b border-white/5 px-2.5 py-3">
                      <span className="inline-flex items-center gap-1.5 text-xs">
                        <span className={`h-2 w-2 shrink-0 rounded-full border-[1.5px] ${STATUS_DOT[effStatus]}`} />
                        <span className={STATUS_TEXT[effStatus]}>{STATUS_LABELS[effStatus]}</span>
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <Link href="/admin/pedidos" className="mt-3 text-[13px] text-[#C4874F] hover:text-[#d9a06a]">
        Ver todos los pedidos
      </Link>
    </div>
  )
}
