// Outgoing SMS and email. Login codes go by SMS through 2Factor once TWOFACTOR_API_KEY is set (India
// also needs the shop's DLT registration and an approved template). Without it they print in dev and are
// refused in production. shortcut: email has no provider yet.
import { config } from '../config.ts';
import { AppError } from './http.ts';

/** The login-code sender for this server: 2Factor when configured, else the dev printer. */
export const smsSender = () => (config.sms.twoFactorKey ? twoFactorSender(config.sms.twoFactorKey, config.sms.template) : devOtpSender);

/**
 * Sends our own code through 2Factor's OTP API (2factor.in): GET /API/V1/{key}/SMS/{phone}/{code}/{template},
 * answered with {"Status":"Success","Details":"<session id>"}. The template is the DLT-approved one named in
 * the 2Factor dashboard; without one, 2Factor uses its default. The key is part of the address, so the
 * address is never logged; only 2Factor's status and reason are.
 */
export function twoFactorSender(apiKey: string, template = '') {
  return async (phone: string, code: string) => {
    const to = phone.replace(/^\+/, ''); // 91XXXXXXXXXX
    const url = `https://2factor.in/API/V1/${encodeURIComponent(apiKey)}/SMS/${to}/${code}${template ? `/${encodeURIComponent(template)}` : ''}`;
    const failed = (provider: object) => Object.assign(
      new AppError(503, 'SMS_UNAVAILABLE', 'Couldn’t send the code just now. Please try again in a minute.'), { provider });
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    } catch (e) {
      throw failed({ reason: (e as Error).name });
    }
    const body = await res.json().catch(() => ({})) as { Status?: string; Details?: string };
    if (!res.ok || body.Status !== 'Success') throw failed({ status: res.status, reason: body.Details });
  };
}

/** Whether this server can really send email (Brevo set up). */
export const emailReady = () => !!(config.email.brevoKey && config.email.from);
/** The email sender for this server: Brevo when configured, else the dev printer. */
export const emailSender = () => (emailReady() ? brevoEmailSender(config.email.brevoKey, config.email.from, config.email.fromName) : devEmailSender);

/**
 * Sends through Brevo's transactional email API (POST api.brevo.com/v3/smtp/email, free for 300 a day),
 * answered with 201 and a message id. The sender address must be one verified in Brevo (Senders). The key
 * travels in a header and is never logged; only Brevo's status and reason are.
 */
export function brevoEmailSender(apiKey: string, from: string, fromName = '') {
  return async (to: string, subject: string, text: string) => {
    const failed = (provider: object) => Object.assign(
      new AppError(503, 'EMAIL_UNAVAILABLE', 'Couldn’t send the email just now. Please try again in a minute.'), { provider });
    let res: Response;
    try {
      res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST', signal: AbortSignal.timeout(10_000),
        headers: { 'api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sender: { email: from, ...(fromName ? { name: fromName } : {}) }, to: [{ email: to }], subject, textContent: text }),
      });
    } catch (e) {
      throw failed({ reason: (e as Error).name });
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { code?: string; message?: string };
      throw failed({ status: res.status, reason: body.code ?? body.message });
    }
  };
}

export async function devOtpSender(phone: string, code: string) {
  if (config.production) throw new AppError(503, 'SMS_UNAVAILABLE', 'SMS sending is not configured');
  console.log(`[dev] OTP for ${phone}: ${code}`);
}

export async function devEmailSender(to: string, subject: string, text: string) {
  if (config.production) throw new AppError(503, 'EMAIL_UNAVAILABLE', 'Email sending is not configured');
  console.log(`[dev] email to ${to}: ${subject}\n${text}`);
}
