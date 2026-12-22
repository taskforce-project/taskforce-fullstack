package com.taskforce.tf_api.shared.security;

import java.util.Collections;
import java.util.concurrent.atomic.AtomicBoolean;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import jakarta.servlet.http.HttpServletRequest;
import lombok.extern.slf4j.Slf4j;

/**
 * L'adresse IP d'où vient une requête : celle de la connexion ou, derrière un proxy, celle qu'il écrit dans l'en-tête que
 * nomme {@code CLIENT_IP_HEADER} (SELF_HOSTING.md). Sans ce réglage, aucun en-tête n'est lu : il viendrait de la requête.
 */
@Component
@Slf4j
public class ClientAddress {

    private final String header;
    private final AtomicBoolean proxyReported = new AtomicBoolean();

    public ClientAddress(@Value("${app.client-ip-header:}") String header) {
        this.header = header.trim();
    }

    public String of(HttpServletRequest request) {
        if (header.isEmpty()) {
            if (request.getHeader("X-Forwarded-For") != null && proxyReported.compareAndSet(false, true)) {
                log.warn("Des requêtes passent par un proxy, et CLIENT_IP_HEADER est vide : toutes les personnes derrière lui "
                    + "partagent une seule limite de requêtes. Voir SELF_HOSTING.md.");
            }
            return request.getRemoteAddr();
        }
        // La dernière adresse est celle que le proxy ajoute ; celles d'avant (X-Forwarded-For) sont arrivées avec la requête.
        String last = Collections.list(request.getHeaders(header)).stream().reduce((first, second) -> second).orElse("");
        String address = last.substring(last.lastIndexOf(',') + 1).trim();
        return address.isEmpty() ? request.getRemoteAddr() : address;
    }
}
