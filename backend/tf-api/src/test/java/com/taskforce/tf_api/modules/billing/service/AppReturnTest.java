package com.taskforce.tf_api.modules.billing.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** Le chemin de retour vers l'app : seulement ses ports, une clé de sa forme, et jamais la clé au journal. */
@DisplayName("AppReturn : un port de la coque et une clé de 43 caractères, ou rien")
class AppReturnTest {

    /** Une clé jetable, de la forme de celles que tire la coque. */
    private static final String KEY = "k".repeat(42) + "-";

    @Test
    @DisplayName("les deux valeurs valables, ou aucune ; une seule, ou une autre forme, ne vaut pas")
    void what_is_acceptable() {
        assertThat(AppReturn.acceptable(null, null)).isTrue();
        assertThat(AppReturn.acceptable(47820, KEY)).isTrue();
        assertThat(AppReturn.acceptable(47823, KEY)).isTrue();

        assertThat(AppReturn.acceptable(47820, null)).isFalse();
        assertThat(AppReturn.acceptable(null, KEY)).isFalse();
        // Le port de la connexion au compte, celui de l'interface, un port hors de la liste.
        assertThat(AppReturn.acceptable(47812, KEY)).isFalse();
        assertThat(AppReturn.acceptable(3000, KEY)).isFalse();
        assertThat(AppReturn.acceptable(47824, KEY)).isFalse();
        assertThat(AppReturn.acceptable(47820, KEY.substring(1))).isFalse();
        assertThat(AppReturn.acceptable(47820, KEY + "k")).isFalse();
        assertThat(AppReturn.acceptable(47820, KEY.replace('-', '/'))).isFalse();
        assertThat(AppReturn.acceptable(47820, "k".repeat(42) + "&")).isFalse();
        assertThat(AppReturn.acceptable(47820, "k".repeat(41) + "#x")).isFalse();
    }

    @Test
    @DisplayName("ajouté aux pages de retour en paramètres, rien sans lui ; la clé hors du journal")
    void the_query() {
        AppReturn back = AppReturn.of(47821, KEY);

        assertThat(AppReturn.query(back)).isEqualTo("?port=47821&key=" + KEY);
        assertThat(AppReturn.query(null)).isEmpty();
        assertThat(AppReturn.of(null, null)).isNull();
        assertThat(back.toString()).isEqualTo("AppReturn[port=47821]").doesNotContain(KEY);
        assertThatThrownBy(() -> new AppReturn(8080, KEY)).isInstanceOf(IllegalArgumentException.class);
    }
}
