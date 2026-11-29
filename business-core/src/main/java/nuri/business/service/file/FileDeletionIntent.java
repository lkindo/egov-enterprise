package nuri.business.service.file;

import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;

/** Only storage identifiers and an opaque object identity; original filenames and contents are excluded. */
record FileDeletionIntent(String filename, String targetPath, String identity) {

    static final String ABSENT_IDENTITY = "ABSENT";
    static final String S3_IDENTITY_PREFIX = "etag:";
    private static final String CANONICAL_UUID_REGEX =
            "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
    private static final Pattern LOCAL_IDENTITY_PATTERN = Pattern.compile(
            CANONICAL_UUID_REGEX + ":[0-9a-f]{64}");
    private static final Pattern CANONICAL_UUID_PATTERN = Pattern.compile(CANONICAL_UUID_REGEX);
    /** 비어 있지 않은 ASCII 강한 ETag 만 허용한다(RFC 9110 §8.8.3 의 인용 strong-etag 부분집합; 약한 W/·공백·제어문자·obs-text 제외). */
    private static final Pattern STRONG_ETAG_PATTERN = Pattern.compile("\"[\\x21\\x23-\\x7E]+\"");

    static boolean isAbsentIdentity(String identity) {
        return ABSENT_IDENTITY.equals(identity);
    }

    static boolean isLocalIdentity(String identity) {
        return identity != null && LOCAL_IDENTITY_PATTERN.matcher(identity).matches();
    }

    static UUID parseUuidPrefix(String filename, String suffix) {
        if (filename == null || suffix == null || !filename.endsWith(suffix)) {
            return null;
        }
        String prefix = filename.substring(0, filename.length() - suffix.length());
        return CANONICAL_UUID_PATTERN.matcher(prefix).matches() ? UUID.fromString(prefix) : null;
    }

    static boolean isCanonicalUuid(String value) {
        return value != null && CANONICAL_UUID_PATTERN.matcher(value).matches();
    }

    static boolean isStrongEtag(String etag) {
        return etag != null && STRONG_ETAG_PATTERN.matcher(etag).matches();
    }

    static Optional<String> parseS3Etag(String identity) {
        if (identity == null || !identity.startsWith(S3_IDENTITY_PREFIX)) {
            return Optional.empty();
        }
        String etag = identity.substring(S3_IDENTITY_PREFIX.length());
        return isStrongEtag(etag) ? Optional.of(etag) : Optional.empty();
    }

    static boolean isS3Identity(String identity) {
        return parseS3Etag(identity).isPresent();
    }

    static boolean isRecognizedIdentity(String identity) {
        return isAbsentIdentity(identity) || isLocalIdentity(identity) || isS3Identity(identity);
    }
}
