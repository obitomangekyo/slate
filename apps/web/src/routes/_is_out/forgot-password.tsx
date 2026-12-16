import { zodResolver } from "@hookform/resolvers/zod";
import {
  ConfirmPasswordResetInputSchema,
  EmailInputSchema,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  type PasswordResetRequestInput,
} from "@slate/shared";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { Mail } from "iconoir-react";
import { useCallback, useState } from "react";
import {
  Controller,
  type ControllerProps,
  type FieldPath,
  useForm,
  useWatch,
} from "react-hook-form";
import { z } from "zod";
import { AuthFormTransition } from "#/components/auth/auth-form-transition";
import { AuthPending } from "#/components/auth/auth-pending";
import { PasswordInput } from "#/components/auth/password-input";
import { Button } from "#/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "#/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "#/components/ui/input-group";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "#/components/ui/input-otp";
import { usePasswordStrength } from "#/features/auth/register/password-strength";
import { MIN_PASSWORD_SCORE } from "#/features/auth/register/schemas";
import { useEmailResendCooldown } from "#/features/auth/useEmailResendCooldown";
import {
  authQueryOptions,
  handleFormApiError,
  useConfirmPasswordResetMutation,
  useRequestPasswordResetMutation,
  useResendPasswordResetMutation,
} from "#/lib/auth";
import { notifyAuthChanged } from "#/lib/auth-sync";

const requestSchema = z.object({ email: EmailInputSchema });
const resetFormSchema = ConfirmPasswordResetInputSchema.omit({ email: true })
  .extend({ confirmPassword: z.string().min(1, "Please confirm your password.") })
  .refine(({ password, confirmPassword }) => password === confirmPassword, {
    path: ["confirmPassword"],
    message: "Your passwords do not match.",
  });
const verificationSlots: readonly ["first", "second", "third", "fourth", "fifth", "sixth"] = [
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
];
const requestErrorFields: readonly FieldPath<z.infer<typeof requestSchema>>[] = ["email"];
const resetErrorFields: readonly FieldPath<z.infer<typeof resetFormSchema>>[] = [
  "code",
  "password",
  "confirmPassword",
];

export const Route = createFileRoute("/_is_out/forgot-password")({
  pendingMs: 0,
  pendingMinMs: 250,
  pendingComponent: () => <AuthPending mode="login" />,
  head: () => ({ meta: [{ title: "Reset password · Slate" }] }),
  beforeLoad: async ({ context }) => {
    const user = await context.queryClient.query({ ...authQueryOptions, staleTime: "static" });
    if (user) {
      notifyAuthChanged();
      throw redirect({ to: "/" });
    }
  },
  component: RouteComponent,
});

function RouteComponent() {
  const navigate = Route.useNavigate();
  const requestMutation = useRequestPasswordResetMutation();
  const resendMutation = useResendPasswordResetMutation();
  const confirmMutation = useConfirmPasswordResetMutation();
  const [requestedEmail, setRequestedEmail] = useState<string>();
  const [code, setCode] = useState("");

  const {
    control: requestControl,
    handleSubmit: handleRequestSubmit,
    setError: setRequestError,
    formState: { isValid: requestIsValid },
  } = useForm<z.infer<typeof requestSchema>>({
    resolver: zodResolver(requestSchema),
    mode: "onChange",
    defaultValues: { email: "" },
  });
  const {
    control: resetControl,
    handleSubmit: handleResetSubmit,
    setError: setResetError,
    setValue: setResetValue,
    formState: { isValid: resetIsValid },
  } = useForm<z.infer<typeof resetFormSchema>>({
    resolver: zodResolver(resetFormSchema),
    mode: "onChange",
    defaultValues: { code: "", password: "", confirmPassword: "" },
  });
  const password = useWatch({ control: resetControl, name: "password" });
  const { assessment, isChecking, meetsMinimum, label } = usePasswordStrength(password);
  const resendCooldown = useEmailResendCooldown(
    resendMutation.data?.resendAvailableAt ?? requestMutation.data?.resendAvailableAt,
  );

  const onRequestReset = (values: z.infer<typeof requestSchema>) => {
    const input: PasswordResetRequestInput = values;
    requestMutation.mutate(input, {
      onSuccess: () => setRequestedEmail(values.email),
      onError: (error) =>
        handleFormApiError(
          error,
          setRequestError,
          "Could not request a reset code",
          requestErrorFields,
        ),
    });
  };

  const onConfirmReset = (values: z.infer<typeof resetFormSchema>) => {
    if (!requestedEmail) return;
    confirmMutation.mutate(
      { email: requestedEmail, code: values.code, password: values.password },
      {
        onSuccess: () => navigate({ to: "/login", search: { reset: "success" } }),
        onError: (error) =>
          handleFormApiError(
            error,
            setResetError,
            "Could not reset your password",
            resetErrorFields,
          ),
      },
    );
  };

  const handleResend = useCallback(() => {
    if (!requestedEmail || resendMutation.isPending || resendCooldown > 0) return;
    resendMutation.reset();
    resendMutation.mutate(
      { email: requestedEmail },
      {
        onSuccess: () => {
          setCode("");
          setResetValue("code", "", { shouldValidate: false });
        },
        onError: (error) =>
          handleFormApiError(
            error,
            setResetError,
            "Could not resend your reset code",
            resetErrorFields,
          ),
      },
    );
  }, [requestedEmail, resendCooldown, resendMutation, setResetError, setResetValue]);

  const returnToEmail = useCallback(() => {
    requestMutation.reset();
    resendMutation.reset();
    confirmMutation.reset();
    setRequestedEmail(undefined);
    setCode("");
    setResetValue("code", "", { shouldValidate: false });
    setResetValue("password", "", { shouldValidate: false });
    setResetValue("confirmPassword", "", { shouldValidate: false });
  }, [confirmMutation, requestMutation, resendMutation, setResetValue]);

  const handleCodeChange = useCallback(
    (value: string) => {
      const nextCode = value.replace(/[^A-Za-z0-9]/g, "").slice(0, 6);
      setCode(nextCode);
      setResetValue("code", nextCode, { shouldValidate: true });
    },
    [setResetValue],
  );

  const renderEmailField = useCallback<ControllerProps<z.infer<typeof requestSchema>>["render"]>(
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
            aria-invalid={fieldState.invalid}
            placeholder="you@studio.dev"
          />
        </InputGroup>
        {fieldState.error?.message && <FieldError>{fieldState.error.message}</FieldError>}
      </Field>
    ),
    [],
  );

  const renderPasswordField = useCallback<
    ControllerProps<z.infer<typeof resetFormSchema>>["render"]
  >(
    ({ field, fieldState }) => (
      <Field data-invalid={fieldState.invalid}>
        <FieldLabel htmlFor={field.name}>New password</FieldLabel>
        <PasswordInput
          {...field}
          id={field.name}
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          maxLength={MAX_PASSWORD_LENGTH}
          aria-invalid={fieldState.invalid}
          placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
          {...(assessment && { strengthScore: assessment.score })}
          {...(label && { strengthLabel: label })}
        />
        <FieldDescription>
          {isChecking
            ? "Checking password strength..."
            : assessment && assessment.score < MIN_PASSWORD_SCORE
              ? `Choose a longer or less predictable password.${assessment.feedback ? ` ${assessment.feedback}` : ""}`
              : "Use a longer or less predictable password."}
        </FieldDescription>
        {fieldState.error?.message && <FieldError>{fieldState.error.message}</FieldError>}
      </Field>
    ),
    [assessment, isChecking, label],
  );

  const renderConfirmPasswordField = useCallback<
    ControllerProps<z.infer<typeof resetFormSchema>>["render"]
  >(
    ({ field, fieldState }) => (
      <Field data-invalid={fieldState.invalid}>
        <FieldLabel htmlFor={field.name}>Confirm new password</FieldLabel>
        <PasswordInput
          {...field}
          id={field.name}
          autoComplete="new-password"
          maxLength={MAX_PASSWORD_LENGTH}
          aria-invalid={fieldState.invalid}
          placeholder="Enter your password again"
        />
        {fieldState.error?.message && <FieldError>{fieldState.error.message}</FieldError>}
      </Field>
    ),
    [],
  );

  return (
    <AuthFormTransition>
      <header className="auth-form-heading">
        <h1 className="font-semibold tracking-tight">
          {requestedEmail ? "Choose a new password" : "Reset your password"}
        </h1>
        <p className="text-muted">
          {requestedEmail
            ? `If a password account matches ${requestedEmail}, a reset code has been sent. It expires in 10 minutes.`
            : "Enter the email address associated with your Slate account."}
        </p>
      </header>

      {requestedEmail ? (
        <form onSubmit={handleResetSubmit(onConfirmReset)} noValidate>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="password-reset-code">Email reset code</FieldLabel>
              <InputOTP
                id="password-reset-code"
                maxLength={6}
                value={code}
                onChange={handleCodeChange}
                disabled={confirmMutation.isPending}
                aria-label="Six-character alphanumeric password reset code"
              >
                <InputOTPGroup>
                  {verificationSlots.map((slot, index) => (
                    <InputOTPSlot key={slot} index={index} />
                  ))}
                </InputOTPGroup>
              </InputOTP>
            </Field>

            <Controller name="password" control={resetControl} render={renderPasswordField} />
            <Controller
              name="confirmPassword"
              control={resetControl}
              render={renderConfirmPasswordField}
            />
            <Button
              type="submit"
              className="w-full"
              disabled={!resetIsValid || !meetsMinimum || isChecking || confirmMutation.isPending}
            >
              {confirmMutation.isPending ? "Saving new password..." : "Reset password"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              disabled={resendMutation.isPending || resendCooldown > 0}
              onClick={handleResend}
            >
              {resendMutation.isPending
                ? "Sending another code..."
                : resendCooldown > 0
                  ? `Resend code in ${resendCooldown}s`
                  : "Resend code"}
            </Button>
            {resendMutation.isSuccess && (
              <output aria-live="polite" className="text-mineral text-center text-xs">
                If the reset request is still valid, a new code has been sent.
              </output>
            )}
            <Button type="button" variant="ghost" className="w-full" onClick={returnToEmail}>
              Use a different email
            </Button>
          </FieldGroup>
        </form>
      ) : (
        <form onSubmit={handleRequestSubmit(onRequestReset)} noValidate>
          <FieldGroup>
            <Controller name="email" control={requestControl} render={renderEmailField} />
            <Button
              type="submit"
              className="w-full"
              disabled={!requestIsValid || requestMutation.isPending}
            >
              {requestMutation.isPending ? "Sending reset code..." : "Send reset code"}
            </Button>
          </FieldGroup>
        </form>
      )}

      <p className="text-muted mt-5 text-center text-xs">
        Remember your password?{" "}
        <Link to="/login" className="text-mineral font-medium underline-offset-4 hover:underline">
          Sign in
        </Link>
      </p>
    </AuthFormTransition>
  );
}
