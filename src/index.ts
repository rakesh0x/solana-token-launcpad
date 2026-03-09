import express, { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { db } from './db';
import { users, launches, launchTiers, launchVesting, whitelistEntries, referralCodes, purchases } from './db/schema';
import { eq, and, sql, desc, count } from 'drizzle-orm';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
const PORT = 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-key-123';

app.use(express.json());

// --- Types ---
interface AuthRequest extends Request {
  user?: { id: string; email: string; name: string };
}

// --- Middleware ---
const authenticateJWT = (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;

  if (authHeader) {
    const token = authHeader.split(' ')[1];

    jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
      if (err) {
        return res.sendStatus(401);
      }
      req.user = user;
      next();
    });
  } else {
    res.sendStatus(401);
  }
};

// --- Health Check ---
app.get('/api/health', (req, res) => {
  res.status(200).json({ status: "ok" });
});

// --- Authentication ---
app.post('/api/auth/register', async (req, res) => {
  const { email, password, name } = req.body;

  if (!email || !password || !name) {
    return res.status(400).json({ error: "Missing fields" });
  }

  try {
    const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (existing.length > 0) {
      return res.status(409).json({ error: "Duplicate email" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const [newUser] = await db.insert(users).values({
      email,
      password: hashedPassword,
      name,
    }).returning();

    const token = jwt.sign({ id: newUser.id, email: newUser.email, name: newUser.name }, JWT_SECRET);
    res.status(201).json({ token, user: { id: newUser.id, email: newUser.email, name: newUser.name } });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Internal server error" });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(401).json({ error: "Invalid credentials" });
  }

  try {
    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ error: "Invalid credentials or non-existent user" });
    }

    const token = jwt.sign({ id: user.id, email: user.email, name: user.name }, JWT_SECRET);
    res.status(200).json({ token, user: { id: user.id, email: user.email, name: user.name } });
  } catch (error) {
    res.status(500).json({ error: "Internal server error" });
  }
});

// --- Launches ---

// Status Helper
const getLaunchStatus = (launch: any, totalPurchased: number) => {
  const now = new Date();
  if (totalPurchased >= launch.totalSupply) return 'SOLD_OUT';
  if (now < launch.startsAt) return 'UPCOMING';
  if (now > launch.endsAt) return 'ENDED';
  return 'ACTIVE';
};

app.post('/api/launches', authenticateJWT, async (req: AuthRequest, res) => {
  const { name, symbol, totalSupply, pricePerToken, startsAt, endsAt, maxPerWallet, description, tiers, vesting } = req.body;

  if (!name || !symbol || !totalSupply || !pricePerToken || !startsAt || !endsAt || !maxPerWallet || !description) {
    return res.status(400).json({ error: "Missing fields" });
  }

  try {
    const result = await db.transaction(async (tx) => {
      const [launch] = await tx.insert(launches).values({
        name,
        symbol,
        totalSupply,
        pricePerToken,
        startsAt: new Date(startsAt),
        endsAt: new Date(endsAt),
        maxPerWallet,
        description,
        creatorId: req.user!.id,
      }).returning();

      let createdTiers: (typeof launchTiers.$inferSelect)[] = [];
      if (tiers && tiers.length > 0) {
        createdTiers = await tx.insert(launchTiers).values(
          tiers.map((t: any) => ({ ...t, launchId: launch.id }))
        ).returning();
      }

      let createdVesting: typeof launchVesting.$inferSelect | null = null;
      if (vesting) {
        [createdVesting] = await tx.insert(launchVesting).values({
          ...vesting,
          launchId: launch.id
        }).returning();
      }

      return { ...launch, tiers: createdTiers, vesting: createdVesting };
    });

    res.status(201).json({
      ...result,
      status: getLaunchStatus(result, 0)
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Internal server error" });
  }
});

app.get('/api/launches', async (req, res) => {
  const page = parseInt(req.query.page as string) || 1;
  const limit = parseInt(req.query.limit as string) || 10;
  const statusFilter = req.query.status as string;

  try {
    // Fetch all launches to handle in-memory status filtering correctly
    const allItems = await db.query.launches.findMany({
      with: {
        purchases: { columns: { amount: true } }
      },
      orderBy: [desc(launches.createdAt)]
    });

    const launchesWithStatus = allItems.map(launch => {
      const totalPurchased = launch.purchases.reduce((acc, p) => acc + p.amount, 0);
      const status = getLaunchStatus(launch, totalPurchased);
      return { ...launch, status };
    });

    const filtered = statusFilter ? launchesWithStatus.filter(l => l.status === statusFilter) : launchesWithStatus;
    const paginated = filtered.slice((page - 1) * limit, page * limit);

    res.status(200).json({
      launches: paginated,
      total: filtered.length,
      page,
      limit
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Internal server error" });
  }
});

app.get('/api/launches/:id', async (req, res) => {
  try {
    const launch = await db.query.launches.findFirst({
      where: eq(launches.id, req.params.id),
      with: {
        tiers: { orderBy: [launchTiers.minAmount] },
        vesting: true,
        purchases: { columns: { amount: true } }
      }
    });

    if (!launch) return res.sendStatus(404);

    const totalPurchased = launch.purchases.reduce((acc, p) => acc + p.amount, 0);
    res.status(200).json({
      ...launch,
      status: getLaunchStatus(launch, totalPurchased)
    });
  } catch (error) {
    res.status(500).json({ error: "Internal server error" });
  }
});

app.put('/api/launches/:id', authenticateJWT, async (req: AuthRequest, res) => {
  try {
    const launch = await db.query.launches.findFirst({ where: eq(launches.id, req.params.id) });
    if (!launch) return res.sendStatus(404);
    if (launch.creatorId !== req.user!.id) return res.sendStatus(403);

    const [updated] = await db.update(launches)
      .set({ ...req.body, updatedAt: new Date() })
      .where(eq(launches.id, req.params.id))
      .returning();

    res.status(200).json(updated);
  } catch (error) {
    res.status(500).json({ error: "Internal server error" });
  }
});

// --- Whitelist Management ---
app.post('/api/launches/:id/whitelist', authenticateJWT, async (req: AuthRequest, res) => {
  const { addresses } = req.body;
  try {
    const launch = await db.query.launches.findFirst({ where: eq(launches.id, req.params.id) });
    if (!launch) return res.sendStatus(404);
    if (launch.creatorId !== req.user!.id) return res.sendStatus(403);

    const data = addresses.map((addr: string) => ({ launchId: req.params.id, walletAddress: addr }));

    await db.insert(whitelistEntries).values(data).onConflictDoNothing();

    const [countResult] = await db.select({ count: count() }).from(whitelistEntries).where(eq(whitelistEntries.launchId, req.params.id));
    res.status(200).json({ added: addresses.length, total: countResult.count });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Internal server error" });
  }
});

app.get('/api/launches/:id/whitelist', authenticateJWT, async (req: AuthRequest, res) => {
  try {
    const launch = await db.query.launches.findFirst({ where: eq(launches.id, req.params.id) });
    if (!launch) return res.sendStatus(404);
    if (launch.creatorId !== req.user!.id) return res.sendStatus(403);

    const entries = await db.select().from(whitelistEntries).where(eq(whitelistEntries.launchId, req.params.id));
    res.status(200).json({ addresses: entries.map(e => e.walletAddress), total: entries.length });
  } catch (error) {
    res.status(500).json({ error: "Internal server error" });
  }
});

app.delete('/api/launches/:id/whitelist/:address', authenticateJWT, async (req: AuthRequest, res) => {
  try {
    const launch = await db.query.launches.findFirst({ where: eq(launches.id, req.params.id) });
    if (!launch) return res.sendStatus(404);
    if (launch.creatorId !== req.user!.id) return res.sendStatus(403);

    const result = await db.delete(whitelistEntries)
      .where(and(eq(whitelistEntries.launchId, req.params.id), eq(whitelistEntries.walletAddress, req.params.address)))
      .returning();

    if (result.length === 0) return res.sendStatus(404);

    res.status(200).json({ removed: true });
  } catch (error) {
    res.status(500).json({ error: "Internal server error" });
  }
});

// --- Referral Codes ---
app.post('/api/launches/:id/referrals', authenticateJWT, async (req: AuthRequest, res) => {
  const { code, discountPercent, maxUses } = req.body;
  try {
    const launch = await db.query.launches.findFirst({ where: eq(launches.id, req.params.id) });
    if (!launch) return res.sendStatus(404);
    if (launch.creatorId !== req.user!.id) return res.sendStatus(403);

    const [referral] = await db.insert(referralCodes).values({
      launchId: req.params.id,
      code,
      discountPercent,
      maxUses
    }).returning();

    res.status(201).json(referral);
  } catch (error: any) {
    // Drizzle unique constraint error check would usually depend on driver, but assuming postgres unique violation
    if (error.code === '23505') return res.status(409).json({ error: "Duplicate code" });
    res.status(500).json({ error: "Internal server error" });
  }
});

app.get('/api/launches/:id/referrals', authenticateJWT, async (req: AuthRequest, res) => {
  try {
    const launch = await db.query.launches.findFirst({ where: eq(launches.id, req.params.id) });
    if (!launch) return res.sendStatus(404);
    if (launch.creatorId !== req.user!.id) return res.sendStatus(403);

    const referrals = await db.select().from(referralCodes).where(eq(referralCodes.launchId, req.params.id));
    res.status(200).json(referrals);
  } catch (error) {
    res.status(500).json({ error: "Internal server error" });
  }
});

// --- Token Purchases ---
app.post('/api/launches/:id/purchase', authenticateJWT, async (req: AuthRequest, res) => {
  const { walletAddress, amount, txSignature, referralCode } = req.body;

  try {
    const launch = await db.query.launches.findFirst({
      where: eq(launches.id, req.params.id),
      with: {
        tiers: { orderBy: [launchTiers.minAmount] },
        whitelist: true,
        purchases: { columns: { amount: true } }
      }
    });

    if (!launch) return res.sendStatus(404);

    // Status Check
    const totalPurchased = launch.purchases.reduce((acc, p) => acc + p.amount, 0);
    const status = getLaunchStatus(launch, totalPurchased);
    if (status !== 'ACTIVE') {
      return res.status(400).json({ error: `Launch not ACTIVE (Status: ${status})` });
    }

    // Whitelist Check
    if (launch.whitelist.length > 0) {
      const isWhitelisted = launch.whitelist.some(e => e.walletAddress === walletAddress);
      if (!isWhitelisted) return res.status(400).json({ error: "Not whitelisted" });
    }

    // Sybil Protection
    const userPurchases = await db.select({ amount: purchases.amount })
      .from(purchases)
      .where(and(eq(purchases.launchId, launch.id), eq(purchases.userId, req.user!.id)));

    const userTotal = userPurchases.reduce((acc, p) => acc + p.amount, 0);
    if (userTotal + amount > launch.maxPerWallet) {
      return res.status(400).json({ error: "Exceeds maxPerWallet per user" });
    }

    // Total Supply Check
    if (totalPurchased + amount > launch.totalSupply) {
      return res.status(400).json({ error: "Exceeds totalSupply" });
    }

    // Global Tiered Pricing Calculation
    let remaining = amount;
    let totalCost = 0;
    let currentGlobalProgress = totalPurchased;

    const sortedTiers = [...launch.tiers].sort((a, b) => a.minAmount - b.minAmount);
    
    if (sortedTiers.length > 0) {
      for (const tier of sortedTiers) {
        if (remaining <= 0) break;
        
        // Check if this purchase falls into this tier's range
        if (currentGlobalProgress < tier.maxAmount) {
          const tierStart = Math.max(currentGlobalProgress, tier.minAmount);
          const tierCapacity = tier.maxAmount - tierStart;
          
          if (tierCapacity > 0) {
            const fillAmount = Math.min(remaining, tierCapacity);
            totalCost += fillAmount * tier.pricePerToken;
            remaining -= fillAmount;
            currentGlobalProgress += fillAmount;
          }
        }
      }
    }
    
    // Remaining amount beyond all tiers
    if (remaining > 0) {
      totalCost += remaining * launch.pricePerToken;
    }

    // Referral Discount
    let referralId = null;
    if (referralCode) {
      const [ref] = await db.select().from(referralCodes)
        .where(and(eq(referralCodes.launchId, launch.id), eq(referralCodes.code, referralCode)))
        .limit(1);

      if (!ref || ref.usedCount >= ref.maxUses) {
        return res.status(400).json({ error: "Invalid or exhausted referral" });
      }
      totalCost = totalCost * (1 - ref.discountPercent / 100);
      referralId = ref.id;
    }

    const purchase = await db.transaction(async (tx) => {
      if (referralId) {
        await tx.update(referralCodes)
          .set({ usedCount: sql`${referralCodes.usedCount} + 1` })
          .where(eq(referralCodes.id, referralId));
      }

      const [p] = await tx.insert(purchases).values({
        launchId: launch.id,
        userId: req.user!.id,
        walletAddress,
        amount,
        totalCost,
        txSignature,
        referralId
      }).returning();
      return p;
    });

    res.status(201).json(purchase);
  } catch (error: any) {
    if (error.code === '23505') return res.status(400).json({ error: "Duplicate txSignature" });
    console.error(error);
    res.status(500).json({ error: "Internal server error" });
  }
});

app.get('/api/launches/:id/purchases', authenticateJWT, async (req: AuthRequest, res) => {
  try {
    const launch = await db.query.launches.findFirst({ where: eq(launches.id, req.params.id) });
    if (!launch) return res.sendStatus(404);

    const isCreator = launch.creatorId === req.user!.id;
    const items = await db.select().from(purchases).where(
      and(
        eq(purchases.launchId, req.params.id),
        isCreator ? sql`TRUE` : eq(purchases.userId, req.user!.id)
      )
    );

    res.status(200).json({ purchases: items, total: items.length });
  } catch (error) {
    res.status(500).json({ error: "Internal server error" });
  }
});

// --- Vesting Schedule ---
app.get('/api/launches/:id/vesting', async (req, res) => {
  const { walletAddress } = req.query;
  if (!walletAddress) return res.status(400).json({ error: "Missing walletAddress" });

  try {
    const launch = await db.query.launches.findFirst({
      where: eq(launches.id, req.params.id),
      with: { vesting: true }
    });

    if (!launch) return res.sendStatus(404);

    const userPurchases = await db.select().from(purchases)
      .where(and(eq(purchases.launchId, launch.id), eq(purchases.walletAddress, walletAddress as string)));

    const totalPurchased = userPurchases.reduce((acc, p) => acc + p.amount, 0);

    if (!launch.vesting) {
      return res.status(200).json({
        totalPurchased,
        tgeAmount: totalPurchased,
        cliffEndsAt: null,
        vestedAmount: 0,
        lockedAmount: 0,
        claimableAmount: totalPurchased
      });
    }

    const { cliffDays, vestingDays, tgePercent } = launch.vesting;
    const tgeAmount = Math.floor(totalPurchased * tgePercent / 100);
    const startsAt = launch.startsAt.getTime();
    const now = Date.now();

    const cliffEndsAt = new Date(startsAt + cliffDays * 24 * 60 * 60 * 1000);
    const vestingEndsAt = new Date(cliffEndsAt.getTime() + vestingDays * 24 * 60 * 60 * 1000);

    let vestedAmount = 0;
    if (now > cliffEndsAt.getTime()) {
      const timeAfterCliff = now - cliffEndsAt.getTime();
      const totalVestingTime = vestingDays * 24 * 60 * 60 * 1000;
      const progress = Math.min(1, timeAfterCliff / totalVestingTime);
      vestedAmount = Math.floor((totalPurchased - tgeAmount) * progress);
    }

    const claimableAmount = tgeAmount + vestedAmount;
    const lockedAmount = totalPurchased - claimableAmount;

    res.status(200).json({
      totalPurchased,
      tgeAmount,
      cliffEndsAt,
      vestedAmount,
      lockedAmount,
      claimableAmount
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Internal server error" });
  }
});

app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});