-- Un code d'inscription part avant que le compte existe : sa ligne ne porte que l'adresse, sans user_id ni keycloak_id.
ALTER TABLE otp_verification DROP CONSTRAINT IF EXISTS check_otp_has_identifier;
