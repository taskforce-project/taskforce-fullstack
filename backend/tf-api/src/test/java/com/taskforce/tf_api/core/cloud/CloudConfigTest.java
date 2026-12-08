package com.taskforce.tf_api.core.cloud;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.core.Ordered;

/**
 * Le branchement du filtre des routes (R159 sur #569, M1) : dans le profil {@code cloud}, il passe devant tous les autres
 * filtres, sur toutes les adresses ; hors de ce profil, il n'existe pas.
 */
@DisplayName("CloudConfig — le filtre des routes est branché dans le profil cloud, et seulement là")
class CloudConfigTest {

    private final ApplicationContextRunner runner = new ApplicationContextRunner()
        .withUserConfiguration(CloudConfig.class);

    @Test
    @DisplayName("profils prod et cloud : le filtre passe le premier, sur toutes les adresses")
    void the_cloud_profile_puts_the_route_filter_first() {
        runner.withPropertyValues("spring.profiles.active=prod,cloud").run(context -> {
            assertThat(context).hasSingleBean(FilterRegistrationBean.class);
            FilterRegistrationBean<?> registration = context.getBean(FilterRegistrationBean.class);
            assertThat(registration.getFilter()).isInstanceOf(CloudRouteFilter.class);
            assertThat(registration.getOrder()).isEqualTo(Ordered.HIGHEST_PRECEDENCE);
            assertThat(registration.getUrlPatterns()).containsExactly("/*");
            assertThat(registration.isEnabled()).isTrue();
        });
    }

    @Test
    @DisplayName("sans le profil cloud, aucune route n'est filtrée")
    void without_the_cloud_profile_there_is_no_route_filter() {
        runner.withPropertyValues("spring.profiles.active=prod").run(context ->
            assertThat(context).doesNotHaveBean(FilterRegistrationBean.class));
        runner.withPropertyValues("spring.profiles.active=desktop").run(context ->
            assertThat(context).doesNotHaveBean(FilterRegistrationBean.class));
    }
}
