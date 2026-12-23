package com.taskforce.tf_api.modules.billing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.LocalDateTime;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;

import com.taskforce.tf_api.core.model.User;
import com.taskforce.tf_api.core.repository.UserRepository;
import com.taskforce.tf_api.util.AbstractIntegrationTest;

/** La dernière page de paiement de chaque personne, contre un <b>vrai Postgres</b> (V142). */
@Import(StripeCheckouts.class)
@DisplayName("StripeCheckouts : la dernière page de paiement de chaque personne (intégration Postgres)")
class StripeCheckoutsIntegrationTest extends AbstractIntegrationTest {

    private static final LocalDateTime NOW = LocalDateTime.of(2026, 3, 10, 12, 0);

    @Autowired private StripeCheckouts checkouts;
    @Autowired private UserRepository users;
    @Autowired private JdbcTemplate jdbc;

    private User person(String name) {
        return users.save(User.builder().keycloakId("kc-" + name + "-checkout").email(name + "-checkout@it.dev")
            .displayName(name).isActive(true).build());
    }

    @Test
    @DisplayName("une page par personne : la nouvelle remplace la précédente, les autres gardent la leur")
    void one_page_per_person() {
        User ada = person("ada");
        User bob = person("bob");
        assertThat(checkouts.last(ada.getId())).isEmpty();

        checkouts.lock(ada.getId());
        checkouts.remember(ada.getId(), "cs_first", NOW);
        checkouts.remember(bob.getId(), "cs_bob", NOW);
        checkouts.remember(ada.getId(), "cs_second", NOW.plusMinutes(5));

        assertThat(checkouts.last(ada.getId())).contains("cs_second");
        assertThat(checkouts.last(bob.getId())).contains("cs_bob");
        assertThat(jdbc.queryForObject("SELECT opened_at FROM stripe_checkouts WHERE user_id = ?", LocalDateTime.class,
            ada.getId())).isEqualTo(NOW.plusMinutes(5));
    }

    @Test
    @DisplayName("une page n'est retenue que pour un compte qui existe")
    void only_for_an_account() {
        assertThatThrownBy(() -> checkouts.remember(-1L, "cs_nobody", NOW))
            .isInstanceOf(DataIntegrityViolationException.class);
    }
}
