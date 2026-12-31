package nuri.api.contract;

import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.MapperFeature;
import tools.jackson.databind.json.JsonMapper;
import jakarta.validation.Validation;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;

class StandardTextInputValidationTest {
    static Stream<Arguments> limits() {
        return Stream.of(
                Arguments.of(nuri.business.service.addressbook.dto.AddressBookDto.class,"adbkNm",200),
                Arguments.of(nuri.business.service.board.dto.BoardSaveRequest.class,"pstTtl",256),
                Arguments.of(nuri.business.service.community.dto.CommunityDto.class,"cmntyNm",300),
                Arguments.of(nuri.business.service.mail.dto.SentMailDto.class,"sj",256),
                Arguments.of(nuri.business.service.note.dto.NoteDto.class,"noteSj",256),
                Arguments.of(nuri.business.service.event.dto.EventInfoDto.class,"picNm",100),
                Arguments.of(nuri.business.service.event.dto.ExternalHrDto.class,"ogdpInstNm",200),
                Arguments.of(nuri.business.service.department.dto.DeptManageDto.class,"ognzNm",200),
                Arguments.of(nuri.business.service.reward.dto.RewardManageDto.class,"rwardNm",300),
                Arguments.of(nuri.business.service.schedule.dto.ScheduleDto.class,"schdlNm",300),
                Arguments.of(nuri.business.service.survey.dto.SurveyInfoDto.class,"srvyTtl",256),
                Arguments.of(nuri.business.service.survey.dto.SurveyInfoDto.class,"srvyPrps",4000),
                Arguments.of(nuri.business.service.survey.dto.SurveyTemplateDto.class,"srvyTmpltPathNm",300),
                Arguments.of(nuri.business.service.code.dto.InstitutionCodeDto.class,"instAbbrNm",300),
                Arguments.of(nuri.business.service.code.dto.InstitutionCodeRecptnDto.class,"instAbbrNm",300),
                Arguments.of(nuri.business.service.menu.dto.MenuDto.class,"relImgNm",300),
                Arguments.of(nuri.business.service.user.dto.UserDto.class,"homeAddr",200),
                Arguments.of(nuri.business.service.user.dto.UserDto.class,"daddr",200),
                Arguments.of(nuri.api.controller.UserProfileUpdateRequest.class,"homeAddr",200),
                Arguments.of(nuri.api.controller.UserProfileUpdateRequest.class,"daddr",200),
                Arguments.of(nuri.api.controller.UserSelfProfileUpdateRequest.class,"homeAddr",200),
                Arguments.of(nuri.api.controller.UserSelfProfileUpdateRequest.class,"daddr",200));
    }

    @ParameterizedTest(name="{0}.{1} accepts {2} chars and rejects overflow")
    @MethodSource("limits")
    <T> void validatesBoundaryInRequestContracts(Class<T> dto,String field,int max) {
        try (var factory=Validation.buildDefaultValidatorFactory()) {
            var validator=factory.getValidator();
            assertThat(validator.validateValue(dto,field,"가".repeat(max))).isEmpty();
            assertThat(validator.validateValue(dto,field,"가".repeat(max+1)))
                    .anyMatch(v -> v.getConstraintDescriptor().getAnnotation() instanceof jakarta.validation.constraints.Size);
        }
    }

    @Test
    void institutionTimesAcceptOnlyValidSixDigitTimeOrNull() {
        try (var factory=Validation.buildDefaultValidatorFactory()) {
            var validator=factory.getValidator();
            for (Class<?> type: java.util.List.of(
                    nuri.business.service.code.dto.InstitutionCodeDto.class,
                    nuri.business.service.code.dto.InstitutionCodeRecptnDto.class)) {
                for (String time: java.util.Arrays.asList(null,"000000","143025","235959")) {
                    assertThat(validator.validateValue(type,"chgTm",time)).isEmpty();
                }
                for (String time: java.util.List.of("","240000","126000","125960","14:30:25","20260909143025","12345","１２３４５６")) {
                    assertThat(validator.validateValue(type,"chgTm",time)).as(time).isNotEmpty();
                }
            }
        }
    }

    @Test
    void normalizesLegacyJsonBeforeValidationAndRejectsInvalidDigits() throws Exception {
        var mapper=JsonMapper.builder().configureForJackson2().build();
        var type=nuri.business.service.sms.dto.SmsRecptnDto.class;
        try (var factory=Validation.buildDefaultValidatorFactory()) {
            var valid=mapper.readValue("{\"rcptnTelno\":\"010-1234-5678\"}",type);
            assertThat(valid.getRcptnTelno()).isEqualTo("01012345678");
            assertThat(nuri.business.service.sms.dto.SmsRecptnDto.builder()
                    .rcptnTelno("010-1234-5678").build().getRcptnTelno()).isEqualTo("01012345678");
            assertThat(factory.getValidator().validate(valid)).isEmpty();
            for (String input: java.util.List.of("---","123456789012","010AB123456","+821012345678")) {
                var invalid=mapper.readValue("{\"rcptnTelno\":\""+input+"\"}",type);
                assertThat(factory.getValidator().validate(invalid)).isNotEmpty();
            }
        }
    }

    @Test
    void readOnlyFieldsStayNullForAllTenDtos() {
        // Mirrors api-server application.yml spring.jackson settings.
        var mapper = JsonMapper.builder()
                .configureForJackson2()
                .enable(MapperFeature.DETECT_PARAMETER_NAMES)
                .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                .build();

        var deptJobBox = mapper.readValue(
                "{\"deptTaskBoxSn\":99,\"deptNm\":\"spoof\",\"frstRgtrId\":\"spoof\",\"crtDt\":\"2026-01-01T00:00:00\"}",
                nuri.business.service.deptjob.dto.DeptJobBoxDto.class);
        assertThat(deptJobBox.getDeptTaskBoxSn()).isNull();
        assertThat(deptJobBox.getDeptNm()).isNull();
        assertThat(deptJobBox.getFrstRgtrId()).isNull();
        assertThat(deptJobBox.getCrtDt()).isNull();

        var externalHr = mapper.readValue(
                "{\"frstRgtrId\":\"spoof\",\"crtDt\":\"2026-01-01T00:00:00\"}",
                nuri.business.service.event.dto.ExternalHrDto.class);
        assertThat(externalHr.getFrstRgtrId()).isNull();
        assertThat(externalHr.getCrtDt()).isNull();

        var sentMail = mapper.readValue(
                "{\"resendable\":true}",
                nuri.business.service.mail.dto.SentMailDto.class);
        assertThat(sentMail.getResendable()).isNull();

        var memoReport = mapper.readValue(
                "{\"memoRptSn\":99}",
                nuri.business.service.memoreport.dto.MemoReportDto.class);
        assertThat(memoReport.getMemoRptSn()).isNull();

        var notification = mapper.readValue(
                "{\"notiSn\":99}",
                nuri.business.service.notification.dto.NotificationDto.class);
        assertThat(notification.getNotiSn()).isNull();

        var workReport = mapper.readValue(
                "{\"rptpSn\":99}",
                nuri.business.service.report.dto.WorkReportDto.class);
        assertThat(workReport.getRptpSn()).isNull();

        var rewardManage = mapper.readValue(
                "{\"rwardwnrNm\":\"spoof\"}",
                nuri.business.service.reward.dto.RewardManageDto.class);
        assertThat(rewardManage.getRwardwnrNm()).isNull();

        var schedule = mapper.readValue(
                "{\"schdlSn\":99,\"lastMdfrId\":\"spoof\",\"schdlDeptId\":\"spoof\",\"editable\":true,\"deletable\":true}",
                nuri.business.service.schedule.dto.ScheduleDto.class);
        assertThat(schedule.getSchdlSn()).isNull();
        assertThat(schedule.getLastMdfrId()).isNull();
        assertThat(schedule.getSchdlDeptId()).isNull();
        assertThat(schedule.getEditable()).isNull();
        assertThat(schedule.getDeletable()).isNull();

        var scrap = mapper.readValue(
                "{\"targetAvailable\":true}",
                nuri.business.service.scrap.dto.ScrapDto.class);
        assertThat(scrap.getTargetAvailable()).isNull();

        var surveyInfo = mapper.readValue(
                "{\"responded\":true}",
                nuri.business.service.survey.dto.SurveyInfoDto.class);
        assertThat(surveyInfo.getResponded()).isNull();
    }
}
