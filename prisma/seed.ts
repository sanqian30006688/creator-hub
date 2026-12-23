import 'dotenv/config'
import { db, checkDemo } from '../src/server/db'
import { fixture, personas } from '../src/adapters/fixtures'
import { syncDemo } from '../src/server/analysis'
import { day, pricePolicy } from '../src/domain/metrics'
checkDemo()
const prisma = db()
const now = Date.now()
try {
  for (const publicId of Object.keys(personas)) {
    const { p, metrics: m, estimated, sampledAt } = fixture(publicId, now)
    await prisma.$transaction(async (tx) => {
      const row = await tx.creator.upsert({
        where: { publicId },
        update: {},
        create: {
          publicId,
          source: 'DEMO',
          sourceRef: publicId,
          rights: {
            reference: 'fictional',
            scopes: ['display', 'analyze', 'model'],
            reviewedBy: 'seed',
            reviewedAt: new Date(now).toISOString(),
          },
          username: 'private_' + publicId,
          name: 'Demo Persona ' + publicId,
          bio: 'private_excerpt_' + publicId,
          avatarUrl: 'https://example.invalid/private_' + publicId,
          contactEmail: publicId + '@example.invalid',
          primaryLanguage: p.lang,
          niches: [p.tag],
          contentStyle: p.style,
          audienceSummary: p.profile,
          bestForProducts: p.products,
          version: publicId === 'C01' ? 3 : 1,
          isActive: publicId !== 'C10',
          publicPriceUsd: p.fixed,
          verifiedPriceUsd: publicId === 'C02' ? 220 : 120,
          priceValidUntil: publicId === 'C08' ? new Date(now - day) : null,
          pinKnown: true,
          pinnedPostId: publicId === 'C07' ? 'C07-p11' : null,
          trueMedianViews: m.trueMedianViews,
          bookmarkRate: m.bookmarkRate,
          engagementRate: m.engagementRate,
          adDensityRatio: m.adDensityRatio,
          baitTweetRatio: m.baitTweetRatio,
          realEngagementScore: m.realEngagementScore,
          estimatedMinUsd: estimated?.minUsd,
          estimatedMaxUsd: estimated?.maxUsd,
          lastSyncedAt: new Date(now),
          lastAnalyzedAt: new Date(now),
          lastSampledAt: new Date(sampledAt),
          audit: { ...m, policyVersion: pricePolicy },
        },
      })
      if (!(await tx.tweet.count({ where: { creatorId: row.id } }))) {
        const update = await syncDemo(tx, row, new Date(now))
        await tx.creator.update({ where: { id: row.id }, data: update })
      }
    })
  }
  console.log('10 位演示创作者已准备好，既有订单及运营修改已保留')
} finally {
  await prisma.$disconnect()
}
