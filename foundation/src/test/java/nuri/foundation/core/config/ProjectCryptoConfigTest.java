package nuri.foundation.core.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.egovframe.rte.fdl.crypto.impl.EgovARIACryptoServiceImpl;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

class ProjectCryptoConfigTest {

    private static final byte[] PLAIN = "probe-plaintext-0123456789".getBytes(StandardCharsets.UTF_8);

    /**
     * 저장된 암호문(주민번호 등)은 암호 라이브러리나 그 선택 의존성이 바뀌어도 그대로 풀려야 한다. 왕복 시험은 같은 판끼리만
     * 맞춰 보므로, 고정한 암호문으로 판 사이 호환을 본다. 비-ASCII 문자열은 jasypt 가 유니코드 정규화를 거쳐 확인한다.
     */
    @Test
    @DisplayName("ARIA 암호문은 고정한 값과 같고 그 값을 다시 푼다")
    void ariaCiphertextStaysCompatibleWithStoredValues() throws Exception {
        assertCompatible("egovframe", "09i9dfbs8K5MIy5rU16M0zERjgM802cItoN13Xfljh8=");
        assertCompatible("한글키-가각", "nzAgxHBYjSiJXxfQu73z0hW6u9MDJz38Bszs81+34t4=");
    }

    private static void assertCompatible(String passphrase, String ariaCiphertext) throws Exception {
        ProjectCryptoConfig configuration = new ProjectCryptoConfig();
        ReflectionTestUtils.setField(configuration, "algorithmKey", passphrase);
        EgovARIACryptoServiceImpl service = configuration.cryptoService();

        assertThat(Base64.getEncoder().encodeToString(service.encrypt(PLAIN, passphrase))).isEqualTo(ariaCiphertext);
        assertThat(service.decrypt(Base64.getDecoder().decode(ariaCiphertext), passphrase)).isEqualTo(PLAIN);
    }
}
