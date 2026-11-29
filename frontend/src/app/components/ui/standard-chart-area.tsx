'use client';

import { useId } from 'react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts';
import { SafeResponsiveContainer } from '@/app/components/ui/observability-charts';
import { useChartColors } from '@/lib/hooks/useChartColors';

export interface StandardChartKindProps {
    data: unknown[];
    dataKeys: string[];
}

export function StandardChartArea({ data, dataKeys }: StandardChartKindProps) {
    const c = useChartColors();
    const gradientId = useId().replace(/[^a-zA-Z0-9]/g, '');
    const areaGradientId = `area-${gradientId}`;

    return (
        <SafeResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
            <AreaChart data={data} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <defs>
                    <linearGradient id={areaGradientId} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={c.accent} stopOpacity={0.3} />
                        <stop offset="95%" stopColor={c.accent} stopOpacity={0} />
                    </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={c.grid} />
                <XAxis
                    dataKey="name"
                    fontSize={10}
                    fontWeight={800}
                    tickLine={false}
                    axisLine={{ stroke: c.axis }}
                    tick={{ fill: c.tick }}
                />
                <YAxis
                    fontSize={10}
                    fontWeight={800}
                    tickLine={false}
                    axisLine={false}
                    tick={{ fill: c.tick }}
                />
                <Tooltip cursor={{ stroke: c.axis }} content={<CustomTooltip />} />
                {(dataKeys || []).map((key) => (
                    <Area
                        key={key}
                        type="monotone"
                        dataKey={key}
                        stroke={c.accent}
                        strokeWidth={3}
                        fillOpacity={1}
                        fill={`url(#${areaGradientId})`}
                    />
                ))}
            </AreaChart>
        </SafeResponsiveContainer>
    );
}

interface TooltipPayloadItem {
    name?: string;
    value?: number | string;
    color?: string;
    fill?: string;
}

function CustomTooltip({ active, payload, label }: { active?: boolean; payload?: unknown[]; label?: string }) {
    if (active && payload && payload.length) {
        const items = payload as TooltipPayloadItem[];
        return (
            <div className="bg-background/95 backdrop-blur-sm border shadow-2xl rounded-lg p-3 min-w-[120px]">
                <p className="text-xs font-bold text-muted-foreground mb-1 tracking-tighter">{label}</p>
                <div className="space-y-1">
                    {items.map((p, idx) => (
                        <div key={`tooltip-item-${idx}`} className="flex items-center justify-between gap-4">
                            <div className="flex items-center gap-2">
                                <div className="w-2 h-2 rounded-full" style={{ backgroundColor: p.color || p.fill }} />
                                <span className="text-sm font-bold text-foreground">{p.name}</span>
                            </div>
                            <span className="text-sm font-bold text-primary">
                                {typeof p.value === 'number' ? p.value.toLocaleString() : (p.value ?? 0)}
                            </span>
                        </div>
                    ))}
                </div>
            </div>
        );
    }
    return null;
}
