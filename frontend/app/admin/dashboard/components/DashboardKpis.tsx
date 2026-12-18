'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { DailySeriesPoint, DashboardKpiData } from '../types';

interface DashboardKpisProps {
  kpis: DashboardKpiData;
  loading: boolean;
  dailySeries?: DailySeriesPoint[];
}

const formatCurrency = (val: number) =>
  val.toLocaleString('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0,
  });

const formatNumber = (val: number) => val.toLocaleString('es-AR');

/** Mini línea de tendencia (sin ejes). Necesita al menos 2 puntos. */
function Sparkline({ values, label }: { values: number[]; label: string }) {
  if (values.length < 2) return null;
  const width = 80;
  const height = 24;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const range = max - min || 1;
  const step = width / (values.length - 1);
  const points = values
    .map((v, i) => `${(i * step).toFixed(1)},${(height - 2 - ((v - min) / range) * (height - 4)).toFixed(1)}`)
    .join(' ');

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`Tendencia de ${label} en los últimos días`}
      className="absolute right-5 top-5"
    >
      <polyline points={points} fill="none" stroke="rgba(255,255,255,0.45)" strokeWidth={1.5} />
    </svg>
  );
}

function KpiCard({
  label,
  value,
  sub,
  trend,
  highlight = false,
}: {
  label: string;
  value: React.ReactNode;
  sub: React.ReactNode;
  trend?: number[];
  highlight?: boolean;
}) {
  return (
    <div
      className={`relative flex flex-col gap-1.5 rounded-xl border bg-[#14120e] px-5 py-[18px] ${
        highlight ? 'border-[#AA6F3B]' : 'border-white/8'
      }`}
    >
      {trend && <Sparkline values={trend} label={label} />}
      <span className="text-xs font-medium text-white/50">{label}</span>
      <span
        className={`font-mono text-2xl font-semibold tracking-tight tabular-nums ${
          highlight ? 'text-[#C4874F]' : 'text-white'
        }`}
      >
        {value}
      </span>
      <div className="text-xs text-white/50">{sub}</div>
    </div>
  );
}

export function DashboardKpis({ kpis, loading, dailySeries = [] }: DashboardKpisProps) {
  const revenueTrend = dailySeries.map((d) => d.revenue);
  const ordersTrend = dailySeries.map((d) => d.paidOrders);
  const bottlesTrend = dailySeries.map((d) => d.bottles);
  const dash = '...';

  return (
    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
      <KpiCard
        label="Facturación"
        value={loading ? dash : formatCurrency(kpis.revenue)}
        sub={<>Ticket prom. {loading ? dash : formatCurrency(kpis.avgTicket)}</>}
        trend={loading ? undefined : revenueTrend}
      />
      <KpiCard
        label="Pedidos pagados"
        value={loading ? dash : formatNumber(kpis.paidOrders)}
        sub={
          <>
            {kpis.pendingPaymentOrders}{' '}
            {kpis.pendingPaymentOrders === 1 ? 'pendiente' : 'pendientes'} de pago
          </>
        }
        trend={loading ? undefined : ordersTrend}
      />
      <KpiCard
        label="Botellas vendidas"
        value={loading ? dash : formatNumber(kpis.totalBottlesSold)}
        sub="Unidades colocadas"
        trend={loading ? undefined : bottlesTrend}
      />
      <KpiCard
        label="Para despachar"
        value={loading ? dash : formatNumber(kpis.pendingShipmentOrders)}
        highlight={kpis.pendingShipmentOrders > 0}
        sub={
          <Link
            href="/admin/pedidos"
            className="inline-flex items-center gap-1 font-medium text-[#C4874F] hover:text-[#d9a06a]"
          >
            Ir a pedidos <ArrowRight className="h-3 w-3" />
          </Link>
        }
      />
    </div>
  );
}
