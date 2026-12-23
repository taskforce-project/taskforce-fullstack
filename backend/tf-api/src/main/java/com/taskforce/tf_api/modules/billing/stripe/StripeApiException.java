package com.taskforce.tf_api.modules.billing.stripe;

/**
 * Stripe a refusé une demande, ou n'a pas répondu. Le message est celui de Stripe, pour le journal : il ne contient ni la
 * clé, ni rien de la carte.
 */
public class StripeApiException extends RuntimeException {

    public StripeApiException(String message) {
        super(message);
    }

    public StripeApiException(String message, Throwable cause) {
        super(message, cause);
    }
}
