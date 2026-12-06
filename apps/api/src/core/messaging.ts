// Outgoing SMS and email. shortcut: no providers yet; these print in dev and refuse in production.
// Plug a provider in here before going live (SMS also needs DLT registration in India).
import { config } from '../config.ts';
import { AppError } from './http.ts';

export async function devOtpSender(phone: string, code: string) {
  if (config.production) throw new AppError(503, 'SMS_UNAVAILABLE', 'SMS sending is not configured');
  console.log(`[dev] OTP for ${phone}: ${code}`);
}

export async function devEmailSender(to: string, subject: string, text: string) {
  if (config.production) throw new AppError(503, 'EMAIL_UNAVAILABLE', 'Email sending is not configured');
  console.log(`[dev] email to ${to}: ${subject}\n${text}`);
}
