'use client';

import { useCallback, type ImgHTMLAttributes } from 'react';

/**
 * 인증 헤더를 실어 받은 바이트(Blob)로 그리는 그림.
 *
 * object URL 은 **그리는 자리마다** 만들고 그 자리가 사라지면 회수한다 — 캐시의 Blob 은 여러 자리가 함께 쓰므로, 한 자리의
 * 회수가 다른 자리의 그림을 끊으면 안 된다. ref 정리 함수로 붙였다 떼어 요소의 수명과 URL 의 수명을 같게 둔다.
 */
export function BlobImage({ blob, alt, ...props }: { blob: Blob; alt: string } & Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt'>) {
  const attachObjectUrl = useCallback((image: HTMLImageElement | null) => {
    if (!image) return undefined;
    const objectUrl = URL.createObjectURL(blob);
    image.src = objectUrl;
    return () => URL.revokeObjectURL(objectUrl);
  }, [blob]);
  // eslint-disable-next-line @next/next/no-img-element -- blob: URL 은 next/image 최적화 대상이 아니다.
  return <img ref={attachObjectUrl} alt={alt} {...props} />;
}
