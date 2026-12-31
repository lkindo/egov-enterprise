package nuri.business.domain.file;

import jakarta.persistence.EntityManager;
import java.util.stream.Stream;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.domain.PageRequest;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class FileUsageRepositoryImplTest {

    @Test
    void findUsageByUploaderRejectsOffsetExceedingIntegerMaxBeforeQuery() {
        EntityManager entityManager = mock(EntityManager.class);
        @SuppressWarnings("unchecked")
        ObjectProvider<PersonalQuotaExemption> exemptions = mock(ObjectProvider.class);
        when(exemptions.stream()).thenReturn(Stream.empty());

        FileUsageRepositoryImpl repository = new FileUsageRepositoryImpl(entityManager, exemptions);

        assertThatThrownBy(() -> repository.findUsageByUploader("user1", PageRequest.of(21_474_838, 100)))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        verifyNoInteractions(entityManager);
    }
}
