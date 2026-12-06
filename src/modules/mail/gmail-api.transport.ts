import * as nodemailer from 'nodemailer';

export interface GmailCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export class GmailApiTransport {
  private readonly composer = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'windows',
  });
  private accessToken?: { value: string; expiresAt: number };
  private refreshInFlight?: Promise<string>;

  constructor(private readonly credentials: GmailCredentials) {}

  async sendMail(mail: {
    from: string;
    to: string;
    subject: string;
    html: string;
  }): Promise<void> {
    const { message } = await this.composer.sendMail(mail);
    if (!Buffer.isBuffer(message)) {
      throw new Error('Could not compose a MIME message for Gmail API');
    }

    const accessToken = await this.getAccessToken();
    const response = await fetch(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw: message.toString('base64url') }),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      },
    );
    await response.body?.cancel().catch(() => undefined);

    if (response.status === 401 && this.accessToken?.value === accessToken) {
      this.accessToken = undefined;
    }
    if (!response.ok) {
      throw new Error(`Gmail API send failed (HTTP ${response.status})`);
    }
  }

  private async getAccessToken(): Promise<string> {
    if (this.accessToken && Date.now() < this.accessToken.expiresAt) {
      return this.accessToken.value;
    }

    this.refreshInFlight ??= this.refreshAccessToken().finally(() => {
      this.refreshInFlight = undefined;
    });
    return this.refreshInFlight;
  }

  private async refreshAccessToken(): Promise<string> {
    const { clientId, clientSecret, refreshToken } = this.credentials;
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(
        `Google OAuth token refresh failed (HTTP ${response.status})`,
      );
    }

    const { access_token, expires_in } = (await response.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!access_token || !expires_in) {
      throw new Error('Google OAuth returned incomplete access token data');
    }

    this.accessToken = {
      value: access_token,
      expiresAt: Date.now() + (expires_in - 60) * 1_000,
    };
    return access_token;
  }
}
