package nuri.business.service.auth;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import nuri.business.domain.auth.AccessReview;
import nuri.business.domain.auth.AccessReviewTarget;

/**
 * 완료한 점검의 확인값. 점검과 모든 줄의 내용으로 계산해 점검과 감사 원장에 함께 적는다 — 감사 원장은 DB 가 수정과 삭제를 막으므로, 표를
 * 직접 고치면 다시 계산한 값이 어긋난다. 값마다 길이를 앞에 적어 이웃한 두 값의 경계를 옮긴 것도 다른 값이 되게 한다.
 */
final class AccessReviewSeal {

    private AccessReviewSeal() {
    }

    static String of(AccessReview review, List<AccessReviewTarget> targets) {
        MessageDigest digest = sha256();
        add(digest, review.getAcsChckSn(), review.getChckNm(), review.getChckSeCd(), review.getChckSttsCd(), review.getChckCrtrCn(),
                review.getInqBgngYmd(), review.getInqEndYmd(), review.getTrgtNocs(), review.getChckBgngDt(), review.getChckCmptnDt(),
                review.getFrstRgtrId(), review.getChckPicNm(), review.getSnthsJgmtCn(), targets.size());
        for (AccessReviewTarget target : targets) {
            add(digest, target.getAcsChckTrgtSn(), target.getScrtyDcsnTrgtId(), target.getUserId(), target.getUserNm(), target.getOgnzNm(),
                    target.getUserSttsCd(), target.getLastLgnDt(), target.getAuthrtCd(), target.getAuthrtNm(), target.getAuthrtEndYmd(),
                    target.getAuthrtChgHstrySn(), target.getInqNocs(), target.getDwnldCnt(), target.getOvtmInqNocs(), target.getEtcNocs(),
                    target.getJgmtCd(), target.getJgmtCn(), target.getJgmtDt(), target.getJgmtUserId(), target.getOnslfYn(), target.getChgYn(),
                    target.getActnCn());
        }
        return HexFormat.of().formatHex(digest.digest());
    }

    private static void add(MessageDigest digest, Object... values) {
        for (Object value : values) {
            if (value == null) {
                digest.update((byte) '-');
                continue;
            }
            byte[] bytes = value.toString().getBytes(StandardCharsets.UTF_8);
            digest.update((bytes.length + ":").getBytes(StandardCharsets.US_ASCII));
            digest.update(bytes);
        }
    }

    private static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("SHA-256 is required by the Java platform", impossible);
        }
    }
}
