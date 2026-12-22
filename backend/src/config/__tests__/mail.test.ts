import nodemailer from 'nodemailer';

jest.mock('nodemailer', () => ({ createTransport: jest.fn(() => ({ sendMail: jest.fn() })) }));

const cargar = (env: Record<string, string | undefined>) => {
  const antes = { ...process.env };
  Object.assign(process.env, env);
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
  let mod: typeof import('@/config/mail');
  jest.isolateModules(() => {
    mod = require('@/config/mail');
  });
  process.env = antes;
  return mod!;
};

describe('transporter de email', () => {
  const smtp = () => (nodemailer.createTransport as jest.Mock).mock.results.at(-1)!.value;

  it.each(['development', 'test', undefined])('con NODE_ENV=%s no usa el SMTP real', async (NODE_ENV) => {
    const { transporter, envioReal } = cargar({ NODE_ENV, MAIL_ENVIO_REAL: undefined });
    await transporter.sendMail({ to: 'cliente@real.com', subject: 'Hola' });
    expect(envioReal).toBe(false);
    expect(smtp().sendMail).not.toHaveBeenCalled();
  });

  it('en producción envía por SMTP', () => {
    const { transporter } = cargar({ NODE_ENV: 'production' });
    expect(transporter).toBe(smtp());
  });

  it('en desarrollo solo envía si se pide explícitamente', () => {
    expect(cargar({ NODE_ENV: 'development', MAIL_ENVIO_REAL: 'true' }).envioReal).toBe(true);
  });
});
