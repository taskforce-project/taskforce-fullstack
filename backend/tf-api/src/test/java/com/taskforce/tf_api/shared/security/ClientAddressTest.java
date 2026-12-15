package com.taskforce.tf_api.shared.security;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.mock.web.MockHttpServletRequest;

import static org.assertj.core.api.Assertions.assertThat;

@ExtendWith(OutputCaptureExtension.class)
@DisplayName("ClientAddress — l'adresse de la connexion, ou celle qu'écrit le proxy nommé par un réglage")
class ClientAddressTest {

    private static final String CONNECTION = "10.0.0.1";

    private static MockHttpServletRequest request(String... headers) {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRemoteAddr(CONNECTION);
        for (int i = 0; i < headers.length; i += 2) {
            request.addHeader(headers[i], headers[i + 1]);
        }
        return request;
    }

    @Test
    @DisplayName("sans réglage : l'adresse de la connexion, et un proxy se signale une fois dans le journal")
    void without_a_setting(CapturedOutput output) {
        ClientAddress address = new ClientAddress("");

        assertThat(address.of(request("CF-Connecting-IP", "198.51.100.1", "X-Real-IP", "198.51.100.2"))).isEqualTo(CONNECTION);
        assertThat(output).doesNotContain("CLIENT_IP_HEADER");

        assertThat(address.of(request("X-Forwarded-For", "198.51.100.3"))).isEqualTo(CONNECTION);
        assertThat(address.of(request("X-Forwarded-For", "198.51.100.4"))).isEqualTo(CONNECTION);
        assertThat(output.getOut().split("CLIENT_IP_HEADER", -1)).hasSize(2);
    }

    @Test
    @DisplayName("l'en-tête nommé donne l'adresse, les autres ne comptent pas")
    void the_named_header() {
        ClientAddress address = new ClientAddress(" CF-Connecting-IP ");

        assertThat(address.of(request("CF-Connecting-IP", "203.0.113.20", "X-Forwarded-For", "198.51.100.1")))
            .isEqualTo("203.0.113.20");
    }

    @Test
    @DisplayName("de plusieurs adresses, la dernière : celle que le proxy ajoute")
    void the_address_the_proxy_adds() {
        ClientAddress address = new ClientAddress("X-Forwarded-For");

        assertThat(address.of(request("X-Forwarded-For", "198.51.100.1, 203.0.113.7"))).isEqualTo("203.0.113.7");
        // HAProxy ajoute une ligne au lieu de compléter celle qui arrive.
        assertThat(address.of(request("X-Forwarded-For", "198.51.100.1", "X-Forwarded-For", "203.0.113.7")))
            .isEqualTo("203.0.113.7");
    }

    @Test
    @DisplayName("sans l'en-tête nommé, l'adresse de la connexion (un appel interne, sans proxy)")
    void without_the_named_header() {
        ClientAddress address = new ClientAddress("X-Real-IP");

        assertThat(address.of(request())).isEqualTo(CONNECTION);
        assertThat(address.of(request("X-Real-IP", " "))).isEqualTo(CONNECTION);
    }
}
