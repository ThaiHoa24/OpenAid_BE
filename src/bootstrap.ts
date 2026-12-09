import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { createValidationPipe } from './common/pipes/index.js';
import { AllExceptionsFilter } from './common/filters/index.js';
import {
  LoggingInterceptor,
  TransformInterceptor,
} from './common/interceptors/index.js';

/** Shared HTTP setup for main.ts and smoke tests. */
export function configureApplication(
  app: INestApplication,
  swagger = process.env.NODE_ENV !== 'production',
) {
  const rawOrigins = process.env.FRONTEND_URL ?? 'http://localhost:3000';
  const origins = rawOrigins
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.enableCors({
    origin: origins.length === 1 ? origins[0] : origins,
    credentials: true,
    maxAge: 600,
  });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalInterceptors(
    new LoggingInterceptor(),
    new TransformInterceptor(),
  );
  app.useGlobalPipes(createValidationPipe());
  app.enableShutdownHooks();

  if (swagger) {
    const config = new DocumentBuilder()
      .setTitle('OpenAid API')
      .setDescription(
        'OpenAid Material Donation, Volunteer Coordination, and Transparency API.',
      )
      .setVersion('1.0.0')
      .addBearerAuth(
        { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        'JWT-auth',
      )
      .build();
    SwaggerModule.setup(
      'api/docs',
      app,
      SwaggerModule.createDocument(app, config),
    );
  }
}
