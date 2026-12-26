package nuri.business.domain.workrequest;

import java.io.Serializable;
import lombok.AllArgsConstructor;
import lombok.EqualsAndHashCode;
import lombok.Getter;
import lombok.NoArgsConstructor;

@Getter
@NoArgsConstructor
@AllArgsConstructor
@EqualsAndHashCode
public class RequestDeskHandlerId implements Serializable {
    private Long dmndCnterSn;
    private String picId;
}
