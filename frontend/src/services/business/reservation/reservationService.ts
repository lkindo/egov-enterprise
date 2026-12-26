import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import type { components } from '@/types/generated-api';
import {
  cancelReservationOperation,
  createReservationOperation,
  createReservationResourceOperation,
  getMyReservationsOperation,
  getReservationOperation,
  getReservationResourcesOperation,
  getReservationTimetableOperation,
  updateReservationOperation,
  updateReservationResourceOperation,
} from '@/types/generated-operations';

/**
 * 회의실·차량 예약(ADR-0072). 예약자는 서버가 로그인한 사람으로 고정한다. 겹침·자원의 사용 여부·이미 시작했는지는 서버가 자원 행을
 * 잠근 뒤 판정해 이유와 함께 거절한다.
 */
export type Reservation = Required<Pick<components['schemas']['ReservationDto'], 'rsvtSn' | 'version' | 'rsrcSn' | 'rsvtBgngDt' | 'rsvtEndDt'>> & components['schemas']['ReservationDto'];
export type ReservationInput = components['schemas']['ReservationRequest'];
export type ReservationResource = Required<Pick<components['schemas']['ReservationResourceDto'], 'rsrcSn' | 'version' | 'rsrcSeCd' | 'rsrcNm' | 'useYn'>> & components['schemas']['ReservationResourceDto'];
export type ReservationResourceInput = components['schemas']['ReservationResourceRequest'];
export type TimetableBooking = Required<Pick<components['schemas']['ReservationTimetableBooking'], 'rsvtBgngDt' | 'rsvtEndDt'>> & components['schemas']['ReservationTimetableBooking'];
export type TimetableRow = Required<Pick<components['schemas']['ReservationTimetableRow'], 'rsrcSn' | 'rsrcSeCd' | 'rsrcNm'>>
  & Omit<components['schemas']['ReservationTimetableRow'], 'bookings'> & { bookings: TimetableBooking[] };

interface Page<T> {
  list: T[];
  total: number;
}
interface MyReservationSearch {
  past: boolean;
  rsrcSeCd?: 'ROOM' | 'VHCL';
  cancelled?: boolean;
  searchKeyword?: string;
  page: number;
  size: number;
}
interface ResourceSearch {
  rsrcSeCd?: 'ROOM' | 'VHCL';
  useYn?: 'Y' | 'N';
  rsrcNm?: string;
  page: number;
  size: number;
}

export const reservationService = {
  getTimetable: async (ymd: string) =>
    executeGeneratedOperation(getReservationTimetableOperation, { query: { ymd } }) as Promise<{ ymd: string; rows: TimetableRow[] }>,
  getMine: async (params: MyReservationSearch) =>
    executeGeneratedOperation(getMyReservationsOperation, { query: params }) as Promise<Page<Reservation>>,
  get: async (rsvtSn: number) =>
    executeGeneratedOperation(getReservationOperation, { path: { rsvtSn } }) as Promise<Reservation>,
  create: async (body: ReservationInput) =>
    executeGeneratedOperation(createReservationOperation, { body }),
  update: async (rsvtSn: number, body: ReservationInput) =>
    executeGeneratedOperation(updateReservationOperation, { path: { rsvtSn }, body }),
  cancel: async (rsvtSn: number, version: number, rtrcnRsn?: string) =>
    executeGeneratedOperation(cancelReservationOperation, { path: { rsvtSn }, body: { version, ...(rtrcnRsn ? { rtrcnRsn } : {}) } }),
  getResources: async (params: ResourceSearch) =>
    executeGeneratedOperation(getReservationResourcesOperation, { query: params }) as Promise<Page<ReservationResource>>,
  createResource: async (body: ReservationResourceInput) =>
    executeGeneratedOperation(createReservationResourceOperation, { body }),
  updateResource: async (rsrcSn: number, body: ReservationResourceInput) =>
    executeGeneratedOperation(updateReservationResourceOperation, { path: { rsrcSn }, body }),
};

/** 예약을 바꾸면 시간표와 내 예약, 상세가 함께 낡는다. */
export const reservationKeys = {
  root: ['reservations'] as const,
  timetable: (ymd: string) => ['reservations', 'timetable', ymd] as const,
  mine: (past: boolean) => ['reservations', 'mine', past] as const,
  detail: (rsvtSn: number) => ['reservations', 'detail', rsvtSn] as const,
  resources: ['reservations', 'resources'] as const,
};
