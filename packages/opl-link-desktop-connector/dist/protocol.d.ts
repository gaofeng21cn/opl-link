import { type ChannelDirection, type WireActionId } from './constants.js';
import type { EncryptedCommand, EncryptedEnvelope, EncryptedEvent, X25519KeyMaterial } from './types.js';
export declare class ProtocolError extends Error {
    readonly code: 'invalid_envelope' | 'unsupported_protocol' | 'unsupported_action' | 'unsupported_event' | 'authentication_failed' | 'invalid_payload' | 'invalid_key';
    constructor(code: ProtocolError['code'], message: string);
}
export declare function encodeBase64Url(value: Uint8Array): string;
export declare function decodeBase64Url(value: unknown, field: string): Buffer;
export declare function generateX25519KeyMaterial(): X25519KeyMaterial;
export declare function deriveSharedSecret(privateKey: string, peerPublicKey: string): Buffer;
export declare function deriveDirectionalKey(sharedSecret: Uint8Array, pairId: string, keyEpoch: number, direction: ChannelDirection): Buffer;
export declare function serializeLengthPrefixedFields(fields: ReadonlyArray<readonly [string, string | number]>): string;
export declare function computePairingAuthenticationString(pairId: string, desktopPublicKey: string, iosPublicKey: string): string;
export declare function serializeAssociatedData(input: {
    pairId: string;
    senderDeviceId: string;
    recipientDeviceId: string;
    keyEpoch: number;
    senderSequence: number;
    direction: ChannelDirection;
}): Buffer;
export declare function encryptEnvelope(input: {
    pairId: string;
    senderDeviceId: string;
    recipientDeviceId: string;
    keyEpoch: number;
    senderSequence: number;
    direction: ChannelDirection;
    key: Uint8Array;
    payload: EncryptedCommand | EncryptedEvent;
    nonce?: Uint8Array;
}): EncryptedEnvelope;
export declare function encryptEnvelopeBytes(input: {
    pairId: string;
    senderDeviceId: string;
    recipientDeviceId: string;
    keyEpoch: number;
    senderSequence: number;
    direction: ChannelDirection;
    key: Uint8Array;
    plaintext: Uint8Array;
    nonce?: Uint8Array;
}): EncryptedEnvelope;
export declare function decryptEnvelopeBytes(input: {
    envelope: unknown;
    key: Uint8Array;
    expectedPairId: string;
    expectedSenderDeviceId: string;
    expectedRecipientDeviceId: string;
    expectedKeyEpoch: number;
    direction: ChannelDirection;
}): Buffer;
export declare function decryptEnvelope(input: {
    envelope: unknown;
    key: Uint8Array;
    expectedPairId: string;
    expectedSenderDeviceId: string;
    expectedRecipientDeviceId: string;
    expectedKeyEpoch: number;
    direction: ChannelDirection;
}): EncryptedCommand | EncryptedEvent;
export declare function decodeEncryptedPayload(value: unknown): EncryptedCommand | EncryptedEvent;
export declare function productActionToWire(action: string): WireActionId;
export declare function randomRequestId(): string;
export declare function buildPairingQrPayload(input: {
    serviceUrl: string;
    pairingId: string;
    claimSecret: string;
    desktopPublicKey: string;
    expiresAt: string;
}): string;
export declare function isWireActionId(value: unknown): value is WireActionId;
