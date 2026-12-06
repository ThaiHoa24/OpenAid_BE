export enum MailProvider {
  Smtp = 'smtp',
  GmailApi = 'gmail-api',
}

export default () => ({
  port: parseInt(process.env.PORT ?? '3001', 10),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  database: {
    url: process.env.DATABASE_URL,
  },
  jwt: {
    secret: process.env.JWT_SECRET ?? '',
    expiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
  },
  frontendUrl: process.env.FRONTEND_URL ?? 'http://localhost:3000',
  mail: {
    provider: process.env.MAIL_PROVIDER ?? MailProvider.Smtp,
    host: process.env.MAIL_HOST ?? 'smtp.gmail.com',
    port: parseInt(process.env.MAIL_PORT ?? '587', 10),
    user: process.env.MAIL_USER ?? '',
    pass: process.env.MAIL_PASS ?? '',
    from:
      process.env.MAIL_FROM ??
      (process.env.MAIL_PROVIDER === MailProvider.GmailApi
        ? undefined
        : 'OpenAid Platform <no-reply@openaid.org>'),
    gmail: {
      clientId: process.env.GMAIL_CLIENT_ID ?? '',
      clientSecret: process.env.GMAIL_CLIENT_SECRET ?? '',
      refreshToken: process.env.GMAIL_REFRESH_TOKEN ?? '',
    },
  },
  ai: {
    geminiApiKey: process.env.GEMINI_API_KEY ?? '',
    geminiModel: process.env.GEMINI_MODEL ?? 'gemini-2.5-flash',
  },
});
