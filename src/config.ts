export interface Config {
  port: number;
  baseUrl: string;
  production: boolean;
  demo: boolean;
  dbPath: string;
  trustProxy: number;
  sessionIdleMinutes: number;
  sessionAbsoluteHours: number;
  activeCheckMinutes: number;
  pcoGraceMinutes: number;
  requiredMembership: string;
  noteCategory: string;
  tzOffsetMinutes: number;
  bootstrapAdminPcoId: string;
}

const num = (v: string | undefined, fallback: number): number => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) ? n : fallback;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const demo = env.DEMO_MODE === undefined ? !production : env.DEMO_MODE === 'true';
  const baseUrl = env.BASE_URL ?? 'http://localhost:3000';
  return {
    port: num(env.PORT, 3000),
    baseUrl,
    production,
    demo,
    dbPath: env.DB_PATH ?? './data/prayer-team.db',
    trustProxy: num(env.TRUST_PROXY, 0),
    sessionIdleMinutes: num(env.SESSION_IDLE_MINUTES, 60),
    sessionAbsoluteHours: num(env.SESSION_ABSOLUTE_HOURS, 12),
    activeCheckMinutes: num(env.ACTIVE_CHECK_MINUTES, 60),
    pcoGraceMinutes: num(env.PCO_GRACE_MINUTES, 30),
    requiredMembership: env.REQUIRED_MEMBERSHIP ?? 'Member',
    noteCategory: env.NOTE_CATEGORY ?? 'Prayer Requests (Gilbert)',
    tzOffsetMinutes: num(env.TZ_OFFSET_MINUTES, -420),
    bootstrapAdminPcoId: env.BOOTSTRAP_ADMIN_PCO_ID ?? '',
  };
}
