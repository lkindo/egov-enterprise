'use client';

import dynamic from 'next/dynamic';
import type { StandardChartKindProps } from './standard-chart-area';

const chartLoading = () => <div className="w-full h-full bg-muted/20 rounded-lg animate-pulse" />;

const StandardChartArea = dynamic<StandardChartKindProps>(
    () => import('./standard-chart-area').then((mod) => mod.StandardChartArea),
    { ssr: false, loading: chartLoading },
);

interface StandardChartWrapperProps {
    type: 'area';
    data: unknown[];
    dataKeys: string[];
    loading?: boolean;
    className?: string;
    height?: number;
}

export function StandardChartWrapper({
    type: _type, data, dataKeys, loading, className, height = 300
}: StandardChartWrapperProps) {
    return (
        // 틀과 제목은 둘레의 ReportPage 차트 구획이 가진다 — 여기서 다시 그리면 상자와 제목이 겹친다.
        <div className={className}>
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
