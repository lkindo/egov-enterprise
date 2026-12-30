package nuri.foundation.core.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EntityManagerFactory;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.criteria.CriteriaBuilder;
import jakarta.persistence.criteria.Expression;
import jakarta.persistence.criteria.Predicate;
import java.util.List;
import java.util.function.BiFunction;
import org.hibernate.jpa.HibernatePersistenceConfiguration;
import org.hibernate.tool.schema.Action;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** 판정을 실제 SQL 로 돌린다. PostgreSQL 에서의 결과는 설문·투표 목록의 통합 시험이 본다. */
@DisplayName("yyyyMMdd 문자열 날짜 열의 판정")
class YmdPredicatesTest {

    private static EntityManagerFactory factory;

    @Entity(name = "YmdRow")
    @Table(name = "ymd_row")
    static class YmdRow {
        @Id
        private Integer id;
        @Column(name = "ymd_value")
        private String ymd;

        protected YmdRow() {
        }

        YmdRow(Integer id, String ymd) {
            this.id = id;
            this.ymd = ymd;
        }
    }

    @BeforeAll
    static void store() {
        factory = new HibernatePersistenceConfiguration("ymd-predicates")
                .managedClass(YmdRow.class)
                .jdbcUrl("jdbc:h2:mem:ymd-predicates;MODE=PostgreSQL;DB_CLOSE_DELAY=-1")
                .schemaToolingAction(Action.CREATE_DROP)
                .createEntityManagerFactory();
        String[] stored = {"20260101", "20261231", null, "", "   ", "2026-05-", "2026010", "202601011", "2026010a",
                "20260001", "20261301", "20260100", "20260132", "20260230", "20260231", "20260431", "20260631", "20260931", "20261131"};
        factory.runInTransaction(entityManager -> {
            for (int i = 0; i < stored.length; i++) {
                entityManager.persist(new YmdRow(i, stored[i]));
            }
        });
    }

    @AfterAll
    static void close() {
        factory.close();
    }

    @Test
    @DisplayName("8자리 숫자이고 달력에 있는 월·일만 날짜다")
    void acceptsOnlyCalendarDates() {
        assertThat(matching(YmdPredicates::isValid)).containsExactly("20260101", "20261231");
    }

    @Test
    @DisplayName("값이 없거나 공백뿐이면 비어 있다")
    void treatsNullAndWhitespaceAsBlank() {
        assertThat(matching(YmdPredicates::isBlank)).containsExactly(null, "", "   ");
    }

    private static List<String> matching(BiFunction<CriteriaBuilder, Expression<String>, Predicate> condition) {
        return factory.callInTransaction(entityManager -> {
            CriteriaBuilder cb = entityManager.getCriteriaBuilder();
            var query = cb.createQuery(YmdRow.class);
            var root = query.from(YmdRow.class);
            query.where(condition.apply(cb, root.get("ymd"))).orderBy(cb.asc(root.get("id")));
            return entityManager.createQuery(query).getResultList().stream().map(row -> row.ymd).toList();
        });
    }
}
