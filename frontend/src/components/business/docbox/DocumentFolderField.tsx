import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { NativeSelect } from '@/components/ui/native-select';
import type { DocumentFolder } from '@/services/business/docbox/documentService';
import { folderOptions } from './document-text';

export const FOLDER_GONE = '그사이 지워진 폴더입니다. 폴더를 다시 골라 주세요.';
export const folderPresent = (folders: readonly DocumentFolder[], docFldrSn: number) => folders.some((folder) => folder.docFldrSn === docFldrSn);

/** 문서를 둘 폴더. 골라 둔 폴더가 목록에서 사라졌으면 고르지 않은 것으로 보이고 다시 고르게 한다. */
export function DocumentFolderField({ label, folders }: { label: string; folders: readonly DocumentFolder[] }) {
  const options = folderOptions(folders);
  return (
    <FormField name="docFldrSn" required render={({ field }) => {
      const present = folderPresent(folders, field.value as number);
      return (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <NativeSelect {...field} value={present ? field.value : 0} onChange={(event) => field.onChange(Number(event.target.value))}>
              {!present && <option value={0}>폴더를 다시 고르세요</option>}
              {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </NativeSelect>
          </FormControl>
          <FormMessage />
        </FormItem>
      );
    }} />
  );
}
