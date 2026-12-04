import { applyDecorators, type INestApplication } from '@nestjs/common';
import { ApiBody, ApiResponse, DocumentBuilder, SwaggerModule, type OpenAPIObject, type SchemaObject } from '@nestjs/swagger';
import { z, type ZodType } from 'zod';

export const API_PREFIX = 'api/v1';

/** Zod is the single source of truth for request/response shapes (ADR-007); this converts it for OpenAPI. */
export function zodSchema(schema: ZodType): SchemaObject {
  // @nestjs/swagger emits OpenAPI 3.0, so schemas use the OpenAPI 3.0 dialect.
  const json = z.toJSONSchema(schema, { target: 'openapi-3.0', io: 'input', unrepresentable: 'any' });
  const { $schema: _ignored, ...rest } = json as Record<string, unknown>;
  return rest;
}

export const problemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  code: z.string(),
  requestId: z.string().optional(),
  errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
});

export const ApiZodBody = (schema: ZodType) => ApiBody({ schema: zodSchema(schema) });

export const ApiZodResponse = (status: number, schema: ZodType, description = 'OK') =>
  ApiResponse({ status, description, schema: zodSchema(schema) });

/** Standard error responses documented on every route. */
export const ApiProblems = (...statuses: number[]) =>
  applyDecorators(
    ...statuses.map((s) =>
      ApiResponse({ status: s, description: 'RFC 9457 problem details', content: { 'application/problem+json': { schema: zodSchema(problemSchema) } } }),
    ),
  );

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('LSC Livestream Commerce Platform API')
    .setDescription('Generated from code (ADR-007). Conventions: docs/API_SPECIFICATION.md. Money values are decimal strings of whole VND.')
    .setVersion('1.0.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'bearer')
    .addSecurityRequirements('bearer')
    .build();
  return SwaggerModule.createDocument(app, config, { deepScanRoutes: true });
}
