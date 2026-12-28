package nuri.business.domain.file;

/**
 * 첨부를 올린 사람의 저장 한도에서 빼는 업무가 등록한다. 부서 문서처럼 자기 한도를 따로 세는 업무만 쓴다.
 *
 * <p>코어는 선택 기능의 표를 모르므로 기능이 자기 참조 엔티티를 알린다. 그 엔티티가 가리키는 첨부는 한도 판정·사용량 합계·내 첨부 목록에서 함께
 * 빠진다 — 하나라도 다르게 세면 화면의 숫자와 거절이 어긋난다.</p>
 */
public interface PersonalQuotaExemption {

    /** {@code atchFileSn} 속성으로 첨부를 가리키는 엔티티. */
    Class<?> reference();
}
