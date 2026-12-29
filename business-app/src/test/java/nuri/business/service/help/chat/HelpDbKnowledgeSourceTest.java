package nuri.business.service.help.chat;

import java.util.List;
import nuri.business.domain.help.Hpcm;
import nuri.business.domain.help.HpcmRepository;
import nuri.business.domain.help.OnlineManual;
import nuri.business.domain.help.OnlineManualRepository;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.Pageable;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("HelpDbKnowledgeSource 테스트")
class HelpDbKnowledgeSourceTest {

    @Test
    @DisplayName("동적 출처로 동작하며 도움말·온라인 매뉴얼을 평문화하고 빈 행은 제외한다")
    void loadsHpcmAndOnlineManualsAndFiltersBlanks() {
        HpcmRepository hpcmRepo = mock(HpcmRepository.class);
        OnlineManualRepository manualRepo = mock(OnlineManualRepository.class);

        Hpcm validHtml = mock(Hpcm.class);
        when(validHtml.getHlpSn()).thenReturn(1L);
        when(validHtml.getHlpDfn()).thenReturn("  비밀번호 안내  ");
        when(validHtml.getHlpExpln()).thenReturn("<p>내 정보에서 <b>변경</b>합니다.</p>");

        Hpcm titleOnly = mock(Hpcm.class);
        when(titleOnly.getHlpSn()).thenReturn(2L);
        when(titleOnly.getHlpDfn()).thenReturn("제목만 있음");
        when(titleOnly.getHlpExpln()).thenReturn("   ");

        Hpcm contentOnly = mock(Hpcm.class);
        when(contentOnly.getHlpSn()).thenReturn(3L);
        when(contentOnly.getHlpDfn()).thenReturn(null);
        when(contentOnly.getHlpExpln()).thenReturn("본문만 있음");

        Hpcm emptyHpcm = mock(Hpcm.class);
        when(emptyHpcm.getHlpSn()).thenReturn(4L);
        when(emptyHpcm.getHlpDfn()).thenReturn("   ");
        when(emptyHpcm.getHlpExpln()).thenReturn(null);

        when(hpcmRepo.findTop200ByOrderByHlpDfnAscHlpSnAsc())
                .thenReturn(List.of(validHtml, titleOnly, contentOnly, emptyHpcm));

        OnlineManual both = mock(OnlineManual.class);
        when(both.getOnlnMnlSn()).thenReturn(10L);
        when(both.getOnlnMnlNm()).thenReturn("  매뉴얼 A  ");
        when(both.getOnlnMnlDfn()).thenReturn("/guide/a");
        when(both.getOnlnMnlExpln()).thenReturn("<p>설명 A</p>");

        OnlineManual pathOnly = mock(OnlineManual.class);
        when(pathOnly.getOnlnMnlSn()).thenReturn(11L);
        when(pathOnly.getOnlnMnlNm()).thenReturn("매뉴얼 B");
        when(pathOnly.getOnlnMnlDfn()).thenReturn("/guide/b");
        when(pathOnly.getOnlnMnlExpln()).thenReturn("");

        OnlineManual descOnly = mock(OnlineManual.class);
        when(descOnly.getOnlnMnlSn()).thenReturn(12L);
        when(descOnly.getOnlnMnlNm()).thenReturn("매뉴얼 C");
        when(descOnly.getOnlnMnlDfn()).thenReturn("  ");
        when(descOnly.getOnlnMnlExpln()).thenReturn("설명 C");

        OnlineManual titleOnlyManual = mock(OnlineManual.class);
        when(titleOnlyManual.getOnlnMnlSn()).thenReturn(13L);
        when(titleOnlyManual.getOnlnMnlNm()).thenReturn("매뉴얼 D");
        when(titleOnlyManual.getOnlnMnlDfn()).thenReturn("");
        when(titleOnlyManual.getOnlnMnlExpln()).thenReturn("");

        OnlineManual emptyManual = mock(OnlineManual.class);
        when(emptyManual.getOnlnMnlSn()).thenReturn(14L);
        when(emptyManual.getOnlnMnlNm()).thenReturn(null);
        when(emptyManual.getOnlnMnlDfn()).thenReturn("");
        when(emptyManual.getOnlnMnlExpln()).thenReturn(null);

        when(manualRepo.findTop200ByOrderByOnlnMnlNmAscOnlnMnlSnAsc())
                .thenReturn(List.of(both, pathOnly, descOnly, titleOnlyManual, emptyManual));

        HelpDbKnowledgeSource source = new HelpDbKnowledgeSource(hpcmRepo, manualRepo);
        assertThat(source.isDynamic()).isTrue();

        List<HelpKnowledgeEntry> entries = source.loadEntries();
        assertThat(entries).hasSize(7);

        assertThat(entries.get(0)).satisfies(e -> {
            assertThat(e.sourceType()).isEqualTo("HPCM");
            assertThat(e.sourceId()).isEqualTo("hpcm:1");
            assertThat(e.title()).isEqualTo("비밀번호 안내");
            assertThat(e.section()).isEqualTo("도움말");
            assertThat(e.content()).contains("내 정보에서").contains("변경").doesNotContain("<p>");
            assertThat(e.audience()).isEqualTo("user");
            assertThat(e.routes()).containsExactly("/help");
        });
        assertThat(entries.get(1).title()).isEqualTo("제목만 있음");
        assertThat(entries.get(2).title()).isEmpty();
        assertThat(entries.get(2).content()).isEqualTo("본문만 있음");

        assertThat(entries.get(3)).satisfies(e -> {
            assertThat(e.sourceType()).isEqualTo("ONLINE_MANUAL");
            assertThat(e.sourceId()).isEqualTo("manual-db:10");
            assertThat(e.title()).isEqualTo("매뉴얼 A");
            assertThat(e.section()).isEqualTo("온라인 매뉴얼");
            assertThat(e.content()).isEqualTo("설명 A\n리소스 경로: /guide/a");
        });
        assertThat(entries.get(4).content()).isEqualTo("리소스 경로: /guide/b");
        assertThat(entries.get(5).content()).isEqualTo("설명 C");
        assertThat(entries.get(6).title()).isEqualTo("매뉴얼 D");
        assertThat(entries.get(6).content()).isEmpty();
        verify(hpcmRepo, never()).findAll(any(Pageable.class));
        verify(manualRepo, never()).findAll(any(Pageable.class));
    }
}
