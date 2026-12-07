import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  cleanLectureTitle,
  groupPlanByModule,
  parseLectureNumber,
  parseModuleMarker,
  planCourse
} from '../src/main/study/coursePlan.ts'
import {
  applyTranslations,
  cuesToSrt,
  cuesToVtt,
  formatClock,
  parseSubtitles,
  parseTimestamp,
  segmentCues
} from '../src/main/study/subtitles.ts'
import { parseTranslationAnswer, translateCues } from '../src/main/study/translate.ts'
import { clipRange, searchTranscript, sectionArg } from '../src/main/study/clipSearch.ts'
import { buildNotesMarkdown, firstSentence, timestampLink } from '../src/main/study/notes.ts'
import { ankiTag, ankiTsv, buildAnkiCards, validateAnkiTsv } from '../src/main/study/anki.ts'
import { parseChapters } from '../src/main/engines/ytdlp.ts'
import type { PlaylistInfo, TranscriptCue } from '../src/main/types.ts'

function playlist(titles: string[]): PlaylistInfo {
  return {
    url: 'https://example.com/playlist?list=PL1',
    title: 'Test Course',
    uploader: 'Teacher',
    entries: titles.map((title, i) => ({
      id: `v${i + 1}`,
      title,
      duration: 600,
      url: `https://example.com/watch?v=v${i + 1}`,
      thumbnail: null
    }))
  }
}

const CUES: TranscriptCue[] = [
  { start: 0, end: 4, text: 'Welcome to the lecture.' },
  { start: 4, end: 9, text: 'Today we study gradient descent' },
  { start: 9, end: 14, text: 'and how it minimizes the cost.' },
  { start: 14, end: 20, text: 'The cost function measures error.' },
  { start: 20, end: 26, text: 'Let us compute an example now.' }
]

describe('v2.0 course planning', () => {
  it('parses Week/Module/Chapter markers incl. Bangla digits', () => {
    assert.equal(parseModuleMarker('Week 3: Regression')?.label, 'Week 03')
    assert.equal(parseModuleMarker('[Module 5] Trees')?.label, 'Module 5')
    assert.equal(parseModuleMarker('Vectors | Chapter 1, Essence')?.label, 'Chapter 1')
    assert.equal(parseModuleMarker('সপ্তাহ ২ - ভূমিকা')?.label, 'Week 02')
    assert.equal(parseModuleMarker('W3 - Advanced')?.label, 'Week 03')
    assert.equal(parseModuleMarker('Just a video'), null)
  })

  it('keeps a subtitle in the module folder name', () => {
    const hit = parseModuleMarker('Chapter 2: Integrals - part one')
    assert.equal(hit?.folder, 'Chapter 2 - Integrals')
  })

  it('parses lecture numbers', () => {
    assert.equal(parseLectureNumber('Lecture 12 - Trees'), 12)
    assert.equal(parseLectureNumber('Ep 4: Intro'), 4)
    assert.equal(parseLectureNumber('#7 Final'), 7)
    assert.equal(parseLectureNumber('No number here'), null)
  })

  it('groups entries into module folders with inheritance', () => {
    const plan = planCourse(
      playlist([
        'Week 1: Intro',
        'Linear regression basics',
        'Week 2: Gradient descent',
        'Cost function deep dive'
      ])
    )
    assert.equal(plan.entries[0].folder, 'Week 01 - Intro')
    assert.equal(plan.entries[1].folder, 'Week 01 - Intro')
    assert.equal(plan.entries[1].moduleLabel, 'Week 01')
    assert.equal(plan.entries[2].folder, 'Week 02 - Gradient descent')
    assert.equal(plan.entries[3].moduleLabel, 'Week 02')
    assert.equal(plan.modules.length, 2)
    assert.match(plan.entries[0].filename, /^01 - /)
    assert.match(plan.entries[3].filename, /^04 - /)
  })

  it('falls back to numbered root files when no markers exist', () => {
    const plan = planCourse(playlist(['Alpha', 'Beta']))
    assert.equal(plan.entries[0].folder, '')
    assert.equal(plan.entries[0].moduleLabel, null)
    assert.equal(plan.entries[1].filename, '02 - Beta.mp4')
    assert.deepEqual(plan.modules, [{ label: '', folder: '', count: 2 }])
  })

  it('cleans lecture titles for file names', () => {
    assert.equal(cleanLectureTitle('Week 3: Lecture 12 - Trees'), 'Trees')
    assert.equal(cleanLectureTitle('01 - Introduction'), 'Introduction')
  })

  it('groups a plan by module in first-seen order', () => {
    const plan = planCourse(playlist(['Module 1 A', 'Module 1 B', 'Module 2 C']))
    const groups = groupPlanByModule(plan)
    assert.equal(groups.length, 2)
    assert.equal(groups[0].entries.length, 2)
    assert.equal(groups[1].label, 'Module 2')
  })
})

describe('v2.0 subtitles', () => {
  it('parses timestamps', () => {
    assert.equal(parseTimestamp('00:01:23,456'), 83.456)
    assert.equal(parseTimestamp('01:23.500'), 83.5)
    assert.equal(parseTimestamp('nope'), null)
    assert.equal(formatClock(83), '1:23')
    assert.equal(formatClock(3723), '1:02:03')
  })

  it('parses SRT and VTT, strips tags', () => {
    const srt = '1\n00:00:00,000 --> 00:00:04,000\nHello <b>world</b>\n\n2\n00:00:04,000 --> 00:00:08,000\nSecond line\n'
    const cues = parseSubtitles(srt)
    assert.equal(cues.length, 2)
    assert.equal(cues[0].text, 'Hello world')
    const vtt = 'WEBVTT\n\n00:00.000 --> 00:04.000\nHi there\n'
    assert.equal(parseSubtitles(vtt)[0].text, 'Hi there')
  })

  it('round-trips SRT with timestamps preserved', () => {
    const out = cuesToSrt(CUES)
    const back = parseSubtitles(out)
    assert.deepEqual(back, CUES)
    assert.match(cuesToVtt(CUES), /^WEBVTT/)
  })

  it('applies translations without shifting timestamps', () => {
    const out = applyTranslations(CUES, ['স্বাগতম', null, '', 'খরচ', null])
    assert.equal(out[0].text, 'স্বাগতম')
    assert.equal(out[1].text, CUES[1].text)
    assert.equal(out[2].text, CUES[2].text)
    assert.equal(out[0].start, CUES[0].start)
  })

  it('segments cues at sentence boundaries', () => {
    const segs = segmentCues(CUES, 10)
    assert.ok(segs.length >= 2)
    assert.equal(segs[0].start, 0)
    assert.match(segs[0].text, /Welcome/)
  })
})

describe('v2.0 translation plumbing', () => {
  it('parses numbered answers (ASCII + Bangla digits)', () => {
    const parsed = parseTranslationAnswer('1. এক\n২. দুই\nnoise\n4. চার', 4)
    assert.deepEqual(parsed, ['এক', 'দুই', null, 'চার'])
  })

  it('translates in batches and keeps originals on failure', async () => {
    let calls = 0
    const ask = async (prompt: string): Promise<string | null> => {
      calls++
      if (calls === 2) return null // second batch fails
      const n = prompt.split('\n').filter((l) => /^\d+\./.test(l)).length
      return Array.from({ length: n }, (_, i) => `${i + 1}. অনুবাদ ${i + 1}`).join('\n')
    }
    const many: TranscriptCue[] = Array.from({ length: 30 }, (_, i) => ({
      start: i * 5,
      end: i * 5 + 4,
      text: `Line ${i + 1}`
    }))
    const res = await translateCues(many, ask, 24)
    assert.equal(res.batches, 2)
    assert.equal(res.batchesOk, 1)
    assert.equal(res.translated, 24)
    assert.equal(res.cues[24].text, 'Line 25')
    assert.equal(res.cues[0].start, 0)
  })

  it('no provider answer = zero translated, originals intact', async () => {
    const res = await translateCues(CUES, async () => null)
    assert.equal(res.translated, 0)
    assert.deepEqual(res.cues, CUES)
  })
})

describe('v2.0 clip search', () => {
  it('finds phrases across cue boundaries', () => {
    const matches = searchTranscript(CUES, 'gradient descent and how')
    assert.equal(matches.length, 1)
    assert.equal(matches[0].start, 4)
    assert.equal(matches[0].end, 14)
    assert.match(matches[0].contextBefore, /Welcome/)
  })

  it('is case-insensitive and returns nothing for empty queries', () => {
    assert.equal(searchTranscript(CUES, 'COST FUNCTION').length, 1)
    assert.deepEqual(searchTranscript(CUES, '   '), [])
    assert.deepEqual(searchTranscript(CUES, 'quantum'), [])
  })

  it('pads and clamps the clip range', () => {
    assert.deepEqual(clipRange({ start: 10, end: 20 }, 5, 100), { start: 5, end: 25 })
    assert.deepEqual(clipRange({ start: 2, end: 8 }, 5, 100), { start: 0, end: 13 })
    assert.deepEqual(clipRange({ start: 95, end: 99 }, 5, 100), { start: 90, end: 100 })
    assert.equal(sectionArg({ start: 5, end: 25 }), '*5-25')
  })
})

describe('v2.0 notes + Anki', () => {
  it('builds notes with chapter headings and timestamp links', () => {
    const md = buildNotesMarkdown({
      title: 'Regression Lecture',
      url: 'https://www.youtube.com/watch?v=abc',
      duration: 600,
      courseTitle: 'ML Course',
      moduleLabel: 'Week 03',
      chapters: [
        { start: 0, end: 14, title: 'Intro' },
        { start: 14, end: null, title: 'Cost' }
      ],
      cues: CUES,
      language: 'en'
    })
    assert.match(md, /# Regression Lecture/)
    assert.match(md, /Course:\*\* ML Course/)
    assert.match(md, /### \[0:00\]\(https:\/\/www\.youtube\.com\/watch\?v=abc&t=0s\) — Intro/)
    assert.match(md, /### \[0:14\].* — Cost/)
    assert.match(md, /gradient descent/)
    assert.match(md, /## My notes/)
  })

  it('falls back to segment headings without chapters', () => {
    const md = buildNotesMarkdown({
      title: 'Plain',
      url: 'https://example.com/v',
      duration: null,
      chapters: [],
      cues: CUES,
      language: 'bn'
    })
    assert.match(md, /আমার নোট/)
    assert.match(md, /Welcome to the lecture\./)
  })

  it('handles a missing transcript honestly', () => {
    const md = buildNotesMarkdown({
      title: 'Empty',
      url: 'https://example.com/v',
      duration: null,
      chapters: [],
      cues: [],
      language: 'en'
    })
    assert.match(md, /No transcript was available/)
  })

  it('timestampLink only rewrites YouTube URLs', () => {
    assert.match(timestampLink('https://youtu.be/abc', 65), /t=65s/)
    assert.equal(timestampLink('https://example.com/v', 65), 'https://example.com/v')
  })

  it('firstSentence trims to a heading', () => {
    assert.equal(firstSentence('Hello world. More text.'), 'Hello world.')
    assert.ok(firstSentence('x'.repeat(200)).endsWith('…'))
  })

  it('builds valid Anki TSV cards from segments', () => {
    const cards = buildAnkiCards({
      title: 'Regression Lecture',
      url: 'https://www.youtube.com/watch?v=abc',
      courseTitle: 'ML Course',
      moduleLabel: 'Week 03',
      chapters: [],
      cues: CUES,
      language: 'en'
    })
    assert.ok(cards.length >= 1)
    assert.match(cards[0].front, /Recall:/)
    assert.match(cards[0].back, /Welcome to the lecture/)
    assert.match(cards[0].back, /t=0s/)
    assert.match(cards[0].tags, /ML_Course/)
    const tsv = ankiTsv(cards, 'ML Course')
    const check = validateAnkiTsv(tsv)
    assert.equal(check.ok, true)
    assert.equal(check.cards, cards.length)
  })

  it('validator rejects malformed TSV', () => {
    assert.equal(validateAnkiTsv('only\ttwo\n').ok, false)
    assert.equal(validateAnkiTsv('#separator:tab\n').ok, false)
    assert.equal(ankiTag('Week 03: Intro!'), 'Week_03_Intro')
  })

  it('no transcript = no cards', () => {
    assert.deepEqual(
      buildAnkiCards({
        title: 'X',
        url: 'https://example.com/v',
        chapters: [],
        cues: [],
        language: 'en'
      }),
      []
    )
  })
})

describe('v2.0 Study mode OFF invisibility', () => {
  it('every entry point refuses while Study mode is off', async () => {
    const { StudyManager } = await import('../src/main/study/studyManager.ts')
    const settings = {
      get: () =>
        ({
          studyModeEnabled: false,
          studyTranslateProvider: 'auto',
          studySubtitleLang: 'en',
          studyQuality: '',
          studyClipPaddingSec: 5,
          studyTranslateBn: true,
          studyNotesEnabled: true,
          studyAnkiEnabled: true,
          localModelEnabled: false,
          localModelEndpoint: '',
          localModelName: '',
          localModelProvider: 'ollama',
          geminiApiKey: '',
          geminiApiKeyEncrypted: '',
          defaultVideoQuality: '1080',
          videoContainer: 'mp4',
          downloadDir: '/tmp',
          language: 'en'
        }) as never,
      update: (p: never) => p
    }
    const mgr = new StudyManager({
      db: { listCourses: () => [] } as never,
      settings: settings as never,
      queue: {
        addWithOptions: async () => ({ ok: true }),
        getDownload: () => null
      },
      ytdlp: null,
      tokenCrypto: null,
      toast: () => {},
      onCoursesChanged: () => {}
    })
    assert.equal(mgr.enabled(), false)
    assert.equal(mgr.status().enabled, false)
    assert.equal((await mgr.planCourseFromUrl('https://example.com/pl')).error, 'study-off')
    assert.equal((await mgr.addCourseFromUrl('https://example.com/pl')).error, 'study-off')
    assert.equal((await mgr.resumeCourse('x')).error, 'study-off')
    assert.equal((await mgr.searchTranscript('https://example.com/v', 'hi')).error, 'study-off')
    assert.equal((await mgr.addClip('https://example.com/v', 1, 5)).error, 'study-off')
    assert.equal((await mgr.translateDownload('x')).error, 'study-off')
    assert.equal(mgr.readNotes('x').error, 'study-off')
    assert.equal((await mgr.exportAnki({ downloadId: 'x' })).error, 'study-off')
    // Completion hook is a silent no-op while off.
    mgr.onDownloadCompleted({ kind: 'video' } as never)
  })

  it('provider resolution is honest without keys/models', async () => {
    const { StudyManager } = await import('../src/main/study/studyManager.ts')
    const base = {
      studyModeEnabled: true,
      studyTranslateProvider: 'auto',
      studySubtitleLang: 'en',
      studyQuality: '',
      studyClipPaddingSec: 5,
      studyTranslateBn: true,
      studyNotesEnabled: true,
      studyAnkiEnabled: true,
      localModelEnabled: false,
      localModelEndpoint: 'http://127.0.0.1:11434',
      localModelName: '',
      localModelProvider: 'ollama',
      geminiApiKey: '',
      geminiApiKeyEncrypted: '',
      defaultVideoQuality: '1080',
      videoContainer: 'mp4',
      downloadDir: '/tmp',
      language: 'en'
    }
    const mk = (patch: Record<string, unknown>): InstanceType<typeof StudyManager> =>
      new StudyManager({
        db: { listCourses: () => [] } as never,
        settings: { get: () => ({ ...base, ...patch }) as never, update: (p: never) => p } as never,
        queue: { addWithOptions: async () => ({ ok: true }), getDownload: () => null },
        ytdlp: null,
        tokenCrypto: null,
        toast: () => {},
        onCoursesChanged: () => {}
      })
    assert.equal(mk({}).status().translateReady, false)
    assert.equal(mk({}).status().translateBlocker, 'study.blockerNoProvider')
    assert.equal(mk({ geminiApiKey: 'k' }).status().translateProvider, 'gemini')
    assert.equal(
      mk({ localModelEnabled: true, localModelName: 'qwen3:1.7b', geminiApiKey: 'k' }).status()
        .translateProvider,
      'ollama'
    )
    assert.equal(
      mk({ studyTranslateProvider: 'gemini', localModelEnabled: true, localModelName: 'm' })
        .status().translateBlocker,
      'study.blockerNoGeminiKey'
    )
  })

  it('clip adds skip the duplicate check (same lecture URL, new range)', async () => {
    const { StudyManager } = await import('../src/main/study/studyManager.ts')
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = mkdtempSync(join(tmpdir(), 'dovira-study-clip-'))
    const settings = {
      studyModeEnabled: true,
      studyTranslateProvider: 'auto',
      studySubtitleLang: 'en',
      studyQuality: '360',
      studyClipPaddingSec: 5,
      studyTranslateBn: true,
      studyNotesEnabled: true,
      studyAnkiEnabled: true,
      localModelEnabled: false,
      localModelEndpoint: 'http://127.0.0.1:11434',
      localModelName: '',
      localModelProvider: 'ollama',
      geminiApiKey: '',
      geminiApiKeyEncrypted: '',
      defaultVideoQuality: '1080',
      videoContainer: 'mp4',
      downloadDir: dir,
      language: 'en'
    }
    let captured: Record<string, unknown> | null = null
    const mgr = new StudyManager({
      db: { listCourses: () => [] } as never,
      settings: { get: () => settings as never, update: (p: never) => p } as never,
      queue: {
        addWithOptions: async (opts: Record<string, unknown>) => {
          captured = opts
          return { ok: true, id: 'clip-1' }
        },
        getDownload: () => null
      },
      ytdlp: {
        fetchTranscript: async () => ({
          text: '1\n00:00:20,000 --> 00:00:30,000\nthree distinct ideas\n',
          lang: 'en',
          auto: false
        }),
        fetchInfo: async () => ({ title: 'Vectors', duration: 600, chapters: [] })
      } as never,
      tokenCrypto: null,
      toast: () => {},
      onCoursesChanged: () => {}
    })
    const res = await mgr.addClip('https://example.com/watch?v=v1', 20, 30)
    assert.equal(res.ok, true)
    assert.equal(captured?.['skipDuplicateCheck'], true)
    assert.equal(captured?.['clipStart'], '15')
    assert.equal(captured?.['clipEnd'], '35')
    assert.ok(String(captured?.['savePath']).includes('Study clips'))
  })
})

describe('v2.0 chapters parsing', () => {
  it('parses yt-dlp chapters and drops malformed ones', () => {
    const chapters = parseChapters([
      { start_time: 0, end_time: 60, title: 'Intro' },
      { start_time: 'bad', title: 'Nope' },
      { start_time: 60, title: '' },
      null
    ])
    assert.equal(chapters.length, 2)
    assert.equal(chapters[0].title, 'Intro')
    assert.equal(chapters[1].title, 'Chapter 2')
    assert.deepEqual(parseChapters(undefined), [])
  })
})
