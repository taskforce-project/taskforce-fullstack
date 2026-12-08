package com.taskforce.tf_api.core.cloud;

import java.io.IOException;
import java.nio.charset.StandardCharsets;

import org.springframework.http.MediaType;
import org.springframework.web.filter.OncePerRequestFilter;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

/**
 * Le service en ligne ne sert que les routes de {@link CloudRoutes} : les autres répondent 404 avant d'atteindre la
 * sécurité, CORS compris, comme une route qui n'existe pas. Une route ajoutée au backend reste donc fermée en ligne tant
 * qu'on ne l'ouvre pas là. La décision porte sur le chemin que Spring MVC apparie, et un chemin qui n'est pas écrit en
 * clair (un caractère encodé, un point, une double barre) répond 404 sans être lu plus loin.
 */
public class CloudRouteFilter extends OncePerRequestFilter {

    /** L'enveloppe d'erreur de l'API ({@code ApiResponse}), écrite ici : sendError renverrait vers /error. */
    static final String NOT_FOUND_BODY = "{\"success\":false,\"message\":\"Not found\"}";

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        if (CloudRoutes.isOpen(request.getRequestURI())) {
            chain.doFilter(request, response);
            return;
        }
        response.setStatus(HttpServletResponse.SC_NOT_FOUND);
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        response.setCharacterEncoding(StandardCharsets.UTF_8.name());
        response.getWriter().write(NOT_FOUND_BODY);
    }
}
