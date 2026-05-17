/**
 * @chiroscribe/soap-note-validator
 *
 * Structural completeness check for chiropractic SOAP notes. Returns a pass/fail,
 * a 0–100 score, and a list of specific findings so callers know exactly what's
 * missing or weak.
 *
 * This is what we use inside ChiroScribe to gate auto-generated notes before
 * they reach a provider for review. Open-sourced because the rules are general
 * enough that any chiropractic EHR, scribe, or audit tool can benefit.
 */

/** Severity of a finding. Errors block the note; warnings are advisories. */
export type FindingSeverity = 'error' | 'warning' | 'info'

export type Finding = {
  /** Stable machine-readable key (e.g. "missing_subjective"). */
  key: string
  /** Severity — only 'error' affects the `ok` flag. */
  severity: FindingSeverity
  /** Human-readable message safe for clinician display. */
  message: string
}

export type ValidationResult = {
  /** True iff there are zero error-severity findings. */
  ok: boolean
  /**
   * Composite quality score 0–100. 100 means every section is present with
   * reasonable depth + at least one ICD-10 code in Assessment + a frequency
   * cue in Plan. Errors subtract more than warnings.
   */
  score: number
  /** Every finding raised during validation, in detection order. */
  findings: Finding[]
  /** Section detection breakdown for debugging. */
  sections: {
    subjective: SectionDetail
    objective: SectionDetail
    assessment: SectionDetail
    plan: SectionDetail
  }
  /** ICD-10 codes detected anywhere in the note (typically Assessment). */
  detectedIcd10Codes: string[]
  /** Detected treatment-frequency cues from the Plan section. */
  detectedFrequencyCues: string[]
}

type SectionDetail = {
  present: boolean
  /** Raw character length of the section body (after the header). */
  length: number
  /** True if the section meets the minimum body length. */
  meetsMinimumLength: boolean
}

export type ValidationOptions = {
  /** Minimum chars in Subjective body. Default 40. */
  minSubjectiveLength?: number
  /** Minimum chars in Objective body. Default 40. */
  minObjectiveLength?: number
  /** Minimum chars in Assessment body. Default 20. */
  minAssessmentLength?: number
  /** Minimum chars in Plan body. Default 30. */
  minPlanLength?: number
  /** Require at least one ICD-10 code in Assessment. Default true. */
  requireIcd10?: boolean
  /** Require at least one frequency cue (e.g. "2x/week") in Plan. Default true. */
  requireFrequencyCue?: boolean
}

const DEFAULT_OPTS: Required<ValidationOptions> = {
  minSubjectiveLength: 40,
  minObjectiveLength: 40,
  minAssessmentLength: 20,
  minPlanLength: 30,
  requireIcd10: true,
  requireFrequencyCue: true,
}

// Header detection — single regex matches all four sections, in both their
// long form ("Subjective:") and short form ("S:"). Tolerates:
//   - Inline content on the same line:   "Subjective: Patient reports..."
//   - Header on its own line:            "Subjective:\nPatient reports..."
//   - Markdown headings:                 "## Subjective"
//   - Emphasized:                        "**Subjective:**" or "*Objective*"
//   - Short forms with required colon:   "S:", "O:", "A:", "P:" (colon
//     required for short forms to avoid matching every word starting with S/O/A/P)
const SECTION_KEYS = ['subjective', 'objective', 'assessment', 'plan'] as const
type SectionKey = (typeof SECTION_KEYS)[number]

const HEADER_RE =
  /(?:^|\n)[ \t*_#>\-]*(?:(subjective|objective|assessment|plan)\b\s*:?|(s|o|a|p)\b\s*:)[ \t*_]*\s*/gi

function shortToLong(short: string): SectionKey {
  switch (short.toLowerCase()) {
    case 's':
      return 'subjective'
    case 'o':
      return 'objective'
    case 'a':
      return 'assessment'
    default:
      return 'plan'
  }
}

/** Find every section in the note in one pass. Returns null for missing sections. */
function extractAllSections(text: string): Record<SectionKey, string | null> {
  const result: Record<SectionKey, string | null> = {
    subjective: null,
    objective: null,
    assessment: null,
    plan: null,
  }

  // Collect every header occurrence with its position + body start.
  const hits: Array<{ key: SectionKey; bodyStart: number; matchStart: number }> = []
  for (const m of text.matchAll(HEADER_RE)) {
    if (m.index === undefined) continue
    const word = m[1] || m[2] || ''
    const key: SectionKey =
      word.length === 1 ? shortToLong(word) : (word.toLowerCase() as SectionKey)
    hits.push({ key, bodyStart: m.index + m[0].length, matchStart: m.index })
  }

  // For each detected header, the body extends to just before the next header.
  // If a section is matched multiple times we keep the FIRST occurrence — defensive
  // against notes that mention "subjective" inside Plan copy, etc.
  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i]
    if (result[hit.key] !== null) continue
    const next = hits[i + 1]
    const bodyEnd = next ? next.matchStart : text.length
    result[hit.key] = text.slice(hit.bodyStart, bodyEnd).trim()
  }

  return result
}

/** Single-section extractor for backward compatibility / spot use. */
function extractSection(text: string, key: SectionKey): string | null {
  return extractAllSections(text)[key]
}

/**
 * ICD-10-CM code pattern. Examples that match:
 *   M99.03, M54.5, S33.5XXA, S13.4XXD, G44.209, R51.9
 * False positives are minimized by requiring at least one digit before the dot.
 */
const ICD10_PATTERN = /\b[A-TV-Z][0-9][0-9A-Z](?:\.[0-9A-Z]{1,4})?\b/g

function detectIcd10Codes(text: string): string[] {
  const matches = text.match(ICD10_PATTERN) ?? []
  return Array.from(new Set(matches.map((m) => m.toUpperCase())))
}

/**
 * Frequency-cue patterns. Examples that match:
 *   "2x/week", "twice a week", "3 times per week", "weekly", "every 2 weeks", "BIW"
 */
const FREQUENCY_PATTERNS: RegExp[] = [
  /\b\d+\s*x\s*\/?\s*(?:week|wk|month|mo|day)\b/i,
  /\b(?:once|twice|three\s+times|four\s+times|\d+\s+times)\s+(?:a|per)\s+(?:week|month|day)\b/i,
  /\b(?:weekly|biweekly|monthly|daily)\b/i,
  /\bevery\s+\d+\s+(?:week|day|month)s?\b/i,
  /\b(?:BIW|TIW|QD|BID|TID|QID)\b/i, // BIW = twice weekly, etc.
  /\b\d+\s+(?:visits?|sessions?)\s+per\s+(?:week|month)\b/i,
  /\bfor\s+\d+\s+(?:weeks?|months?)\b/i, // e.g. "for 4 weeks"
]

function detectFrequencyCues(text: string): string[] {
  const cues: string[] = []
  for (const re of FREQUENCY_PATTERNS) {
    const match = text.match(re)
    if (match) cues.push(match[0])
  }
  return Array.from(new Set(cues))
}

/** Validate a SOAP note. Returns structured findings + a 0–100 score. */
export function validateSoapNote(note: string, opts: ValidationOptions = {}): ValidationResult {
  const o = { ...DEFAULT_OPTS, ...opts }
  const findings: Finding[] = []

  // Reject empty / trivially-short input.
  const trimmed = (note ?? '').trim()
  if (trimmed.length === 0) {
    return {
      ok: false,
      score: 0,
      findings: [{ key: 'empty_note', severity: 'error', message: 'Note is empty.' }],
      sections: emptySections(),
      detectedIcd10Codes: [],
      detectedFrequencyCues: [],
    }
  }

  // Extract every section.
  const sections: ValidationResult['sections'] = {
    subjective: detail(extractSection(trimmed, 'subjective'), o.minSubjectiveLength),
    objective: detail(extractSection(trimmed, 'objective'), o.minObjectiveLength),
    assessment: detail(extractSection(trimmed, 'assessment'), o.minAssessmentLength),
    plan: detail(extractSection(trimmed, 'plan'), o.minPlanLength),
  }

  // Section presence + length checks.
  for (const key of SECTION_KEYS) {
    const sec = sections[key]
    if (!sec.present) {
      findings.push({
        key: `missing_${key}`,
        severity: 'error',
        message: `Note is missing the ${cap(key)} section.`,
      })
    } else if (!sec.meetsMinimumLength) {
      findings.push({
        key: `short_${key}`,
        severity: 'warning',
        message: `${cap(key)} section is shorter than expected (${sec.length} chars).`,
      })
    }
  }

  // ICD-10 codes — accept matches in the assessment section OR anywhere in the
  // note (some authors put codes in a separate header). Either way, we require
  // at least one if requireIcd10 is true.
  const assessmentText = extractSection(trimmed, 'assessment') ?? ''
  const detectedIcd10Codes = detectIcd10Codes(`${assessmentText}\n${trimmed}`)
  if (o.requireIcd10 && detectedIcd10Codes.length === 0) {
    findings.push({
      key: 'missing_icd10',
      severity: 'error',
      message: 'Assessment must include at least one ICD-10 code (e.g. M54.50, M99.03, S33.5XXA).',
    })
  } else if (detectedIcd10Codes.length > 0) {
    findings.push({
      key: 'icd10_detected',
      severity: 'info',
      message: `Detected ICD-10 codes: ${detectedIcd10Codes.join(', ')}.`,
    })
  }

  // Frequency cue — Plan section should mention how often the patient is being seen.
  const planText = extractSection(trimmed, 'plan') ?? ''
  const detectedFrequencyCues = detectFrequencyCues(planText)
  if (o.requireFrequencyCue && detectedFrequencyCues.length === 0 && sections.plan.present) {
    findings.push({
      key: 'missing_frequency_cue',
      severity: 'warning',
      message: 'Plan does not mention treatment frequency (e.g. "2x/week for 4 weeks").',
    })
  }

  // Score = 100 minus deductions. Errors hurt more than warnings.
  let score = 100
  for (const f of findings) {
    if (f.severity === 'error') score -= 20
    else if (f.severity === 'warning') score -= 8
  }
  score = Math.max(0, Math.min(100, score))

  const ok = findings.every((f) => f.severity !== 'error')

  return { ok, score, findings, sections, detectedIcd10Codes, detectedFrequencyCues }
}

function detail(body: string | null, minLength: number): SectionDetail {
  if (body === null) {
    return { present: false, length: 0, meetsMinimumLength: false }
  }
  const length = body.length
  return { present: true, length, meetsMinimumLength: length >= minLength }
}

function emptySections(): ValidationResult['sections'] {
  return {
    subjective: { present: false, length: 0, meetsMinimumLength: false },
    objective: { present: false, length: 0, meetsMinimumLength: false },
    assessment: { present: false, length: 0, meetsMinimumLength: false },
    plan: { present: false, length: 0, meetsMinimumLength: false },
  }
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}
