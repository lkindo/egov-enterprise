package nuri.business.service.informalsanction.form;

/**
 * 결재 입력 양식. 스프링 빈으로 등록하면 기안 화면의 양식 목록에 오르고, 화면과 DB 는 고치지 않는다.
 *
 * <p>항목 하나하나의 형식·필수·범위는 {@link ApprovalForms} 가 정의대로 검사한다. 이 클래스는 항목끼리의 규칙과 최종 승인 뒤에 할
 * 일만 가진다.
 */
public interface ApprovalForm {

    ApprovalFormDefinition definition();

    /**
     * 새로 올릴 수 있는 양식인가. 그만 쓰려면 클래스를 지우지 말고 거짓으로 바꾼다 — 이미 올린 문서의 승인 뒤 처리가 남아 있어야 한다.
     * 항목의 키와 선택지의 값도 바꾸지 않고 더하기만 한다.
     */
    default boolean selectable() {
        return true;
    }

    /** 항목끼리의 규칙. 상신·재상신에서 항목별 검사를 모두 지난 뒤에 부른다. 어기면 그 항목을 가리키는 400 을 던진다. */
    default void validate(ApprovalFormValues values) {
    }

    /** 최종 승인. 마지막 결재자의 승인과 같은 트랜잭션이며, 여기서 던지면 승인도 되돌아간다. */
    default void onApproved(long documentSn, String applicantId, ApprovalFormValues values) {
    }
}
