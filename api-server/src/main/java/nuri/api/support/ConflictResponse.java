package nuri.api.support;

import java.lang.annotation.Documented;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/**
 * 이 연산이 409(충돌)로 거절하는 조건이다. {@code OpenApiConfig#conflictResponseCustomizer} 가 스펙의 409 응답으로 싣는다.
 *
 * <p>409 는 공통 오류 응답처럼 일괄로 붙이지 않는다 — 버전 불일치·중복·상한 초과처럼 성립 조건이 연산마다 달라 기계가 판정할 수
 * 없다. 그렇다고 {@code @ApiResponse} 를 직접 달면 springdoc 이 반환형에서 만들던 성공 응답을 싣지 않아 성공 응답까지 손으로
 * 적어야 한다. 이 표지는 409 만 더하고 나머지 응답은 그대로 둔다.
 */
@Documented
@Target(ElementType.METHOD)
@Retention(RetentionPolicy.RUNTIME)
public @interface ConflictResponse {

    /** 409 가 나는 조건. 오류 코드가 정해져 있으면 끝에 {@code (code: C013)} 처럼 적는다. */
    String value();
}
