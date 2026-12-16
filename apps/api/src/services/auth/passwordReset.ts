import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type {
  ConfirmPasswordResetInput,
  PasswordResetRequestInput,
  ResendPasswordResetInput,
  ResendPasswordResetResponse,
} from "@slate/shared";
import { env } from "#/env";
import { hashPassword } from "#/lib/auth";
import { sendPasswordResetCode } from "#/lib/email";
import { HttpError } from "#/lib/httpErrors";
import { UserModel } from "#/models/user";

const RESET_TTL_MS = 10 * 60 * 1_000;
const RESEND_INTERVAL_MS = 60 * 1_000;
const RESET_ATTEMPT_WINDOW_MS = 15 * 60 * 1_000;
const MAX_RESET_ATTEMPTS = 5;
const RESET_CODE_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const RESET_USER_FIELDS =
  "+passwordHash +passwordResetCodeHash +passwordResetExpiresAt +passwordResetAttempts +passwordResetAttemptsResetAt +passwordResetResendAt";

function hashResetCode(challengeId: string, code: string) {
  return createHmac("sha256", env.EMAIL_VERIFICATION_SECRET)
    .update(`password-reset:${challengeId}:${code}`)
    .digest("hex");
}

function issueResetCode(challengeId = randomBytes(24).toString("base64url")) {
  const code = Array.from({ length: 6 }, () =>
    RESET_CODE_ALPHABET.charAt(randomInt(RESET_CODE_ALPHABET.length)),
  ).join("");
  const expiresAt = new Date(Date.now() + RESET_TTL_MS);
  return { challengeId, code, expiresAt, codeHash: hashResetCode(challengeId, code) };
}

function matchesResetCode(challengeId: string, code: string, storedHash: string) {
  const candidate = Buffer.from(hashResetCode(challengeId, code), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return candidate.length === stored.length && timingSafeEqual(candidate, stored);
}

export async function requestPasswordReset(
  input: PasswordResetRequestInput,
): Promise<ResendPasswordResetResponse> {
  const resendAt = new Date(Date.now() + RESEND_INTERVAL_MS);
  const user = await UserModel.findOne({ email: input.email }).select(
    "+passwordHash +passwordResetAttempts +passwordResetAttemptsResetAt +passwordResetResendAt",
  );

  if (user?.passwordHash && user.emailVerifiedAt) {
    const now = new Date();
    if (user.passwordResetResendAt && user.passwordResetResendAt > now) {
      return { resendAvailableAt: resendAt.toISOString() };
    }

    const reset = issueResetCode();
    const resetAttempts =
      !user.passwordResetAttemptsResetAt || user.passwordResetAttemptsResetAt <= now;
    const attemptsResetAt = resetAttempts
      ? new Date(now.getTime() + RESET_ATTEMPT_WINDOW_MS)
      : user.passwordResetAttemptsResetAt;

    const updated = await UserModel.findOneAndUpdate(
      {
        _id: user._id,
        passwordHash: { $exists: true },
        emailVerifiedAt: { $ne: null },
        $or: [{ passwordResetResendAt: null }, { passwordResetResendAt: { $lte: now } }],
      },
      {
        $set: {
          passwordResetChallengeId: reset.challengeId,
          passwordResetCodeHash: reset.codeHash,
          passwordResetExpiresAt: reset.expiresAt,
          passwordResetResendAt: resendAt,
          ...(resetAttempts && { passwordResetAttempts: 0 }),
          passwordResetAttemptsResetAt: attemptsResetAt,
        },
      },
      { returnDocument: "after" },
    );
    if (updated) await sendPasswordResetCode(updated.email, reset.code);
  }

  return { resendAvailableAt: resendAt.toISOString() };
}

export async function resendPasswordResetCode(
  input: ResendPasswordResetInput,
): Promise<ResendPasswordResetResponse> {
  const resendAt = new Date(Date.now() + RESEND_INTERVAL_MS);
  const user = await UserModel.findOne({ email: input.email }).select(
    "+passwordHash +passwordResetChallengeId +passwordResetResendAt",
  );

  if (!user?.passwordHash || !user.emailVerifiedAt || !user.passwordResetChallengeId) {
    return { resendAvailableAt: resendAt.toISOString() };
  }

  if (user.passwordResetResendAt && user.passwordResetResendAt > new Date()) {
    return { resendAvailableAt: resendAt.toISOString() };
  }

  const reset = issueResetCode(user.passwordResetChallengeId);
  const updated = await UserModel.findOneAndUpdate(
    {
      _id: user._id,
      passwordResetChallengeId: user.passwordResetChallengeId,
      passwordResetResendAt: { $lte: new Date() },
    },
    {
      $set: {
        passwordResetCodeHash: reset.codeHash,
        passwordResetExpiresAt: reset.expiresAt,
        passwordResetResendAt: resendAt,
      },
    },
    { returnDocument: "after" },
  );
  if (!updated) return { resendAvailableAt: resendAt.toISOString() };

  await sendPasswordResetCode(updated.email, reset.code);
  return { resendAvailableAt: resendAt.toISOString() };
}

export async function confirmPasswordReset(input: ConfirmPasswordResetInput) {
  const user = await UserModel.findOne({
    email: input.email,
  }).select(RESET_USER_FIELDS);
  const now = new Date();

  if (
    !user?.passwordHash ||
    !user.emailVerifiedAt ||
    !user.passwordResetChallengeId ||
    !user.passwordResetCodeHash ||
    !user.passwordResetExpiresAt ||
    user.passwordResetExpiresAt <= now
  ) {
    throw new HttpError(400, "This reset code is invalid or expired");
  }
  const challengeId = user.passwordResetChallengeId;

  if (user.passwordResetAttemptsResetAt && user.passwordResetAttemptsResetAt <= now) {
    const resetAt = new Date(now.getTime() + RESET_ATTEMPT_WINDOW_MS);
    await UserModel.updateOne(
      {
        _id: user._id,
        passwordResetChallengeId: challengeId,
        passwordResetAttemptsResetAt: user.passwordResetAttemptsResetAt,
      },
      { $set: { passwordResetAttempts: 0, passwordResetAttemptsResetAt: resetAt } },
    );
    user.passwordResetAttempts = 0;
  }

  if ((user.passwordResetAttempts ?? 0) >= MAX_RESET_ATTEMPTS) {
    throw new HttpError(400, "This reset code is invalid or expired");
  }

  if (!matchesResetCode(challengeId, input.code, user.passwordResetCodeHash)) {
    await UserModel.updateOne(
      {
        _id: user._id,
        passwordResetChallengeId: challengeId,
        passwordResetAttempts: { $lt: MAX_RESET_ATTEMPTS },
      },
      { $inc: { passwordResetAttempts: 1 } },
    );
    throw new HttpError(400, "This reset code is invalid or expired");
  }

  const passwordHash = await hashPassword(input.password);
  const updated = await UserModel.findOneAndUpdate(
    {
      _id: user._id,
      passwordResetChallengeId: challengeId,
      passwordResetCodeHash: user.passwordResetCodeHash,
      passwordResetExpiresAt: { $gt: new Date() },
      passwordResetAttempts: { $lt: MAX_RESET_ATTEMPTS },
      emailVerifiedAt: { $ne: null },
      passwordHash: { $exists: true },
    },
    {
      $set: {
        passwordHash,
        refreshTokenHash: null,
        passwordResetChallengeId: null,
        passwordResetCodeHash: null,
        passwordResetExpiresAt: null,
        passwordResetAttempts: 0,
        passwordResetAttemptsResetAt: null,
        passwordResetResendAt: null,
      },
    },
  );
  if (!updated) throw new HttpError(400, "This reset code is invalid or expired");

  return updated._id.toString();
}
