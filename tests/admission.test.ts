import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AdmissionPanel } from '../src/components/deals/offers'
import assert from 'node:assert/strict'
import test from 'node:test'
import { assessAdmission, admissionHint } from '../src/domain/admission'

const now = Date.UTC(2026, 11, 15)
const boundary = { followers: 500, createdAt: now - 90 * 86400_000, checkedAt: now }
test('Admission includes 500 followers and 90 full days, independently checks each requirement', () => {
  assert.deepEqual(assessAdmission(boundary, now), { status: 'eligible', followers: 500, ageDays: 90 })
  const low = assessAdmission({ ...boundary, followers: 499 }, now)
  assert.equal(low.status, 'below')
  assert.match(admissionHint(low), /还差 1 位粉丝/)
  const young = assessAdmission({ ...boundary, createdAt: boundary.createdAt + 1 }, now)
  assert.equal(young.status, 'below')
  assert.equal(
    assessAdmission({ ...boundary, createdAt: boundary.createdAt + 1 }, now + 1).status,
    'eligible',
  )
  assert.match(admissionHint(young), /还差 1 天/)
})
test('Missing, invalid, stale or future X signals never become a zero-follower rejection', () => {
  for (const record of [
    null,
    { ...boundary, followers: -1 },
    { ...boundary, followers: 500.5 },
    { ...boundary, followers: Infinity },
    { ...boundary, createdAt: now + 1 },
    { ...boundary, checkedAt: now + 1 },
    { ...boundary, checkedAt: now - 28800_000 },
  ])
    assert.deepEqual(assessAdmission(record, now), { status: 'unknown', followers: null, ageDays: null })
})

test('applicants can tell whether to reauthenticate or wait for eligibility', () => {
  const ui = (v: Parameters<typeof assessAdmission>[0]) =>
    renderToStaticMarkup(createElement(AdmissionPanel, { value: assessAdmission(v, now) }))
  assert.match(ui(null), /待核验.*重新使用本人 X 账号/)
  assert.match(ui({ ...boundary, followers: 499 }), /还差 1 位粉丝/)
  assert.match(ui(boundary), /基础条件已满足.*30 天/)
})
