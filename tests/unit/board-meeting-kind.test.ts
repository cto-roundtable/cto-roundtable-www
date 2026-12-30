// Styremøter and årsmøter share /member/board (hq migration 058). What tells them
// apart is the folder name, so that reading is what is pinned here.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boardMeetingName, isGeneralMeeting, minutesLabel, signingMethodLabel } from '../../app/utils/boardMeetings.ts'
import { classify, times, toSlug } from '../../scripts/board-meeting-files.mjs'

test('a styremøte folder gives kind board and its series number', () => {
  assert.deepEqual(classify('2026-11-19-styremøte-3', 'board'), { kind: 'board', number: 3 })
})

test('an årsmøte is ordinary or extraordinary, and has no number', () => {
  assert.deepEqual(classify('2026-12-08-ekstraordinært-årsmøte', 'general'), { kind: 'extraordinary', number: null })
  assert.deepEqual(classify('2027-03-18-ordinært-årsmøte', 'general'), { kind: 'ordinary', number: null })
})

test('a folder that does not say what it is gives null, never a guess', () => {
  assert.equal(classify('2027-03-18-årsmøte', 'general'), null)
  assert.equal(classify('2027-03-18-styremøte', 'board'), null)
})

test('a folder name made on a Mac (decomposed letters) reads the same', () => {
  const mac = '2026-12-08-ekstraordinært-årsmøte'.normalize('NFD')
  assert.equal(classify(mac, 'general')?.kind, 'extraordinary')
  assert.equal(toSlug(mac), '2026-12-08-ekstraordinaert-arsmote')
  assert.equal(toSlug('2026-11-19-styremøte-3'), '2026-11-19-styremote-3')
})

test('the time line, with an exact, an approximate and no end', () => {
  assert.deepEqual(times('19. november 2026, kl. 18:00 til 20:00'), ['18:00', '20:00'])
  assert.deepEqual(times('tirsdag 8. desember 2026, kl. 12:00 til ca. 12:11'), ['12:00', '12:11'])
  assert.deepEqual(times('20. august 2026, kl. 18.00'), ['18:00', null])
  assert.deepEqual(times(null), [null, null])
})

test('names and labels', () => {
  assert.equal(boardMeetingName({ kind: 'board', number: 3 }), 'Styremøte nr. 3')
  assert.equal(boardMeetingName({ kind: 'extraordinary', number: null }), 'Ekstraordinært årsmøte')
  assert.equal(boardMeetingName({ kind: 'ordinary', number: null }), 'Ordinært årsmøte')
  assert.equal(minutesLabel('board'), 'Referat')
  assert.equal(minutesLabel('extraordinary'), 'Protokoll')
  assert.equal(isGeneralMeeting('board'), false)
  assert.equal(signingMethodLabel('mobai'), 'Mobai')
  assert.equal(signingMethodLabel('manual'), 'registrert manuelt')
})
