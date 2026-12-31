package com.taskforce.tf_api.core.dto.request;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * Une note ou une épingle qu'une personne pose sur le dossier d'une mission, sur un événement ou sur un sous-agent : l'un des
 * deux, jamais les deux.
 *
 * @param kind  {@code remark} (une note, avec son texte) ou {@code pin} (une épingle, sans texte)
 * @param event le rang de l'événement noté dans le dossier
 * @param agent le numéro du sous-agent noté
 * @param text  le texte de la note, gardé à côté de la chaîne et effaçable
 */
public record MissionNoteRequest(
    @NotNull(message = "kind must be remark or pin")
    @Pattern(regexp = "remark|pin", message = "kind must be remark or pin")
    String kind,

    @Min(1)
    Integer event,

    @Min(1)
    Integer agent,

    @Size(max = 2000, message = "A note is 2,000 characters at most")
    String text
) {}
