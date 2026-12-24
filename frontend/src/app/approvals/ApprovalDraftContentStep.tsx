'use client';

import type { ReactNode } from 'react';
import { FileText, RefreshCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { StandardFileUploader } from '@/app/components/ui/standard-file-uploader';
import { ApprovalAttachmentList } from './ApprovalAttachmentList';
import { formatReqYmdForInput } from './approval-draft-helpers';
import type { useManualFormValidation } from '@/hooks/useManualFormValidation';

type ValidationFieldProps = ReturnType<ReturnType<typeof useManualFormValidation>['fieldProps']>;

export interface ApprovalTaskCodeOption {
  dtlCd?: string;
  dtlCdNm?: string | null;
}

interface ApprovalDraftContentStepProps {
  docTtl: string;
  docCn: string;
  reqYmd: string;
  effectiveTask: string;
  taskOptions: readonly ApprovalTaskCodeOption[];
  hasTaskTypes: boolean;
  taskTypesLoading: boolean;
  taskTypesError: boolean;
  taskTypesForbidden?: boolean;
  onRetryTaskTypes: () => void;
  taskTemplate: string;
  attachment: number | undefined;
  canUploadFiles: boolean;
  uploaderKey: number;
  isResubmission: boolean;
  /** 입력 양식 고르기와 그 항목 — 제목 다음, 본문 앞에 놓인다. */
  formFields: ReactNode;
  fieldProps: (name: string) => ValidationFieldProps;
  renderFieldError: (name: string) => ReactNode;
  onTitleChange: (value: string) => void;
  onContentChange: (value: string) => void;
  onInsertTaskTemplate: () => void;
  onRemoveAttachment: () => void;
  onPendingFilesChange: (files: File[]) => void;
  onTaskTypeChange: (value: string) => void;
  onReqYmdChange: (value: string) => void;
}

export function ApprovalDraftContentStep({
  docTtl,
  docCn,
  reqYmd,
  effectiveTask,
  taskOptions,
  hasTaskTypes,
  taskTypesLoading,
  taskTypesError,
  taskTypesForbidden = false,
  onRetryTaskTypes,
  taskTemplate,
  attachment,
  canUploadFiles,
  uploaderKey,
  isResubmission,
  formFields,
  fieldProps,
  renderFieldError,
  onTitleChange,
  onContentChange,
  onInsertTaskTemplate,
  onRemoveAttachment,
  onPendingFilesChange,
  onTaskTypeChange,
  onReqYmdChange,
}: ApprovalDraftContentStepProps) {
  return (
    <>
      <div className="space-y-2">
        <label htmlFor="approval-draft-title" className="text-sm font-semibold">제목 (필수)</label>
        <Input
          id="approval-draft-title"
          {...fieldProps('docTtl')}
          value={docTtl}
          maxLength={256}
          onChange={(event) => onTitleChange(event.target.value)}
          placeholder="결재할 내용을 한 문장으로 적어 주세요"
        />
        {renderFieldError('docTtl')}
      </div>
      {formFields}
      <div className="space-y-2">
        <label htmlFor="approval-draft-content" className="text-sm font-semibold">본문 (선택)</label>
        <textarea
          id="approval-draft-content"
          {...fieldProps('docCn')}
          value={docCn}
          maxLength={4000}
          rows={6}
          onChange={(event) => onContentChange(event.target.value)}
          className="w-full rounded-md border border-input bg-background p-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
        />
        <p className="text-xs text-muted-foreground">검토에 필요한 배경과 요청 사항을 적어 주세요. {docCn.length}/4000자</p>
        {renderFieldError('docCn')}
        {taskTemplate && docCn.trim() !== taskTemplate && (
          <Button type="button" variant="outline" size="sm" onClick={onInsertTaskTemplate}>
            <FileText aria-hidden="true" /> 업무 양식 넣기
          </Button>
        )}
      </div>
      <div className="space-y-2">
        <p className="text-sm font-semibold">첨부 파일 (선택)</p>
        {attachment !== undefined && (
          <>
            <ApprovalAttachmentList atchFileSn={attachment} label="붙인 첨부 파일" />
            <Button type="button" variant="outline" size="sm" onClick={onRemoveAttachment}>첨부 빼기</Button>
          </>
        )}
        {canUploadFiles ? (
          <>
            <StandardFileUploader key={uploaderKey} onFilesChange={onPendingFilesChange} />
            <p className="text-xs text-muted-foreground">
              {attachment !== undefined ? '새 파일을 고르면 붙인 첨부 대신 새 파일로 바뀝니다. ' : ''}
              상신하면 결재가 끝날 때까지 첨부를 바꾸거나 지울 수 없습니다.
              {isResubmission ? ' 앞 차수의 첨부는 그 차수 이력에 남습니다.' : ''}
            </p>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">파일을 올릴 권한이 없어 첨부를 고를 수 없습니다.</p>
        )}
      </div>
      <div className="space-y-2">
        <label htmlFor="approval-draft-task-type" className="text-sm font-semibold">업무 구분 (필수)</label>
        {taskTypesForbidden ? (
          <p role="status" className="rounded-md border border-border bg-muted/30 p-3 text-sm text-muted-foreground">
            업무 구분을 조회할 권한(결재 조회)이 없어 새 결재를 기안할 수 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.
          </p>
        ) : taskTypesLoading ? (
          <p role="status" className="text-sm text-muted-foreground">업무 구분을 불러오는 중입니다.</p>
        ) : taskTypesError ? (
          <div role="alert" className="space-y-2">
            <p>업무 구분을 불러오지 못했습니다.</p>
            <Button type="button" variant="outline" onClick={onRetryTaskTypes}>
              <RefreshCcw aria-hidden="true" /> 다시 시도
            </Button>
          </div>
        ) : !hasTaskTypes ? (
          <div role="alert" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
            <p>등록된 업무 구분이 없어 결재를 올릴 수 없습니다.</p>
            <p className="mt-1 text-muted-foreground">관리자에게 업무 구분 등록을 요청해 주세요.</p>
          </div>
        ) : (
          <Select value={effectiveTask} onValueChange={onTaskTypeChange}>
            <SelectTrigger id="approval-draft-task-type" {...fieldProps('taskSeCd')} className="w-full">
              <SelectValue placeholder="업무 구분을 선택하세요" />
            </SelectTrigger>
            <SelectContent>
              {taskOptions.map((code) => (
                <SelectItem key={code.dtlCd} value={code.dtlCd ?? ''}>
                  {code.dtlCdNm || code.dtlCd}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {renderFieldError('taskSeCd')}
      </div>
      <div className="space-y-2">
        <label htmlFor="approval-draft-req-ymd" className="text-sm font-semibold">신청일</label>
        <Input
          id="approval-draft-req-ymd"
          {...fieldProps('reqYmd')}
          type="date"
          value={formatReqYmdForInput(reqYmd)}
          onChange={(event) => onReqYmdChange(event.target.value.replace(/-/g, ''))}
          className="max-w-xs"
        />
        <p className="text-sm text-muted-foreground">비워 두면 한국 시간 기준으로 상신한 날짜가 적용됩니다.</p>
        {renderFieldError('reqYmd')}
      </div>
    </>
  );
}
