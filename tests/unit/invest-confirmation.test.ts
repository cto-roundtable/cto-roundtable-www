// The CTORI confirmation step: checksums, who must give an ID number, what is missing
// (server/utils/investConfirmationRules.ts), and the encryption of the number
// (server/utils/pii.ts). Run: npm run test:unit.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, test } from 'node:test'
import {
  answerOpen,
  canConfirm,
  confirmationOpen,
  confirmationVisible,
  missingFields,
  nationalIdReasons,
  nationalIdRequired,
  normalizePhone,
  parseAddress,
  parseNationalId,
  parseNorwegianId,
  parseNorwegianOrgNumber,
  parseOrgNumber,
  parseSwedishId,
  parseSwedishOrgNumber,
} from '../../server/utils/investConfirmationRules.ts'
import {
  decryptNationalId,
  encryptNationalId,
  isPiiReader,
  lastDigits,
  parseKeyring,
  parseReaders,
} from '../../server/utils/pii.ts'

/** A Luhn check digit for the first nine digits, to build Swedish test numbers. */
function luhnDigit(nine: string): string {
  let sum = 0
  for (let i = 0; i < 9; i++) {
    let v = Number(nine[i]) * (i % 2 === 0 ? 2 : 1)
    if (v > 9) v -= 9
    sum += v
  }
  return String((10 - (sum % 10)) % 10)
}

describe('Norwegian fødselsnummer and D-nummer (mod 11)', () => {
  test('a valid fødselsnummer, with or without spaces', () => {
    assert.deepEqual(parseNorwegianId('01019000083'), { kind: 'fnr', value: '01019000083' })
    assert.deepEqual(parseNorwegianId('010190 00083'), { kind: 'fnr', value: '01019000083' })
  })
  test('a D-nummer is day + 40', () => {
    assert.deepEqual(parseNorwegianId('41019000077'), { kind: 'dnr', value: '41019000077' })
  })
  test('one wrong digit, either check digit, or the wrong length is refused', () => {
    assert.equal(parseNorwegianId('01019000084'), null)
    assert.equal(parseNorwegianId('01019000093'), null)
    assert.equal(parseNorwegianId('11019000083'), null)
    assert.equal(parseNorwegianId('0101900008'), null)
    assert.equal(parseNorwegianId('010190000833'), null)
    assert.equal(parseNorwegianId('abcdefghijk'), null)
  })
  test('an impossible date is refused even when the digits add up', () => {
    // 31.02: build the check digits for it, then expect a refusal on the date alone
    const find = (prefix: string) => {
      for (let i = 0; i < 1000; i++)
        for (let c = 0; c < 100; c++) {
          const s = `${prefix}${String(i).padStart(3, '0')}${String(c).padStart(2, '0')}`
          const d = [...s].map(Number)
          const k = (w: number[]) => {
            const r = 11 - (w.reduce((a, x, j) => a + x * d[j]!, 0) % 11)
            return r === 11 ? 0 : r
          }
          if (k([3, 7, 6, 1, 8, 9, 4, 5, 2]) === d[9] && k([5, 4, 3, 2, 7, 6, 5, 4, 3, 2]) === d[10]) return s
        }
      return null
    }
    const feb31 = find('310290')
    assert.ok(feb31)
    assert.equal(parseNorwegianId(feb31!), null)
  })
})

describe('Swedish personnummer and samordningsnummer (Luhn)', () => {
  test('the Skatteverket example, as 10 or 12 digits, with or without the dash', () => {
    for (const s of ['811228-9874', '8112289874', '19811228-9874', '198112289874'])
      assert.deepEqual(parseSwedishId(s), { kind: 'personnummer', value: '198112289874' }, s)
  })
  test('a wrong check digit is refused', () => {
    assert.equal(parseSwedishId('811228-9875'), null)
  })
  test('10 digits: the century is the latest that is not in the future, "+" is 100 years more', () => {
    const now = new Date('2026-12-21T00:00:00Z')
    const nine = '050101123'
    const ten = nine + luhnDigit(nine)
    assert.equal(parseSwedishId(`${ten.slice(0, 6)}-${ten.slice(6)}`, now)?.value, `20${ten}`)
    assert.equal(parseSwedishId(`${ten.slice(0, 6)}+${ten.slice(6)}`, now)?.value, `19${ten}`)
  })
  test('a samordningsnummer is day + 60', () => {
    const nine = '811288987'
    const r = parseSwedishId(nine + luhnDigit(nine))
    assert.equal(r?.kind, 'samordningsnummer')
  })
  test('parseNationalId picks the rule by country', () => {
    assert.equal(parseNationalId('NO', '198112289874'), null)
    assert.equal(parseNationalId('SE', '01019000083'), null)
    assert.equal(parseNationalId('NO', '01019000083')?.kind, 'fnr')
    assert.equal(parseNationalId('SE', 'x'.repeat(41)), null)
  })
})

describe('organisation numbers', () => {
  test('Norwegian: 9 digits, mod 11', () => {
    assert.equal(parseNorwegianOrgNumber('974 760 673'), '974760673')
    assert.equal(parseNorwegianOrgNumber('974760674'), null)
    assert.equal(parseNorwegianOrgNumber('97476067'), null)
  })
  test('Swedish AB: 10 digits, Luhn, third digit at least 2, a "16" prefix dropped', () => {
    assert.equal(parseSwedishOrgNumber('556036-0793'), '5560360793')
    assert.equal(parseSwedishOrgNumber('165560360793'), '5560360793')
    assert.equal(parseSwedishOrgNumber('5560360794'), null)
    // a personnummer has a month in the third digit: not an organisationsnummer
    assert.equal(parseSwedishOrgNumber('8112289874'), null)
    assert.equal(parseOrgNumber('NO', '5560360793'), null)
    assert.equal(parseOrgNumber('SE', '974760673'), null)
  })
})

describe('phone and address', () => {
  test('phones become E.164', () => {
    assert.equal(normalizePhone('912 34 567', 'NO'), '+4791234567')
    assert.equal(normalizePhone('+47 912 34 567', 'NO'), '+4791234567')
    assert.equal(normalizePhone('0046701234567', 'NO'), '+46701234567')
    assert.equal(normalizePhone('070-123 45 67', 'SE'), '+46701234567')
    assert.equal(normalizePhone('12', 'NO'), null)
    assert.equal(normalizePhone('0701234567', 'NO'), null)
  })
  test('an address needs street, city and the postal code shape of its country', () => {
    assert.deepEqual(parseAddress({ street: ' Storgata  1 ', postalCode: '0155', city: 'Oslo', country: 'NO' }), {
      street: 'Storgata 1',
      postalCode: '0155',
      city: 'Oslo',
      country: 'NO',
    })
    assert.equal(parseAddress({ street: 'Storgata 1', postalCode: '155', city: 'Oslo', country: 'NO' }), null)
    assert.equal(
      parseAddress({ street: 'Drottninggatan 1', postalCode: '111 51', city: 'Stockholm', country: 'SE' })?.postalCode,
      '11151',
    )
    assert.equal(parseAddress({ street: '', postalCode: '0155', city: 'Oslo', country: 'NO' }), null)
    assert.equal(parseAddress({ street: 'x', postalCode: '0155', city: 'Oslo', country: 'DK' }), null)
  })
})

describe('who must give an ID number (the one rule)', () => {
  test('a Norwegian holding subscriber does not', () => {
    assert.equal(nationalIdRequired({ vehicle: 'holding', country: 'NO', boardRole: null }), false)
  })
  test('a personal subscriber, a Swede and a board member do, with the reason', () => {
    assert.deepEqual(nationalIdReasons({ vehicle: 'personal', country: 'NO', boardRole: null }), ['personal'])
    assert.deepEqual(nationalIdReasons({ vehicle: 'holding', country: 'SE', boardRole: null }), ['sweden'])
    assert.deepEqual(nationalIdReasons({ vehicle: 'holding', country: 'NO', boardRole: 'chair' }), ['board'])
    assert.deepEqual(nationalIdReasons({ vehicle: 'personal', country: 'SE', boardRole: 'member' }), [
      'personal',
      'sweden',
      'board',
    ])
  })
  test('no vehicle yet: only country and board decide', () => {
    assert.equal(nationalIdRequired({ vehicle: null, country: 'NO', boardRole: null }), false)
  })
})

describe('what is missing', () => {
  const base = {
    vehicle: 'holding' as const,
    country: 'NO' as const,
    boardRole: null,
    holding: { orgNumber: '974760673', hasAddress: true },
    hasPersonalAddress: false,
    hasPhone: true,
    hasNationalId: false,
  }
  test('a returning holding subscriber with everything: nothing', () => {
    assert.deepEqual(missingFields(base), [])
  })
  test('no vehicle: vehicle (and nothing about holding or address yet)', () => {
    assert.deepEqual(missingFields({ ...base, vehicle: null, holding: null }), ['vehicle'])
  })
  test('holding without org nr, then without address', () => {
    assert.deepEqual(missingFields({ ...base, holding: null }), ['holding'])
    assert.deepEqual(missingFields({ ...base, holding: { orgNumber: null, hasAddress: false } }), ['holding'])
    assert.deepEqual(missingFields({ ...base, holding: { orgNumber: '974760673', hasAddress: false } }), [
      'holdingAddress',
    ])
  })
  test('personal: home address and the ID number; phone for everyone', () => {
    assert.deepEqual(missingFields({ ...base, vehicle: 'personal', holding: null, hasPhone: false }), [
      'address',
      'phone',
      'nationalId',
    ])
  })
  test('a registered ID number is not missing', () => {
    assert.deepEqual(
      missingFields({ ...base, vehicle: 'personal', holding: null, hasPersonalAddress: true, hasNationalId: true }),
      [],
    )
  })
  test('a Swedish holding subscriber: the ID number', () => {
    assert.deepEqual(missingFields({ ...base, country: 'SE' }), ['nationalId'])
  })
})

describe('who may confirm, and when', () => {
  test('yes and maybe in interest, and a committed row; nobody else', () => {
    assert.equal(canConfirm({ phase: 'interest', interestLevel: 'yes' }), true)
    assert.equal(canConfirm({ phase: 'interest', interestLevel: 'maybe' }), true)
    assert.equal(canConfirm({ phase: 'committed', interestLevel: null }), true)
    assert.equal(canConfirm({ phase: 'declined', interestLevel: null }), false)
    assert.equal(canConfirm({ phase: 'signed', interestLevel: null }), false)
    assert.equal(canConfirm(null), false)
  })
  test('writes only in committing; the committee looks earlier, never a member', () => {
    assert.equal(confirmationOpen('committing'), true)
    assert.equal(confirmationOpen('interest'), false)
    assert.equal(confirmationVisible('interest', true), true)
    assert.equal(confirmationVisible('draft', true), true)
    assert.equal(confirmationVisible('interest', false), false)
    assert.equal(confirmationVisible('closed', true), false)
    assert.equal(confirmationVisible('committing', false), true)
  })
})

describe('who may still answer', () => {
  test('the answer stays open while committing, so a latecomer can join; not after', () => {
    assert.equal(answerOpen('interest'), true)
    assert.equal(answerOpen('committing'), true)
    for (const s of ['draft', 'closed', 'formed']) assert.equal(answerOpen(s), false)
  })
})

describe('encryption of the number (pii.ts)', () => {
  const k1 = randomBytes(32).toString('base64')
  const k2 = randomBytes(32).toString('base64')
  const ctx = { personId: '11111111-1111-1111-1111-111111111111', country: 'NO', kind: 'fnr' }

  test('round trip; the ciphertext holds no plaintext and differs every time', () => {
    const ring = parseKeyring(`1:${k1}`)!
    const a = encryptNationalId(ring, ctx, '01019000083')
    const b = encryptNationalId(ring, ctx, '01019000083')
    assert.equal(a.keyVersion, 1)
    assert.notDeepEqual(a.ciphertext, b.ciphertext)
    assert.equal(a.ciphertext.includes(Buffer.from('01019000083')), false)
    assert.ok(a.ciphertext.length >= 29)
    assert.equal(decryptNationalId(ring, ctx, a.ciphertext, 1), '01019000083')
  })
  test('copied to another person, or another kind, it does not decrypt', () => {
    const ring = parseKeyring(`1:${k1}`)!
    const a = encryptNationalId(ring, ctx, '01019000083')
    assert.throws(() =>
      decryptNationalId(ring, { ...ctx, personId: '22222222-2222-2222-2222-222222222222' }, a.ciphertext, 1),
    )
    assert.throws(() => decryptNationalId(ring, { ...ctx, kind: 'dnr' }, a.ciphertext, 1))
  })
  test('a changed byte is refused (GCM tag)', () => {
    const ring = parseKeyring(`1:${k1}`)!
    const a = encryptNationalId(ring, ctx, '01019000083')
    const bad = Buffer.from(a.ciphertext)
    bad[bad.length - 1] ^= 1
    assert.throws(() => decryptNationalId(ring, ctx, bad, 1))
  })
  test('rotation: the highest version encrypts, an old version still decrypts, an unknown one does not', () => {
    const old = encryptNationalId(parseKeyring(`1:${k1}`)!, ctx, '01019000083')
    const ring = parseKeyring(`1:${k1},2:${k2}`)!
    assert.equal(ring.current, 2)
    assert.equal(encryptNationalId(ring, ctx, 'x').keyVersion, 2)
    assert.equal(decryptNationalId(ring, ctx, old.ciphertext, 1), '01019000083')
    assert.throws(() => decryptNationalId(parseKeyring(`2:${k2}`)!, ctx, old.ciphertext, 1))
  })
  test('no key, or a key of the wrong size, is no keyring', () => {
    assert.equal(parseKeyring(''), null)
    assert.equal(parseKeyring(undefined), null)
    assert.equal(parseKeyring(`1:${randomBytes(16).toString('base64')}`), null)
    assert.equal(parseKeyring('nonsense'), null)
  })
  test('readers: only the listed person ids, nobody when empty', () => {
    const id = 'ffef15b7-b23e-4fde-bbf2-69e2e177c56b'
    assert.deepEqual(parseReaders(` ${id.toUpperCase()} , junk`), [id])
    assert.equal(isPiiReader(id, id), true)
    assert.equal(isPiiReader('00000000-0000-0000-0000-000000000000', id), false)
    assert.equal(isPiiReader(id, ''), false)
  })
  test('only the last two digits are said back', () => {
    assert.equal(lastDigits('01019000083'), '83')
  })
})
