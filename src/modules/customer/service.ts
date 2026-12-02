import argon2 from 'argon2';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, gt, isNotNull, isNull, lt } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import {
  customers,
  customerEmailChallenges as challenges,
  customerSessions,
} from '../../db/schema/index.js';
import { argon2idOptions, hashToken, token } from '../auth/service.js';
import { FormError } from '../catalog/validation.js';
import {
  EMAIL_CODE_TTL_MINUTES,
  type VerificationPurpose,
} from '../email/service.js';
import { normalizeCustomerEmail } from './validation.js';

export const CUSTOMER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const CUSTOMER_MIN_PASSWORD = 10;
export const CUSTOMER_MAX_PASSWORD = 128;
const LAST_SEEN_REFRESH_MS = 60 * 1000;
const VERIFICATION_TTL_SECONDS = EMAIL_CODE_TTL_MINUTES * 60;
const SEND_COOLDOWN_MS = 60_000;
const SEND_WINDOW_MS = 15 * 60_000;
const SEND_LIMIT = 5;
const CHALLENGE_RETENTION_MS = 24 * 60 * 60_000;
const MAX_ATTEMPTS = 5;

type CustomerTransaction = Parameters<
  Parameters<Database['db']['transaction']>[0]
>[0];

export type CustomerRecord = typeof customers.$inferSelect;
export type CustomerSessionRecord = typeof customerSessions.$inferSelect;

export interface CustomerSessionBundle {
  sessionToken: string;
  csrfToken: string;
  expiresAt: Date;
}

export interface CustomerIdentity {
  customer: CustomerRecord;
  session: CustomerSessionRecord;
}

export async function hashCustomerPassword(password: string): Promise<string> {
  if (
    password.length < CUSTOMER_MIN_PASSWORD ||
    password.length > CUSTOMER_MAX_PASSWORD
  )
    throw new FormError('password', 'account.error.passwordLength');
  return argon2.hash(password, argon2idOptions);
}

function uniqueViolation(error: unknown): boolean {
  let current = error;
  for (let i = 0; i < 3 && current instanceof Error; i++) {
    if ('code' in current && current.code === '23505') return true;
    current = current.cause;
  }
  return false;
}

const verificationHash = (flowToken: string, code: string) =>
  createHmac('sha256', Buffer.from(flowToken, 'hex'))
    .update('otp:' + code)
    .digest('hex');

export const verificationCsrf = (flowToken: string) =>
  createHmac('sha256', Buffer.from(flowToken, 'hex'))
    .update('csrf')
    .digest('hex');

function sameCode(flowToken: string, code: string, codeHash: string) {
  return timingSafeEqual(
    Buffer.from(verificationHash(flowToken, code), 'hex'),
    Buffer.from(codeHash, 'hex'),
  );
}

export function createCustomerAuth(db: Database['db']) {
  const dummy = hashCustomerPassword(token());

  const flowKey = (raw: string | undefined) =>
    raw && /^[a-f0-9]{64}$/.test(raw)
      ? eq(challenges.flowTokenHash, hashToken(raw))
      : null;

  async function lockCustomer(tx: CustomerTransaction, customerId: string) {
    const [customer] = await tx
      .select()
      .from(customers)
      .where(eq(customers.id, customerId))
      .for('update');
    return customer?.status === 'ACTIVE' ? customer : null;
  }

  async function withPending<T>(
    raw: string,
    purpose: VerificationPurpose,
    action: (
      tx: CustomerTransaction,
      customer: CustomerRecord,
      challenge: typeof challenges.$inferSelect,
    ) => Promise<T>,
  ): Promise<T | null> {
    const key = flowKey(raw);
    if (!key) return null;
    return db.transaction(async (tx) => {
      const [link] = await tx
        .select({ customerId: challenges.customerId })
        .from(challenges)
        .where(key);
      if (!link) return null;
      const customer = await lockCustomer(tx, link.customerId);
      if (!customer || purpose !== purposeFor(customer)) return null;
      const [challenge] = await tx
        .select()
        .from(challenges)
        .where(and(key, eq(challenges.purpose, purpose)));
      return challenge ? action(tx, customer, challenge) : null;
    });
  }

  function purposeFor(customer: CustomerRecord): VerificationPurpose {
    return customer.emailVerifiedAt ? 'LOGIN_VERIFY' : 'REGISTER_VERIFY';
  }

  async function sendAvailableAt(
    reader: Pick<Database['db'], 'select'>,
    customerId: string,
    purpose: VerificationPurpose,
    now: number,
  ) {
    const recent = await reader
      .select({
        lastSentAt: challenges.lastSentAt,
        purpose: challenges.purpose,
      })
      .from(challenges)
      .where(
        and(
          eq(challenges.customerId, customerId),
          gt(challenges.lastSentAt, new Date(now - SEND_WINDOW_MS)),
        ),
      )
      .orderBy(desc(challenges.lastSentAt))
      .limit(SEND_LIMIT);
    const last = recent.find((entry) => entry.purpose === purpose);
    const oldest = recent[SEND_LIMIT - 1];
    return Math.max(
      now,
      last ? +last.lastSentAt + SEND_COOLDOWN_MS : now,
      oldest ? +oldest.lastSentAt + SEND_WINDOW_MS : now,
    );
  }

  async function issue(
    tx: CustomerTransaction,
    customer: CustomerRecord,
    returnTo: string,
    previous?: { flowToken: string; codeHash: string },
  ) {
    const now = new Date();
    const purpose = purposeFor(customer);
    if ((await sendAvailableAt(tx, customer.id, purpose, +now)) > +now)
      throw new FormError('form', 'account.verify.cooldown');
    await tx
      .delete(challenges)
      .where(
        and(
          eq(challenges.customerId, customer.id),
          lt(challenges.lastSentAt, new Date(+now - CHALLENGE_RETENTION_MS)),
        ),
      );
    await tx
      .update(challenges)
      .set({ consumedAt: now })
      .where(
        and(
          eq(challenges.customerId, customer.id),
          eq(challenges.purpose, purpose),
          isNull(challenges.consumedAt),
        ),
      );
    const flowToken = token();
    let code: string;
    do {
      code = randomInt(1_000_000).toString().padStart(6, '0');
    } while (previous && sameCode(previous.flowToken, code, previous.codeHash));
    const expiresAt = new Date(+now + VERIFICATION_TTL_SECONDS * 1000);
    const [row] = await tx
      .insert(challenges)
      .values({
        customerId: customer.id,
        purpose,
        flowTokenHash: hashToken(flowToken),
        codeHash: verificationHash(flowToken, code),
        returnTo,
        expiresAt,
        attemptsRemaining: MAX_ATTEMPTS,
        lastSentAt: now,
      })
      .returning({ id: challenges.id });
    return {
      id: row!.id,
      to: customer.email,
      purpose,
      code,
      flowToken,
      expiresAt,
    };
  }

  async function createSession(
    tx: CustomerTransaction,
    customerId: string,
    ipAddress: string | null,
    userAgent: string | null,
  ): Promise<CustomerSessionBundle> {
    const sessionToken = token();
    const csrfToken = token();
    const expiresAt = new Date(Date.now() + CUSTOMER_SESSION_TTL_MS);
    await tx.insert(customerSessions).values({
      customerId,
      tokenHash: hashToken(sessionToken),
      csrfTokenHash: hashToken(csrfToken),
      ipAddress,
      userAgent,
      expiresAt,
    });
    return { sessionToken, csrfToken, expiresAt };
  }

  return {
    async register(
      input: { name: string; email: string; password: string },
      returnTo: string,
    ) {
      const emailNormalized = normalizeCustomerEmail(input.email);
      const passwordHash = await hashCustomerPassword(input.password);
      try {
        return await db.transaction(async (tx) => {
          const [customer] = await tx
            .insert(customers)
            .values({
              email: input.email.trim(),
              emailNormalized,
              name: input.name.trim(),
              passwordHash,
              emailVerifiedAt: null,
            })
            .returning();
          return issue(tx, customer!, returnTo);
        });
      } catch (error) {
        if (uniqueViolation(error))
          throw new FormError('email', 'account.error.emailTaken');
        throw error;
      }
    },

    async login(email: string, password: string, returnTo: string) {
      const emailNormalized = normalizeCustomerEmail(email);
      const [customer] = await db
        .select()
        .from(customers)
        .where(eq(customers.emailNormalized, emailNormalized));
      const valid = await argon2.verify(
        customer?.passwordHash ?? (await dummy),
        password,
      );
      if (!valid || !customer || customer.status !== 'ACTIVE') return null;
      return db.transaction(async (tx) => {
        const current = await lockCustomer(tx, customer.id);
        if (!current || current.passwordHash !== customer.passwordHash)
          return null;
        return issue(tx, current, returnTo);
      });
    },

    async pending(raw: string | undefined, purpose: VerificationPurpose) {
      const key = flowKey(raw);
      if (!key) return null;
      const [row] = await db
        .select({
          challenge: challenges,
          email: customers.email,
          emailVerifiedAt: customers.emailVerifiedAt,
        })
        .from(challenges)
        .innerJoin(customers, eq(customers.id, challenges.customerId))
        .where(
          and(
            key,
            eq(challenges.purpose, purpose),
            eq(customers.status, 'ACTIVE'),
          ),
        );
      if (!row || Boolean(row.emailVerifiedAt) !== (purpose === 'LOGIN_VERIFY'))
        return null;
      const resendAvailableAt = await sendAvailableAt(
        db,
        row.challenge.customerId,
        purpose,
        Date.now(),
      );
      return { ...row, resendAvailableAt };
    },

    async markDelivered(id: string) {
      await db
        .update(challenges)
        .set({ deliveredAt: new Date() })
        .where(eq(challenges.id, id));
    },

    async resend(raw: string, purpose: VerificationPurpose) {
      return withPending(raw, purpose, async (tx, customer, challenge) => {
        // Only the most recently issued flow can resend, including after attempt exhaustion.
        const [latest] = await tx
          .select({ id: challenges.id })
          .from(challenges)
          .where(
            and(
              eq(challenges.customerId, customer.id),
              eq(challenges.purpose, purpose),
            ),
          )
          .orderBy(desc(challenges.lastSentAt))
          .limit(1);
        if (
          latest?.id !== challenge.id ||
          (challenge.consumedAt && challenge.attemptsRemaining > 0) ||
          +challenge.expiresAt <= Date.now()
        )
          return null;
        return issue(tx, customer, challenge.returnTo, {
          flowToken: raw,
          codeHash: challenge.codeHash,
        });
      });
    },

    async verify(
      raw: string,
      purpose: VerificationPurpose,
      code: unknown,
      ipAddress: string,
      userAgent: string,
      previousToken?: string,
    ) {
      return withPending(raw, purpose, async (tx, customer, challenge) => {
        const now = new Date();
        if (challenge.attemptsRemaining <= 0)
          return { error: 'attempts' } as const;
        if (challenge.consumedAt) return { error: 'inactive' } as const;
        if (challenge.expiresAt <= now) return { error: 'expired' } as const;
        if (
          typeof code !== 'string' ||
          !/^\d{6}$/.test(code) ||
          !sameCode(raw, code, challenge.codeHash)
        ) {
          const attemptsRemaining = challenge.attemptsRemaining - 1;
          await tx
            .update(challenges)
            .set({
              attemptsRemaining,
              consumedAt: attemptsRemaining === 0 ? now : null,
            })
            .where(eq(challenges.id, challenge.id));
          return { error: attemptsRemaining ? 'invalid' : 'attempts' } as const;
        }
        await tx
          .update(challenges)
          .set({ consumedAt: now })
          .where(
            and(
              eq(challenges.customerId, customer.id),
              eq(challenges.purpose, purpose),
              isNull(challenges.consumedAt),
            ),
          );
        if (previousToken && /^[a-f0-9]{64}$/.test(previousToken))
          await tx
            .delete(customerSessions)
            .where(eq(customerSessions.tokenHash, hashToken(previousToken)));
        await tx
          .delete(customerSessions)
          .where(
            and(
              eq(customerSessions.customerId, customer.id),
              lt(customerSessions.expiresAt, now),
            ),
          );
        // Delete pre-migration sessions before making an unverified account eligible.
        if (purpose === 'REGISTER_VERIFY')
          await tx
            .delete(customerSessions)
            .where(eq(customerSessions.customerId, customer.id));
        await tx
          .update(customers)
          .set({
            emailVerifiedAt: customer.emailVerifiedAt ?? now,
            lastLoginAt: now,
            updatedAt: now,
          })
          .where(eq(customers.id, customer.id));
        const session = await createSession(
          tx,
          customer.id,
          ipAddress,
          userAgent,
        );
        return { ...session, returnTo: challenge.returnTo };
      });
    },

    async session(
      rawToken: string | undefined,
    ): Promise<CustomerIdentity | null> {
      if (!rawToken || !/^[a-f0-9]{64}$/.test(rawToken)) return null;
      const [row] = await db
        .select({ session: customerSessions, customer: customers })
        .from(customerSessions)
        .innerJoin(customers, eq(customers.id, customerSessions.customerId))
        .where(
          and(
            eq(customerSessions.tokenHash, hashToken(rawToken)),
            gt(customerSessions.expiresAt, new Date()),
            eq(customers.status, 'ACTIVE'),
            isNotNull(customers.emailVerifiedAt),
          ),
        );
      if (!row) return null;
      if (Date.now() - row.session.lastSeenAt.getTime() > LAST_SEEN_REFRESH_MS)
        await db
          .update(customerSessions)
          .set({ lastSeenAt: new Date() })
          .where(eq(customerSessions.id, row.session.id));
      return row;
    },

    async logout(rawToken: string | undefined): Promise<void> {
      if (!rawToken || !/^[a-f0-9]{64}$/.test(rawToken)) return;
      await db
        .delete(customerSessions)
        .where(eq(customerSessions.tokenHash, hashToken(rawToken)));
    },

    async updateName(customerId: string, name: string) {
      const [customer] = await db
        .update(customers)
        .set({ name: name.trim(), updatedAt: new Date() })
        .where(eq(customers.id, customerId))
        .returning();
      return customer;
    },

    async changePassword(
      identity: CustomerIdentity,
      currentPassword: string,
      newPassword: string,
      ipAddress: string | null,
      userAgent: string | null,
    ) {
      const valid = await argon2.verify(
        identity.customer.passwordHash,
        currentPassword,
      );
      if (!valid)
        throw new FormError('currentPassword', 'account.error.currentPassword');
      const passwordHash = await hashCustomerPassword(newPassword);
      const customerId = identity.customer.id;
      return db.transaction(async (tx) => {
        const current = await lockCustomer(tx, customerId);
        if (
          !current?.emailVerifiedAt ||
          current.passwordHash !== identity.customer.passwordHash
        )
          throw new FormError(
            'currentPassword',
            'account.error.currentPassword',
          );
        const [customer] = await tx
          .update(customers)
          .set({ passwordHash, updatedAt: new Date() })
          .where(eq(customers.id, customerId))
          .returning();
        await tx
          .delete(customerSessions)
          .where(eq(customerSessions.customerId, customerId));
        // Retain send history for account limits, but revoke all pending flow tokens.
        await tx
          .update(challenges)
          .set({ consumedAt: new Date(), expiresAt: new Date(0) })
          .where(eq(challenges.customerId, customerId));
        const session = await createSession(
          tx,
          customerId,
          ipAddress,
          userAgent,
        );
        return { customer, ...session };
      });
    },
  };
}

export type CustomerAuth = ReturnType<typeof createCustomerAuth>;
