// The stiftelse export (server/utils/investStiftelse.ts): who is written how, and that
// decryption happens only where the document needs a number. Run: npm run test:unit.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, test } from 'node:test'
import { buildStiftelse, type StiftelseSourceRow, stiftelseCsv } from '../../server/utils/investStiftelse.ts'
import { encryptNationalId, parseKeyring } from '../../server/utils/pii.ts'

const ring = parseKeyring(`1:${randomBytes(32).toString('base64')}`)!

function row(
  over: Partial<StiftelseSourceRow>,
  id?: { country: string; kind: string; value: string },
): StiftelseSourceRow {
  const base: StiftelseSourceRow = {
    personId: over.personId ?? '11111111-1111-1111-1111-111111111111',
    name: 'Kari',
    legalName: 'Kari Nordmann',
    email: 'kari@x.no',
    phone: '+4791234567',
    amountNok: 100000,
    vehicle: 'holding',
    boardRole: null,
    signingMethod: null,
    holdingName: 'Kari Holding AS',
    holdingOrgNumber: '974760673',
    holdingCountry: 'NO',
    holdingAddress: 'Storgata 1, 0155 Oslo',
    personalAddress: null,
    idCountry: null,
    idKind: null,
    idCiphertext: null,
    idKeyVersion: null,
    ...over,
  }
  if (id) {
    const e = encryptNationalId(ring, { personId: base.personId, country: id.country, kind: id.kind }, id.value)
    Object.assign(base, {
      idCountry: id.country,
      idKind: id.kind,
      idCiphertext: e.ciphertext,
      idKeyVersion: e.keyVersion,
    })
  }
  return base
}

describe('buildStiftelse', () => {
  test("a holding is written with its org nr and representative; its owner's number is not decrypted", () => {
    const s = buildStiftelse(
      [
        row(
          { personId: '11111111-1111-1111-1111-111111111111' },
          { country: 'SE', kind: 'personnummer', value: '198112289874' },
        ),
      ],
      ring,
    )
    assert.equal(s.stiftere[0]!.navn, 'Kari Holding AS')
    assert.equal(s.stiftere[0]!.id, '974760673')
    assert.equal(s.stiftere[0]!.representertVed, 'Kari Nordmann')
    assert.equal(s.decrypted, 0)
    assert.equal(JSON.stringify(s).includes('198112289874'), false)
  })
  test('a personal subscriber is written with their own number', () => {
    const s = buildStiftelse(
      [
        row(
          { vehicle: 'personal', holdingName: null, holdingOrgNumber: null, personalAddress: 'Gata 2, 0150 Oslo' },
          { country: 'NO', kind: 'fnr', value: '01019000083' },
        ),
      ],
      ring,
    )
    assert.equal(s.stiftere[0]!.navn, 'Kari Nordmann')
    assert.equal(s.stiftere[0]!.id, '01019000083')
    assert.equal(s.decrypted, 1)
    assert.deepEqual(s.mangler, [])
  })
  test('a board member through a holding: the number in the board table only', () => {
    const s = buildStiftelse([row({ boardRole: 'chair' }, { country: 'NO', kind: 'fnr', value: '01019000083' })], ring)
    assert.equal(s.stiftere[0]!.id, '974760673')
    assert.deepEqual(s.styret, [{ navn: 'Kari Nordmann', rolle: 'Styreleder', id: '01019000083', idType: 'fnr' }])
  })
  test('shares at NOK 1, the share of the total, and what is missing', () => {
    const s = buildStiftelse(
      [
        row({ personId: 'a1111111-1111-1111-1111-111111111111', amountNok: 300000 }),
        row({
          personId: 'b1111111-1111-1111-1111-111111111111',
          amountNok: 100000,
          vehicle: 'personal',
          holdingName: null,
          holdingOrgNumber: null,
          legalName: 'Ola',
        }),
      ],
      ring,
    )
    assert.deepEqual(s.sum, { antallAksjer: 400000, tegningsbelop: 400000 })
    assert.equal(s.aksjetegning[0]!.andel, '75.00 %')
    assert.deepEqual(s.mangler, ['Ola: ID-nummer'])
  })
  test('no key: nothing decrypts, the numbers are listed as missing', () => {
    const s = buildStiftelse(
      [
        row(
          { vehicle: 'personal', holdingName: null, holdingOrgNumber: null },
          { country: 'NO', kind: 'fnr', value: '01019000083' },
        ),
      ],
      null,
    )
    assert.equal(s.stiftere[0]!.id, '')
    assert.equal(s.decrypted, 0)
  })
})

describe('stiftelseCsv', () => {
  test('three tables, semicolons, a BOM for Excel, and no formula injection', () => {
    const s = buildStiftelse([row({ holdingName: '=HYPERLINK("x")' })], ring)
    const csv = stiftelseCsv(s)
    assert.ok(csv.startsWith('﻿Stiftere'))
    assert.ok(csv.includes('\r\nAksjetegning\r\n'))
    assert.ok(csv.includes('\r\nStyret\r\n'))
    assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`))
  })
})
