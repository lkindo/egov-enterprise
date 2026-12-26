package nuri.business.domain.workrequest;

public interface RequestDeskRepositoryCustom {

    /** 잠근 창구의 버전을 올린다. 담당자 명단은 다른 표라 바꿔도 창구 행은 그대로다. 올리지 않으면 옛 화면의 저장이 뺀 담당자를 되살린다. */
    void touch(RequestDesk locked);
}
