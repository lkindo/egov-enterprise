package nuri.business.service.file;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

/** Slow storage I/O must not occupy the shared scheduler used by dashboard updates. */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "nuri.attachment.integrity.enabled", havingValue = "true")
public class AttachmentIntegrityConfig {
    @Bean
    public ThreadPoolTaskExecutor attachmentIntegrityExecutor() {
        var executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(1);
        executor.setMaxPoolSize(1);
        executor.setQueueCapacity(0);
        executor.setThreadNamePrefix("attachment-integrity-");
        executor.setWaitForTasksToCompleteOnShutdown(false);
        executor.setAwaitTerminationSeconds(10);
        return executor;
    }

    /** 공유 진단 볼륨 읽기·탐침이 공용 스케줄러 스레드를 점유하지 않도록 건강 상태 동기화 전용 단일 스레드 실행기를 분리한다. */
    @Bean
    public ThreadPoolTaskExecutor attachmentIntegrityHealthExecutor() {
        var executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(1);
        executor.setMaxPoolSize(1);
        executor.setQueueCapacity(0);
        executor.setRejectedExecutionHandler(new java.util.concurrent.ThreadPoolExecutor.DiscardPolicy());
        executor.setThreadNamePrefix("attachment-integrity-health-");
        executor.setWaitForTasksToCompleteOnShutdown(false);
        executor.setAwaitTerminationSeconds(5);
        return executor;
    }
}
