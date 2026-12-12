import { zodResolver } from "@hookform/resolvers/zod";
import type { RegisterInput } from "@slate/shared";
import { useDebouncedCallback } from "@tanstack/react-pacer";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { GoogleCircle, Mail, User } from "iconoir-react";
import { REGEXP_ONLY_DIGITS_AND_CHARS } from "input-otp";
import { useCallback, useState } from "react";
import {
  Controller,
  type ControllerProps,
  type FieldPath,
  type UseFormSetError,
  useForm,
  useWatch,
} from "react-hook-form";
import { AuthFormTransition } from "#/components/auth/auth-form-transition";
import { AuthPending } from "#/components/auth/auth-pending";
import { PasswordInput } from "#/components/auth/password-input";
import { Alert, AlertDescription } from "#/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "#/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "#/components/ui/input-group";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "#/components/ui/input-otp";
import { usePasswordStrength } from "#/features/auth/register/password-strength";
import {
  MAX_PASSWORD_LENGTH,
  MAX_USER_NAME_LENGTH,
  MIN_PASSWORD_LENGTH,
  MIN_PASSWORD_SCORE,
  type RegistrationFormValues,
  registerSearchSchema,
  registrationFormSchema,
  type VerificationFormValues,
} from "#/features/auth/register/schemas";
import { useEmailResendCooldown } from "#/features/auth/useEmailResendCooldown";
import {
  authQueryOptions,
  handleFormApiError,
  useRegisterMutation,
  useResendEmailVerificationMutation,
  useVerifyEmailMutation,
} from "#/lib/auth";
import { notifyAuthChanged } from "#/lib/auth-sync";

const verificationSlots: readonly ["first", "second", "third", "fourth", "fifth", "sixth"] = [
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
];
const registrationErrorFields: readonly FieldPath<RegistrationFormValues>[] = [
  "name",
  "email",
  "password",
  "confirmPassword",
  "code",
];

type RegistrationCodeInputProps = {
  name: string;
  value: string;
  disabled: boolean;
  invalid: boolean;
  onChange: (value: string) => void;
  onCodeChange: (value: string) => void;
};

function RegistrationCodeInput({
  name,
  value,
  disabled,
  invalid,
  onChange,
  onCodeChange,
}: RegistrationCodeInputProps) {
  const handleChange = useCallback(
    (input: string) => {
      // Strip separators but preserve letter case because the code is case-sensitive.
      const code = input.replace(/[^A-Za-z0-9]/g, "").slice(0, 6);
      onChange(code);
      onCodeChange(code);
    },
    [onChange, onCodeChange],
  );

  return (
    <InputOTP
      id={name}
      maxLength={6}
      pattern={REGEXP_ONLY_DIGITS_AND_CHARS}
      inputMode="text"
      autoComplete="one-time-code"
      value={value}
      onChange={handleChange}
      disabled={disabled}
      aria-invalid={invalid}
      aria-label="Six-character alphanumeric verification code"
    >
      <InputOTPGroup>
        {verificationSlots.map((slot, index) => (
          <InputOTPSlot key={slot} index={index} aria-invalid={invalid} />
        ))}
      </InputOTPGroup>
    </InputOTP>
  );
}

// Guests cannot visit registration after the current-user query finds a session.
export const Route = createFileRoute("/_is_out/register")({
  pendingMs: 0,
  pendingMinMs: 250,
  pendingComponent: () => <AuthPending mode="register" />,
  head: () => ({ meta: [{ title: "Create an account · Slate" }] }),
  validateSearch: registerSearchSchema,
  beforeLoad: async ({ context }) => {
    const user = await context.queryClient.query({ ...authQueryOptions, staleTime: "static" });
    if (user) {
      // This also catches sessions created by the OAuth callback.
      notifyAuthChanged();
      throw redirect({ to: "/" });
    }
  },
  component: RouteComponent,
});

function RouteComponent() {
  // One form changes from account details to email verification after registration succeeds.
  const navigate = Route.useNavigate();
  const { redirect: redirectTo, error } = Route.useSearch();
  const registerMutation = useRegisterMutation();
  const verifyEmailMutation = useVerifyEmailMutation();
  const resendMutation = useResendEmailVerificationMutation();
  const challenge = registerMutation.data;
  const [editDetailsOpen, setEditDetailsOpen] = useState(false);
  const {
    control,
    handleSubmit,
    setError,
    clearErrors,
    setValue,
    formState: { isValid },
  } = useForm<RegistrationFormValues>({
    resolver: zodResolver(registrationFormSchema),
    mode: "onChange",
    defaultValues: { name: "", email: "", password: "", confirmPassword: "", code: "" },
  });
  const password = useWatch({ control, name: "password" });
  const { assessment, isChecking, meetsMinimum, label } = usePasswordStrength(password);
  const resendCooldown = useEmailResendCooldown(challenge?.resendAvailableAt);
  const fieldsDisabled = registerMutation.isPending || Boolean(challenge);
  const handleRegistrationSubmit = (values: RegistrationFormValues) => {
    // confirmPassword and the optional OTP value are form-only; only the shared API input is sent.
    const input: RegisterInput = {
      name: values.name,
      email: values.email,
      password: values.password,
    };
    registerMutation.mutate(input, {
      onError: (err) =>
        handleFormApiError(err, setError, "Could not create your account", registrationErrorFields),
    });
  };

  const handleEditDetails = useCallback(() => {
    // Return to the first step without discarding the name, email, or password.
    setValue("code", "", { shouldValidate: false });
    clearErrors("code");

    registerMutation.reset();
    resendMutation.reset();
    setEditDetailsOpen(false);
  }, [clearErrors, registerMutation, resendMutation, setValue]);
  const openEditDetails = useCallback(() => setEditDetailsOpen(true), []);

  const onVerify = useCallback(
    (
      challengeId: string,
      values: VerificationFormValues,
      setFormError: UseFormSetError<RegistrationFormValues>,
    ) => {
      // The API creates the session after verification, so success can navigate immediately.
      verifyEmailMutation.mutate(
        { challengeId, code: values.code },
        {
          onSuccess: () => navigate({ to: redirectTo || "/" }),
          onError: (err) => {
            setValue("code", "", { shouldValidate: false });
            clearErrors("code");
            handleFormApiError(
              err,
              setFormError,
              "Could not verify your email",
              registrationErrorFields,
            );
          },
        },
      );
    },
    [clearErrors, navigate, redirectTo, setValue, verifyEmailMutation],
  );
  const handleVerificationCode = useCallback(
    (code: string) => {
      clearErrors("code");

      if (code.length < 6) return;

      if (!challenge || verifyEmailMutation.isPending) return;
      onVerify(challenge.challengeId, { code }, setError);
    },
    [challenge, clearErrors, onVerify, setError, verifyEmailMutation],
  );

  const onResend = useCallback(
    (setFormError: UseFormSetError<RegistrationFormValues>) => {
      // Prevent repeated clicks while waiting for the API or its resend timer.
      if (!challenge || resendMutation.isPending || resendCooldown > 0) return;
      resendMutation.reset();
      resendMutation.mutate(
        { challengeId: challenge.challengeId },
        {
          onSuccess: () => {
            setValue("code", "", { shouldValidate: false });
            clearErrors("code");
          },
          onError: (err) =>
            handleFormApiError(
              err,
              setFormError,
              "Could not resend your verification code",
              registrationErrorFields,
            ),
        },
      );
    },
    [challenge, clearErrors, resendCooldown, resendMutation, setValue],
  );
  const debouncedOnResend = useDebouncedCallback(onResend, { wait: 300 });
  const handleResendClick = useCallback(() => {
    debouncedOnResend(setError);
  }, [debouncedOnResend, setError]);

  const onGoogle = useCallback(() => {
    // OAuth begins at the API, which owns the callback and session cookies.
    const url = new URL("/api/auth/google", window.location.origin);
    if (redirectTo) url.searchParams.set("redirect", redirectTo);
    window.location.assign(url.toString());
  }, [redirectTo]);

  const renderNameField = useCallback<ControllerProps<RegistrationFormValues>["render"]>(
    ({ field, fieldState }) => (
      <Field data-invalid={fieldState.invalid}>
        <FieldLabel htmlFor={field.name}>Name</FieldLabel>
        <InputGroup>
          <InputGroupAddon align="inline-start" aria-hidden="true">
            <User strokeWidth={1.75} />
          </InputGroupAddon>
          <InputGroupInput
            {...field}
            id={field.name}
            autoComplete="name"
            maxLength={MAX_USER_NAME_LENGTH}
            disabled={fieldsDisabled}
            aria-invalid={fieldState.invalid}
            placeholder="Ada Lovelace"
          />
        </InputGroup>
        <FieldDescription>Your teammates will see this name in Slate.</FieldDescription>
        {fieldState.invalid && <FieldError>{fieldState.error?.message}</FieldError>}
      </Field>
    ),
    [fieldsDisabled],
  );
  const renderEmailField = useCallback<ControllerProps<RegistrationFormValues>["render"]>(
    ({ field, fieldState }) => (
      <Field data-invalid={fieldState.invalid}>
        <FieldLabel htmlFor={field.name}>Email</FieldLabel>
        <InputGroup>
          <InputGroupAddon align="inline-start" aria-hidden="true">
            <Mail strokeWidth={1.75} />
          </InputGroupAddon>
          <InputGroupInput
            {...field}
            id={field.name}
            type="email"
            autoComplete="email"
            disabled={fieldsDisabled}
            aria-invalid={fieldState.invalid}
            placeholder="you@studio.dev"
          />
        </InputGroup>
        {fieldState.invalid && <FieldError>{fieldState.error?.message}</FieldError>}
      </Field>
    ),
    [fieldsDisabled],
  );
  const renderPasswordField = useCallback<ControllerProps<RegistrationFormValues>["render"]>(
    ({ field, fieldState }) => (
      <Field data-invalid={fieldState.invalid}>
        <FieldLabel htmlFor={field.name}>Password</FieldLabel>
        <PasswordInput
          {...field}
          id={field.name}
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          maxLength={MAX_PASSWORD_LENGTH}
          disabled={fieldsDisabled}
          aria-invalid={fieldState.invalid}
          placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
          {...(assessment && { strengthScore: assessment.score })}
          {...(label !== undefined && { strengthLabel: label })}
        />
        {!challenge && (!assessment || assessment.score < MIN_PASSWORD_SCORE) && (
          <div className="space-y-2 pt-1">
            {(field.value ?? "").length > 0 && (
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted text-xs">Password strength</span>
                <span className="text-ink text-xs font-medium" aria-live="polite">
                  {isChecking ? "Checking..." : (label ?? "Not assessed")}
                </span>
              </div>
            )}
            {assessment && assessment.score < MIN_PASSWORD_SCORE && (
              <p className="text-clay-dark text-xs">
                This password may be easy to guess. Try a longer or less predictable passphrase.
                {assessment.feedback ? ` ${assessment.feedback}` : ""}
              </p>
            )}
            {!assessment && !isChecking && (
              <p className="text-muted text-xs">
                Use a password you can remember. A longer passphrase is often easier to remember and
                harder to guess.
              </p>
            )}
          </div>
        )}
        {fieldState.invalid && <FieldError>{fieldState.error?.message}</FieldError>}
      </Field>
    ),
    [assessment, challenge, fieldsDisabled, isChecking, label],
  );
  const renderConfirmPasswordField = useCallback<ControllerProps<RegistrationFormValues>["render"]>(
    ({ field, fieldState }) => (
      <Field data-invalid={fieldState.invalid}>
        <FieldLabel htmlFor={field.name}>Confirm password</FieldLabel>
        <PasswordInput
          {...field}
          id={field.name}
          autoComplete="new-password"
          maxLength={MAX_PASSWORD_LENGTH}
          disabled={fieldsDisabled}
          aria-invalid={fieldState.invalid}
          placeholder="Enter your password again"
        />
        {fieldState.invalid && <FieldError>{fieldState.error?.message}</FieldError>}
      </Field>
    ),
    [fieldsDisabled],
  );
  const renderCodeField = useCallback<ControllerProps<RegistrationFormValues>["render"]>(
    ({ field, fieldState }) => (
      <Field data-invalid={fieldState.invalid}>
        <FieldLabel htmlFor={field.name}>Email verification code</FieldLabel>
        <RegistrationCodeInput
          name={field.name}
          value={field.value ?? ""}
          onChange={field.onChange}
          onCodeChange={handleVerificationCode}
          disabled={verifyEmailMutation.isPending}
          invalid={fieldState.invalid}
        />
        {fieldState.invalid && <FieldError>{fieldState.error?.message}</FieldError>}
        {verifyEmailMutation.isPending && (
          <output aria-live="polite" className="text-muted text-xs">
            Verifying your email...
          </output>
        )}
      </Field>
    ),
    [handleVerificationCode, verifyEmailMutation.isPending],
  );

  // Keep the same card layout while its contents switch between registration steps.
  return (
    <AuthFormTransition>
      <header className="auth-form-heading">
        <h1 className="font-semibold tracking-tight">
          {challenge ? "Check your email" : "Create your account"}
        </h1>
        <p className="text-muted">
          {challenge ? (
            <>
              Enter the six-character code exactly as it appears in the email sent to{" "}
              <span className="text-ink font-medium">{challenge.email}</span>. It expires in 10
              minutes.
            </>
          ) : (
            "Set up your profile and get your team working together. We'll verify your email before signing you in."
          )}
        </p>
      </header>

      {Boolean(error) && !challenge && (
        <Alert variant="destructive" className="mb-5">
          <AlertDescription>
            Google sign-up could not be completed. Please try again.
          </AlertDescription>
        </Alert>
      )}

      <form onSubmit={handleSubmit(handleRegistrationSubmit)} noValidate>
        <FieldGroup>
          {!challenge && (
            <>
              <Button type="button" variant="outline" className="w-full" onClick={onGoogle}>
                <GoogleCircle aria-hidden="true" />
                Continue with Google
              </Button>
              <FieldSeparator>or sign up with email</FieldSeparator>
            </>
          )}

          <Controller name="name" control={control} render={renderNameField} />

          <Controller name="email" control={control} render={renderEmailField} />

          <Controller name="password" control={control} render={renderPasswordField} />

          <Controller
            name="confirmPassword"
            control={control}
            render={renderConfirmPasswordField}
          />

          {challenge && <Controller name="code" control={control} render={renderCodeField} />}

          {!challenge ? (
            <Button
              type="submit"
              className="w-full"
              disabled={!isValid || !meetsMinimum || isChecking || registerMutation.isPending}
            >
              {registerMutation.isPending ? "Creating account..." : "Create account"}
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                disabled={
                  resendMutation.isPending || verifyEmailMutation.isPending || resendCooldown > 0
                }
                onClick={handleResendClick}
              >
                {resendMutation.isPending
                  ? "Sending another code..."
                  : resendCooldown > 0
                    ? `Resend code in ${resendCooldown}s`
                    : "Resend code"}
              </Button>
              {resendMutation.isSuccess && (
                <output aria-live="polite" className="text-mineral text-center text-xs">
                  A fresh verification code has been sent.
                </output>
              )}
              <AlertDialog open={editDetailsOpen} onOpenChange={setEditDetailsOpen}>
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full"
                  disabled={verifyEmailMutation.isPending}
                  onClick={openEditDetails}
                >
                  Edit registration details
                </Button>
                <AlertDialogContent className="border-line bg-paper-raised text-ink rounded-sm border shadow-xl">
                  <AlertDialogHeader>
                    <AlertDialogTitle>Edit your registration details?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Your registration has already been submitted. You can return to change your
                      details, but submitting again with the same email may tell you that the
                      address is already in use. Continue only if you need to correct your details.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Keep verifying</AlertDialogCancel>
                    <AlertDialogAction onClick={handleEditDetails}>Edit details</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          )}
        </FieldGroup>
      </form>

      {!challenge && (
        <p className="text-muted mt-5 text-center text-xs">
          Already have an account?{" "}
          <Link
            to="/login"
            {...(redirectTo && { search: { redirect: redirectTo } })}
            className="text-mineral font-medium underline-offset-4 hover:underline"
          >
            Sign in
          </Link>
        </p>
      )}
    </AuthFormTransition>
  );
}
