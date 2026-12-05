import { NextRequest, NextResponse } from 'next/server';
import { proxyStreamingMultipartUpload } from '@/lib/bff/streaming-multipart-proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const VALID_BBS_ID = /^[A-Za-z0-9_-]{1,64}$/;
const VALID_POST_SN = /^\d{1,19}$/;

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ bbsId: string; pstSn: string }> },
) {
  const { bbsId, pstSn } = await context.params;
  if (!VALID_BBS_ID.test(bbsId) || !VALID_POST_SN.test(pstSn)) {
    return NextResponse.json(
      { success: false, code: 'C400', message: '유효하지 않은 게시글 식별자입니다.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  return proxyStreamingMultipartUpload(request, `/boards/${bbsId}/posts/${pstSn}/with-files`);
}
