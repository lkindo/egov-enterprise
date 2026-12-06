import { NextRequest } from 'next/server';
import { proxyStreamingMultipartUpload } from '@/lib/bff/streaming-multipart-proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  return proxyStreamingMultipartUpload(request, '/admin/operation/files');
}
