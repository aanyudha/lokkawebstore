import 'dotenv/config';
import { EmailConfigurationError, readEmailConfig } from './config.js';
import { SmtpEmailProvider } from './providers.js';

try {
  const config = readEmailConfig(
    process.env,
    process.env.NODE_ENV ?? 'production',
  );
  if (config.provider !== 'smtp')
    throw new EmailConfigurationError(
      'SMTP diagnostics require EMAIL_PROVIDER=smtp.',
    );
  const smtp = new SmtpEmailProvider(
    config,
    undefined,
    (_level, fields, message) => {
      console.info(JSON.stringify({ message, ...fields }));
    },
  );
  if (!(await smtp.verify())) process.exitCode = 1;
} catch (error) {
  console.error(
    error instanceof EmailConfigurationError
      ? error.message
      : 'SMTP diagnostics failed.',
  );
  process.exitCode = 1;
}
