package nuri.business.service.file.dto;

import nuri.business.domain.file.FileDetail;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDateTime;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;

/** 첨부 조회 한 번의 불변 값. 저장소 식별자는 서버 내부 비교에만 쓰고 API에는 toFileDtos()만 전달한다. */
public record FileReadSnapshot(List<Entry> files) {

    public FileReadSnapshot {
        files = List.copyOf(files);
    }

    public static FileReadSnapshot empty() {
        return new FileReadSnapshot(List.of());
    }

    public List<FileDto> toFileDtos() {
        return files.stream().map(Entry::toDto).toList();
    }

    /**
     * 사용자가 본 본문과 이 첨부 목록의 지문. 읽은 내용에 결속된 저장(메모 보고의 지시, 업무 보고의 의견)이 그 사이 바뀌었는지 대조한다.
     * 열람·감사 시각처럼 읽은 내용이 아닌 값은 넣지 않는다.
     *
     * @param head 종류를 구분하는 이름과 본문의 값. 순서가 뜻을 가진다
     */
    public String fingerprint(Object... head) {
        ByteArrayOutputStream content = new ByteArrayOutputStream();
        for (Object value : head) {
            add(content, value);
        }
        add(content, files.size());
        files.stream().sorted(Comparator.comparing(Entry::id, Comparator.nullsFirst(Comparator.naturalOrder()))
                .thenComparing(Entry::atchFileSeq, Comparator.nullsFirst(Comparator.naturalOrder()))).forEach(file -> {
            add(content, file.id());
            add(content, file.atchFileSeq());
            add(content, file.strgFileNm());
            add(content, file.fileStrgPath());
            add(content, file.orgnlFileNm());
            add(content, file.fileEstn());
            add(content, file.fileSz());
            add(content, file.fileCn());
        });
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(content.toByteArray()));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256을 사용할 수 없습니다.", ex);
        }
    }

    /** 길이를 앞에 적어 이웃한 값의 경계가 섞이지 않게 한다. 없는 값은 -1 이다. */
    private static void add(ByteArrayOutputStream content, Object value) {
        byte[] bytes = value == null ? null : value.toString().getBytes(StandardCharsets.UTF_8);
        content.writeBytes(ByteBuffer.allocate(Integer.BYTES).putInt(bytes == null ? -1 : bytes.length).array());
        if (bytes != null) {
            content.writeBytes(bytes);
        }
    }

    public record Entry(UUID id, Long atchFileSn, Integer atchFileSeq, String strgFileNm,
                        String fileStrgPath, String orgnlFileNm, String fileEstn, Long fileSz,
                        String fileCn, LocalDateTime crtDt) {
        public static Entry from(FileDetail detail) {
            return new Entry(detail.getId(), detail.getFileMaster().getAtchFileSn(), detail.getAtchFileSeq(),
                    detail.getStrgFileNm(), detail.getFileStrgPath(), detail.getOrgnlFileNm(), detail.getFileEstn(),
                    detail.getFileSz(), detail.getFileCn(), detail.getCrtDt());
        }

        public FileDto toDto() {
            return FileDto.builder().atchFileSn(atchFileSn).fileSn(atchFileSeq).orignlFileNm(orgnlFileNm)
                    .fileExtsn(fileEstn).fileMg(fileSz).fileCn(fileCn).crtDt(crtDt).build();
        }
    }
}
