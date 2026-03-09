import { pgTable, text, timestamp, doublePrecision, integer, uuid, unique } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').unique().notNull(),
  password: text('password').notNull(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const launches = pgTable('launches', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  symbol: text('symbol').notNull(),
  totalSupply: doublePrecision('total_supply').notNull(),
  pricePerToken: doublePrecision('price_per_token').notNull(),
  startsAt: timestamp('starts_at').notNull(),
  endsAt: timestamp('ends_at').notNull(),
  maxPerWallet: doublePrecision('max_per_wallet').notNull(),
  description: text('description').notNull(),
  creatorId: uuid('creator_id').references(() => users.id).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const launchTiers = pgTable('launch_tiers', {
  id: uuid('id').defaultRandom().primaryKey(),
  launchId: uuid('launch_id').references(() => launches.id).notNull(),
  minAmount: doublePrecision('min_amount').notNull(),
  maxAmount: doublePrecision('max_amount').notNull(),
  pricePerToken: doublePrecision('price_per_token').notNull(),
});

export const launchVesting = pgTable('launch_vesting', {
  id: uuid('id').defaultRandom().primaryKey(),
  launchId: uuid('launch_id').references(() => launches.id).notNull().unique(),
  cliffDays: integer('cliff_days').notNull(),
  vestingDays: integer('vesting_days').notNull(),
  tgePercent: doublePrecision('tge_percent').notNull(),
});

export const whitelistEntries = pgTable('whitelist_entries', {
  id: uuid('id').defaultRandom().primaryKey(),
  launchId: uuid('launch_id').references(() => launches.id).notNull(),
  walletAddress: text('wallet_address').notNull(),
}, (t) => ({
  unq: unique().on(t.launchId, t.walletAddress),
}));

export const referralCodes = pgTable('referral_codes', {
  id: uuid('id').defaultRandom().primaryKey(),
  launchId: uuid('launch_id').references(() => launches.id).notNull(),
  code: text('code').notNull(),
  discountPercent: doublePrecision('discount_percent').notNull(),
  maxUses: integer('max_uses').notNull(),
  usedCount: integer('used_count').default(0).notNull(),
}, (t) => ({
  unq: unique().on(t.launchId, t.code),
}));

export const purchases = pgTable('purchases', {
  id: uuid('id').defaultRandom().primaryKey(),
  launchId: uuid('launch_id').references(() => launches.id).notNull(),
  userId: uuid('user_id').references(() => users.id).notNull(),
  walletAddress: text('wallet_address').notNull(),
  amount: doublePrecision('amount').notNull(),
  totalCost: doublePrecision('total_cost').notNull(),
  txSignature: text('tx_signature').unique().notNull(),
  referralId: uuid('referral_id').references(() => referralCodes.id),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// Relations
export const usersRelations = relations(users, ({ many }) => ({
  launches: many(launches),
  purchases: many(purchases),
}));

export const launchesRelations = relations(launches, ({ one, many }) => ({
  creator: one(users, { fields: [launches.creatorId], references: [users.id] }),
  tiers: many(launchTiers),
  vesting: one(launchVesting),
  whitelist: many(whitelistEntries),
  referralCodes: many(referralCodes),
  purchases: many(purchases),
}));

export const launchTiersRelations = relations(launchTiers, ({ one }) => ({
  launch: one(launches, { fields: [launchTiers.launchId], references: [launches.id] }),
}));

export const launchVestingRelations = relations(launchVesting, ({ one }) => ({
  launch: one(launches, { fields: [launchVesting.launchId], references: [launches.id] }),
}));

export const whitelistEntriesRelations = relations(whitelistEntries, ({ one }) => ({
  launch: one(launches, { fields: [whitelistEntries.launchId], references: [launches.id] }),
}));

export const referralCodesRelations = relations(referralCodes, ({ one, many }) => ({
  launch: one(launches, { fields: [referralCodes.launchId], references: [launches.id] }),
  purchases: many(purchases),
}));

export const purchasesRelations = relations(purchases, ({ one }) => ({
  launch: one(launches, { fields: [purchases.launchId], references: [launches.id] }),
  user: one(users, { fields: [purchases.userId], references: [users.id] }),
  referralCode: one(referralCodes, { fields: [purchases.referralId], references: [referralCodes.id] }),
}));
