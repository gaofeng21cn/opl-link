import { strict as assert } from 'node:assert';
import test from 'node:test';
import {
  computePairingAuthenticationString,
  decodeEncryptedPayload,
  decryptEnvelope,
  decryptEnvelopeBytes,
  deriveDirectionalKey,
  deriveSharedSecret,
  encryptEnvelope,
  encryptEnvelopeBytes,
  serializeAssociatedData,
} from '../dist/index.js';

const base64url = (hex: string) => Buffer.from(hex, 'hex').toString('base64url');
const iosPrivate = base64url('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
const iosPublic = base64url('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
const desktopPrivate = base64url('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb');
const desktopPublic = base64url('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f');
const vectorInput = {
  pairId: 'pair-test-001',
  senderDeviceId: 'ios-test-device',
  recipientDeviceId: 'desktop-test-device',
  keyEpoch: 1,
  senderSequence: 1,
  direction: 'ios_to_desktop' as const,
};
const decryptInput = (envelope: any, key: Buffer, direction: 'ios_to_desktop' | 'desktop_to_ios' = 'ios_to_desktop') => ({
  envelope,
  key,
  expectedPairId: vectorInput.pairId,
  expectedSenderDeviceId: vectorInput.senderDeviceId,
  expectedRecipientDeviceId: vectorInput.recipientDeviceId,
  expectedKeyEpoch: vectorInput.keyEpoch,
  direction,
});

test('matches RFC7748, OPL HKDF, AAD, and AES-GCM test vectors', () => {
  const shared = deriveSharedSecret(iosPrivate, desktopPublic);
  assert.equal(shared.toString('hex'), '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742');
  assert.equal(
    deriveDirectionalKey(shared, vectorInput.pairId, 1, vectorInput.direction).toString('hex'),
    '6017bf36ae1274c1168a217e69737e9792226ab555e0447dddec1b278f15de59',
  );
  assert.equal(
    serializeAssociatedData(vectorInput).toString('utf8'),
    'protocol_version=23:opl_remote_transport.v1|pair_id=13:pair-test-001|sender_device_id=15:ios-test-device|recipient_device_id=19:desktop-test-device|key_epoch=1:1|sender_sequence=1:1|channel_direction=14:ios_to_desktop',
  );
  const key = deriveDirectionalKey(shared, vectorInput.pairId, 1, vectorInput.direction);
  const envelope = encryptEnvelopeBytes({
    ...vectorInput,
    key,
    nonce: Buffer.from('000102030405060708090a0b', 'hex'),
    plaintext: Buffer.from('OPL Link wire vector v1', 'utf8'),
  });
  assert.equal(Buffer.from(envelope.ciphertext, 'base64url').toString('hex'), 'c90ce480a4b58bf4d5c076ee419a3661510728dcf874430328912093e560fccc293cd3535ea01c');
  assert.equal(decryptEnvelopeBytes(decryptInput(envelope, key)).toString('utf8'), 'OPL Link wire vector v1');
});

test('matches pairing authentication and keeps payload opaque outside ciphertext', () => {
  assert.equal(
    computePairingAuthenticationString(
      'pair-test-001',
      '3p7bfXt9wbTTW2HC7OQ1Nz-DQ8hbeGdNrfx-FG-IK08',
      'hSDwCYkwp1R0i33ctD73Wg2_Og0mOBr066SpjqqbTmo',
    ),
    '867 604',
  );
  const shared = deriveSharedSecret(iosPrivate, desktopPublic);
  const key = deriveDirectionalKey(shared, vectorInput.pairId, 1, vectorInput.direction);
  const envelope = encryptEnvelope({
    ...vectorInput,
    key,
    payload: {
      kind: 'command',
      request_id: 'request-1',
      action_id: 'canonical_task.list',
      canonical_thread_id: null,
      payload: {},
    },
  });
  assert.equal(JSON.stringify(envelope).includes('canonical_task.list'), false);
  assert.deepEqual(
    decryptEnvelope(decryptInput(envelope, key)),
    {
      kind: 'command',
      request_id: 'request-1',
      action_id: 'canonical_task.list',
      canonical_thread_id: null,
      payload: {},
    },
  );
});

test('rejects tampering, wrong direction, and unsupported actions before dispatch', () => {
  const shared = deriveSharedSecret(iosPrivate, desktopPublic);
  const key = deriveDirectionalKey(shared, vectorInput.pairId, 1, vectorInput.direction);
  const envelope = encryptEnvelope({
    ...vectorInput,
    key,
    payload: {
      kind: 'command',
      request_id: 'request-2',
      action_id: 'canonical_task.list',
      canonical_thread_id: null,
      payload: {},
    },
    nonce: Buffer.from('000102030405060708090a0b', 'hex'),
  });
  const tampered = { ...envelope, ciphertext: `${envelope.ciphertext.slice(0, -1)}A` };
  assert.throws(() => decryptEnvelope(decryptInput(tampered, key)), { code: 'authentication_failed' });
  assert.throws(() => decryptEnvelope(decryptInput(envelope, key, 'desktop_to_ios')), { code: 'authentication_failed' });
  const unknownPayload = {
    kind: 'command',
    request_id: 'request-3',
    action_id: 'unknown.action',
    canonical_thread_id: null,
    payload: {},
  } as any;
  const unknownEnvelope = encryptEnvelopeBytes({
    ...vectorInput,
    key,
    nonce: Buffer.from('0c0d0e0f1011121314151617', 'hex'),
    plaintext: Buffer.from(JSON.stringify(unknownPayload), 'utf8'),
  });
  assert.throws(() => decodeEncryptedPayload(decryptEnvelope(decryptInput(unknownEnvelope, key))), { code: 'unsupported_action' });
});
