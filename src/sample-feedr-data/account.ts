import { randomUUID } from "node:crypto";
import type {
	SlackMember,
	VerifiedFeedrAccount,
} from "#src/accounts/account-access.ts";

export const sampleFeedrAccounts = {
	alex: {
		email: "alex.morgan@example.com",
		userIdPrefix: "sample-alex-",
		details: {
			name: "Alex Morgan",
			company: "Example Company",
			office: "London office",
		},
	},
	sam: {
		email: "sam.patel@example.com",
		userIdPrefix: "sample-sam-",
		details: {
			name: "Sam Patel",
			company: "Example Company",
			office: "Manchester office",
		},
	},
} as const;

export type SampleAccountName = keyof typeof sampleFeedrAccounts;

// Each member has a private copy of both fictional accounts.
export function signInToSampleFeedr(
	member: SlackMember,
	accountName: SampleAccountName = "alex",
): VerifiedFeedrAccount {
	return {
		companyId: `sample-${member.workspaceId}`,
		userId: sampleFeedrAccounts[accountName].userIdPrefix + member.userId,
		feedrSession: randomUUID(),
	};
}
