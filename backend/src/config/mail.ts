import nodemailer from 'nodemailer';
import SMTPTransport from 'nodemailer/lib/smtp-transport';
import dotenv from 'dotenv';
import { logger } from '@/utils/logger';

dotenv.config();

const SMTP_HOST = process.env.SMTP_HOST ?? '';
const SMTP_PORT = Number(process.env.SMTP_PORT ?? '587');
const MAIL_USER = process.env.MAIL_USER ?? '';
const MAIL_PASSWORD = process.env.MAIL_PASSWORD ?? '';

/**
 * Fuera de producción no sale ningún email real: el .env local suele tener las mismas
 * credenciales que producción, y una prueba terminaría en el correo de un cliente.
 * Para probar envíos reales en desarrollo, definir MAIL_ENVIO_REAL=true.
 */
export const envioReal = process.env.NODE_ENV === 'production' || process.env.MAIL_ENVIO_REAL === 'true';

const transportOptions: SMTPTransport.Options = {
  host: SMTP_HOST,
  port: SMTP_PORT,
  secure: SMTP_PORT === 465,
  auth: MAIL_USER && MAIL_PASSWORD ? { user: MAIL_USER, pass: MAIL_PASSWORD } : undefined,
};

const smtp = nodemailer.createTransport(transportOptions);

export const transporter = envioReal
  ? smtp
  : {
      async sendMail(mail: { subject?: string; [k: string]: unknown }) {
        logger.info(`[mail] Sin envío real (NODE_ENV=${process.env.NODE_ENV ?? 'sin definir'}): "${mail.subject}"`);
        return { messageId: 'sin-envio-real', accepted: [], rejected: [] };
      },
    };
