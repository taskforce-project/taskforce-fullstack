package com.taskforce.tf_api.modules.licensing.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.when;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;

import com.taskforce.tf_api.modules.licensing.domain.LicenseState;
import com.taskforce.tf_api.modules.licensing.dto.LicenseStatusResponse;
import com.taskforce.tf_api.modules.licensing.service.DesktopLicenseService;

@ExtendWith(MockitoExtension.class)
@DisplayName("LicenseStatusController : la licence du poste, pour l'interface de l'app desktop")
class LicenseStatusControllerTest {

    @Mock private DesktopLicenseService licenses;

    @Test
    @DisplayName("l'app dit à son interface ce que vaut la licence du poste")
    void the_app_tells_its_interface() {
        when(licenses.status()).thenReturn(LicenseStatusResponse.free());

        var reply = new LicenseStatusController(licenses).status();

        assertThat(reply.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(reply.getBody().getData().state()).isEqualTo(LicenseState.FREE);
    }
}
