package com.taskforce.tf_api.core.dto.request;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * Corps de POST /api/workspaces/{slug}/sources : une adresse du web que l'espace donne à ses agents (ADR-032). Le service
 * retire les espaces autour, refuse ce qui n'est pas une adresse {@code http(s)} du web public, et la garde sous sa forme
 * usuelle (schéma et hôte en minuscules, sans le port par défaut ni l'ancre).
 *
 * @param url  l'adresse : 2 048 caractères au plus ; finie par « / », telle que donnée, elle couvre aussi ce qui est sous
 *             elle ; sans chemin, elle n'est que la page d'accueil du site
 * @param note pourquoi elle y est, en quelques mots ; absente : aucune
 */
public record WorkspaceSourceRequest(
    @NotBlank(message = "Give the address of a web page")
    @Size(max = 2048, message = "A source is 2,048 characters at most")
    String url,
    @Size(max = 300, message = "A note is 300 characters at most")
    String note
) {}
