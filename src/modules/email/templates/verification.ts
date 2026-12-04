import type { LocaleCode } from '../../../i18n/index.js';
import type { VerificationPurpose } from '../service.js';

const copy = {
  en: {
    LOGIN_VERIFY: {
      subject: 'Your LOKKA login verification code',
      preheader: 'Use this code to securely continue to your LOKKA account.',
      eyebrow: 'Account security',
      heading: 'Verify your sign-in',
      body: 'Use the verification code below to continue to your LOKKA account.',
      ignore:
        'If you did not attempt to sign in to LOKKA, you can safely ignore this email.',
    },
    REGISTER_VERIFY: {
      subject: 'Verify your LOKKA email',
      preheader:
        'Use this code to verify your email address and finish creating your LOKKA account.',
      eyebrow: 'Email verification',
      heading: 'Verify your email',
      body: 'Use the verification code below to verify your email address and continue creating your LOKKA account.',
      ignore:
        'If you did not create a LOKKA account, you can safely ignore this email.',
    },
    expiry: (minutes: number) => `This code expires in ${minutes} minutes.`,
    security: 'For your security, never share this code with anyone.',
    channels:
      'LOKKA will never ask you for this code by phone, chat, or social media.',
    brand: 'Fashion & Batik from Indonesia',
    automated: 'This is an automated security email.',
  },
  id: {
    LOGIN_VERIFY: {
      subject: 'Kode verifikasi login LOKKA',
      preheader:
        'Gunakan kode ini untuk melanjutkan masuk ke akun LOKKA Anda dengan aman.',
      eyebrow: 'Keamanan akun',
      heading: 'Verifikasi login Anda',
      body: 'Gunakan kode verifikasi berikut untuk melanjutkan masuk ke akun LOKKA Anda.',
      ignore:
        'Jika Anda tidak mencoba masuk ke LOKKA, Anda dapat mengabaikan email ini.',
    },
    REGISTER_VERIFY: {
      subject: 'Verifikasi email LOKKA Anda',
      preheader:
        'Gunakan kode ini untuk memverifikasi email dan menyelesaikan pembuatan akun LOKKA.',
      eyebrow: 'Verifikasi email',
      heading: 'Verifikasi email Anda',
      body: 'Gunakan kode verifikasi berikut untuk memverifikasi alamat email dan melanjutkan pembuatan akun LOKKA Anda.',
      ignore:
        'Jika Anda tidak membuat akun LOKKA, Anda dapat mengabaikan email ini.',
    },
    expiry: (minutes: number) => `Kode ini berlaku selama ${minutes} menit.`,
    security:
      'Demi keamanan, jangan pernah membagikan kode ini kepada siapa pun.',
    channels:
      'LOKKA tidak akan pernah meminta kode ini melalui telepon, chat, atau media sosial.',
    brand: 'Busana & Batik dari Indonesia',
    automated: 'Ini adalah email keamanan otomatis.',
  },
};

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function verificationEmail({
  locale,
  purpose,
  code,
  expiryMinutes,
}: {
  locale: LocaleCode;
  purpose: VerificationPurpose;
  code: string;
  expiryMinutes: number;
}) {
  const lang = locale === 'id' ? 'id' : 'en';
  const { expiry, security, channels, brand, automated } = copy[lang];
  const { subject, preheader, eyebrow, heading, body, ignore } =
    copy[lang][purpose];
  const expires = expiry(expiryMinutes);
  const grouped = /^\d{6}$/.test(code);
  const codeText = grouped ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
  // Keep all six digits adjacent in the HTML text so a copied code can be pasted as-is.
  const codeHtml = grouped
    ? `<span style="padding-right:0.28em">${escapeHtml(code.slice(0, 3))}</span>${escapeHtml(code.slice(3))}`
    : escapeHtml(code);
  const text = [
    `LOKKA\n${eyebrow}`,
    heading,
    body,
    codeText,
    expires,
    `${security}\n${channels}`,
    ignore,
    `LOKKA\n${brand}\nhttps://lokka.id\n${automated}`,
  ].join('\n\n');

  const html = `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f4f0eb;color:#292520;font-family:Arial,sans-serif">
  <div aria-hidden="true" style="display:none;visibility:hidden;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(preheader)}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f0eb">
    <tr><td align="center" style="padding:20px">
      <!--[if mso]><table role="presentation" width="600" cellspacing="0" cellpadding="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#fff;border:1px solid #ded5cc;text-align:left">
        <tr><td style="padding:24px;border-bottom:1px solid #ded5cc">
          <p style="margin:0;font:700 27px Georgia,serif;letter-spacing:0.07em;color:#292520">LOKKA</p>
        </td></tr>
        <tr><td style="padding:24px;color:#292520;font-size:15px;line-height:1.55">
          <p style="margin:0 0 8px;font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#634d3f">${escapeHtml(eyebrow)}</p>
          <h1 style="margin:0 0 12px;font:400 30px/1.16 Georgia,serif">${escapeHtml(heading)}</h1>
          <p style="margin:0 0 20px">${escapeHtml(body)}</p>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f0eb;border:1px solid #ded5cc">
            <tr><td align="center" style="padding:24px 12px;color:#292520">
              <p style="margin:0;font-size:34px;line-height:1.2;font-weight:600;letter-spacing:0.18em;font-variant-numeric:tabular-nums;overflow-wrap:anywhere">${codeHtml}</p>
            </td></tr>
          </table>
          <p style="margin:12px 0 22px;font-weight:700">${escapeHtml(expires)}</p>
          <p style="margin:0 0 14px"><strong>${escapeHtml(security)}</strong><br>${escapeHtml(channels)}</p>
          <p style="margin:0">${escapeHtml(ignore)}</p>
        </td></tr>
        <tr><td style="padding:20px 24px;border-top:1px solid #ded5cc;color:#564b42;font-size:13px;line-height:1.55">
          <p style="margin:0 0 8px"><strong>LOKKA</strong><br>${escapeHtml(brand)}<br><a href="https://lokka.id" style="color:#4d3729;text-decoration:underline">lokka.id</a></p>
          <p style="margin:0">${escapeHtml(automated)}</p>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`;

  return { subject, preheader, text, html };
}
