package com.taskforce.tf_api.core.dto.request;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * Fin d'une inscription : le code reçu, avec le mot de passe et le nom du compte à créer. Les mêmes règles que
 * {@link RegisterRequest}.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class VerifyOtpRequest {

    @NotBlank(message = "Email is required")
    @Email(message = "Invalid email format")
    private String email;

    @NotBlank(message = "The OTP code is required")
    @Size(min = 6, max = 6, message = "The OTP code must be 6 characters")
    @Pattern(regexp = "^[0-9]{6}$", message = "The OTP code must be 6 digits")
    private String otpCode;

    @NotBlank(message = "The password is required")
    @Size(min = 8, message = "The password must contain at least 8 characters")
    private String password;

    @NotBlank(message = "The first name is required")
    @Size(min = 2, max = 50, message = "The first name must be 2 to 50 characters long")
    private String firstName;

    @NotBlank(message = "The name is required")
    @Size(min = 2, max = 50, message = "The last name must be 2 to 50 characters long")
    private String lastName;
}
