import { randomUUID } from "node:crypto";
import type {
	SlackMember,
	VerifiedFeedrAccount,
} from "#src/accounts/account-access.ts";

export const sampleFeedrAccount = {
	name: "Alex Morgan",
	email: "alex.morgan@example.com",
	company: "Example Company",
	office: "London office",
};

// The example profile looks the same in every browser. Its identity is per member.
export function signInToSampleFeedr(member: SlackMember): VerifiedFeedrAccount {
	return {
		companyId: `sample-${member.workspaceId}`,
		userId: `sample-${member.userId}`,
		feedrSession: randomUUID(),
	};
}
