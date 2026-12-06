import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MailProvider } from '../../config/configuration.js';
import { MailService } from './mail.service.js';

describe('MailService with Gmail API', () => {
  const tokenUrl = 'https://oauth2.googleapis.com/token';
  const sendUrl =
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
  const user = 'sender@example.test';
  const recipient = 'recipient@example.test';

  const mailService = () =>
    new MailService(
      new ConfigService({
        mail: {
          provider: MailProvider.GmailApi,
          user,
          gmail: {
            clientId: 'test-client-id',
            clientSecret: 'test-secret',
            refreshToken: 'test-refresh-token',
          },
        },
      }),
    );

  const tokenResponse = (accessToken: string) =>
    Response.json({ access_token: accessToken, expires_in: 3600 });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends both OTP emails as MIME over HTTPS with a shared access token', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url) =>
      url === tokenUrl
        ? tokenResponse('test-access-token')
        : Response.json({ id: 'test-message-id' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const service = mailService();

    await Promise.all([
      service.sendRegisterOtp(recipient, '123456'),
      service.sendForgotPasswordOtp(recipient, '654321'),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [url, tokenRequest] = fetchMock.mock.calls[0];
    expect(url).toBe(tokenUrl);
    expect(tokenRequest?.method).toBe('POST');
    expect(Object.fromEntries(tokenRequest?.body as URLSearchParams)).toEqual({
      client_id: 'test-client-id',
      client_secret: 'test-secret',
      refresh_token: 'test-refresh-token',
      grant_type: 'refresh_token',
    });

    const messages = fetchMock.mock.calls.slice(1).map(([url, request]) => {
      expect(url).toBe(sendUrl);
      expect(request?.method).toBe('POST');
      expect(request?.headers).toMatchObject({
        Authorization: 'Bearer test-access-token',
      });
      const { raw } = JSON.parse(request?.body as string) as { raw: string };
      expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);

      const mime = Buffer.from(raw, 'base64url').toString('utf8');
      expect(mime).toContain(`From: OpenAid Platform <${user}>\r\n`);
      expect(mime).toContain(`To: ${recipient}\r\n`);
      expect(mime).toContain('Content-Type: text/html; charset=utf-8');
      return mime;
    });
    expect(messages.some((mime) => mime.includes('123456'))).toBe(true);
    expect(messages.some((mime) => mime.includes('654321'))).toBe(true);
  });

  it('reports send rejection and refreshes the rejected token on the next request', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(tokenResponse('rejected-token'))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(tokenResponse('fresh-token'))
      .mockResolvedValueOnce(Response.json({ id: 'test-message-id' }));
    vi.stubGlobal('fetch', fetchMock);
    const service = mailService();

    await expect(service.sendRegisterOtp(recipient, '123456')).rejects.toThrow(
      'Gmail API send failed (HTTP 401)',
    );
    await expect(
      service.sendRegisterOtp(recipient, '654321'),
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenNthCalledWith(3, tokenUrl, expect.anything());
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      sendUrl,
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer fresh-token',
        }),
      }),
    );
  });
});
