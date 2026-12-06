package nuri.foundation.core.storage;

import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;

/**
 * DB 에는 첨부 레코드가 있는데 <b>저장소에 실물이 없을 때</b> 던진다.
 *
 * <p>레코드가 없는 정상 404(삭제됐거나 잘못된 식별자)와 달리 DB 와 저장소가 <b>어긋난 사고</b>라 따로 둔다. 같은 실패로 보이면
 * 파일 유실을 아무도 모른다 — DB 와 저장소를 분리 운영하려면 어긋남이 드러나야 한다.
 *
 * <p>⚠ <b>응답은 같은 404({@link CommonErrorCode#RESOURCE_NOT_FOUND})다</b>. 상태 코드나 본문으로 "레코드는 있는데 파일이
 * 없다"를 알려 주면 존재 여부가 새어 나간다(열거 공격). 구분은 <b>서버 관측</b>(로그·지표·진단)에만 쓴다.
 */
public class StorageObjectMissingException extends BusinessException {

    private final String storagePath;
    private final String storedFileName;

    public StorageObjectMissingException(String storagePath, String storedFileName) {
        super(CommonErrorCode.RESOURCE_NOT_FOUND);
        this.storagePath = storagePath;
        this.storedFileName = storedFileName;
    }

    /** 저장소 내 경로. 진단·복구 대상 식별에 쓴다. */
    public String getStoragePath() {
        return storagePath;
    }

    /** 저장 파일명(원본명이 아니다 — 원본명은 사용자 입력이라 로그에 남기지 않는다). */
    public String getStoredFileName() {
        return storedFileName;
    }
}
