export type EmailConfig =
  | { provider: 'console' }
  | {
      provider: 'smtp';
      host: string;
      port: number;
      secure: boolean;
      user: string;
      password: string;
      from: { name: string; address: string };
    };

export class EmailConfigurationError extends Error {}

export function readEmailConfig(
  source: NodeJS.ProcessEnv,
  nodeEnv: string,
): EmailConfig {
  const provider =
    source.EMAIL_PROVIDER ?? (nodeEnv === 'production' ? 'smtp' : 'console');
  if (provider === 'console') {
    if (nodeEnv === 'production')
      throw new EmailConfigurationError(
        'EMAIL_PROVIDER=console is only allowed in development or test.',
      );
    return { provider };
  }
  if (provider !== 'smtp')
    throw new EmailConfigurationError('Invalid EMAIL_PROVIDER');

  function required(key: string) {
    const value = source[key];
    if (!value?.trim())
      throw new EmailConfigurationError(`SMTP email requires ${key}.`);
    return value;
  }
  const host = required('SMTP_HOST').trim();
  if (!/^[a-z0-9.:-]+$/i.test(host))
    throw new EmailConfigurationError('Invalid SMTP_HOST');
  const port = Number(source.SMTP_PORT ?? '587');
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new EmailConfigurationError('Invalid SMTP_PORT');
  const secure = source.SMTP_SECURE ?? 'false';
  if (secure !== 'true' && secure !== 'false')
    throw new EmailConfigurationError('Invalid SMTP_SECURE');
  const address = required('EMAIL_FROM_ADDRESS').trim();
  const name = source.EMAIL_FROM_NAME?.trim() || 'LOKKA';
  if (!/^[^\s@<>,;"\\]+@[^\s@<>,;"\\]+\.[^\s@<>,;"\\]+$/.test(address))
    throw new EmailConfigurationError('Invalid EMAIL_FROM_ADDRESS');
  if (/[\r\n]/.test(name))
    throw new EmailConfigurationError('Invalid EMAIL_FROM_NAME');
  return {
    provider,
    host,
    port,
    secure: secure === 'true',
    user: required('SMTP_USER'),
    password: required('SMTP_PASSWORD'),
    from: { name, address },
  };
}
