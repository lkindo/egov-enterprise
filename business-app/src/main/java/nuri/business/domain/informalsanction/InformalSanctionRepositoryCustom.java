package nuri.business.domain.informalsanction;

public interface InformalSanctionRepositoryCustom {
    void forceIncrementVersion(InformalSanction sanction);
}
