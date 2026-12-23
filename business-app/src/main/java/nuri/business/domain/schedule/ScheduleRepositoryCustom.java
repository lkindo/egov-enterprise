package nuri.business.domain.schedule;

public interface ScheduleRepositoryCustom {

    /**
     * 이미 읽어 둔 일정을 쓰기 잠금으로 다시 읽어 메모리의 값을 DB 의 지금 값으로 덮는다. 메모리에서 바꾼 값은 버려지므로 잠근 뒤에 고친다.
     *
     * <p>잠금 조회는 같은 영속성 컨텍스트에 있는 엔티티를 그대로 돌려줘, 잠금만 걸리고 낡은 값으로 저장하게 된다. 미리 알림은 버전을
     * 올리지 않고 보낼 시각을 비우므로 버전 대조로는 이 낡은 값을 알아챌 수 없다.</p>
     *
     * @throws org.springframework.orm.ObjectRetrievalFailureException 기다리는 사이 일정이 지워졌을 때
     */
    void refreshForUpdate(Schedule target);
}
