package com.taskforce.tf_api.core.cloud;

import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.Ordered;

/**
 * Profil {@code cloud}, joué avec {@code prod} : le service en ligne de l'app desktop (le CEO, 06/12/2026). Il garde les
 * comptes et la connexion de l'app ; le travail vit dans l'app. Le filtre des routes passe avant tout autre, limitation
 * de débit et sécurité comprises.
 */
@Configuration
@Profile("cloud")
public class CloudConfig {

    @Bean
    public FilterRegistrationBean<CloudRouteFilter> cloudRouteFilter() {
        FilterRegistrationBean<CloudRouteFilter> registration = new FilterRegistrationBean<>(new CloudRouteFilter());
        registration.setOrder(Ordered.HIGHEST_PRECEDENCE);
        registration.addUrlPatterns("/*");
        return registration;
    }
}
