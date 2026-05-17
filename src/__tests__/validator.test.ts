import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateSoapNote } from '../index.ts'

const COMPLETE_NOTE = `
Subjective:
Patient reports continued improvement in lumbar mobility since last visit.
Pain rated 3/10, down from 5/10 two weeks ago. Sleeping well; tolerates desk work.

Objective:
Lumbar flexion 62 deg (+18 from initial). Extension 22 deg. SLR negative bilaterally.
Adjustment performed: bilateral L4-L5 prone diversified, RT sacroiliac. Tolerated well.

Assessment:
M54.50 Low back pain, unspecified — improving.
S33.5XXA Sprain of ligaments of lumbar spine, initial encounter — healing on schedule.

Plan:
Continue Phase 2 corrective care 2x/week for 4 weeks. Progress home exercise program.
Re-evaluate ROM at visit #20.
`

test('complete well-formed note passes with score 100', () => {
  const r = validateSoapNote(COMPLETE_NOTE)
  assert.equal(r.ok, true)
  assert.equal(r.score, 100)
  assert.ok(r.detectedIcd10Codes.includes('M54.50'))
  assert.ok(r.detectedIcd10Codes.includes('S33.5XXA'))
  assert.ok(r.detectedFrequencyCues.length > 0)
})

test('empty note returns error', () => {
  const r = validateSoapNote('')
  assert.equal(r.ok, false)
  assert.equal(r.score, 0)
  assert.equal(r.findings[0].key, 'empty_note')
})

test('whitespace-only note returns error', () => {
  const r = validateSoapNote('   \n\n  ')
  assert.equal(r.ok, false)
  assert.equal(r.findings[0].key, 'empty_note')
})

test('missing assessment fails', () => {
  const note = `
    Subjective: Patient reports neck pain ongoing for two weeks since MVA.
    Objective: Cervical ROM limited 50% in flexion. Tenderness palpated C5-C6.
    Plan: Continue care 2x/week for 4 weeks. Home stretches prescribed.
  `
  const r = validateSoapNote(note)
  assert.equal(r.ok, false)
  assert.ok(r.findings.some((f) => f.key === 'missing_assessment'))
})

test('missing ICD-10 in assessment fails', () => {
  const note = `
    Subjective: Patient reports continued improvement.
    Objective: Lumbar flexion 62 deg. Adjustment performed.
    Assessment: Continued lumbar dysfunction with bilateral muscle tension.
    Plan: Continue 2x/week for 4 weeks. Home exercise prescribed.
  `
  const r = validateSoapNote(note)
  assert.equal(r.ok, false)
  assert.ok(r.findings.some((f) => f.key === 'missing_icd10'))
})

test('missing frequency cue warns but does not fail', () => {
  const note = `
    Subjective: Patient reports continued improvement in lumbar mobility today.
    Objective: Lumbar flexion 62 deg with no acute restriction noted on exam.
    Assessment: M54.50 lumbar pain improving. S33.5XXA sprain healing.
    Plan: Continue corrective care. Progress home exercise program.
  `
  const r = validateSoapNote(note)
  assert.equal(r.ok, true) // warning, not error
  assert.ok(r.findings.some((f) => f.key === 'missing_frequency_cue'))
})

test('short sections warn but do not fail', () => {
  const note = `
    Subjective: Better.
    Objective: ROM ok.
    Assessment: M54.5
    Plan: 2x/week.
  `
  const r = validateSoapNote(note)
  // Missing ICD-10 not raised because M54.5 detected
  assert.ok(r.findings.some((f) => f.key === 'short_subjective'))
  assert.ok(r.findings.some((f) => f.key === 'short_objective'))
})

test('detects ICD-10 codes with various formats', () => {
  const note = `
    Subjective: Pain in neck and lower back ongoing for one week after MVA.
    Objective: Cervical and lumbar exam findings consistent with sprain pattern.
    Assessment: S13.4XXA cervical sprain, S33.5XXA lumbar sprain, M99.01 cervical dysfunction.
    Plan: 3x/week for 6 weeks of Phase 1 acute care, then re-evaluate.
  `
  const r = validateSoapNote(note)
  assert.deepEqual(r.detectedIcd10Codes.sort(), ['M99.01', 'S13.4XXA', 'S33.5XXA'])
})

test('section headers tolerate variants (S:, ## Subjective, **Subjective:**)', () => {
  const note = `
## Subjective
Patient continues to report improvement in symptoms since last visit.

**Objective:**
Cervical ROM measurement shows continued improvement from baseline.

Assessment
M54.2 cervicalgia, improving.

Plan
2x/week for 3 weeks of continued conservative care.
  `
  const r = validateSoapNote(note)
  assert.equal(r.sections.subjective.present, true)
  assert.equal(r.sections.objective.present, true)
  assert.equal(r.sections.assessment.present, true)
  assert.equal(r.sections.plan.present, true)
})

test('options can disable ICD-10 requirement', () => {
  const note = `
    Subjective: Patient is recovering nicely.
    Objective: Continued improvement noted on exam today.
    Assessment: General improvement.
    Plan: Continue 2x/week.
  `
  const r = validateSoapNote(note, { requireIcd10: false })
  // No ICD-10 finding because requirement is disabled
  assert.ok(!r.findings.some((f) => f.key === 'missing_icd10'))
})
