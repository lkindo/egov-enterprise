package nuri.api.controller.business.sms;


import nuri.business.service.sms.SmsService;
import nuri.business.service.sms.SmsUserRateLimiter;
import nuri.business.service.sms.dto.SmsDto;
import nuri.business.service.sms.dto.SmsRecptnDto;
import nuri.business.service.sms.dto.SmsRecptnResponseDto;
import nuri.business.service.sms.dto.SmsResponseDto;
import nuri.foundation.core.audit.PrivacySubject;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.core.env.PropertySource;
import org.springframework.core.io.FileSystemResource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import nuri.business.security.annotation.WithMockCustomUser;
import org.springframework.http.MediaType;

import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import nuri.business.support.ControllerTestSupport;

@WebMvcTest(SmsApiController.class)
@DisplayName("SmsApiController 단위 테스트")
class SmsApiControllerTest extends ControllerTestSupport {

    @MockitoBean
    private SmsService smsService;

    @Test
    @WithMockCustomUser
    @DisplayName("SMS 발송 내역 조회")
    void getSmsList() throws Exception {
        Page<SmsResponseDto> page = new PageImpl<>(List.of(SmsResponseDto.builder()
                .smsTrsmSn(1L)
                .sndngTelno("0212345678")
                .sndngCn("Content")
                .build()));
        given(smsService.getSmsList(any(), any(), any())).willReturn(page);

        mockMvc.perform(get("/api/v1/admin/operation/sms"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.list[0].smsTrsmSn").value(1))
                .andExpect(jsonPath("$.data.list[0].recipients").doesNotExist());
    }

    @Test
    @WithMockCustomUser
    @DisplayName("SMS 발송 내역 조회 - 잘못된 검색 조건은 400 을 반환한다")
    void getSmsListRejectsInvalidSearchCondition() throws Exception {
        given(smsService.getSmsList(
                org.mockito.ArgumentMatchers.eq("2"),
                org.mockito.ArgumentMatchers.eq("key"),
                any()))
                .willThrow(new nuri.foundation.core.exception.BusinessException(
                        nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE,
                        "검색 조건은 0(수신번호) 또는 1(내용) 중 하나여야 합니다."));

        mockMvc.perform(get("/api/v1/admin/operation/sms").param("searchCondition", "2").param("searchKeyword", "key"))
                .andExpect(status().isBadRequest());
    }

    @Test
    @WithMockCustomUser
    @DisplayName("SMS 상세 조회")
    void getSms() throws Exception {
        SmsResponseDto dto = SmsResponseDto.builder()
                .smsTrsmSn(1L)
                .sndngTelno("0212345678")
                .sndngCn("Content")
                .recipients(List.of(SmsRecptnDto.builder().rcptnTelno("01012345678").build()))
                .build();
        given(smsService.getSms(1L)).willReturn(dto);

        mockMvc.perform(get("/api/v1/admin/operation/sms/1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.smsTrsmSn").value(1))
                .andExpect(jsonPath("$.data.recipients").doesNotExist());
    }

    @Test
    @WithMockCustomUser
    @DisplayName("SMS 수신자 목록 조회 — 단건 esntlId 가 있으면 정보주체를 기록한다")
    void getSmsRecipients() throws Exception {
        List<SmsRecptnResponseDto> recipients = List.of(SmsRecptnResponseDto.builder()
                .smsTrsmSn(1L)
                .rcptnTelno("01012345678")
                .esntlId("USR_1")
                .build());
        given(smsService.getSmsRecipients(1L)).willReturn(recipients);

        mockMvc.perform(get("/api/v1/admin/operation/sms/1/recipients"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].rcptnTelno").value("01012345678"))
                .andExpect(request().attribute(PrivacySubject.REQUEST_ATTRIBUTE, "USR_1"));
    }

    @Test
    @WithMockCustomUser
    @DisplayName("SMS 수신자 목록 조회 — 마스킹 응답(esntlId null)은 NPE 없이 200 을 반환한다")
    void getSmsRecipients_allowsMaskedResponseWithoutEsntlId() throws Exception {
        List<SmsRecptnResponseDto> recipients = List.of(SmsRecptnResponseDto.builder()
                .smsTrsmSn(1L)
                .rcptnTelno("010****5678")
                .esntlId(null)
                .build());
        given(smsService.getSmsRecipients(1L)).willReturn(recipients);

        mockMvc.perform(get("/api/v1/admin/operation/sms/1/recipients"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].rcptnTelno").value("010****5678"))
                .andExpect(request().attribute(PrivacySubject.REQUEST_ATTRIBUTE, org.hamcrest.Matchers.nullValue()));
    }

    @Test
    @WithMockCustomUser(role = "ADMIN")
    @DisplayName("SMS 발송은 DB 수신번호 길이를 넘으면 400")
    void sendSmsRejectsRecipientLongerThanPhysicalContract() throws Exception {
        mockMvc.perform(post("/api/v1/admin/operation/sms")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "sndngTelno": "02-1234-5678",
                                  "sndngCn": "test",
                                  "recipients": [{"rcptnTelno": "010-1234-56789"}]
                                }
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errors[0].field").value("recipients[0].rcptnTelno"));

        verifyNoInteractions(smsService);
    }

    @Test
    @WithMockCustomUser(role = "ADMIN")
    @DisplayName("SMS 발송은 발신자·본문·수신자 목록을 필수로 요구")
    void sendSmsRejectsMissingWriteContract() throws Exception {
        mockMvc.perform(post("/api/v1/admin/operation/sms")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"sndngTelno": " ", "sndngCn": " ", "recipients": []}
                                """))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(smsService);
    }

    @Test
    @WithMockCustomUser(role = "ADMIN")
    @DisplayName("SMS 발송은 null 수신자를 검증 단계에서 거절")
    void sendSmsRejectsNullRecipient() throws Exception {
        mockMvc.perform(post("/api/v1/admin/operation/sms")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "sndngTelno": "02-1234-5678",
                                  "sndngCn": "test",
                                  "recipients": [null]
                                }
                                """))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(smsService);
    }

    @Test
    @WithMockCustomUser(role = "ADMIN")
    @DisplayName("SMS 발송 한도 초과 시 HTTP 429(TOO_MANY_REQUESTS, C015)를 반환한다")
    void sendSmsRateLimitedReturns429() throws Exception {
        given(smsService.sendSms(anyString(), any()))
                .willThrow(new nuri.foundation.core.exception.BusinessException(
                        nuri.foundation.core.exception.CommonErrorCode.TOO_MANY_REQUESTS,
                        "시간당 문자 발송 한도(30건)를 초과했습니다."));

        mockMvc.perform(post("/api/v1/admin/operation/sms")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "sndngTelno": "02-1234-5678",
                                  "sndngCn": "test",
                                  "recipients": [{"rcptnTelno": "010-1234-5678"}]
                                }
                                """))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("C015"));
    }

    @Test
    @DisplayName("application.yml 의 SMS 발송 한도 기본값이 SmsUserRateLimiter 와 일치한다")
    void smsRateLimitDefaultMatchesApplicationYml() throws Exception {
        java.nio.file.Path file = java.nio.file.Path.of("src/main/resources", "application.yml");
        if (!java.nio.file.Files.exists(file)) {
            file = java.nio.file.Path.of("api-server/src/main/resources", "application.yml");
        }
        List<PropertySource<?>> sources = new YamlPropertySourceLoader().load("application.yml", new FileSystemResource(file));
        Object value = sources.stream()
                .map(source -> source.getProperty("nuri.sms.rate-limit.dispatches-per-hour"))
                .filter(java.util.Objects::nonNull)
                .findFirst()
                .orElse(null);
        org.assertj.core.api.Assertions.assertThat(value).isNotNull();
        java.util.regex.Matcher matcher = java.util.regex.Pattern.compile("^\\$\\{([A-Z_]+):(\\d+)}$")
                .matcher(value.toString());
        org.assertj.core.api.Assertions.assertThat(matcher.matches()).isTrue();
        org.assertj.core.api.Assertions.assertThat(matcher.group(1)).isEqualTo("SMS_RATE_LIMIT_DISPATCHES_PER_HOUR");
        org.assertj.core.api.Assertions.assertThat(Integer.parseInt(matcher.group(2)))
                .isEqualTo(SmsUserRateLimiter.DEFAULT_DISPATCHES_PER_HOUR)
                .isBetween(1, 100);
    }
}
