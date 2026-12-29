import { NextRequest, NextResponse } from 'next/server';
import { proxyStreamingMultipartUpload } from '@/lib/bff/streaming-multipart-proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const VALID_DOCUMENT_SN = /^\d{1,19}$/;

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ kpngDocSn: string }> },
) {
  const { kpngDocSn } = await context.params;
  if (!VALID_DOCUMENT_SN.test(kpngDocSn)) {
    return NextResponse.json(
      { success: false, code: 'C400', message: '유효하지 않은 문서 식별자입니다.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  return proxyStreamingMultipartUpload(request, `/documents/${kpngDocSn}/versions/with-file`);
}
