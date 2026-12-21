import { z } from 'zod';

import { ScrapDtoSchema } from '@/types/generated-zod';
import { isLinkableScrapUrl, parseScrapUrl } from './scrap-url';

const scrapNameSchema = ScrapDtoSchema.shape.scrapNm
  .unwrap()
  .trim()
  .min(1, '스크랩명을 입력해 주세요.')
  .max(100, '스크랩명은 최대 100자까지 입력할 수 있습니다.');

const scrapUrlValueSchema = ScrapDtoSchema.shape.scrapUrl
  .unwrap()
  .trim()
  .min(1, '참조 URL을 입력해 주세요.')
  .max(1000, '참조 URL은 최대 1000자까지 입력할 수 있습니다.');

const scrapUrlSchema = ScrapDtoSchema.shape.scrapUrl
  .unwrap()
  .refine(
    (value) => !value.trim() || parseScrapUrl(value) !== null,
    '참조 URL은 안전한 사이트 내부 경로 또는 http://, https:// 주소여야 합니다.',
  )
  .pipe(scrapUrlValueSchema);

const scrapExplanationSchema = ScrapDtoSchema.shape.scrapExpln.unwrap();
const scrapUseSchema = ScrapDtoSchema.shape.useYn.pipe(z.enum(['Y', 'N']));

export const scrapCreateFormSchema = ScrapDtoSchema.pick({
  scrapNm: true,
  scrapUrl: true,
  scrapExpln: true,
  useYn: true,
}).extend({
  scrapNm: scrapNameSchema,
  scrapUrl: scrapUrlSchema,
  scrapExpln: scrapExplanationSchema,
  useYn: scrapUseSchema,
});

export function createScrapEditFormSchema(initialScrapUrl?: string) {
  const normalizedInitialUrl = initialScrapUrl !== undefined && isLinkableScrapUrl(initialScrapUrl)
    ? initialScrapUrl.trim()
    : null;
  return scrapCreateFormSchema.extend({
    scrapUrl: ScrapDtoSchema.shape.scrapUrl
      .unwrap()
      .refine(
        (value) => {
          if (!value.trim()) return true;
          if (normalizedInitialUrl !== null && value.trim() === normalizedInitialUrl) {
            return isLinkableScrapUrl(value);
          }
          return parseScrapUrl(value) !== null;
        },
        '참조 URL은 안전한 사이트 내부 경로 또는 http://, https:// 주소여야 합니다.',
      )
      .pipe(scrapUrlValueSchema),
  });
}

export const scrapEditFormSchema = createScrapEditFormSchema();

export const scrapValidationLabels = {
  scrapExpln: '설명',
  scrapNm: '스크랩명',
  scrapUrl: '참조 URL',
  useYn: '사용 여부',
};

