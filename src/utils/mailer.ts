import nodemailer, { type Transporter } from 'nodemailer';

/**
 * Shared Gmail transporter, configured from EMAIL_USER / EMAIL_PASS
 * (the same credentials used for verification emails).
 * `mailer` is null when the credentials are not set.
 */
export const mailer: Transporter | null =
  process.env.EMAIL_USER && process.env.EMAIL_PASS
    ? nodemailer.createTransport({
        service: 'gmail',
        auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
      })
    : null;

export const mailFrom = `"Unyva" <${process.env.EMAIL_USER ?? ''}>`;
