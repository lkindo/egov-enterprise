'use client';

import { StandardFileUploader } from '@/app/components/ui/standard-file-uploader';
import { FormField, FormItem, FormMessage } from '@/components/ui/form';

/** 올릴 파일 하나. 폼의 `file` 칸에 담는다. */
export function DocumentFileField({ disabled, onPick }: { disabled: boolean; onPick?: (file: File) => void }) {
  return (
    <FormField name="file" required render={({ field }) => (
      <FormItem>
        <fieldset className="min-w-0 space-y-2">
          <legend className="text-sm font-medium">파일<span aria-hidden="true" className="ml-1 text-destructive-emphasis">*</span><span className="sr-only">필수</span></legend>
          <div tabIndex={-1} data-error-focus="file">
            <StandardFileUploader maxFiles={1} disabled={disabled} onFilesChange={([file]) => {
              field.onChange(file);
              if (file) onPick?.(file);
            }} />
          </div>
          <FormMessage />
        </fieldset>
      </FormItem>
    )} />
  );
}
