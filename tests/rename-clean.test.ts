import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanReleaseName } from '../src/main/smart/renameClean.ts'

describe('cleanReleaseName', () => {
  it('cleans a release-style movie name', () => {
    const r = cleanReleaseName('Movie.Name.2024.1080p.WEB-DL.x264-[www.example.com].mkv')
    assert.equal(r.changed, true)
    assert.equal(r.name, 'Movie Name (2024) [1080p].mkv')
  })

  it('canonicalizes episode markers', () => {
    assert.equal(cleanReleaseName('Show.Name.S01E02.720p.mkv').name, 'Show Name S01E02 [720p].mkv')
    assert.equal(cleanReleaseName('Show.Name.1x02.mkv').name, 'Show Name S01E02.mkv')
    assert.equal(cleanReleaseName('show s1e12 480p.mp4').name, 'show S01E12 [480p].mp4')
  })

  it('strips release-group junk and keeps the best quality', () => {
    const r = cleanReleaseName('Film.2023.2160p.BluRay.x265-YTS.mp4')
    assert.equal(r.name, 'Film (2023) [2160p].mp4')
  })

  it('maps 4k/uhd to 2160p', () => {
    assert.equal(cleanReleaseName('Clip.4K.mp4').name, 'Clip [2160p].mp4')
  })

  it('leaves an already-clean name unchanged', () => {
    const r = cleanReleaseName('My Holiday Video.mp4')
    assert.equal(r.changed, false)
    assert.equal(r.name, 'My Holiday Video.mp4')
  })

  it('keeps the extension lowercase and never empties the title', () => {
    assert.equal(cleanReleaseName('1080p.WEB-DL.mkv').changed, false)
    assert.equal(cleanReleaseName('Song.Name.MP3').name, 'Song Name.mp3')
  })

  it('underscores become spaces', () => {
    assert.equal(
      cleanReleaseName('lecture_03_gradient_descent.mp4').name,
      'lecture 03 gradient descent.mp4'
    )
  })
})
