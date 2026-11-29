'use client';

import dynamic from 'next/dynamic';
import { cn } from '@/lib/utils';
import type { StandardChartKindProps } from './standard-chart-area';

const chartLoading = () => <div className="w-full h-full bg-muted/20 rounded-lg animate-pulse" />;

const StandardChartArea = dynamic<StandardChartKindProps>(
    () => import('./standard-chart-area').then((mod) => mod.StandardChartArea),
    { ssr: false, loading: chartLoading },
);

interface StandardChartWrapperProps {
    title: string;
    type: 'area';
    data: unknown[];
    dataKeys: string[];
    loading?: boolean;
    className?: string;
    height?: number;
}

export function StandardChartWrapper({
    title, type: _type, data, dataKeys, loading, className, height = 300
}: StandardChartWrapperProps) {
    return (
        <div className={cn("p-6 border rounded-lg bg-card shadow-sm transition-all hover:shadow-md", className)}>
            <div className="flex items-center justify-between mb-6">
                <h3 className="text-xs font-bold text-card-foreground tracking-tight">{title}</h3>
            </div>

            <div style={{ width: '100%', height }}>
                {loading ? (
                    <div className="w-full h-full flex items-center justify-center bg-muted/20 rounded-lg animate-pulse">
                        <div className="h-4 w-24 bg-muted rounded" />
                    </div>
                ) : (
                    <StandardChartArea data={data} dataKeys={dataKeys} />
                )}
            </div>
        </div>
    );
}
