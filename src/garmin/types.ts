import { z } from 'zod';

export const regionSchema = z.enum(['global', 'china']);
export type Region = z.infer<typeof regionSchema>;

export const tokenSetSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  clientId: z.string().min(1),
  /** Unix seconds. */
  expiresAt: z.number().int().positive(),
  /** Unix seconds, when Garmin reports it. */
  refreshExpiresAt: z.number().int().positive().optional(),
});
export type TokenSet = z.infer<typeof tokenSetSchema>;

export const storedAccountSchema = z.object({
  version: z.literal(1),
  region: regionSchema,
  /** Stable Garmin identifier such as `profile:123`; used to detect account switches. */
  subject: z.string().min(1),
  tokens: tokenSetSchema,
  savedAt: z.string(),
});
export type StoredAccount = z.infer<typeof storedAccountSchema>;

export type GarminProfile = {
  profileId?: number | string;
  displayName?: string;
  fullName?: string;
  userName?: string;
  profileImageUrl?: string;
  location?: string;
  timeZone?: string;
  measurementSystem?: string;
  fetchedAt: string;
};

export type MfaState = {
  domain: 'garmin.com' | 'garmin.cn';
  flow: 'ios' | 'portal';
  method: string;
  loginParams: Record<string, string>;
  postHeaders: Record<string, string>;
  serviceUrl: string;
  cookies: { name: string; value: string }[];
};

export type LoginSuccess = { status: 'success'; subject: string; tokens: TokenSet; profile: Record<string, unknown> };
export type LoginMfa = { status: 'mfa'; method: string; state: MfaState };
export type LoginResult = LoginSuccess | LoginMfa;
