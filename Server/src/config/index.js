require('dotenv').config();

const { z } = require('zod');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  RATE_LIMIT_ENABLED: z.enum(['true', 'false']).default('true'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),

  // Number of reverse proxies in front of this process, or unset when
  // it is exposed directly. Unset is the default so local development
  // and the test suite behave exactly as they always have.
  //
  // A COUNT, deliberately, not `true`. Express's `trust proxy: true`
  // trusts the whole X-Forwarded-For chain, which a client can forge —
  // and since the rate limiter keys on the resulting IP, that would
  // let anyone mint an unlimited number of identities by prepending
  // addresses. express-rate-limit v8 refuses to start in that
  // configuration (ERR_ERL_PERMISSIVE_TRUST_PROXY) for this reason.
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).optional(),
  RENDER_CF_RATE_LIMIT: z.enum(['true', 'false']).default('false'),
  RENDER: z.string().optional(),
  RENDER_SERVICE_TYPE: z.string().optional(),

  // Redis-backed rate limiting. Unset means the in-memory store, so
  // local development and the test suite need no extra service.
  REDIS_URL: z.string().optional(),

  // Limits, tunable without a rebuild so a public demo can be
  // tightened without touching code. The defaults are the values that
  // were previously hardcoded.
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  API_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  RATE_LIMIT_WINDOW_MINUTES: z.coerce.number().int().positive().default(15),

  // Signup has its own bucket, separate from AUTH_RATE_LIMIT_MAX.
  //
  // It used to share it, and the shared budget was what a public demo
  // actually ran out of: provisioning a demo vault spent signup, then
  // kdf-params, then login — three requests from one counter, so a
  // limit of 24 allowed only eight vaults per address per window.
  // Behind a corporate NAT or conference wifi that is a handful of
  // visitors before everyone else is told TOO_MANY_ATTEMPTS.
  //
  // Separating it lets the two be tuned for what they each defend
  // against. AUTH_RATE_LIMIT_MAX slows credential guessing and email
  // enumeration and wants to stay low; this one bounds how many
  // ACCOUNTS one address may create, and is measured in accounts.
  // Twenty per address per fifteen minutes is a number a scanner hits
  // and a room full of people does not.
  //
  // Not unbounded, because signup is the most expensive request the
  // API serves: two 64 MiB Argon2 hardening operations against a
  // 640 MB container limit.
  //
  // TUNING: docker-compose.prod.yml has no `env_file:`, so a variable
  // reaches the container only if its `environment:` map names it. This
  // one is named, as ${SIGNUP_RATE_LIMIT_MAX:-20}: a value in .env.prod
  // takes effect, and unset or empty resolves to the same 20 as the
  // default below. See the commented entry in .env.prod.example.
  SIGNUP_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),

  // Public-demo mode. Off unless explicitly enabled, so nothing here
  // can switch itself on in a real deployment by accident.
  DEMO_MODE: z.enum(['true', 'false']).default('false'),
  DEMO_EMAIL: z.string().email().optional(),
}).refine(
  env => env.RENDER_CF_RATE_LIMIT !== 'true' ||
    (env.RENDER === 'true' && env.RENDER_SERVICE_TYPE === 'web'),
  { path: ['RENDER_CF_RATE_LIMIT'], message: 'Requires a Render web service' }
);

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid configuration:');
  for (const [key, errors] of Object.entries(parsed.error.flatten().fieldErrors)) {
    console.error(`  ${key}: ${errors.join(', ')}`);
  }
  process.exit(1);
}

const config = parsed.data;

// Rate limiting is off in tests so the suite can exercise auth
// endpoints freely.
config.rateLimitEnabled = config.RATE_LIMIT_ENABLED === 'true' && config.NODE_ENV !== 'test';

// Demo mode no longer points at an account. Each visitor provisions
// their own throwaway vault through the ordinary signup path, so
// there is no shared identity for the server to resolve.
//
// DEMO_EMAIL is therefore accepted but unused, and nothing in src/
// reads it. It is no longer passed by docker-compose.prod.yml or
// declared in .env.prod.example either. The schema entry stays only so
// that an older .env.prod, or a container run by hand with the value
// still set, does not need editing: it is optional, and zod strips
// keys the schema does not name, so a stale value cannot fail startup
// whether or not this line is here. Removing it is behaviour-neutral.
config.demoMode = config.DEMO_MODE === 'true';

module.exports = config;