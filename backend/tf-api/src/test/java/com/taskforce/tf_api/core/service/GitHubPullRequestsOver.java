package com.taskforce.tf_api.core.service;

import org.springframework.web.client.RestTemplate;

/**
 * Le client des pull requests derrière ce client HTTP, pour les essais d'un autre paquet : un GitHub simulé
 * ({@code MockRestServiceServer}) y répond requête par requête, et le vrai code lit ses réponses.
 */
public final class GitHubPullRequestsOver {

    private GitHubPullRequestsOver() {
    }

    public static GitHubPullRequests of(GitHubTokenSource tokens, RestTemplate http) {
        return new GitHubPullRequests(tokens, http);
    }
}
