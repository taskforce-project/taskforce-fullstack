package com.taskforce.tf_api.core.desktop;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.stream.Stream;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.Banner;
import org.springframework.boot.ExitCodeEvent;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.WebApplicationType;
import org.springframework.context.ApplicationEvent;
import org.springframework.context.ApplicationListener;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@DisplayName("DesktopAddressTakenException : le code de sortie que la coque lit")
class DesktopAddressTakenExceptionTest {

    /** Un démarrage qui trouve l'adresse du compte déjà prise, comme DesktopAccountBootstrap. */
    @Configuration(proxyBeanMethods = false)
    static class TakenAtStart {

        @Bean
        ApplicationRunner bootstrap() {
            return args -> {
                throw new DesktopAddressTakenException("taken");
            };
        }
    }

    @Test
    @DisplayName("lancée au démarrage, elle donne au processus le code 78, que la coque lit pour proposer de continuer "
        + "sans le compte (R159, M4)")
    void a_start_that_finds_the_address_taken_exits_with_its_code() {
        SpringApplication application = new SpringApplication(TakenAtStart.class);
        application.setWebApplicationType(WebApplicationType.NONE);
        application.setBannerMode(Banner.Mode.OFF);
        application.setRegisterShutdownHook(false);
        List<Integer> codes = new ArrayList<>();
        ApplicationListener<ApplicationEvent> exitCodes = event -> {
            if (event instanceof ExitCodeEvent exit) {
                codes.add(exit.getExitCode());
            }
        };
        application.addListeners(exitCodes);

        // Spring Boot rend l'exception du démarrage telle quelle, ou dans une autre : elle est dans la chaîne des causes.
        Throwable thrown = catchThrowable(application::run);
        assertThat(Stream.iterate(thrown, Objects::nonNull, Throwable::getCause))
            .anyMatch(DesktopAddressTakenException.class::isInstance);
        assertThat(codes).containsExactly(DesktopAddressTakenException.EXIT_CODE);
    }
}
