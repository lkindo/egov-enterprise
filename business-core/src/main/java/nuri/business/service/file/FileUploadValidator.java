package nuri.business.service.file;

import lombok.extern.slf4j.Slf4j;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.jspecify.annotations.Nullable;
import org.springframework.util.StringUtils;
import org.springframework.util.unit.DataSize;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.io.InputStream;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;

/**
 * 멀티파트 업로드 배치의 개수·크기 상한·파일명·확장자·매직바이트·내용 검사기 검증을 담당한다.
 */
@Slf4j
final class FileUploadValidator {

    enum UploadProfile { GENERAL, BOARD }

    private static final List<String> ALLOWED_EXTENSIONS = Arrays.asList(
            "jpg", "jpeg", "png", "gif", "bmp",
            "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "hwp", "txt",
            "zip", "7z", "rar"
    );
    private static final int MAX_FILES_PER_REQUEST = FileService.MAX_FILES_PER_REQUEST;
    /** FileDetail.orgnlFileNm의 @Column(length = 300)과 같은 상한. */
    private static final int MAX_ORIGINAL_FILENAME_LENGTH = 300;
    private static final long MAX_FILE_SIZE_BYTES = FileService.MAX_FILE_SIZE_BYTES;
    private static final long MAX_REQUEST_SIZE_BYTES = FileService.MAX_REQUEST_SIZE_BYTES;
    private static final String NO_FILE_MESSAGE = "올릴 파일이 없습니다. 내용이 있는 파일을 선택해 주세요.";
    private static final int SIGNATURE_READ_SIZE = 16;

    /** 업로드 내용 검사 연동 지점(UploadContentScanner). 기관이 빈을 등록하지 않으면 형식 검사만 적용된다. */
    private UploadContentScanner uploadContentScanner = UploadContentScanner.ALLOW_ALL;
    private long maxFileSizeBytes = MAX_FILE_SIZE_BYTES;
    private long maxRequestSizeBytes = MAX_REQUEST_SIZE_BYTES;

    void setUploadContentScanner(@Nullable UploadContentScanner uploadContentScanner) {
        this.uploadContentScanner = uploadContentScanner == null
                ? UploadContentScanner.ALLOW_ALL
                : uploadContentScanner;
    }

    void setMultipartSizeLimits(@Nullable DataSize maxFileSize, @Nullable DataSize maxRequestSize) {
        this.maxFileSizeBytes = positiveBytesOrDefault(maxFileSize, MAX_FILE_SIZE_BYTES);
        this.maxRequestSizeBytes = positiveBytesOrDefault(maxRequestSize, MAX_REQUEST_SIZE_BYTES);
    }

    private static long positiveBytesOrDefault(@Nullable DataSize configured, long defaultBytes) {
        if (configured == null) {
            return defaultBytes;
        }
        long bytes = configured.toBytes();
        return bytes > 0 ? bytes : defaultBytes;
    }

    static boolean hasNonEmptyFile(List<MultipartFile> files) {
        for (MultipartFile file : files) {
            if (!file.isEmpty()) {
                return true;
            }
        }
        return false;
    }

    /** 이번에 저장할 크기 — 저장 루프처럼 빈 파일은 세지 않는다. */
    static long incomingBytes(List<MultipartFile> files) {
        long total = 0;
        for (MultipartFile file : files) {
            if (!file.isEmpty()) {
                total += file.getSize();
            }
        }
        return total;
    }

    /**
     * [Security] 파일 확장자 화이트리스트·크기·서명·내용 검사기를 순서대로 검증한다.
     * 한도가 있는 거부는 구체적인 사유와 상한을 함께 알린다.
     */
    void validateUploadBatch(List<MultipartFile> files, boolean requireNonEmpty, UploadProfile profile)
            throws IOException {
        if (files == null) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, NO_FILE_MESSAGE);
        }
        if (files.size() > MAX_FILES_PER_REQUEST) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "파일은 한 번에 " + MAX_FILES_PER_REQUEST + "개까지 올릴 수 있습니다.");
        }
        if (requireNonEmpty && files.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, NO_FILE_MESSAGE);
        }

        boolean containsFile = false;
        long totalSize = 0;
        for (MultipartFile file : files) {
            if (file == null) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, NO_FILE_MESSAGE);
            }
            if (file.isEmpty()) {
                continue;
            }
            containsFile = true;
            long size = file.getSize();
            if (size > maxFileSizeBytes) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "파일 하나의 크기는 " + formatSizeLimit(maxFileSizeBytes) + " 이하여야 합니다.");
            }
            if (totalSize > maxRequestSizeBytes - size) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "한 번에 올리는 파일의 전체 크기는 " + formatSizeLimit(maxRequestSizeBytes) + " 이하여야 합니다.");
            }
            totalSize += size;

            String extension = validateFileExtension(file.getOriginalFilename(), profile);
            validateFileSignature(file, extension);
            validateFileContentScan(file, extension);
        }

        if (requireNonEmpty && !containsFile) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, NO_FILE_MESSAGE);
        }
    }

    private static String formatSizeLimit(long bytes) {
        long megabyte = 1024L * 1024;
        if (bytes >= megabyte && bytes % megabyte == 0) {
            return (bytes / megabyte) + "MB";
        }
        if (bytes >= 1024L && bytes % 1024L == 0) {
            return (bytes / 1024L) + "KB";
        }
        return bytes + "B";
    }

    private String validateFileExtension(String filename, UploadProfile profile) {
        validateOriginalFilename(filename);
        String extension = StringUtils.getFilenameExtension(filename);
        if (extension == null) {
            throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE);
        }
        extension = extension.toLowerCase(Locale.ROOT);
        if (!ALLOWED_EXTENSIONS.contains(extension)
                && !(profile == UploadProfile.BOARD && BoardMediaSignature.supportsExtension(extension))) {
            log.warn("Blocked file upload attempt with forbidden extension");
            throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE);
        }
        return extension;
    }

    /**
     * 원본 파일명이 경로 탐색이나 HTTP 응답 헤더({@code Content-Disposition}) 제어문자 오류를 일으키지 않도록 차단한다.
     * 저장소는 UUID 이름을 쓰더라도 메타데이터({@code orgnlFileNm})가 다운로드 헤더에 그대로 실리기 때문에 저장 전에 막는다.
     */
    private void validateOriginalFilename(String filename) {
        if (filename == null || filename.isBlank()
                || filename.length() > MAX_ORIGINAL_FILENAME_LENGTH
                || !filename.contains(".")) {
            throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE);
        }
        if (filename.contains("/") || filename.contains("\\")) {
            log.warn("Blocked file upload attempt with path separator in filename");
            throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE, "허용되지 않는 파일 이름입니다.");
        }
        for (int index = 0; index < filename.length(); index++) {
            char ch = filename.charAt(index);
            if (isUnsafeFilenameControlChar(ch)) {
                log.warn("Blocked file upload attempt with control character in filename");
                throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE, "허용되지 않는 파일 이름입니다.");
            }
        }
    }

    /**
     * C0/DEL/C1 제어문자와 줄바꿈·양방향 제어(bidi override/isolate) 문자인지 판정한다.
     * 업로드 검사와 기존 행 다운로드 헤더 정제가 같은 기준을 쓰도록 공개한다.
     */
    static boolean isUnsafeFilenameControlChar(char ch) {
        return ch < 0x20
                || (ch >= 0x7F && ch <= 0x9F)
                || ch == '\u2028'
                || ch == '\u2029'
                || ch == '\u061C'
                || ch == '\u200E'
                || ch == '\u200F'
                || (ch >= '\u202A' && ch <= '\u202E')
                || (ch >= '\u2066' && ch <= '\u2069');
    }

    /**
     * 기관이 연동한 내용 검사기(악성코드 검사)를 부른다. 거부하거나 검사기가 실패하면 저장하지 않는다(fail-closed).
     * 사유 문구에 파일명·검사기 응답을 싣지 않는다.
     */
    private void validateFileContentScan(MultipartFile file, String extension) {
        boolean clean;
        try {
            clean = uploadContentScanner.isClean(file, extension);
        } catch (IOException | RuntimeException failure) {
            log.warn("Upload content scanner failed; rejecting upload (type={})", failure.getClass().getSimpleName());
            throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE,
                    "파일 검사를 마치지 못해 올리지 않았습니다. 잠시 후 다시 시도해 주세요.");
        }
        if (!clean) {
            log.warn("Blocked file upload by content scanner: extension={}", extension);
            throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE, "파일 검사에서 차단된 파일입니다.");
        }
    }

    /**
     * 클라이언트 Content-Type은 위조 가능하므로 확장자와 파일 헤더를 직접 대조한다.
     * 이는 안티바이러스 대체가 아니라, 실행파일·다른 형식을 허용 확장자로 바꾸는 가장 흔한 우회를
     * 저장 전에 차단하는 1차 방어다.
     */
    private void validateFileSignature(MultipartFile file, String extension) throws IOException {
        byte[] header;
        try (InputStream input = file.getInputStream()) {
            header = input.readNBytes(BoardMediaSignature.supportsExtension(extension)
                    ? BoardMediaSignature.MAX_HEADER_BYTES : SIGNATURE_READ_SIZE);
        }

        boolean valid = switch (extension) {
            case "jpg", "jpeg" -> startsWith(header, 0xFF, 0xD8, 0xFF);
            case "png" -> startsWith(header, 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A);
            case "gif" -> startsWithAscii(header, "GIF87a") || startsWithAscii(header, "GIF89a");
            case "bmp" -> startsWithAscii(header, "BM");
            case "mp4" -> BoardMediaSignature.isMp4(header);
            case "webm" -> BoardMediaSignature.isWebm(header);
            case "pdf" -> startsWithAscii(header, "%PDF-");
            case "doc", "xls", "ppt", "hwp" ->
                    startsWith(header, 0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1);
            case "docx", "xlsx", "pptx", "zip" -> isZipSignature(header);
            case "7z" -> startsWith(header, 0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C);
            case "rar" -> startsWith(header, 0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x00)
                    || startsWith(header, 0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x01, 0x00);
            // 텍스트는 BOM/인코딩 다양성을 허용하되 NUL 포함 바이너리와 대표 실행 포맷은 거부한다.
            case "txt" -> !containsNullByte(header)
                    && !startsWithAscii(header, "MZ")
                    && !startsWith(header, 0x7F, 0x45, 0x4C, 0x46);
            default -> false;
        };

        if (!valid) {
            log.warn("Blocked file upload with mismatched content signature: extension={}", extension);
            throw new BusinessException(CommonErrorCode.UNSUPPORTED_MEDIA_TYPE);
        }
    }

    private boolean isZipSignature(byte[] header) {
        return startsWith(header, 0x50, 0x4B, 0x03, 0x04)
                || startsWith(header, 0x50, 0x4B, 0x05, 0x06)
                || startsWith(header, 0x50, 0x4B, 0x07, 0x08);
    }

    private boolean startsWithAscii(byte[] bytes, String signature) {
        return startsWith(bytes, signature.chars().toArray());
    }

    private boolean startsWith(byte[] bytes, int... signature) {
        if (bytes.length < signature.length) {
            return false;
        }
        for (int i = 0; i < signature.length; i++) {
            if ((bytes[i] & 0xFF) != signature[i]) {
                return false;
            }
        }
        return true;
    }

    private boolean containsNullByte(byte[] bytes) {
        for (byte value : bytes) {
            if (value == 0) {
                return true;
            }
        }
        return false;
    }
}
