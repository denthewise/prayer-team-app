import type { Config } from './config.js';
import type { Db, Role, UserRow } from './db.js';
import type { IdentityProvider, PcoClient } from './pco/types.js';

export interface Deps {
  config: Config;
  db: Db;
  pco: PcoClient;
  idp: IdentityProvider;
  now: () => Date;
}

export interface Ctx {
  user: UserRow;
  roles: Role[];
  csrf: string;
  sessionHash: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    ctx?: Ctx;
  }
}
