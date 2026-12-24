import { randomBytes, type webcrypto } from "node:crypto";
import type { Database } from "#src/database/postgres.ts";

type AccountLink = Pick<
	Database["account"],
	| "feedr_company_id"
	| "feedr_user_id"
	| "slack_workspace_id"
	| "slack_user_id"
	| "slack_link_id"
>;

export function importFeedrSessionKey(hexKey: string | undefined) {
	if (!hexKey || !/^[0-9a-f]{64}$/i.test(hexKey)) {
		throw new Error(
			"Set FUELR_SESSION_KEY to 32 random bytes encoded as 64 hex digits.",
		);
	}
	return crypto.subtle.importKey(
		"raw",
		Buffer.from(hexKey, "hex"),
		"AES-GCM",
		false,
		["encrypt", "decrypt"],
	);
}

// Web Crypto appends the authentication tag. Store the random IV before the ciphertext.
const ivLength = 12;

function sessionParameters(link: AccountLink, iv: Uint8Array<ArrayBuffer>) {
	// A session must only open for the exact pair of identities that signed in.
	const additionalData = Buffer.from(
		JSON.stringify([
			link.feedr_company_id,
			link.feedr_user_id,
			link.slack_workspace_id,
			link.slack_user_id,
			link.slack_link_id,
		]),
	);
	return {
		name: "AES-GCM",
		iv,
		additionalData,
		tagLength: 128,
	} satisfies webcrypto.AeadParams;
}

export async function encryptFeedrSession(
	key: CryptoKey,
	link: AccountLink,
	feedrSession: string,
) {
	const iv = randomBytes(ivLength);
	const encrypted = await crypto.subtle.encrypt(
		sessionParameters(link, iv),
		key,
		Buffer.from(feedrSession),
	);
	return Buffer.concat([iv, new Uint8Array(encrypted)]);
}

export async function decryptFeedrSession(
	key: CryptoKey,
	link: AccountLink,
	encrypted: Buffer,
) {
	const bytes = Uint8Array.from(encrypted);
	const plaintext = await crypto.subtle.decrypt(
		sessionParameters(link, bytes.subarray(0, ivLength)),
		key,
		bytes.subarray(ivLength),
	);
	return Buffer.from(plaintext).toString("utf8");
}
