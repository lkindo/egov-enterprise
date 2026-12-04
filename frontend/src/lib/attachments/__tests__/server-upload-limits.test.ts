import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BOARD_UPLOAD_ACCEPT,
  boardUploadLimits,
  formatMegabytes,
  resolveServerMaxFileBytes,
  SERVER_MAX_FILE_SIZE_MB,
  SERVER_UPLOAD_ACCEPT,
  serverUploadLimitAttributes,
} from '../server-upload-limits';

const MB = 1024 * 1024;

/** 게시판 첨부 제한 — 서버 BoardPolicySupport.assertNewFilesAllowed 와 같은 규칙(2026-09-27 DIP B5 F9). */
describe('boardUploadLimits', () => {
  it('파일 수는 이미 붙은 파일을 빼고 남은 만큼, 크기는 게시판과 서버 중 작은 값이다', () => {
    expect(boardUploadLimits({ fileAtchPsbltyYn: 'Y', atchPsbltyFileQty: 3, atchPsbltyFileSz: 5 * 1024 * 1024 }, 1))
      .toEqual({ allowed: true, boardMaxFiles: 3, remaining: 2, maxSizeMB: 5 });
    expect(boardUploadLimits({ fileAtchPsbltyYn: 'Y', atchPsbltyFileQty: 3, atchPsbltyFileSz: 50 * 1024 * 1024 }, 5))
      .toEqual({ allowed: true, boardMaxFiles: 3, remaining: 0, maxSizeMB: 10 });
  });

  it('첨부를 받지 않는 게시판은 allowed 가 거짓이고, 상한이 0·비어 있으면 서버 상한만 적용된다', () => {
    expect(boardUploadLimits({ fileAtchPsbltyYn: 'N', atchPsbltyFileQty: 3 }, 0).allowed).toBe(false);
    expect(boardUploadLimits({ fileAtchPsbltyYn: 'Y', atchPsbltyFileQty: 0, atchPsbltyFileSz: null }, 2))
      .toEqual({ allowed: true, boardMaxFiles: null, remaining: 20, maxSizeMB: 10 });
  });

  it('설정을 아직 모르면 서버 상한으로 보인다 — 판정은 서버가 한다', () => {
    expect(boardUploadLimits(undefined, 0)).toEqual({ allowed: true, boardMaxFiles: null, remaining: 20, maxSizeMB: 10 });
    expect(boardUploadLimits({}, 0).allowed).toBe(true);
  });

  it('accept 는 서버 확장자에 점을 붙인 목록이고 MB 표기는 소수 한 자리까지다', () => {
    expect(SERVER_UPLOAD_ACCEPT.split(',')).toContain('.hwp');
    expect(SERVER_UPLOAD_ACCEPT).not.toContain('*');
    expect(formatMegabytes(5)).toBe('5MB');
    expect(formatMegabytes(1.5)).toBe('1.5MB');
    expect(formatMegabytes(0.5)).toBe('0.5MB');
  });

  it('소수 한 자리 MB 로 적을 수 없는 크기는 올려 적지 않고 KB 로 적는다', () => {
    expect(formatMegabytes(256 / 1024)).toBe('256KB');
    expect(formatMegabytes(32 / 1024)).toBe('32KB');
    expect(formatMegabytes(1.25)).toBe('1280KB');
    expect(formatMegabytes(1792 / (1024 * 1024))).toBe('1KB');
  });

  it('MP4·WebM은 게시판 프로필에서만 선택할 수 있고 임의 영상 형식은 받지 않는다', () => {
    const boardAccept = BOARD_UPLOAD_ACCEPT.split(',');
    expect(boardAccept).toEqual(expect.arrayContaining(['.jpg', '.png', '.hwp', '.mp4', '.webm']));
    expect(boardAccept).not.toContain('.mov');
    expect(BOARD_UPLOAD_ACCEPT).not.toContain('*');
    const generalAccept = SERVER_UPLOAD_ACCEPT.split(',');
    expect(generalAccept).not.toContain('.mp4');
    expect(generalAccept).not.toContain('.webm');
  });
});

/** 화면의 파일당 상한은 서버(FileService)가 읽는 배포 설정 FILE_UPLOAD_MAX_SIZE 를 따른다. */
describe('서버 파일당 상한', () => {
  const attributes = serverUploadLimitAttributes('20MB');

  afterEach(() => {
    for (const name of Object.keys(attributes)) document.documentElement.removeAttribute(name);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('Spring DataSize 표기를 서버와 같은 뜻으로 읽는다 — 단위가 없으면 바이트다', () => {
    expect(resolveServerMaxFileBytes('20MB')).toBe(20 * MB);
    expect(resolveServerMaxFileBytes('512KB')).toBe(512 * 1024);
    expect(resolveServerMaxFileBytes('1GB')).toBe(1024 * MB);
    expect(resolveServerMaxFileBytes('100B')).toBe(100);
    expect(resolveServerMaxFileBytes('2048')).toBe(2048);
    expect(resolveServerMaxFileBytes(' +15 MB ')).toBe(15 * MB);
  });

  it.each([undefined, null, '', '0', '-1', '-1MB', '20mb', '1.5MB', 'MB', '20 megabytes'])(
    '비어 있거나 0 이하이거나 서버가 읽지 못하는 표기(%s)는 서버 기본값이다', (configured) => {
      expect(resolveServerMaxFileBytes(configured)).toBe(10 * MB);
    });

  it('문서에 실린 값이 없으면 기본값이다', () => {
    expect(SERVER_MAX_FILE_SIZE_MB).toBe(10);
  });

  it('브라우저에서는 서버가 <html> 에 실은 값을 상한으로 쓰고, 게시판 상한도 그 값을 넘지 않는다', async () => {
    for (const [name, value] of Object.entries(attributes)) document.documentElement.setAttribute(name, value);
    vi.resetModules();

    const limits = await import('../server-upload-limits');

    expect(limits.SERVER_MAX_FILE_SIZE_MB).toBe(20);
    expect(limits.boardUploadLimits({ fileAtchPsbltyYn: 'Y', atchPsbltyFileSz: 0 }, 0).maxSizeMB).toBe(20);
    expect(limits.boardUploadLimits({ fileAtchPsbltyYn: 'Y', atchPsbltyFileSz: 50 * MB }, 0).maxSizeMB).toBe(20);
    expect(limits.boardUploadLimits({ fileAtchPsbltyYn: 'Y', atchPsbltyFileSz: 15 * MB }, 0).maxSizeMB).toBe(15);
  });

  it('서버 렌더에서는 배포 설정을 직접 읽는다 — 문서에 싣는 값과 같다', async () => {
    vi.stubGlobal('window', undefined);
    vi.stubEnv('FILE_UPLOAD_MAX_SIZE', '512KB');
    vi.resetModules();

    const limits = await import('../server-upload-limits');

    expect(limits.SERVER_MAX_FILE_SIZE_MB).toBe(0.5);
    expect(Object.values(limits.serverUploadLimitAttributes(process.env.FILE_UPLOAD_MAX_SIZE))).toEqual([String(512 * 1024)]);
  });
});
