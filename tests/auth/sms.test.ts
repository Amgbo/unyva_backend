import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskPhone, normalizeGhanaPhone, toLocalGhanaPhone } from '../../src/services/smsService.js';
import { buildSmsText, maskEmail } from '../../src/services/passwordResetService.js';

test('Ghanaian mobile numbers are normalised to 233XXXXXXXXX', () => {
  for (const input of ['0241234567', '241234567', '+233 24 123 4567', '233241234567', '00233241234567', '024-123-4567']) {
    assert.equal(normalizeGhanaPhone(input), '233241234567', input);
  }
  assert.equal(normalizeGhanaPhone('0551234567'), '233551234567');
  assert.equal(normalizeGhanaPhone('0201234567'), '233201234567');
});

test('anything that is not a Ghanaian mobile number is refused', () => {
  for (const input of ['', null, undefined, '12345', '0302123456', '024123456', '02412345678', '+44 7700 900123', 'abc']) {
    assert.equal(normalizeGhanaPhone(input as any), null, String(input));
  }
});

test('registration stores numbers in one local format', () => {
  assert.equal(toLocalGhanaPhone('+233 24 123 4567'), '0241234567');
  assert.equal(toLocalGhanaPhone('0551234567'), '0551234567');
  assert.equal(toLocalGhanaPhone('0302123456'), null); // landline
  assert.equal(toLocalGhanaPhone(''), null);
});

test('numbers and emails are masked for display', () => {
  assert.equal(maskPhone('233241234567'), '024•••••67');
  assert.equal(maskEmail('kofi.owusu@st.ug.edu.gh'), 'k••••••u@st.ug.edu.gh');
});

test('the SMS text is a single plain-ASCII part', () => {
  const text = buildSmsText('123456');
  assert.ok(text.includes('123456'));
  assert.ok(text.length <= 160, `${text.length} characters`);
  assert.ok(/^[\x20-\x7E]+$/.test(text), 'only plain ASCII, so it is not split into Unicode parts');
});
