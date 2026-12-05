package nuri.business.service.file;

import nuri.business.domain.file.FileDetail;
import nuri.business.domain.file.FileDetailRepository;
import nuri.business.domain.file.FileMaster;
import nuri.business.domain.file.FileMasterRepository;
import nuri.business.service.file.dto.FileDto;
import nuri.business.service.file.dto.FileReadSnapshot;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.storage.FileStorageService;
import nuri.foundation.core.util.ValidationUtils;
import org.springframework.core.io.Resource;
import org.springframework.util.StringUtils;

import java.io.IOException;
import java.io.InputStream;
import java.util.List;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * 파일 메타데이터 조회·스냅샷·다운로드 리소스 loading 및 미참조 묶음 정리를 담당한다.
 */
final class FileReadSupport {

    private final FileMasterRepository fileMasterRepository;
    private final FileDetailRepository fileDetailRepository;
    private final FileStorageService storageService;
    private final FileAccessPolicy accessPolicy;
    private final FileStorageTxCoordinator storageCoordinator;

    FileReadSupport(
            FileMasterRepository fileMasterRepository,
            FileDetailRepository fileDetailRepository,
            FileStorageService storageService,
            FileAccessPolicy accessPolicy,
            FileStorageTxCoordinator storageCoordinator) {
        this.fileMasterRepository = fileMasterRepository;
        this.fileDetailRepository = fileDetailRepository;
        this.storageService = storageService;
        this.accessPolicy = accessPolicy;
        this.storageCoordinator = storageCoordinator;
    }

    List<FileDto> listFiles(Long masterId, Function<FileDetail, FileDto> dtoMapper) {
        if (masterId == null) {
            return List.of();
        }
        FileMaster master = fileMasterRepository.findById(ValidationUtils.required(masterId, "atchFileSn 는 null 일 수 없습니다"))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        accessPolicy.assertReadable(master);
        return fileDetailRepository.findByFileMaster(ValidationUtils.required(master, "master 는 null 일 수 없습니다")).stream()
                .map(dtoMapper)
                .collect(Collectors.toList());
    }

    FileReadSnapshot snapshot(Long masterId) {
        if (masterId == null) {
            return FileReadSnapshot.empty();
        }
        FileMaster master = fileMasterRepository.findById(masterId)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        return toReadSnapshot(master);
    }

    FileReadSnapshot snapshotForUpdate(Long masterId) {
        if (masterId == null) {
            return FileReadSnapshot.empty();
        }
        FileMaster master = fileMasterRepository.findByIdForUpdate(masterId)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        return toReadSnapshot(master);
    }

    private FileReadSnapshot toReadSnapshot(FileMaster master) {
        accessPolicy.assertReadable(master);
        return new FileReadSnapshot(fileDetailRepository.findByFileMaster(master).stream()
                .map(FileReadSnapshot.Entry::from).toList());
    }

    Resource loadFileResource(Long masterId, Integer fileSn) throws IOException {
        StoredResourceRef ref = storageCoordinator.executeReadOnly(() -> {
            FileDetail detail = fileDetailRepository
                    .findByFileMasterAtchFileSnAndAtchFileSeq(
                            ValidationUtils.required(masterId, "atchFileSn 는 null 일 수 없습니다"),
                            ValidationUtils.required(fileSn, "fileSn 는 null 일 수 없습니다"))
                    .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
            accessPolicy.assertReadable(detail.getFileMaster());
            return new StoredResourceRef(
                    ValidationUtils.required(detail.getStrgFileNm(), "detail.getStrgFileNm() 는 null 일 수 없습니다"),
                    ValidationUtils.required(detail.getFileStrgPath(), "detail.getFileStrgPath() 는 null 일 수 없습니다"),
                    detail.getOrgnlFileNm());
        });

        Resource stored = storageService.loadAsResource(ref.storedFilename(), ref.storagePath());
        if (!StringUtils.hasText(ref.originalFilename())) {
            return stored;
        }
        return new NamedResource(stored, ref.originalFilename());
    }

    FileDto getDetail(Long masterId, Integer fileSn, Function<FileDetail, FileDto> dtoMapper) {
        FileDetail detail = fileDetailRepository
                .findByFileMasterAtchFileSnAndAtchFileSeq(
                        ValidationUtils.required(masterId, "atchFileSn 는 null 일 수 없습니다"),
                        ValidationUtils.required(fileSn, "fileSn 는 null 일 수 없습니다"))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        accessPolicy.assertReadable(detail.getFileMaster());
        return dtoMapper.apply(detail);
    }

    boolean discardUnreferenced(Long masterId, Consumer<FileDetail> deletionScheduler) {
        FileMaster master = fileMasterRepository.findByIdForUpdate(
                        ValidationUtils.required(masterId, "atchFileSn 는 null 일 수 없습니다"))
                .orElse(null);
        if (master == null || accessPolicy.referenced(masterId)) {
            return false;
        }
        for (FileDetail detail : fileDetailRepository.findByFileMaster(master)) {
            fileDetailRepository.delete(ValidationUtils.required(detail, "detail 는 null 일 수 없습니다"));
            deletionScheduler.accept(detail);
        }
        fileDetailRepository.flush();
        fileMasterRepository.delete(master);
        return true;
    }

    private record StoredResourceRef(String storedFilename, String storagePath, String originalFilename) {}

    private record NamedResource(Resource delegate, String filename) implements Resource {
        @Override public boolean exists() { return delegate.exists(); }
        @Override public boolean isReadable() { return delegate.isReadable(); }
        @Override public boolean isOpen() { return delegate.isOpen(); }
        @Override public boolean isFile() { return delegate.isFile(); }
        @Override public java.net.URL getURL() throws IOException { return delegate.getURL(); }
        @Override public java.net.URI getURI() throws IOException { return delegate.getURI(); }
        @Override public java.io.File getFile() throws IOException { return delegate.getFile(); }
        @Override public java.nio.channels.ReadableByteChannel readableChannel() throws IOException { return delegate.readableChannel(); }
        @Override public long contentLength() throws IOException { return delegate.contentLength(); }
        @Override public long lastModified() throws IOException { return delegate.lastModified(); }
        @Override public Resource createRelative(String relativePath) throws IOException { return delegate.createRelative(relativePath); }
        @Override public String getFilename() { return filename; }
        @Override public String getDescription() { return delegate.getDescription(); }
        @Override public InputStream getInputStream() throws IOException { return delegate.getInputStream(); }
    }
}
