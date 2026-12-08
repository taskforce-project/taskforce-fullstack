package com.taskforce.tf_api.core.desktop;

import org.springframework.boot.ExitCodeGenerator;

/**
 * L'adresse du compte relié est déjà celle d'une autre personne active de ce travail : le backend local reconnaît la
 * personne à son adresse, il ne démarre pas en son nom. Il s'arrête avec le code {@value #EXIT_CODE}, que la coque lit
 * pour proposer de continuer sans le compte (desktop/src/backend.ts, {@code ADDRESS_TAKEN_EXIT} ; R159, M4 de la PR 1),
 * au lieu d'un échec dont on ne sort qu'en réessayant.
 */
public class DesktopAddressTakenException extends IllegalStateException implements ExitCodeGenerator {

    /** EX_CONFIG (sysexits.h) : la configuration, ici le compte relié, empêche de démarrer. */
    public static final int EXIT_CODE = 78;

    public DesktopAddressTakenException(String message) {
        super(message);
    }

    @Override
    public int getExitCode() {
        return EXIT_CODE;
    }
}
