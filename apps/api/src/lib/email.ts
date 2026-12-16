import { readFileSync } from "node:fs";
import Handlebars from "handlebars";
import nodemailer from "nodemailer";
import { mailConfig } from "#/env";

const verificationTemplate = Handlebars.compile(
  // Read the same template from source in development and copied build output in production.
  readFileSync(new URL("../email-templates/verification-code.hbs", import.meta.url), "utf8"),
);
const passwordResetTemplate = Handlebars.compile(
  readFileSync(new URL("../email-templates/password-reset-code.hbs", import.meta.url), "utf8"),
);
const slateInvitationTemplate = Handlebars.compile(
  readFileSync(new URL("../email-templates/slate-invitation.hbs", import.meta.url), "utf8"),
);

function createMailTransport() {
  if (mailConfig.MAIL_TRANSPORT === "gmail") {
    return {
      transporter: nodemailer.createTransport({
        service: "gmail",
        pool: true,
        auth: {
          user: mailConfig.GMAIL_USER,
          pass: mailConfig.GMAIL_APP_PASSWORD,
        },
      }),
      fromAddress: mailConfig.GMAIL_USER,
    };
  }

  return {
    transporter: nodemailer.createTransport({
      host: mailConfig.SMTP_HOST,
      port: mailConfig.SMTP_PORT,
      secure: mailConfig.SMTP_SECURE,
      requireTLS: !mailConfig.SMTP_SECURE,
      pool: true,
      auth: {
        user: mailConfig.SMTP_USER,
        pass: mailConfig.SMTP_PASSWORD,
      },
    }),
    fromAddress: mailConfig.SMTP_FROM,
  };
}

const { transporter, fromAddress } = createMailTransport();

export async function sendVerificationCode(email: string, code: string) {
  // Send both HTML and plain text so the code is readable in any email app.
  await transporter.sendMail({
    from: { name: "Slate", address: fromAddress },
    to: email,
    subject: "Your Slate verification code",
    text: `Your six-character Slate verification code is ${code}. Enter it exactly as shown. It expires in 10 minutes. If you didn't request this, you can ignore this email.`,
    html: verificationTemplate({ email, code }),
  });
}

export async function sendPasswordResetCode(email: string, code: string) {
  await transporter.sendMail({
    from: { name: "Slate", address: fromAddress },
    to: email,
    subject: "Your Slate password reset code",
    text: `Your six-character Slate password reset code is ${code}. Enter it exactly as shown. It expires in 10 minutes. If you didn't request this, you can ignore this email.`,
    html: passwordResetTemplate({ email, code }),
  });
}

export async function sendSlateInvitation(
  email: string,
  slateTitle: string,
  invitationUrl: string,
  inviterName: string,
  role: "editor" | "viewer",
) {
  const permission = role === "editor" ? "edit" : "view";
  const roleLabel = role === "editor" ? "Can edit" : "Can view only";
  await transporter.sendMail({
    from: { name: "Slate", address: fromAddress },
    to: email,
    subject: `${inviterName} invited you to ${slateTitle} on Slate`,
    text: `${inviterName} invited you to ${permission} "${slateTitle}" on Slate. Review the invitation: ${invitationUrl}. This invitation expires in seven days.`,
    html: slateInvitationTemplate({
      slateTitle,
      invitationUrl,
      inviterName,
      permission,
      roleLabel,
    }),
  });
}
