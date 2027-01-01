package nuri.business.domain.help;

import java.util.List;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;

/**
 * 도움말 Repository
 */
public interface HpcmRepository extends JpaRepository<Hpcm, Long> {
    Page<Hpcm> findByHlpDfnContainingIgnoreCase(String hlpDfn, Pageable pageable);

    List<Hpcm> findTop200ByOrderByHlpDfnAscHlpSnAsc();
}
